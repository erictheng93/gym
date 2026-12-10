import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, tenants, members, employees, branches, contracts, auditLogs } from '../db/index.js';
import { eq, and, count, asc, desc, sql } from 'drizzle-orm';
import { requireAuth, requireRole } from '../middleware/index.js';
import { TENANT_STATUS, TENANT_PLAN, BILLING_CYCLE } from '../db/schema.js';
import { invalidateAuthChecks } from '../services/auth-cache.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

const TENANT_LIST_SELECT = {
  id: tenants.id,
  name: tenants.name,
  slug: tenants.slug,
  email: tenants.email,
  planType: tenants.planType,
  tenantStatus: tenants.tenantStatus,
  maxMembers: tenants.maxMembers,
  maxEmployees: tenants.maxEmployees,
  maxBranches: tenants.maxBranches,
  trialEndsAt: tenants.trialEndsAt,
  createdAt: tenants.createdAt,
};

const TENANT_DETAIL_SELECT = {
  id: tenants.id,
  status: tenants.status,
  createdAt: tenants.createdAt,
  updatedAt: tenants.updatedAt,
  name: tenants.name,
  slug: tenants.slug,
  email: tenants.email,
  phone: tenants.phone,
  planType: tenants.planType,
  maxBranches: tenants.maxBranches,
  maxMembers: tenants.maxMembers,
  maxEmployees: tenants.maxEmployees,
  maxStorageMb: tenants.maxStorageMb,
  tenantStatus: tenants.tenantStatus,
  trialEndsAt: tenants.trialEndsAt,
  billingCycle: tenants.billingCycle,
  nextBillingDate: tenants.nextBillingDate,
  monthlyPrice: tenants.monthlyPrice,
  settings: tenants.settings,
  createdBy: tenants.createdBy,
};

const MEMBER_TENANT_COUNT_SELECT = {
  tenantId: members.tenantId,
  count: count(),
};

const EMPLOYEE_TENANT_COUNT_SELECT = {
  tenantId: employees.tenantId,
  count: count(),
};

const BRANCH_TENANT_COUNT_SELECT = {
  tenantId: branches.tenantId,
  count: count(),
};

const COUNT_SELECT = {
  count: count(),
};

// All routes require authentication (super admin only in production)
app.use('*', requireAuth);
// shortcut: no separate platform-admin concept exists; 'super_admin' role is the platform gate
app.use('*', requireRole('super_admin'));

const createTenantSchema = z.object({
  name: z.string().trim().min(1, '請輸入租戶名稱').max(255),
  slug: z.string().trim().min(2).max(100).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, '網址代稱只能包含小寫英文、數字與連字號'),
  email: z.string().trim().email('電子郵件格式不正確').max(255),
  phone: z.string().trim().max(20).optional().nullable(),
  plan_type: z.enum(TENANT_PLAN).default('starter'),
  billing_cycle: z.enum(BILLING_CYCLE).default('monthly'),
  max_members: z.number().int().min(1),
  max_employees: z.number().int().min(1),
  max_branches: z.number().int().min(1),
  trial_days: z.number().int().min(0).max(365).default(14),
});

const updateTenantSchema = z.object({
  name: z.string().trim().min(1).max(255),
  email: z.string().trim().email('電子郵件格式不正確').max(255),
  phone: z.string().trim().max(20).nullable(),
  billing_cycle: z.enum(BILLING_CYCLE),
  max_members: z.number().int().min(1),
  max_employees: z.number().int().min(1),
  max_branches: z.number().int().min(1),
}).partial();

const statusSchema = z.object({ status: z.enum(TENANT_STATUS) });

const isUniqueViolation = (e: unknown) =>
  (e as { code?: string; cause?: { code?: string } })?.code === '23505' ||
  (e as { cause?: { code?: string } })?.cause?.code === '23505';

const toListShape = (t: typeof tenants.$inferSelect) => ({
  id: t.id,
  name: t.name,
  slug: t.slug,
  email: t.email,
  phone: t.phone,
  plan_type: t.planType,
  billing_cycle: t.billingCycle,
  tenant_status: t.tenantStatus,
  max_members: t.maxMembers,
  max_employees: t.maxEmployees,
  max_branches: t.maxBranches,
  trial_ends_at: t.trialEndsAt?.toISOString() ?? null,
  date_created: t.createdAt?.toISOString() ?? null,
});

/** POST /api/admin/tenants - create tenant + default headquarter branch (no owner user: the form has no password) */
app.post('/', zValidator('json', createTenantSchema), async (c) => {
  const b = c.req.valid('json');
  try {
    const created = await db.transaction(async (tx) => {
      const [dupSlug] = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, b.slug)).limit(1);
      if (dupSlug) return { conflict: '此網址代稱已被使用' } as const;
      const [dupEmail] = await tx.select({ id: tenants.id }).from(tenants)
        .where(sql`lower(${tenants.email}) = ${b.email.toLowerCase()}`).limit(1);
      if (dupEmail) return { conflict: '此電子郵件已被使用' } as const;

      const [tenant] = await tx.insert(tenants).values({
        name: b.name,
        slug: b.slug,
        email: b.email,
        phone: b.phone || null,
        planType: b.plan_type,
        billingCycle: b.billing_cycle,
        maxMembers: b.max_members,
        maxEmployees: b.max_employees,
        maxBranches: b.max_branches,
        tenantStatus: b.trial_days > 0 ? 'trial' : 'active',
        trialEndsAt: b.trial_days > 0 ? new Date(Date.now() + b.trial_days * 86_400_000) : null,
        createdBy: c.get('user')?.id,
        settings: { timezone: 'Asia/Taipei', currency: 'TWD', language: 'zh-TW' },
      }).returning();
      await tx.insert(branches).values({
        name: `${b.name} 總店`,
        code: 'HQ',
        type: 'HEADQUARTER',
        tenantId: tenant!.id,
      });
      return { tenant: tenant! } as const;
    });

    if ('conflict' in created) return c.json({ success: false, error: created.conflict, message: created.conflict }, 409);
    return c.json({ success: true, tenant: toListShape(created.tenant), data: created.tenant }, 201);
  } catch (error) {
    if (isUniqueViolation(error)) {
      return c.json({ success: false, error: '網址代稱或電子郵件已被使用', message: '網址代稱或電子郵件已被使用' }, 409);
    }
    console.error('[Admin Tenants API] Error:', error);
    return c.json({ success: false, error: '建立租戶失敗', message: '建立租戶失敗' }, 500);
  }
});

/** PATCH /api/admin/tenants/:id - partial update of editable fields */
app.patch('/:id', zValidator('json', updateTenantSchema), async (c) => {
  const id = c.req.param('id');
  const b = c.req.valid('json');
  const values = {
    ...(b.name !== undefined && { name: b.name }),
    ...(b.email !== undefined && { email: b.email }),
    ...(b.phone !== undefined && { phone: b.phone || null }),
    ...(b.billing_cycle !== undefined && { billingCycle: b.billing_cycle }),
    ...(b.max_members !== undefined && { maxMembers: b.max_members }),
    ...(b.max_employees !== undefined && { maxEmployees: b.max_employees }),
    ...(b.max_branches !== undefined && { maxBranches: b.max_branches }),
    updatedAt: new Date(),
  };
  try {
    const [row] = await db.transaction(async tx => tx.update(tenants).set(values).where(eq(tenants.id, id)).returning());
    if (!row) return c.json({ success: false, error: '找不到租戶', message: '找不到租戶' }, 404);
    return c.json({ success: true, tenant: toListShape(row), data: row });
  } catch (error) {
    console.error('[Admin Tenants API] Error:', error);
    return c.json({ success: false, error: '更新租戶失敗', message: '更新租戶失敗' }, 500);
  }
});

/** PATCH /api/admin/tenants/:id/status */
app.patch('/:id/status', zValidator('json', statusSchema), async (c) => {
  const id = c.req.param('id');
  const { status } = c.req.valid('json');
  try {
    const result = await db.transaction(async (tx) => {
      const [old] = await tx.select({ s: tenants.tenantStatus }).from(tenants).where(eq(tenants.id, id)).limit(1);
      if (!old) return null;
      const [row] = await tx.update(tenants).set({ tenantStatus: status, updatedAt: new Date() }).where(eq(tenants.id, id)).returning();
      await tx.insert(auditLogs).values({
        tenantId: id,
        userId: c.get('user')?.id,
        action: 'config_change',
        resourceType: 'tenant',
        resourceId: id,
        description: `租戶狀態變更：${old.s} → ${status}`,
        oldValues: { tenantStatus: old.s },
        newValues: { tenantStatus: status },
        category: 'tenant_status',
      });
      return row!;
    });
    if (!result) return c.json({ success: false, error: '找不到租戶', message: '找不到租戶' }, 404);
    await invalidateAuthChecks(); // suspension takes effect now, not after the read cache expires
    return c.json({ success: true, tenant: toListShape(result), data: result });
  } catch (error) {
    console.error('[Admin Tenants API] Error:', error);
    return c.json({ success: false, error: '更新租戶狀態失敗', message: '更新租戶狀態失敗' }, 500);
  }
});

/**
 * GET /api/admin/tenants
 * List all tenants with stats for admin dashboard
 */
app.get('/', async (c) => {
  try {
    // Fetch all tenants and aggregated usage counts in parallel to eliminate N+1 queries
    const [tenantList, memberCounts, employeeCounts, branchCounts] = await Promise.all([
      db
        .select(TENANT_LIST_SELECT)
        .from(tenants)
        .orderBy(asc(tenants.name)),
      db
        .select(MEMBER_TENANT_COUNT_SELECT)
        .from(members)
        .groupBy(members.tenantId),
      db
        .select(EMPLOYEE_TENANT_COUNT_SELECT)
        .from(employees)
        .groupBy(employees.tenantId),
      db
        .select(BRANCH_TENANT_COUNT_SELECT)
        .from(branches)
        .groupBy(branches.tenantId),
    ]);

    const memberMap = new Map<string, number>();
    for (const row of memberCounts) {
      if (row.tenantId) memberMap.set(row.tenantId, Number(row.count || 0));
    }

    const employeeMap = new Map<string, number>();
    for (const row of employeeCounts) {
      if (row.tenantId) employeeMap.set(row.tenantId, Number(row.count || 0));
    }

    const branchMap = new Map<string, number>();
    for (const row of branchCounts) {
      if (row.tenantId) branchMap.set(row.tenantId, Number(row.count || 0));
    }

    // Map stats and compute aggregations in a single pass
    let activeTenants = 0;
    let trialTenants = 0;
    let suspendedTenants = 0;
    let tenantsAtRisk = 0;
    let totalMembers = 0;
    let totalEmployees = 0;
    let totalBranches = 0;

    const tenantsWithStats = new Array(tenantList.length);
    for (let i = 0; i < tenantList.length; i++) {
      const tenant = tenantList[i]!;
      const memberCount = memberMap.get(tenant.id) || 0;
      const employeeCount = employeeMap.get(tenant.id) || 0;
      const branchCount = branchMap.get(tenant.id) || 0;

      const maxMembers = tenant.maxMembers || 100;
      const maxEmployees = tenant.maxEmployees || 10;
      const maxBranches = tenant.maxBranches || 1;

      const membersUsagePercent = Math.round((memberCount / maxMembers) * 100);
      const employeesUsagePercent = Math.round((employeeCount / maxEmployees) * 100);
      const branchesUsagePercent = Math.round((branchCount / maxBranches) * 100);

      const status = tenant.tenantStatus || 'active';
      if (status === 'active') activeTenants++;
      else if (status === 'trial') trialTenants++;
      else if (status === 'suspended') suspendedTenants++;

      if (membersUsagePercent >= 90 || employeesUsagePercent >= 90 || branchesUsagePercent >= 90) {
        tenantsAtRisk++;
      }

      totalMembers += memberCount;
      totalEmployees += employeeCount;
      totalBranches += branchCount;

      tenantsWithStats[i] = {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        email: tenant.email || '',
        plan_type: tenant.planType || 'starter',
        tenant_status: status,
        max_members: maxMembers,
        max_employees: maxEmployees,
        max_branches: maxBranches,
        current_members: memberCount,
        current_employees: employeeCount,
        current_branches: branchCount,
        members_usage_percent: membersUsagePercent,
        employees_usage_percent: employeesUsagePercent,
        branches_usage_percent: branchesUsagePercent,
        active_contracts: 0, // TODO: Calculate active contracts
        trial_ends_at: tenant.trialEndsAt?.toISOString() || null,
        date_created: tenant.createdAt?.toISOString() || new Date().toISOString(),
      };
    }

    const totalTenants = tenantsWithStats.length;

    return c.json({
      success: true,
      stats: {
        totalTenants,
        activeTenants,
        trialTenants,
        suspendedTenants,
        tenantsAtRisk,
        totalMembers,
        totalEmployees,
        totalBranches,
      },
      tenants: tenantsWithStats,
    });
  } catch (error) {
    console.error('[Admin Tenants API] Error:', error);
    return c.json({
      success: false,
      error: '獲取租戶列表失敗',
    }, 500);
  }
});

/**
 * GET /api/admin/tenants/:id
 * Get a specific tenant's details
 */
app.get('/:id', async (c) => {
  const tenantId = c.req.param('id');

  try {
    // Fetch tenant and usage counts in parallel
    const [[tenant], memberRows, employeeRows, branchRows, branchList, contractRows, recentMembers] = await Promise.all([
      db
        .select(TENANT_DETAIL_SELECT)
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1),
      db
        .select(COUNT_SELECT)
        .from(members)
        .where(eq(members.tenantId, tenantId)),
      db
        .select(COUNT_SELECT)
        .from(employees)
        .where(eq(employees.tenantId, tenantId)),
      db
        .select(COUNT_SELECT)
        .from(branches)
        .where(eq(branches.tenantId, tenantId)),
      db
        .select({
          id: branches.id, name: branches.name, type: branches.type, status: branches.status,
          address: branches.address, createdAt: branches.createdAt,
          memberCount: sql<number>`(select count(*)::int from ${members} where ${members.branchId} = ${branches.id})`,
        })
        .from(branches)
        .where(eq(branches.tenantId, tenantId))
        .orderBy(asc(branches.createdAt)),
      db
        .select(COUNT_SELECT)
        .from(contracts)
        .where(and(eq(contracts.tenantId, tenantId), eq(contracts.status, 'ACTIVE'))),
      // audit_logs is never written by app flows except tenant status changes, so the page's
      // "recent activity" table (members) is fed with recently joined members instead
      db
        .select({
          id: members.id, fullName: members.fullName, memberCode: members.memberCode,
          branchName: branches.name, createdAt: members.createdAt,
        })
        .from(members)
        .leftJoin(branches, eq(branches.id, members.branchId))
        .where(eq(members.tenantId, tenantId))
        .orderBy(desc(members.createdAt))
        .limit(10),
    ]);

    if (!tenant) {
      return c.json({
        success: false,
        error: '找不到租戶',
      }, 404);
    }

    const memberCount = Number(memberRows[0]?.count || 0);
    const employeeCount = Number(employeeRows[0]?.count || 0);
    const branchCount = Number(branchRows[0]?.count || 0);

    return c.json({
      success: true,
      data: {
        ...tenant,
        usage: {
          members: memberCount,
          employees: employeeCount,
          branches: branchCount,
        },
        activeContracts: Number(contractRows[0]?.count || 0),
        branches: branchList,
        recentActivity: recentMembers,
      },
    });
  } catch (error) {
    console.error('[Admin Tenants API] Error:', error);
    return c.json({
      success: false,
      error: '獲取租戶詳情失敗',
    }, 500);
  }
});

export default app;
