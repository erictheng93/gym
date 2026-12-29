import { overpaidSalaries } from '../services/payroll-base.js';
import { otherBranchError } from '../services/branch-memberships.js';
import { lastManagerError, lockTenantAccounts, outranksActor } from '../services/account-protection.js';
import { HR_READ_ROLES, payrollScope, salaryLevelCap } from '../services/salary-visibility.js';
import { invalidStaffBranch, getStaffBranchIds } from '../middleware/staff-scope.js';
import { invalidateAuthChecks } from '../services/auth-cache.js';
import type { DbTransaction } from '../services/contract-payment.js';
import { localToday } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, employees, employeeBranches, branches, jobTitles, users, attendances } from '../db/index.js';
import { eq, ne, and, or, ilike, sql, desc, inArray, isNull, type SQL } from 'drizzle-orm';
import { requireAuth, requireTenant, requireRole } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';

// cap: from salaryLevelCap, a manager's own title level; staff ranked above it keep their pay hidden (decision 67)
function canSeeSalary(user: AuthVariables['user'], employeeId: string, targetLevel?: number | null, cap?: number | null) {
  if (user?.role === 'staff') return false;
  if (user?.employeeId === employeeId) return true;
  if (!['super_admin', 'admin', 'hr', 'manager'].includes(user?.role ?? '')) return false;
  return cap == null || targetLevel == null || targetLevel <= cap;
}

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

app.use('*', requireAuth);
app.use('*', requireTenant);

const createEmployeeSchema = z.object({
  fullName: z.string().trim().min(2, '姓名至少 2 個字元').max(100, '姓名最多 100 個字元'),
  phone: z.string().optional().nullable(),
  email: z.string().email().optional().nullable(),
  branchId: z.string().uuid(),
  jobTitleId: z.string().uuid(),
  status: z.enum(['ACTIVE', 'RESIGNED', 'LEAVE']).optional(),
  employmentType: z.enum(['FULL_TIME', 'PART_TIME', 'FREELANCE']),
  hireDate: z.string().optional().nullable(),
  resignDate: z.string().optional().nullable(),
  basicSalary: z.coerce.number().nonnegative().optional().nullable(),
});

// Decision 89: last day employed; back-dating is fine, at most 31 days ahead (Taipei date), never before hire
function resignDateError(date: string | null | undefined, hireDate: string | null | undefined) {
  if (!date) return '離職時必須填寫離職日';
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null;
  if (!parsed || parsed.toISOString().slice(0, 10) !== date) return '離職日格式不正確（YYYY-MM-DD）';
  const latest = new Date(`${localToday()}T00:00:00Z`);
  latest.setUTCDate(latest.getUTCDate() + 31);
  if (parsed > latest) return '離職日不可晚於今天之後 31 天';
  if (hireDate && date < hireDate) return '離職日不可早於到職日';
  return null;
}

type Executor = typeof db | DbTransaction;

async function getTenantTitle(id: string, tenantId: string, exec: Executor = db) {
  const [title] = await exec.select({ level: jobTitles.level }).from(jobTitles)
    .where(and(eq(jobTitles.id, id), eq(jobTitles.tenantId, tenantId))).limit(1);
  return title;
}

async function getEmployeeLevel(employeeId: string | null, tenantId: string, exec: Executor = db) {
  if (!employeeId) return null;
  const [title] = await exec.select({ level: jobTitles.level }).from(employees)
    .innerJoin(jobTitles, eq(jobTitles.id, employees.jobTitleId))
    .where(and(eq(employees.id, employeeId), eq(jobTitles.tenantId, tenantId)));
  return title?.level;
}

const PERMISSION_ADMIN_ROLES = ['super_admin', 'admin'];
const SELF_LOCKED_FIELDS = ['customPermissions', 'basicSalary', 'jobTitleId'] as const;
const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const updateEmployeeSchema = z.object({
  fullName: z.string().trim().min(2, '姓名至少 2 個字元').max(100, '姓名最多 100 個字元').optional(),
  phone: z.string().optional().nullable(),
  email: z.string().email().optional().nullable(),
  branchId: z.string().uuid().optional(),
  jobTitleId: z.string().uuid().optional(),
  status: z.enum(['ACTIVE', 'RESIGNED', 'LEAVE']).optional(),
  employmentType: z.enum(['FULL_TIME', 'PART_TIME', 'FREELANCE']).optional(),
  hireDate: z.string().optional().nullable(),
  resignDate: z.string().optional().nullable(),
  basicSalary: z.coerce.number().nonnegative().optional().nullable(),
  // module -> action -> allowed; per-employee override of the job title's permissionsConfig
  customPermissions: z.record(z.string(), z.record(z.string(), z.boolean())).optional().nullable(),
});

const EMPLOYEE_SELECT = {
  id: employees.id,
  userId: employees.userId,
  branchId: employees.branchId,
  jobTitleId: employees.jobTitleId,
  employeeCode: employees.employeeCode,
  fullName: employees.fullName,
  phone: employees.phone,
  email: employees.email,
  status: employees.status,
  employmentType: employees.employmentType,
  hireDate: employees.hireDate,
  resignDate: employees.resignDate,
  basicSalary: employees.basicSalary,
  customPermissions: employees.customPermissions,
  createdAt: employees.createdAt,
  updatedAt: employees.updatedAt,
  tenantId: employees.tenantId,
};

const EMPLOYEE_RETURNING = EMPLOYEE_SELECT;

const EMPLOYEE_COUNT_SELECT = {
  count: sql<number>`count(*)`,
};

const EMPLOYEE_LIST_JOIN_SELECT = {
  employee: EMPLOYEE_SELECT,
  jobTitle: {
    id: jobTitles.id,
    name: jobTitles.name,
    code: jobTitles.code,
    level: jobTitles.level,
  },
  branch: {
    id: branches.id,
    name: branches.name,
  },
};

const EMPLOYEE_DETAIL_JOIN_SELECT = {
  employee: EMPLOYEE_SELECT,
  jobTitle: {
    id: jobTitles.id,
    name: jobTitles.name,
    code: jobTitles.code,
    level: jobTitles.level,
    permissionsConfig: jobTitles.permissionsConfig,
  },
  branch: {
    id: branches.id,
    name: branches.name,
  },
};

const EMPLOYEE_ATTENDANCE_SELECT = {
  id: attendances.id,
  createdAt: attendances.createdAt,
  employeeId: attendances.employeeId,
  checkIn: attendances.checkIn,
  checkOut: attendances.checkOut,
  workHours: attendances.workHours,
  branchId: attendances.branchId,
};

const EMPLOYEE_RESIGNED_RETURNING = {
  status: employees.status,
  id: employees.id,
  userId: employees.userId,
  resignDate: employees.resignDate,
};

/** The rules of editing an employee: why `user` may not send `data`, or the row's current employment dates. */
export async function employeeUpdateError(exec: Executor, { user, tenantId, branchIds }:
  { user: NonNullable<AuthVariables['user']>; tenantId: string; branchIds: string[] }, id: string,
  data: z.infer<typeof updateEmployeeSchema>) {
  // Permission overrides grant UI capabilities: admins only. Managers may reassign titles (decision 43).
  if ((data.customPermissions !== undefined && !PERMISSION_ADMIN_ROLES.includes(user.role))
    || (data.jobTitleId !== undefined && ![...PERMISSION_ADMIN_ROLES, 'manager'].includes(user.role))) {
    return { error: '權限不足', status: 403 as const };
  }
  if (data.basicSalary !== undefined && !['super_admin', 'admin', 'hr', 'manager'].includes(user.role)) return { error: '權限不足', status: 403 as const };
  // Nobody raises their own salary, job title or permissions.
  if (id === user.employeeId && data.status !== undefined && data.status !== 'ACTIVE') {
    return { error: '不可變更自己的在職狀態', status: 403 as const };
  }
  if (id === user.employeeId && SELF_LOCKED_FIELDS.some((f) => data[f] !== undefined)) {
    return { error: '不可修改自己的薪資、職稱或權限', status: 403 as const };
  }

  if (branchIds.length === 0) {
    return { error: '無權限修改此員工', status: 403 as const };
  }

  if (data.branchId && !branchIds.includes(data.branchId)) {
    return { invalidBranch: true as const };
  }

  if (data.jobTitleId) {
    const title = await getTenantTitle(data.jobTitleId, tenantId, exec);
    if (!title) return { error: '無效的職稱', status: 400 as const };
    // Same rule as creating an employee: only a lower title that grants nothing the actor lacks.
    if (!PERMISSION_ADMIN_ROLES.includes(user.role)) {
      const actorLevel = await getEmployeeLevel(user.employeeId, tenantId, exec);
      if (title.level == null || actorLevel == null || actorLevel <= title.level) {
        return { error: '只能建立較低職級的員工', status: 403 as const };
      }
      if (await outranksActor(exec, user, tenantId, { jobTitleId: data.jobTitleId })) {
        return { error: '不可指派權限高於自己的職稱', status: 403 as const };
      }
    }
  }

  if (!PERMISSION_ADMIN_ROLES.includes(user.role) && id !== user.employeeId) {
    const protectedRoles: (typeof users.$inferSelect.role)[] = ['super_admin', 'admin', 'manager', 'hr'];
    if (user.role !== 'manager') protectedRoles.push('vice_manager');
    const [target] = await exec.select({ level: jobTitles.level, protectedUser: users.id }).from(employees)
      .innerJoin(jobTitles, eq(jobTitles.id, employees.jobTitleId))
      .leftJoin(users, and(or(eq(users.id, employees.userId), eq(users.employeeId, employees.id)), inArray(users.role, protectedRoles)))
      .where(and(eq(employees.id, id), inArray(employees.branchId, branchIds))).limit(1);
    if (!target) return { error: '員工不存在', status: 404 as const };
    const actorLevel = await getEmployeeLevel(user.employeeId, tenantId, exec);
    if (actorLevel == null || target.level == null || target.level >= actorLevel || target.protectedUser) {
      return { error: '只能修改較低職級的員工', status: 403 as const };
    }
  }

  const [current] = await exec.select({ status: employees.status, hireDate: employees.hireDate, resignDate: employees.resignDate })
    .from(employees).where(and(eq(employees.id, id), inArray(employees.branchId, branchIds))).limit(1);
  if (!current) return { error: '員工不存在', status: 404 as const };
  const status = data.status ?? current.status;
  if (status === 'RESIGNED') {
    // Resigning needs a date; an already-resigned employee keeps theirs unless corrected
    const resignDate = data.resignDate ?? (current.status === 'RESIGNED' ? current.resignDate : null);
    if (data.status !== undefined || data.resignDate !== undefined || data.hireDate) {
      const error = resignDateError(resignDate, data.hireDate || current.hireDate);
      if (error) return { error, status: 400 as const };
    }
  } else if (data.resignDate) {
    return { error: '只有離職員工可填寫離職日', status: 400 as const };
  }
  return { current, employeeStatus: status };
}

app.get('/', async (c) => {
  const branchId = c.req.query('branchId');
  const status = c.req.query('status');
  const jobTitleId = c.req.query('jobTitleId');
  const search = c.req.query('search')?.trim();
  const directoryOnly = c.get('user')?.role === 'staff';
  const pageParam = c.req.query('page');

  if (status && !['ACTIVE', 'RESIGNED', 'LEAVE'].includes(status)) {
    return c.json({ success: false, error: '無效的員工狀態' }, 400);
  }

  const branchIds = await getStaffBranchIds(c);

  if (branchIds.length === 0) {
    return c.json({ success: true, data: [] });
  }

  if (branchId && !branchIds.includes(branchId)) {
    return c.json({ success: true, data: [] });
  }

  const conditions: SQL[] = [
    branchId
      ? eq(employees.branchId, branchId)
      : (branchIds.length === 1 ? eq(employees.branchId, branchIds[0]) : inArray(employees.branchId, branchIds)),
  ];
  if (status) conditions.push(eq(employees.status, status as 'ACTIVE' | 'RESIGNED' | 'LEAVE'));
  if (jobTitleId) conditions.push(eq(employees.jobTitleId, jobTitleId));
  if (search) {
    const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
    conditions.push(or(
      ilike(employees.fullName, pattern),
      ilike(employees.employeeCode, pattern),
      ...(directoryOnly ? [] : [ilike(employees.email, pattern), ilike(employees.phone, pattern)]),
    )!);
  }
  const condition = and(...conditions)!;

  // Pagination is opt-in (?page=): other callers rely on getting the full list.
  const paginated = pageParam !== undefined;
  const page = Math.max(1, Number.parseInt(pageParam ?? '1', 10) || 1);
  const limit = Math.min(1000, Math.max(1, Number.parseInt(c.req.query('limit') ?? '20', 10) || 20));

  const listQuery = db
    .select(EMPLOYEE_LIST_JOIN_SELECT)
    .from(employees)
    .leftJoin(jobTitles, eq(employees.jobTitleId, jobTitles.id))
    .leftJoin(branches, eq(employees.branchId, branches.id))
    .where(condition)
    .orderBy(employees.fullName);

  let total = 0;
  const [result, totalRows] = await Promise.all([
    paginated ? listQuery.limit(limit).offset((page - 1) * limit) : listQuery,
    paginated
      ? db.select(EMPLOYEE_COUNT_SELECT).from(employees).where(condition)
      : Promise.resolve([] as { count: number }[]),
  ]);
  if (paginated) total = Number(totalRows[0]?.count || 0);

  const data = new Array(result.length);
  const salaryCap = await salaryLevelCap(c.get('user')!);
  for (let i = 0; i < result.length; i++) {
    const r = result[i];
    if (directoryOnly) {
      const { id, fullName, branchId, employeeCode, jobTitleId, status } = r.employee;
      data[i] = { id, fullName, branchId, employeeCode, jobTitleId, status, jobTitle: r.jobTitle, branch: r.branch };
      continue;
    }
    data[i] = {
      ...r.employee,
      basicSalary: canSeeSalary(c.get('user'), r.employee.id, r.jobTitle?.level, salaryCap) ? r.employee.basicSalary : null,
      jobTitle: r.jobTitle,
      branch: r.branch,
    };
  }

  return c.json({
    success: true,
    data,
    ...(paginated ? { meta: { total, page, limit, totalPages: Math.ceil(total / limit) }, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } } : {}),
  });
});

const employeeBranchParams = z.object({ id: z.uuid().toLowerCase() });
const employeeBranchInput = z.object({
  branches: z.array(z.object({ branchId: z.uuid().toLowerCase(), canTeach: z.boolean() })).max(100),
});

function employeeMainBranch(exec: Executor, tenantId: string, id: string, scope?: string[]) {
  return exec.select({ id: branches.id, name: branches.name }).from(employees)
    .innerJoin(branches, eq(branches.id, employees.branchId))
    .where(and(eq(employees.id, id), eq(branches.tenantId, tenantId),
      or(eq(employees.tenantId, tenantId), isNull(employees.tenantId)),
      scope && inArray(employees.branchId, scope)));
}

function otherEmployeeBranches(exec: Executor, tenantId: string, employeeId: string, mainBranchId: string) {
  return exec.select({ branchId: branches.id, name: branches.name, canTeach: employeeBranches.canTeach })
    .from(employeeBranches).innerJoin(branches, eq(branches.id, employeeBranches.otherBranchId))
    .where(and(eq(employeeBranches.employeeId, employeeId), eq(employeeBranches.tenantId, tenantId),
      eq(branches.tenantId, tenantId), ne(branches.id, mainBranchId)))
    .orderBy(branches.name, branches.id);
}

app.get('/:id/branches', requireRole('admin', 'manager'), zValidator('param', employeeBranchParams), async (c) => {
  const tenantId = c.get('tenantId')!;
  const { id } = c.req.valid('param');
  const [mainBranch] = await employeeMainBranch(db, tenantId, id, await getStaffBranchIds(c));
  if (!mainBranch) return c.json({ success: false, error: '員工不存在' }, 404);
  const others = await otherEmployeeBranches(db, tenantId, id, mainBranch.id);
  return c.json({ success: true, data: { mainBranch, branches: others } });
});

app.put('/:id/branches', requireRole('admin'), zValidator('param', employeeBranchParams),
  zValidator('json', employeeBranchInput), async (c) => {
    const tenantId = c.get('tenantId')!;
    const { id } = c.req.valid('param');
    const wanted = c.req.valid('json').branches;
    return db.transaction(async tx => {
      // A concurrent transfer can change the join key while we wait. Read the branch after locking.
      const [locked] = await tx.select({ id: employees.id }).from(employees)
        .where(and(eq(employees.id, id), or(eq(employees.tenantId, tenantId), isNull(employees.tenantId))))
        .for('update');
      if (!locked) return c.json({ success: false, error: '員工不存在' }, 404);
      const [mainBranch] = await employeeMainBranch(tx, tenantId, id);
      if (!mainBranch) return c.json({ success: false, error: '員工不存在' }, 404);

      // Keep a hidden membership intact if a transfer made it the current main branch.
      const current = await otherEmployeeBranches(tx, tenantId, id, mainBranch.id);
      const existing = new Map(current.map(b => [b.branchId, b.canTeach]));
      const branchIds = wanted.map(b => b.branchId);
      const error = await otherBranchError(tx, {
        tenantId, mainBranchId: mainBranch.id, wanted: branchIds, existing: [...existing.keys()],
      });
      if (error) return c.json({ success: false, error }, 400);

      const owner = and(eq(employeeBranches.tenantId, tenantId), eq(employeeBranches.employeeId, id));
      const removed = current.filter(b => !branchIds.includes(b.branchId)).map(b => b.branchId);
      if (removed.length) {
        await tx.delete(employeeBranches).where(and(owner, inArray(employeeBranches.otherBranchId, removed)));
      }
      const added = wanted.filter(b => !existing.has(b.branchId));
      if (added.length) {
        await tx.insert(employeeBranches).values(added.map(({ branchId, canTeach }) =>
          ({ tenantId, employeeId: id, otherBranchId: branchId, canTeach })));
      }
      for (const canTeach of [true, false]) {
        const changed = wanted.filter(b => b.canTeach === canTeach && existing.get(b.branchId) === !canTeach);
        if (changed.length) {
          await tx.update(employeeBranches).set({ canTeach })
            .where(and(owner, inArray(employeeBranches.otherBranchId, changed.map(b => b.branchId))));
        }
      }
      const others = await otherEmployeeBranches(tx, tenantId, id, mainBranch.id);
      return c.json({ success: true, data: { mainBranch, branches: others } });
    });
  });

app.get('/:id', async (c) => {
  const id = c.req.param('id');

  const viewer = c.get('user');
  if (viewer?.role === 'staff' && viewer.employeeId !== id) return c.json({ success: false, error: '權限不足' }, 403);

  const [[employee], branchIds, recentAttendances] = await Promise.all([
    db
      .select(EMPLOYEE_DETAIL_JOIN_SELECT)
      .from(employees)
      .leftJoin(jobTitles, eq(employees.jobTitleId, jobTitles.id))
      .leftJoin(branches, eq(employees.branchId, branches.id))
      .where(eq(employees.id, id))
      .limit(1),
    getStaffBranchIds(c),
    db
      .select(EMPLOYEE_ATTENDANCE_SELECT)
      .from(attendances)
      .where(eq(attendances.employeeId, id))
      .orderBy(desc(attendances.createdAt))
      .limit(30)
      .catch(() => []),
  ]);

  if (!employee || !employee.employee.branchId || !branchIds.includes(employee.employee.branchId)) {
    return c.json({ success: false, error: '員工不存在' }, 404);
  }

  return c.json({
    success: true,
    data: {
      ...employee.employee,
      basicSalary: canSeeSalary(c.get('user'), employee.employee.id, employee.jobTitle?.level, await salaryLevelCap(c.get('user')!)) ? employee.employee.basicSalary : null,
      jobTitle: employee.jobTitle,
      branch: employee.branch,
      recentAttendances,
    },
  });
});

app.post('/', requireRole('super_admin', 'admin', 'hr', 'manager', 'vice_manager'), zValidator('json', createEmployeeSchema), async (c) => {
  const tenantId = c.get('tenantId')!;
  const data = c.req.valid('json');

  const branchIds = await getStaffBranchIds(c);

  if (data.basicSalary != null && !['super_admin', 'admin', 'hr', 'manager'].includes(c.get('user')!.role)) return c.json({ success: false, error: '權限不足' }, 403);
  if (!branchIds.includes(data.branchId)) {
    return invalidStaffBranch(c);
  }

  const title = await getTenantTitle(data.jobTitleId, tenantId);
  if (!title) return c.json({ success: false, error: '無效的職稱' }, 400);
  const actor = c.get('user')!;
  if (!PERMISSION_ADMIN_ROLES.includes(actor.role)) {
    const actorLevel = await getEmployeeLevel(actor.employeeId, tenantId);
    if (title.level == null || actorLevel == null || actorLevel <= title.level) {
      return c.json({ success: false, error: '只能建立較低職級的員工' }, 403);
    }
    if (await outranksActor(db, actor, tenantId, { jobTitleId: data.jobTitleId })) {
      return c.json({ success: false, error: '不可指派權限高於自己的職稱' }, 403);
    }
  }

  const resignError = data.status === 'RESIGNED' ? resignDateError(data.resignDate, data.hireDate || localToday())
    : data.resignDate ? '只有離職員工可填寫離職日' : null;
  if (resignError) return c.json({ success: false, error: resignError }, 400);

  const [newEmployee] = await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('employee-code'), hashtext(${tenantId}))`);
    const [row] = await tx.select({
      next: sql<string>`coalesce(max(substring(${employees.employeeCode} from '^E([0-9]+)$')::numeric), 0) + 1`,
    }).from(employees).where(eq(employees.tenantId, tenantId));
    return tx.insert(employees).values({
      ...data,
      employeeCode: `E${String(row.next).padStart(5, '0')}`,
      hireDate: data.hireDate || localToday(),
      basicSalary: data.basicSalary == null ? null : String(data.basicSalary),
      tenantId,
    }).returning(EMPLOYEE_RETURNING);
  });

  return c.json({ success: true, data: { ...newEmployee, basicSalary: canSeeSalary(c.get('user'), newEmployee!.id) ? newEmployee!.basicSalary : null } }, 201);
});

app.patch('/:id', requireRole('super_admin', 'admin', 'hr', 'manager', 'vice_manager'), zValidator('json', updateEmployeeSchema), async (c) => {
  const id = c.req.param('id');
  const data = c.req.valid('json');
  const user = c.get('user')!;
  // Postgres also matches uppercase/braced/unhyphenated uuids; only accept the canonical
  // form so the self-edit check below compares the same identity the UPDATE will hit.
  if (!CANONICAL_UUID.test(id)) {
    return c.json({ success: false, error: '員工不存在' }, 404);
  }

  const branchIds = await getStaffBranchIds(c);
  const checked = await employeeUpdateError(db, { user, tenantId: c.get('tenantId')!, branchIds }, id, data);
  if ('invalidBranch' in checked) return invalidStaffBranch(c);
  if (checked.error !== undefined) return c.json({ success: false, error: checked.error }, checked.status);
  const { current, employeeStatus: status } = checked;

  // Build update data, excluding null values for non-nullable fields
  const updateData: Record<string, unknown> = {
    updatedAt: new Date(),
  };
  if (data.fullName !== undefined) updateData.fullName = data.fullName;
  if (data.phone !== undefined) updateData.phone = data.phone;
  if (data.email !== undefined) updateData.email = data.email;
  if (data.branchId !== undefined) updateData.branchId = data.branchId;
  if (data.jobTitleId !== undefined) updateData.jobTitleId = data.jobTitleId;
  if (data.status !== undefined) updateData.status = data.status;
  if (status !== 'RESIGNED') updateData.resignDate = null;
  else if (data.resignDate) updateData.resignDate = data.resignDate;
  if (data.employmentType !== undefined) updateData.employmentType = data.employmentType;
  if (data.hireDate !== undefined && data.hireDate !== null) updateData.hireDate = data.hireDate;
  if (data.basicSalary !== undefined) updateData.basicSalary = data.basicSalary ? String(data.basicSalary) : null;
  if (data.customPermissions !== undefined) updateData.customPermissions = data.customPermissions;

  const branchCondition = branchIds.length === 1 ? eq(employees.branchId, branchIds[0]) : inArray(employees.branchId, branchIds);
  const [updatedEmployee] = await db.transaction(async tx => tx
    .update(employees)
    .set(updateData)
    .where(and(eq(employees.id, id), branchCondition))
    .returning(EMPLOYEE_RETURNING));

  if (!updatedEmployee) {
    return c.json({ success: false, error: '員工不存在' }, 404);
  }

  if (data.status !== undefined || data.jobTitleId !== undefined) await invalidateAuthChecks();
  const visible = canSeeSalary(user, id);
  const slips = HR_READ_ROLES.includes(user.role) && updatedEmployee.status === 'RESIGNED'
    && (current.status !== updatedEmployee.status || current.resignDate !== updatedEmployee.resignDate)
    ? await overpaidSalaries(db, id, c.get('tenantId')!, await payrollScope(user, branchIds)) : [];
  return c.json({ success: true, data: {
    ...updatedEmployee, basicSalary: visible ? updatedEmployee.basicSalary : null,
    overpaidSalaries: slips,
  } });
});

app.delete('/:id', requireRole('super_admin', 'admin'), async (c) => {
  const id = c.req.param('id');

  const branchIds = await getStaffBranchIds(c);
  if (branchIds.length === 0) {
    return c.json({ success: false, error: '無權限刪除此員工' }, 403);
  }

  const branchCondition = branchIds.length === 1 ? eq(employees.branchId, branchIds[0]) : inArray(employees.branchId, branchIds);
  const tenantId = c.get('tenantId')!;
  const result = await db.transaction(async tx => {
    await lockTenantAccounts(tx, tenantId);
    const target = and(eq(employees.id, id), branchCondition);
    const [employee] = await tx.select(EMPLOYEE_RESIGNED_RETURNING).from(employees).where(target).for('update');
    if (!employee) return c.json({ success: false, error: '員工不存在' }, 404);

    const [account] = employee.userId ? await tx.select({ id: users.id, role: users.role, isActive: users.isActive })
      .from(users).where(and(eq(users.id, employee.userId), eq(users.tenantId, tenantId))).for('update') : [];
    if (account && account.role !== 'super_admin') {
      const error = await lastManagerError(tx, tenantId, account, { isActive: false });
      if (error) return c.json({ success: false, error }, 400);
    }
    const actor = c.get('user')!;
    if (employee.id === actor.employeeId || account?.id === actor.id) {
      return c.json({ success: false, error: '不可變更自己的在職狀態' }, 403);
    }
    if (account && account.role !== 'super_admin') {
      await tx.update(users).set({ isActive: false, updatedAt: new Date() }).where(eq(users.id, account.id));
    }

    await tx.update(employees).set({ status: 'RESIGNED', resignDate: employee.resignDate ?? localToday(), updatedAt: new Date() }).where(target);
    const slips = employee.status !== 'RESIGNED' && HR_READ_ROLES.includes(actor.role)
      ? await overpaidSalaries(tx, id, tenantId, await payrollScope(actor, branchIds)) : [];
    return c.json({ success: true, message: '員工已封存', overpaidSalaries: slips });
  });
  if (result.status === 200) await invalidateAuthChecks();
  return result;
});

export default app;
