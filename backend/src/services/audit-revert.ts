import { cancelFutureGroupBookings, lockGroupBookingSessions } from './booking.js';
import { lockMemberBookings } from './booking-reservations.js';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { auditLogs, payments, contracts, contractLogs } from '../db/index.js';
import { recalculateContractPayment, type DbTransaction } from './contract-payment.js';
import { resumeContract } from './contract-resume.js';

const GENERIC_REVERT_TABLES = new Set(['members', 'leads', 'lead_activities', 'membership_plans', 'classes', 'class_schedules',
  'coupons', 'campaigns', 'branches', 'shift_schedules', 'employee_shifts', 'revenue_targets', 'kpi_templates', 'branch_notification_config']);
// What a manager may change directly through the routes; a revert of anything else, or of a row shared by all branches, is admin-only.
const MANAGER_REVERT = new Set(['members:update', 'leads:update', 'leads:delete', 'lead_activities:delete', 'membership_plans:update', 'classes:update',
  'coupons:update', 'campaigns:update', 'branches:update', 'shift_schedules:update', 'shift_schedules:delete',
  'employee_shifts:update', 'employee_shifts:delete']);
export const ADMIN_ONLY_REVERT = '此操作需由管理員還原';
type Change = typeof auditLogs.$inferSelect;
export function revertMode(changes: Change[], operation: { legacy: boolean; reverted: boolean; partial: boolean; refunded: boolean; currentPause: boolean; manager: boolean }) {
  const deny = (reason: string) => ({ revertible: false, mode: null, reason });
  const allow = (mode: 'generic' | 'void_payment' | 'resume_contract') => ({ revertible: true, mode, reason: null });
  if (operation.partial) return deny('含有其他分店或受限資料的變更');
  if (changes.some(r => r.resourceType === 'class_sessions')) return deny('課堂請從編輯畫面修改，以便檢查預約與名額');
  if (operation.legacy) return deny('舊格式紀錄無法還原');
  if (operation.reverted) return deny('這次操作已被還原');
  if (changes.some(r => r.revertsOperationId)) return deny('還原操作無法再次還原');
  if (changes.some(r => !r.resourceId || (r.metadata as { redacted?: string[] } | null)?.redacted?.length)) return deny('缺少還原所需的原始值');
  if (changes.some(row => row.resourceType === 'lead_activities' && (row.action !== 'delete' ||
    !changes.some(parent => parent.resourceType === 'leads' && parent.action === 'delete' &&
      parent.resourceId === (row.oldValues as { lead_id?: string })?.lead_id)))) return deny('跟進紀錄須隨名單一併還原');
  if (changes.length && changes.every(r => GENERIC_REVERT_TABLES.has(r.resourceType) && ['update', 'delete'].includes(r.action))) {
    return operation.manager && changes.some(r => !r.branchId || !MANAGER_REVERT.has(r.resourceType + ':' + r.action))
      ? deny(ADMIN_ONLY_REVERT) : allow('generic');
  }
  if (changes.every(r => r.actorType === 'staff' && r.requestMethod === 'POST')) {
    const income = changes.find(r => r.resourceType === 'payments' && r.action === 'create');
    const values = income?.newValues as { type?: string; receipt_no?: string } | null;
    if (changes.every(r => r.requestPath === '/api/payments') && values?.type === 'INCOME' && !values.receipt_no) {
      return operation.refunded ? deny('已有退款紀錄') : allow('void_payment');
    }
    const paused = changes.find(r => r.resourceType === 'contracts' && r.action === 'update' && (r.newValues as { status?: string })?.status === 'PAUSED');
    if (paused && changes.every(r => r.requestPath === '/api/contracts/' + paused.resourceId + '/pause')) return operation.currentPause ? allow('resume_contract') : deny('合約已恢復或已有新的暫停紀錄');
  }
  return deny('此操作無法自動還原');
}

type Conflict = { resourceType: string; resourceId: string | null; fields: string[] };
export class RevertError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409, message: string, readonly conflicts: Conflict[] = []) { super(message); }
}
function conflict(row: Change, fields: string[] = []): never {
  throw new RevertError(409, '資料已變更或違反資料表限制', [{ resourceType: row.resourceType, resourceId: row.resourceId, fields }]);
}

export async function currentRevertState(tx: DbTransaction, changes: Change[], tenant: string, lock: boolean) {
  const income = changes.find(r => r.resourceType === 'payments' && r.action === 'create');
  const paused = changes.find(r => r.resourceType === 'contracts' && r.action === 'update' &&
    (r.newValues as { status?: string } | null)?.status === 'PAUSED');
  const contractId = income ? (income.newValues as { contract_id?: string } | null)?.contract_id : paused?.resourceId;
  if (typeof contractId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(contractId)) return { refunded: false, currentPause: false };
  const query = tx.select({ status: contracts.status }).from(contracts)
    .where(and(eq(contracts.id, contractId), eq(contracts.tenantId, tenant)));
  const [contract] = await (lock ? query.for('update') : query);
  if (paused && contract?.status === 'PAUSED') {
    const [latest] = await tx.select({ id: contractLogs.id }).from(contractLogs)
      .where(and(eq(contractLogs.contractId, contractId), eq(contractLogs.logType, 'PAUSE')))
      .orderBy(desc(contractLogs.dateCreated), desc(contractLogs.id)).limit(1);
    return { currentPause: !!latest && changes.some(r => r.resourceType === 'contract_logs' && r.resourceId === latest.id), refunded: false };
  }
  const refunds = income ? await tx.select({ id: payments.id }).from(payments).where(and(eq(payments.tenantId, tenant),
    eq(payments.contractId, contractId), eq(payments.type, 'REFUND'), eq(payments.status, 'COMPLETED'))).limit(1) : [];
  return { currentPause: false, refunded: refunds.length > 0 };
}

function databaseCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return;
  if ('code' in error && typeof error.code === 'string') return error.code;
  return 'cause' in error ? databaseCode(error.cause) : undefined;
}

async function restoreRow(tx: DbTransaction, change: Change) {
  if (!GENERIC_REVERT_TABLES.has(change.resourceType)) throw new RevertError(400, '不支援此資料表');
  const table = sql.identifier(change.resourceType);
  const [columns] = await tx.execute<{ fields: string[] }>(sql`
    select array(select attname::text from pg_attribute where attrelid=to_regclass(${'public.' + change.resourceType})
      and attnum>0 and not attisdropped and attgenerated='' and a.old_values ? attname::text order by attnum) as fields
    from audit_logs a where id=${change.id}`);
  if (!columns?.fields.length) conflict(change);
  const fields = sql.join(columns.fields.map(k => sql.identifier(k)), sql`, `);
  const prior = sql.join(columns.fields.map(k => sql`p.${sql.identifier(k)}`), sql`, `);
  const source = sql`audit_logs a cross join lateral jsonb_populate_record(null::${table},a.old_values) p`;
  if (change.action === 'delete') {
    const restored = await tx.execute(sql`insert into ${table} (${fields}) select ${prior} from ${source}
      where a.id=${change.id} and p.id=a.resource_id returning id`);
    if (!restored.length) conflict(change);
    return;
  }
  // Lock first, then compare each changed field in PostgreSQL, preserving numeric and timestamp precision.
  const branch = change.resourceType === 'branches' ? sql`t.id` :
    change.resourceType === 'employee_shifts' ? sql`(select branch_id from employees where id=t.employee_id)` :
      sql`(to_jsonb(t)->>'branch_id')::uuid`;
  const [live] = await tx.execute<{ mismatches: string[]; tenant: string | null; branch: string | null }>(sql`
    select array(select key from jsonb_each(a.new_values) where to_jsonb(t)->key is distinct from value order by key) as mismatches,
      coalesce(to_jsonb(t)->>'tenant_id', b.tenant_id::text) as tenant, ${branch} as branch
    from ${table} t join audit_logs a on a.resource_id=t.id left join branches b on b.id=${branch}
    where a.id=${change.id} for update of t`);
  if (!live) conflict(change);
  if (live.tenant !== change.tenantId || live.branch !== change.branchId) conflict(change, ['tenant_id', 'branch_id']);
  if (live.mismatches.length) conflict(change, live.mismatches);
  if (change.resourceType === 'members' && (change.oldValues as { status?: string })?.status === 'ACTIVE') {
    const [active] = await tx.select({ id: contracts.id }).from(contracts)
      .where(and(eq(contracts.memberId, change.resourceId!), eq(contracts.status, 'ACTIVE'))).limit(1);
    if (!active) conflict(change, ['status']);
  }
  await tx.execute(sql`update ${table} t set (${fields})=(select ${prior})
    from ${source} where a.id=${change.id} and t.id=a.resource_id`);
}

async function restoreGeneric(tx: DbTransaction, changes: Change[]) {
  let pending = changes;
  while (pending.length) {
    const deferred: Change[] = [];
    for (const row of pending) {
      try {
        // PostgreSQL can fire a parent's AFTER DELETE before its cascaded children's.
        if (row.action === 'delete') await tx.transaction(inner => restoreRow(inner, row));
        else await restoreRow(tx, row);
      } catch (error) {
        const code = databaseCode(error);
        if (row.action === 'delete' && code === '23503') deferred.push(row);
        else if (code?.startsWith('23') || code === '40P01') conflict(row);
        else throw error;
      }
    }
    if (deferred.length === pending.length) conflict(deferred[0]);
    pending = deferred;
  }
}

export async function applyRevert(tx: DbTransaction, changes: Change[], mode: 'generic' | 'void_payment' | 'resume_contract',
  tenant: string, branchIds: string[], employeeId: string | null) {
  if (mode === 'generic') {
    const expiring = changes.filter(row => row.resourceType === 'members' && (row.oldValues as { status?: string })?.status === 'EXPIRED');
    // Sessions before the member row, as waitlist promotion locks them; the reverse order deadlocks with it.
    for (const row of expiring) {
      await lockMemberBookings(tx, row.resourceId!);
      await lockGroupBookingSessions(tx, { tenantId: tenant, memberId: row.resourceId! });
    }
    await restoreGeneric(tx, changes);
    for (const row of expiring) await cancelFutureGroupBookings(tx, { tenantId: tenant, memberId: row.resourceId! });
    return;
  }
  if (mode === 'resume_contract') {
    const paused = changes.find(r => r.resourceType === 'contracts' && (r.newValues as { status?: string })?.status === 'PAUSED')!;
    const result = await resumeContract(tx, paused.resourceId!, tenant, branchIds, employeeId);
    if (!result.ok) conflict(paused);
    return;
  }
  const income = changes.find(r => r.resourceType === 'payments' && r.action === 'create')!;
  const contractId = (income.newValues as { contract_id: string }).contract_id;
  if (!contractId || !income.resourceId || !income.branchId || !branchIds.includes(income.branchId)) conflict(income);
  const [row] = await tx.update(payments).set({ status: 'VOIDED' }).where(and(eq(payments.id, income.resourceId),
    eq(payments.tenantId, tenant), eq(payments.branchId, income.branchId), eq(payments.contractId, contractId),
    eq(payments.type, 'INCOME'), eq(payments.status, 'COMPLETED'), isNull(payments.receiptNo))).returning({ id: payments.id });
  if (!row) conflict(income);
  if (!await recalculateContractPayment(tx, contractId, tenant)) conflict(income);
}
