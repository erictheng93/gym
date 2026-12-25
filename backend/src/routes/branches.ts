import { getStaffBranchIds } from '../middleware/staff-scope.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, branches, employees, members } from '../db/index.js';
import { eq, and, inArray, sql, desc, count } from 'drizzle-orm';
import { requireAuth, requireTenant, requireRole } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';
import { invalidateTenantBranchesCache } from '../utils/tenant-cache.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

app.use('*', requireAuth);
app.use('*', requireTenant);

const openingHours = z.string().regex(/^(公休|([01]\d|2[0-3]):[0-5]\d-(([01]\d|2[0-3]):[0-5]\d|24:00))?$/)
  .refine(value => !value.includes('-') || value.slice(0, 5) < value.slice(6), '打烊時間須晚於開始時間');

const createBranchSchema = z.object({
  name: z.string().min(1, '請輸入分店名稱'),
  type: z.enum(['HEADQUARTER', 'BRANCH']),
  address: z.string().optional().nullable(),
  phone: z.string().optional().nullable(),
  taxId: z.string().optional().nullable(),
  // 'published' is the column default (a live branch); the DELETE route sets 'archived'
  status: z.enum(['published', 'archived']).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
  // Stored in settings.openingHours; an empty value is not shown to members
  openingHours: z.strictObject({ weekday: openingHours, weekend: openingHours, holiday: openingHours }).optional(),
});

const updateBranchSchema = createBranchSchema.partial();

const BRANCH_SELECT = {
  id: branches.id,
  status: branches.status,
  createdAt: branches.createdAt,
  updatedAt: branches.updatedAt,
  name: branches.name,
  code: branches.code,
  type: branches.type,
  address: branches.address,
  phone: branches.phone,
  taxId: branches.taxId,
  settings: branches.settings,
  tenantId: branches.tenantId,
};

const BRANCH_DIRECTORY_SELECT = {
  id: branches.id,
  name: branches.name,
  code: branches.code,
  type: branches.type,
  status: branches.status,
};

const BRANCH_RETURNING = BRANCH_SELECT;

const BRANCH_EMP_AGG_SELECT = {
  branchId: employees.branchId,
  count: count(),
};

const BRANCH_MEM_AGG_SELECT = {
  branchId: members.branchId,
  count: count(),
};

const BRANCH_EMPLOYEE_LIST_SELECT = {
  id: employees.id,
  fullName: employees.fullName,
  phone: employees.phone,
  email: employees.email,
  status: employees.status,
  employmentType: employees.employmentType,
  jobTitleId: employees.jobTitleId,
  branchId: employees.branchId,
  employeeCode: employees.employeeCode,
};

const COUNT_SELECT = {
  count: sql<number>`count(*)`,
};

const BRANCH_DELETE_CHECK_SELECT = {
  id: branches.id,
  tenantId: branches.tenantId,
  type: branches.type,
};

app.get('/', async (c) => {
  const tenantId = c.get('tenantId')!;

  const allowedIds = await getStaffBranchIds(c);
  if (c.get('user')?.role === 'staff') {
    const data = await db.select(BRANCH_DIRECTORY_SELECT).from(branches)
      .where(and(eq(branches.tenantId, tenantId), inArray(branches.id, allowedIds)))
      .orderBy(desc(branches.type), branches.name);
    return c.json({ success: true, data });
  }
  const [tenantBranches, employeeCounts, memberCounts] = await Promise.all([
    db
      .select(BRANCH_SELECT)
      .from(branches)
      .where(and(eq(branches.tenantId, tenantId), inArray(branches.id, allowedIds)))
      .orderBy(desc(branches.type), branches.name),
    db
      .select(BRANCH_EMP_AGG_SELECT)
      .from(employees)
      .innerJoin(branches, eq(employees.branchId, branches.id))
      .where(and(eq(branches.tenantId, tenantId), eq(employees.status, 'ACTIVE')))
      .groupBy(employees.branchId),
    db
      .select(BRANCH_MEM_AGG_SELECT)
      .from(members)
      .innerJoin(branches, eq(members.branchId, branches.id))
      .where(and(eq(branches.tenantId, tenantId), eq(members.status, 'ACTIVE')))
      .groupBy(members.branchId),
  ]);

  const empMap = new Map<string, number>();
  for (const ec of employeeCounts) {
    if (ec.branchId) empMap.set(ec.branchId, Number(ec.count));
  }
  const memMap = new Map<string, number>();
  for (const mc of memberCounts) {
    if (mc.branchId) memMap.set(mc.branchId, Number(mc.count));
  }

  return c.json({
    success: true,
    data: tenantBranches.map(branch => ({
      ...branch,
      stats: {
        employeeCount: empMap.get(branch.id) || 0,
        memberCount: memMap.get(branch.id) || 0,
      },
    })),
  });
});

app.get('/:id', async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;

  const [branch] = await db
    .select(BRANCH_SELECT)
    .from(branches)
    .where(eq(branches.id, id))
    .limit(1);

  if (!branch || branch.tenantId !== tenantId || !(await getStaffBranchIds(c)).includes(id)) {
    return c.json({ success: false, error: '分店不存在' }, 404);
  }

  if (c.get('user')?.role === 'staff') {
    const { id, name, code, type, status } = branch;
    return c.json({ success: true, data: { id, name, code, type, status } });
  }
  const [branchEmployees, [memberCount]] = await Promise.all([
    db
      .select(BRANCH_EMPLOYEE_LIST_SELECT)
      .from(employees)
      .where(eq(employees.branchId, id))
      .orderBy(employees.fullName),
    db
      .select(COUNT_SELECT)
      .from(members)
      .where(eq(members.branchId, id)),
  ]);

  return c.json({
    success: true,
    data: {
      ...branch,
      employees: branchEmployees,
      stats: {
        employeeCount: branchEmployees.length,
        memberCount: Number(memberCount?.count || 0),
      },
    },
  });
});

app.post('/', requireRole('super_admin', 'admin'), zValidator('json', createBranchSchema), async (c) => {
  const tenantId = c.get('tenantId')!;
  const { openingHours, ...data } = c.req.valid('json');

  // Generate branch code from name
  const branchCode = data.name
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 10) + '-' + Date.now().toString(36).slice(-4).toUpperCase();

  const [newBranch] = await db.transaction(async tx => tx.insert(branches).values({
    ...data,
    ...(openingHours && { settings: { ...data.settings, openingHours } }),
    code: branchCode,
    tenantId,
  }).returning(BRANCH_RETURNING));

  invalidateTenantBranchesCache(tenantId);

  return c.json({ success: true, data: newBranch }, 201);
});

app.patch('/:id', requireRole('super_admin', 'admin', 'manager'), zValidator('json', updateBranchSchema), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  const { openingHours, ...data } = c.req.valid('json');

  if (!(await getStaffBranchIds(c)).includes(id)) return c.json({ success: false, error: '分店不存在' }, 404);

  // Archiving and retyping are admin-only, like DELETE; forms may resend the stored values.
  if (!['super_admin', 'admin'].includes(c.get('user')!.role) && (data.status || data.type)) {
    const [current] = await db.select({ status: branches.status, type: branches.type }).from(branches)
      .where(and(eq(branches.id, id), eq(branches.tenantId, tenantId))).limit(1);
    if (current && ((data.status && data.status !== current.status) || (data.type && data.type !== current.type))) {
      return c.json({ success: false, error: '僅管理員可變更分店狀態或類型' }, 403);
    }
  }

  const [updatedBranch] = await db.transaction(async tx => tx
    .update(branches)
    .set({
      ...data,
      ...(openingHours && { settings: data.settings ? { ...data.settings, openingHours }
        : sql`coalesce(${branches.settings}, '{}'::jsonb) || ${JSON.stringify({ openingHours })}::jsonb` }),
      updatedAt: new Date(),
    })
    .where(and(eq(branches.id, id), eq(branches.tenantId, tenantId)))
    .returning(BRANCH_RETURNING));

  if (!updatedBranch) {
    return c.json({ success: false, error: '分店不存在' }, 404);
  }

  invalidateTenantBranchesCache(tenantId);

  return c.json({ success: true, data: updatedBranch });
});

app.delete('/:id', requireRole('super_admin', 'admin'), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;

  const [[branch], [employeeCount]] = await Promise.all([
    db
      .select(BRANCH_DELETE_CHECK_SELECT)
      .from(branches)
      .where(eq(branches.id, id))
      .limit(1),
    db
      .select(COUNT_SELECT)
      .from(employees)
      .where(eq(employees.branchId, id)),
  ]);

  if (!branch || branch.tenantId !== tenantId) {
    return c.json({ success: false, error: '分店不存在' }, 404);
  }

  if (branch.type === 'HEADQUARTER') {
    return c.json({ success: false, error: '無法刪除總店' }, 400);
  }

  if (Number(employeeCount?.count || 0) > 0) {
    return c.json({ success: false, error: '此分店仍有員工，請先轉移員工' }, 400);
  }

  await db.transaction(async tx => tx
    .update(branches)
    .set({ status: 'archived', updatedAt: new Date() })
    .where(eq(branches.id, id)));

  invalidateTenantBranchesCache(tenantId);

  return c.json({ success: true, message: '分店已封存' });
});

export default app;
