import { randomBytes } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { auditLogs, employees, jobTitles, promotionRecords, salaryRecords, users } from '../../db/index.js';
import { invalidateUserSessions } from '../../auth/staff-session.js';
import { employeeUpdateError } from '../../routes/employees.js';
import { deleteAccount, newAccountError, tenantStaff, updateAccount, type AccountScope } from '../../routes/users.js';
import { localToday } from '../../utils/report-dates.js';
import { lockTenantAccounts, outranksActor } from '../account-protection.js';
import { invalidateAuthChecks } from '../auth-cache.js';
import type { DbTransaction } from '../contract-payment.js';
import { emailService } from '../email.js';
import { assertUnchanged, blocked, databaseCode, netChanges, RevertError, type Change, type RevertContext, type RevertFlows } from './core.js';
import { restoreRows } from './rows.js';

const ROLE_NAMES: Record<string, string> = { super_admin: '平台管理員', admin: '管理員', manager: '店長', vice_manager: '副店長', hr: '人資', coach: '教練', marketing: '行銷', staff: '櫃檯' };
const HIGHER = '對象的職稱權限高於自己，請由管理員處理';
const scopeOf = ({ tenantId, user, branchIds }: RevertContext): AccountScope =>
  ({ tenantId, managedBranchId: user.role === 'manager' ? branchIds[0] : undefined });

async function unchanged(ctx: RevertContext, table: string, message: string, ignore: string[] = [], changes: Change[] = ctx.changes) {
  try {
    await assertUnchanged({ tx: ctx.tx, changes }, table, ignore);
  } catch (error) {
    if (error instanceof RevertError) throw new RevertError(409, message, error.conflicts);
    throw error;
  }
}

async function refuseOutranked(ctx: RevertContext, target: Parameters<typeof outranksActor>[3]) {
  if (await outranksActor(ctx.tx, ctx.user, ctx.tenantId, target)) throw new RevertError(403, HIGHER);
}

function refuseDenied(denied: { error: string; status: 400 | 403 | 404 }): never {
  if (denied.status === 403) throw new RevertError(403, denied.error);
  blocked(denied.error);
}

async function findAccount(ctx: RevertContext, id: string) {
  await lockTenantAccounts(ctx.tx, ctx.tenantId);
  const [account] = await ctx.tx.select({ email: users.email, employeeId: users.employeeId, isActive: users.isActive }).from(users)
    .where(and(eq(users.id, id), tenantStaff(scopeOf(ctx)))).for('update');
  if (!account) blocked('帳號已不存在或不在可管理範圍');
  return account;
}

async function refuseTakenEmail(ctx: RevertContext, email: string, id: string) {
  const [other] = await ctx.tx.select({ id: users.id }).from(users)
    .where(and(eq(users.tenantId, ctx.tenantId), eq(users.email, email), ne(users.id, id))).limit(1);
  if (other) blocked(`Email ${email} 已被其他帳號使用，請先處理該帳號`);
}

async function findEmployee(ctx: RevertContext, id: string) {
  const [employee] = await ctx.tx.select().from(employees)
    .where(and(eq(employees.id, id), eq(employees.tenantId, ctx.tenantId), inArray(employees.branchId, ctx.branchIds))).for('update');
  if (!employee) blocked('員工已不存在或不在可管理範圍');
  return employee;
}

/** Approved payroll is never rewritten: refuse when a slip from `month` on is already closed. */
async function refuseClosedPayroll(tx: DbTransaction, employeeId: string, month: string) {
  const slips = await tx.select({ period: salaryRecords.period, status: salaryRecords.status }).from(salaryRecords)
    .where(eq(salaryRecords.employeeId, employeeId)).orderBy(salaryRecords.period).for('update');
  const closed = slips.find(slip => slip.period >= month && (slip.status === 'APPROVED' || slip.status === 'PAID'));
  if (closed) blocked(`${closed.period} 的薪資單已核准或發放，無法撤回；請直接修改員工資料，差額以薪資調整處理`);
}

const monthOf = (date: Date) => localToday(date).slice(0, 7);

const EMPLOYEE_FIELDS = {
  full_name: ['fullName', '姓名'], phone: ['phone', '電話'], email: ['email', 'Email'], branch_id: ['branchId', '分店'],
  job_title_id: ['jobTitleId', '職稱'], status: ['status', '在職狀態'], employment_type: ['employmentType', '僱用類型'],
  hire_date: ['hireDate', '到職日'], resign_date: ['resignDate', '離職日'], basic_salary: ['basicSalary', '底薪'],
  custom_permissions: ['customPermissions', '個人權限'],
} as const;

/** Removes one promotion record, returning the employee to what it was if the record had been applied. */
async function undoPromotion(ctx: RevertContext, recordId: string, operationRecordIds: string[]) {
  const [record] = await ctx.tx.select().from(promotionRecords)
    .where(and(eq(promotionRecords.id, recordId), eq(promotionRecords.tenantId, ctx.tenantId))).for('update');
  if (!record) blocked('這筆升遷紀錄已不存在');
  const employee = await findEmployee(ctx, record.employeeId);
  if (employee.id === ctx.user.employeeId && (record.toJobTitleId || record.newBaseSalary != null)) {
    throw new RevertError(403, '不可修改自己的薪資、職稱或權限');
  }
  await refuseClosedPayroll(ctx.tx, employee.id, record.effectiveDate.slice(0, 7));
  let restored = false;
  if (record.appliedAt) {
    const [later] = await ctx.tx.execute(sql`select 1 from promotion_records p join promotion_records r on r.id=${recordId}
      where p.employee_id=r.employee_id and p.id<>r.id
        and ((p.effective_date, p.created_at) > (r.effective_date, r.created_at) or p.applied_at > r.applied_at) limit 1`);
    if (later) blocked(`${employee.fullName} 之後又有其他升遷或調薪紀錄，請直接到員工資料更正`);
    const [applied] = await ctx.tx.select({ operationId: auditLogs.operationId }).from(auditLogs)
      .where(and(eq(auditLogs.tenantId, ctx.tenantId), eq(auditLogs.resourceType, 'promotion_records'), eq(auditLogs.resourceId, recordId),
        sql`${auditLogs.newValues}->>'applied_at' is not null`)).limit(1);
    if (!applied?.operationId) blocked('找不到這筆升遷的套用紀錄，請直接到員工資料更正');
    const rows = await ctx.tx.select().from(auditLogs)
      .where(and(eq(auditLogs.tenantId, ctx.tenantId), eq(auditLogs.operationId, applied.operationId)))
      .orderBy(auditLogs.createdAt, sql`ctid`);
    const ids = [...new Set([...operationRecordIds, ...netChanges(rows, 'promotion_records').map(row => row.id)])];
    const sameEmployee = await ctx.tx.select({ id: promotionRecords.id }).from(promotionRecords)
      .where(and(inArray(promotionRecords.id, ids), eq(promotionRecords.employeeId, employee.id)));
    if (sameEmployee.length > 1) blocked(`${employee.fullName} 在同一次套用了多筆升遷紀錄，請直接到員工資料更正`);
    const changed = rows.filter(row => row.resourceType === 'employees' && row.resourceId === employee.id && row.action === 'update');
    if (changed.length) {
      await unchanged(ctx, 'employees', `${employee.fullName} 的職稱、分店或底薪在升遷後又被修改，請直接到員工資料更正`, [], changed);
      await restoreRows(ctx.tx, changed);
      restored = true;
    }
  }
  await ctx.tx.delete(promotionRecords).where(eq(promotionRecords.id, recordId));
  return restored
    ? `${employee.fullName} 的職稱、分店與底薪回到升遷前，並刪除 ${record.effectiveDate} 的升遷紀錄`
    : `刪除 ${employee.fullName} ${record.effectiveDate} 的升遷紀錄，員工資料不變`;
}

export const accountFlows: RevertFlows = {
  'POST /api/users': { async run(ctx) {
    const [{ id }] = netChanges(ctx.changes, 'users');
    const account = await findAccount(ctx, id);
    await unchanged(ctx, 'users', '帳號建立後已被修改，請改用停用', ['token_version']);
    await unchanged(ctx, 'employees', '連結的員工資料已被修改，請改用停用帳號');
    if (account.employeeId) await refuseOutranked(ctx, { employeeId: account.employeeId });
    try {
      const denied = await deleteAccount(ctx.tx, scopeOf(ctx), ctx.user, id);
      if (denied) refuseDenied(denied);
    } catch (error) {
      if (databaseCode(error) === '23503') blocked('此帳號已有薪資核准、通知或檔案等紀錄，無法刪除，請改為停用');
      throw error;
    }
    return { effects: [`刪除帳號 ${account.email}`], after: invalidateAuthChecks };
  } },

  'PATCH /api/users/:id': { async run(ctx) {
    const [id] = ctx.params as [string];
    const account = await findAccount(ctx, id);
    await unchanged(ctx, 'users', '帳號在這次修改後又被變更，請直接編輯帳號');
    await unchanged(ctx, 'employees', '帳號連結的員工在這次修改後又被變更，請直接編輯帳號');
    const [{ before }] = netChanges(ctx.changes, 'users');
    const data: Parameters<typeof updateAccount>[4] = {
      ...('email' in before && { email: before.email as string }),
      ...('role' in before && { role: before.role as NonNullable<Parameters<typeof updateAccount>[4]['role']> }),
      ...('is_active' in before && { isActive: before.is_active as boolean }),
      ...('employee_id' in before && { employeeId: before.employee_id as string | null }),
    };
    // Both the account as it is and as it will be must be within the actor's rank.
    for (const employeeId of new Set([account.employeeId, data.employeeId])) {
      if (employeeId) await refuseOutranked(ctx, { employeeId });
    }
    if (data.email) await refuseTakenEmail(ctx, data.email, id);
    const result = await updateAccount(ctx.tx, scopeOf(ctx), ctx.user, id, data);
    if (result.error !== undefined) refuseDenied(result);
    return {
      effects: [
        `帳號 ${account.email} 回到修改前的設定`,
        ...(data.email ? [`Email 改回 ${data.email}`] : []),
        ...(data.role ? [`角色改回${ROLE_NAMES[data.role] ?? data.role}`] : []),
        ...(data.isActive === false ? ['帳號停用，並登出所有裝置'] : data.isActive ? ['帳號重新啟用'] : []),
      ],
      async after() {
        await invalidateAuthChecks();
        if (data.isActive === false) await invalidateUserSessions(id);
        if (result.previousEmail) {
          void emailService.sendAccountChanged(result.previousEmail, 'email_changed').catch(e => console.error('[users] notify failed', e));
        }
      },
    };
  } },

  'DELETE /api/users/:id': { async run(ctx) {
    const [id] = ctx.params as [string];
    await lockTenantAccounts(ctx.tx, ctx.tenantId);
    const [row] = netChanges(ctx.changes, 'users');
    const old = row!.before as { email: string; role: string; employee_id: string | null; email_verified: boolean; token_version: number; created_at: string };
    await refuseTakenEmail(ctx, old.email, id);
    const denied = await newAccountError(ctx.tx, scopeOf(ctx), ctx.user, { role: old.role, employeeId: old.employee_id });
    if (denied) refuseDenied(denied);
    // The old password is not kept: nobody can sign in until it is reset and the account enabled.
    const passwordHash = await hash(randomBytes(32).toString('base64url'), { memoryCost: 19456, timeCost: 2, outputLen: 32, parallelism: 1 });
    await ctx.tx.insert(users).values({
      id, email: old.email, role: old.role as typeof users.$inferInsert.role, employeeId: old.employee_id, tenantId: ctx.tenantId,
      isActive: false, emailVerified: old.email_verified, passwordHash, tokenVersion: old.token_version + 1,
      createdAt: new Date(old.created_at), updatedAt: new Date(),
    });
    await restoreRows(ctx.tx, ctx.changes.filter(change => change.resourceType !== 'users'));
    return {
      effects: [`重建帳號 ${old.email}（${ROLE_NAMES[old.role] ?? old.role}），狀態為停用`, '舊密碼不會保留，須先重設密碼再啟用帳號'],
      after: invalidateAuthChecks,
    };
  } },

  // Creating is undone by a hard delete, which only admins may do to an employee.
  'POST /api/employees': { adminOnly: true, async run(ctx) {
    const [{ id }] = netChanges(ctx.changes, 'employees');
    const employee = await findEmployee(ctx, id);
    if (id === ctx.user.employeeId) throw new RevertError(403, '不可刪除自己的員工資料');
    const [account] = await ctx.tx.select({ id: users.id }).from(users).where(eq(users.employeeId, id)).limit(1);
    if (employee.userId || account) blocked('此員工已建立登入帳號，請先刪除帳號，或改用封存');
    await unchanged(ctx, 'employees', '員工資料建立後已被修改，請改用封存');
    await restoreRows(ctx.tx, ctx.changes);
    return { effects: [`刪除員工 ${employee.fullName}（${employee.employeeCode}）`], after: invalidateAuthChecks };
  } },

  'PATCH /api/employees/:id': { async run(ctx) {
    const [id] = ctx.params as [string];
    const employee = await findEmployee(ctx, id);
    await unchanged(ctx, 'employees', `${employee.fullName} 的資料在這次修改後又被變更，請直接編輯員工資料`);
    const [{ before, after }] = netChanges(ctx.changes, 'employees');
    const fields = Object.entries(EMPLOYEE_FIELDS).filter(([column]) => column in before);
    const data = Object.fromEntries(fields.map(([column, [key]]) =>
      [key, column === 'basic_salary' && before[column] != null ? Number(before[column]) : before[column]]));
    const checked = await employeeUpdateError(ctx.tx, ctx, id, data);
    if ('invalidBranch' in checked) throw new RevertError(403, '無法存取此分店');
    if (checked.error !== undefined) refuseDenied(checked);
    if (['basic_salary', 'job_title_id', 'status', 'resign_date'].some(column => column in before)) {
      // Decision 95 dates a salary by when it was changed; a resignation by its resign date.
      const months = [monthOf(ctx.changes[0]!.createdAt!),
        ...[before.resign_date, after.resign_date].filter(Boolean).map(date => String(date).slice(0, 7))];
      await refuseClosedPayroll(ctx.tx, id, months.sort()[0]!);
    }
    await restoreRows(ctx.tx, ctx.changes);
    return { effects: [`${employee.fullName} 的${fields.map(([, [, label]]) => label).join('、')}回到修改前的內容`], after: invalidateAuthChecks };
  } },

  'DELETE /api/employees/:id': { adminOnly: true, async run(ctx) {
    const [id] = ctx.params as [string];
    await lockTenantAccounts(ctx.tx, ctx.tenantId);
    const employee = await findEmployee(ctx, id);
    if (id === ctx.user.employeeId) throw new RevertError(403, '不可變更自己的在職狀態');
    await unchanged(ctx, 'employees', `${employee.fullName} 的在職狀態或離職日在封存後又被變更，請直接編輯員工資料`);
    await unchanged(ctx, 'users', '登入帳號在封存後又被變更，請到帳號管理處理');
    const [record] = netChanges(ctx.changes, 'employees');
    if (record && employee.resignDate) await refuseClosedPayroll(ctx.tx, id, employee.resignDate.slice(0, 7));
    const [account] = netChanges(ctx.changes, 'users');
    if (account) {
      const [linked] = await ctx.tx.select({ id: users.id }).from(users)
        .where(and(eq(users.id, account.id), eq(users.employeeId, id), eq(users.tenantId, ctx.tenantId)));
      if (!linked || employee.userId !== account.id) blocked('登入帳號已不屬於這位員工，請到帳號管理處理');
    }
    await restoreRows(ctx.tx, ctx.changes);
    return {
      effects: [
        record ? `${employee.fullName} 的在職狀態與離職日回到封存前` : `${employee.fullName} 的員工資料不變`,
        account ? '重新啟用封存時停用的登入帳號' : '登入帳號維持目前狀態',
      ],
      after: invalidateAuthChecks,
    };
  } },

  'POST /api/job-titles': { async run(ctx) {
    const [{ id }] = netChanges(ctx.changes, 'job_titles');
    const [title] = await ctx.tx.select().from(jobTitles).where(and(eq(jobTitles.id, id), eq(jobTitles.tenantId, ctx.tenantId))).for('update');
    if (!title) blocked('職稱已不存在');
    await refuseOutranked(ctx, { title });
    await unchanged(ctx, 'job_titles', '職稱建立後已被修改，請直接編輯或刪除');
    await restoreRows(ctx.tx, ctx.changes);
    return { effects: [`刪除職稱「${title.name}」`], after: invalidateAuthChecks };
  } },

  'PATCH /api/job-titles/:id': { async run(ctx) {
    const [id] = ctx.params as [string];
    const [title] = await ctx.tx.select().from(jobTitles).where(and(eq(jobTitles.id, id), eq(jobTitles.tenantId, ctx.tenantId))).for('update');
    if (!title) blocked('職稱已不存在');
    await unchanged(ctx, 'job_titles', '職稱在這次修改後又被變更，請直接編輯職稱');
    const [{ before }] = netChanges(ctx.changes, 'job_titles');
    await refuseOutranked(ctx, { title });
    await refuseOutranked(ctx, { title: {
      level: 'level' in before ? before.level as number | null : title.level,
      permissionsConfig: 'permissions_config' in before ? before.permissions_config : title.permissionsConfig,
    } });
    await restoreRows(ctx.tx, ctx.changes);
    return { effects: [`職稱「${title.name}」回到修改前的內容`], after: invalidateAuthChecks };
  } },

  'DELETE /api/job-titles/:id': { async run(ctx) {
    const [{ before }] = netChanges(ctx.changes, 'job_titles');
    await refuseOutranked(ctx, { title: { level: before.level as number | null, permissionsConfig: before.permissions_config } });
    await restoreRows(ctx.tx, ctx.changes);
    return { effects: [`重建職稱「${before.name}」`], after: invalidateAuthChecks };
  } },

  'POST /api/payroll/promotions': { adminOnly: true, async run(ctx) {
    const records = netChanges(ctx.changes, 'promotion_records');
    const created = records.find(record => record.created)!;
    if (records.length > 1) blocked('這次操作同時套用了先前排定的升遷紀錄，請直接到員工資料更正');
    return { effects: [await undoPromotion(ctx, created.id, [created.id])], after: invalidateAuthChecks };
  } },

  'SYSTEM cron:promotions': { adminOnly: true, async run(ctx) {
    const ids = netChanges(ctx.changes, 'promotion_records').map(record => record.id);
    const effects: string[] = [];
    for (const id of ids) effects.push(await undoPromotion(ctx, id, ids));
    return {
      effects: effects.length > 3 ? [...effects.slice(0, 3), `另有 ${effects.length - 3} 筆升遷一併撤回`] : effects,
      after: invalidateAuthChecks,
    };
  } },
};
