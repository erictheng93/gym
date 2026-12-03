import { invalidateAuthChecks } from '../services/auth-cache.js';
import { localToday } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { db, employees, branches, jobTitles, users, attendances } from '../db/index.js';
import { eq, and, or, ilike, sql, desc, inArray, type SQL } from 'drizzle-orm';
import { requireAuth, requireTenant, requireRole } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';
import { getTenantBranchIds } from '../utils/tenant-cache.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

app.use('*', requireAuth);
app.use('*', requireTenant);

const createEmployeeSchema = z.object({
  fullName: z.string().min(2, '姓名至少 2 個字元'),
  phone: z.string().optional().nullable(),
  email: z.string().email().optional().nullable(),
  branchId: z.string().uuid(),
  jobTitleId: z.string().uuid(),
  status: z.enum(['ACTIVE', 'RESIGNED', 'LEAVE']).optional(),
  employmentType: z.enum(['FULL_TIME', 'PART_TIME', 'FREELANCE']),
  hireDate: z.string().optional().nullable(),
  basicSalary: z.coerce.number().optional().nullable(),
});

const PERMISSION_ADMIN_ROLES = ['super_admin', 'admin'];
const SELF_LOCKED_FIELDS = ['customPermissions', 'basicSalary', 'jobTitleId'] as const;
const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const updateEmployeeSchema = z.object({
  fullName: z.string().min(2, '姓名至少 2 個字元').optional(),
  phone: z.string().optional().nullable(),
  email: z.string().email().optional().nullable(),
  branchId: z.string().uuid().optional(),
  jobTitleId: z.string().uuid().optional(),
  status: z.enum(['ACTIVE', 'RESIGNED', 'LEAVE']).optional(),
  employmentType: z.enum(['FULL_TIME', 'PART_TIME', 'FREELANCE']).optional(),
  hireDate: z.string().optional().nullable(),
  basicSalary: z.coerce.number().optional().nullable(),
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
  id: employees.id,
  userId: employees.userId,
};

app.get('/', async (c) => {
  const tenantId = c.get('tenantId')!;
  const branchId = c.req.query('branchId');
  const status = c.req.query('status');
  const jobTitleId = c.req.query('jobTitleId');
  const search = c.req.query('search')?.trim();
  const pageParam = c.req.query('page');

  if (status && !['ACTIVE', 'RESIGNED', 'LEAVE'].includes(status)) {
    return c.json({ success: false, error: '無效的員工狀態' }, 400);
  }

  const branchIds = await getTenantBranchIds(tenantId);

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
      ilike(employees.email, pattern),
      ilike(employees.phone, pattern),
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
  for (let i = 0; i < result.length; i++) {
    const r = result[i];
    data[i] = {
      ...r.employee,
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

app.get('/:id', async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;

  const [[employee], branchIds, recentAttendances] = await Promise.all([
    db
      .select(EMPLOYEE_DETAIL_JOIN_SELECT)
      .from(employees)
      .leftJoin(jobTitles, eq(employees.jobTitleId, jobTitles.id))
      .leftJoin(branches, eq(employees.branchId, branches.id))
      .where(eq(employees.id, id))
      .limit(1),
    getTenantBranchIds(tenantId),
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
      jobTitle: employee.jobTitle,
      branch: employee.branch,
      recentAttendances,
    },
  });
});

app.post('/', requireRole('super_admin', 'admin', 'manager'), zValidator('json', createEmployeeSchema), async (c) => {
  const tenantId = c.get('tenantId')!;
  const data = c.req.valid('json');

  const branchIds = await getTenantBranchIds(tenantId);

  if (!branchIds.includes(data.branchId)) {
    return c.json({ success: false, error: '無效的分店' }, 400);
  }

  const branchFilter =branchIds.length === 1 ? eq(employees.branchId, branchIds[0]) : inArray(employees.branchId, branchIds);
  const [countResult] = await db
    .select(EMPLOYEE_COUNT_SELECT)
    .from(employees)
    .where(branchFilter);

  const employeeCount = Number(countResult?.count || 0);
  const employeeCode = `E${String(employeeCount + 1).padStart(5, '0')}`;

  const [newEmployee] = await db.insert(employees).values({
    ...data,
    employeeCode,
    hireDate: data.hireDate || localToday(),
    basicSalary: data.basicSalary ? String(data.basicSalary) : null,
    tenantId,
  }).returning(EMPLOYEE_RETURNING);

  return c.json({ success: true, data: newEmployee }, 201);
});

app.patch('/:id', requireRole('super_admin', 'admin', 'manager'), zValidator('json', updateEmployeeSchema), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  const data = c.req.valid('json');
  const user = c.get('user')!;
  // Postgres also matches uppercase/braced/unhyphenated uuids; only accept the canonical
  // form so the self-edit check below compares the same identity the UPDATE will hit.
  if (!CANONICAL_UUID.test(id)) {
    return c.json({ success: false, error: '員工不存在' }, 404);
  }

  // Permission overrides grant UI capabilities: admins only.
  if (data.customPermissions !== undefined && !PERMISSION_ADMIN_ROLES.includes(user.role)) {
    return c.json({ success: false, error: '權限不足' }, 403);
  }
  // Nobody raises their own salary, job title or permissions.
  if (id === user.employeeId && SELF_LOCKED_FIELDS.some((f) => data[f] !== undefined)) {
    return c.json({ success: false, error: '不可修改自己的薪資、職稱或權限' }, 403);
  }

  const branchIds = await getTenantBranchIds(tenantId);
  if (branchIds.length === 0) {
    return c.json({ success: false, error: '無權限修改此員工' }, 403);
  }

  if (data.branchId && !branchIds.includes(data.branchId)) {
    return c.json({ success: false, error: '無效的分店' }, 400);
  }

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
  if (data.employmentType !== undefined) updateData.employmentType = data.employmentType;
  if (data.hireDate !== undefined && data.hireDate !== null) updateData.hireDate = data.hireDate;
  if (data.basicSalary !== undefined) updateData.basicSalary = data.basicSalary ? String(data.basicSalary) : null;
  if (data.customPermissions !== undefined) updateData.customPermissions = data.customPermissions;

  const branchCondition = branchIds.length === 1 ? eq(employees.branchId, branchIds[0]) : inArray(employees.branchId, branchIds);
  const [updatedEmployee] = await db
    .update(employees)
    .set(updateData)
    .where(and(eq(employees.id, id), branchCondition))
    .returning(EMPLOYEE_RETURNING);

  if (!updatedEmployee) {
    return c.json({ success: false, error: '員工不存在' }, 404);
  }

  if (data.status !== undefined || data.jobTitleId !== undefined) await invalidateAuthChecks();
  return c.json({ success: true, data: updatedEmployee });
});

app.delete('/:id', requireRole('super_admin', 'admin'), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;

  const branchIds = await getTenantBranchIds(tenantId);
  if (branchIds.length === 0) {
    return c.json({ success: false, error: '無權限刪除此員工' }, 403);
  }

  const branchCondition = branchIds.length === 1 ? eq(employees.branchId, branchIds[0]) : inArray(employees.branchId, branchIds);
  const [resignedEmployee] = await db
    .update(employees)
    .set({
      status: 'RESIGNED',
      updatedAt: new Date(),
    })
    .where(and(eq(employees.id, id), branchCondition))
    .returning(EMPLOYEE_RESIGNED_RETURNING);

  if (!resignedEmployee) {
    return c.json({ success: false, error: '員工不存在' }, 404);
  }

  if (resignedEmployee.userId) {
    await db.update(users).set({
      isActive: false,
      updatedAt: new Date(),
    }).where(eq(users.id, resignedEmployee.userId));
  }

  await invalidateAuthChecks();
  return c.json({ success: true, message: '員工已封存' });
});

export default app;
