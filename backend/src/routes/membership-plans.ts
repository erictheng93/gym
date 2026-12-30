import { getStaffBranchIds, managerBranchFilter } from '../middleware/staff-scope.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, membershipPlans, branches, contracts, DEFAULT_DAYS_PER_COUNT, PLAN_TYPE } from '../db/index.js';
import { eq, and } from 'drizzle-orm';
import { requireAuth, requireTenant, requireRole } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

app.use('*', requireAuth);
app.use('*', requireTenant);

const planFieldsSchema = z.object({
  name: z.string().min(1, '方案名稱必填'),
  code: z.string().min(1, '方案代碼必填').max(20),
  planType: z.enum(['TIME_BASED', 'COUNT_BASED']),
  durationMonths: z.number().int().min(1).optional(),
  classCounts: z.number().int().min(1).optional(),
  daysPerCount: z.number().int().min(1).max(365).optional(),
  groupSize: z.number().int().min(1).max(4).optional(),
  price: z.union([z.string().trim().min(1), z.number()]).transform(Number).pipe(
    z.number().min(0, '價格不可為負數').max(99_999_999.99).multipleOf(0.01),
  ),
  description: z.string().optional(),
  includesGroupClasses: z.boolean(),
  allowTransfer: z.boolean(),
  allowPause: z.boolean(),
  isActive: z.boolean(),
  branchId: z.string().uuid().optional(),
});

const createPlanSchema = planFieldsSchema.extend({
  includesGroupClasses: planFieldsSchema.shape.includesGroupClasses.default(true),
  allowTransfer: planFieldsSchema.shape.allowTransfer.optional().default(false),
  allowPause: planFieldsSchema.shape.allowPause.optional().default(false),
  isActive: planFieldsSchema.shape.isActive.optional().default(true),
});

// Default-free: in zod v4 .partial() still applies .default()s, which would
// reset allowTransfer/allowPause and re-activate retired plans on every PATCH.
const updatePlanSchema = planFieldsSchema.partial();

const MEMBERSHIP_PLAN_SELECT = {
  id: membershipPlans.id,
  name: membershipPlans.name,
  code: membershipPlans.code,
  planType: membershipPlans.planType,
  description: membershipPlans.description,
  durationMonths: membershipPlans.durationMonths,
  classCounts: membershipPlans.classCounts,
  daysPerCount: membershipPlans.daysPerCount,
  groupSize: membershipPlans.groupSize,
  price: membershipPlans.price,
  includesGroupClasses: membershipPlans.includesGroupClasses,
  allowPause: membershipPlans.allowPause,
  maxPauseDays: membershipPlans.maxPauseDays,
  allowTransfer: membershipPlans.allowTransfer,
  isActive: membershipPlans.isActive,
  sort: membershipPlans.sort,
  createdAt: membershipPlans.createdAt,
  updatedAt: membershipPlans.updatedAt,
  tenantId: membershipPlans.tenantId,
  branchId: membershipPlans.branchId,
};

const MEMBERSHIP_PLAN_RETURNING = MEMBERSHIP_PLAN_SELECT;

const MEMBERSHIP_PLAN_JOIN_SELECT = {
  plan: MEMBERSHIP_PLAN_SELECT,
  branch: {
    id: branches.id,
    name: branches.name,
  },
};

const MEMBERSHIP_PLAN_ID_RETURNING = {
  id: membershipPlans.id,
};

// List membership plans
app.get('/', async (c) => {
  const tenantId = c.get('tenantId')!;
  const branchId = c.req.query('branchId');
  const planType = c.req.query('planType');
  const activeOnly = c.req.query('activeOnly') === 'true';

  const conditions = [eq(membershipPlans.tenantId, tenantId)];
  const scope = await managerBranchFilter(c, membershipPlans.branchId, true);
  if (scope) conditions.push(scope);

  if (branchId) {
    conditions.push(eq(membershipPlans.branchId, branchId));
  }

  if (planType && PLAN_TYPE.includes(planType as typeof PLAN_TYPE[number])) {
    conditions.push(eq(membershipPlans.planType, planType as typeof PLAN_TYPE[number]));
  }

  if (activeOnly) {
    conditions.push(eq(membershipPlans.isActive, true));
  }

  const result = await db
    .select(MEMBERSHIP_PLAN_JOIN_SELECT)
    .from(membershipPlans)
    .leftJoin(branches, eq(membershipPlans.branchId, branches.id))
    .where(and(...conditions))
    .orderBy(membershipPlans.name);

  return c.json({
    success: true,
    data: result.map(r => ({
      ...r.plan,
      branch: r.branch,
    })),
  });
});

// Get single plan
app.get('/:id', async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;

  const [result] = await db
    .select(MEMBERSHIP_PLAN_JOIN_SELECT)
    .from(membershipPlans)
    .leftJoin(branches, eq(membershipPlans.branchId, branches.id))
    .where(and(eq(membershipPlans.id, id), eq(membershipPlans.tenantId, tenantId), await managerBranchFilter(c, membershipPlans.branchId, true)))
    .limit(1);

  if (!result) {
    return c.json({ success: false, error: '方案不存在' }, 404);
  }

  return c.json({
    success: true,
    data: {
      ...result.plan,
      branch: result.branch,
    },
  });
});

function planTermError(plan: { planType: string; classCounts?: number | null; daysPerCount?: number; groupSize?: number }) {
  if (plan.planType === 'TIME_BASED') {
    return (plan.groupSize ?? 1) > 1 ? '期間制方案的上課人數只能是 1 人' : undefined;
  }
  if (!plan.classCounts) return '計次制方案需要設定堂數';
  return plan.classCounts * (plan.daysPerCount ?? DEFAULT_DAYS_PER_COUNT) > 3650
    ? '堂數 × 每堂可退費天數不可超過 3,650 天' : undefined;
}

// Create membership plan
app.post('/', requireRole('admin', 'manager'), zValidator('json', createPlanSchema), async (c) => {
  const tenantId = c.get('tenantId')!;
  const data = c.req.valid('json');


  // Validate plan type requirements
  if (data.planType === 'TIME_BASED' && !data.durationMonths) {
    return c.json({ success: false, error: '時間制方案需要設定月數' }, 400);
  }

  const error = planTermError(data);
  if (error) return c.json({ success: false, error }, 400);

  const branchIds = await getStaffBranchIds(c);
  const branchId = data.branchId ?? (c.get('user')?.role === 'manager' ? branchIds[0] : undefined);
  if ((branchId && !branchIds.includes(branchId)) || (c.get('user')?.role === 'manager' && !branchId)) {
    return c.json({ success: false, error: '無效的分店' }, 400);
  }

  const [newPlan] = await db.transaction(async tx => tx.insert(membershipPlans).values({
    ...data,
    branchId,
    price: String(data.price),
    tenantId,
  }).returning(MEMBERSHIP_PLAN_RETURNING));

  return c.json({
    success: true,
    data: newPlan,
  }, 201);
});

// Update membership plan
app.patch('/:id', requireRole('admin', 'manager'), zValidator('json', updatePlanSchema), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  const data = c.req.valid('json');

  // Validate branch if updated
  if (data.branchId) {
    const branchIds = await getStaffBranchIds(c);
    if (!branchIds.includes(data.branchId)) {
      return c.json({ success: false, error: '無效的分店' }, 400);
    }
  }

  const scope = and(eq(membershipPlans.id, id), eq(membershipPlans.tenantId, tenantId), await managerBranchFilter(c, membershipPlans.branchId));
  return db.transaction(async tx => {
    // Serialize partial changes so all plan terms are validated against the same version.
    const [current] = await tx.select({
      planType: membershipPlans.planType,
      classCounts: membershipPlans.classCounts,
      daysPerCount: membershipPlans.daysPerCount,
      groupSize: membershipPlans.groupSize,
    }).from(membershipPlans).where(scope).for('update');
    if (!current) return c.json({ success: false, error: '方案不存在' }, 404);

    // Existing contracts read their plan type and group size from the plan.
    const next = { ...current, ...data };
    if (next.planType !== current.planType || next.groupSize !== current.groupSize) {
      const [used] = await tx.select({ id: contracts.id }).from(contracts).where(eq(contracts.planId, id)).limit(1);
      if (used) {
        const field = next.planType !== current.planType ? '方案類型' : '上課人數';
        return c.json({ success: false, error: `此方案已有合約使用，不可變更${field}；請另建新方案` }, 409);
      }
    }

    const error = planTermError(next);
    if (error) return c.json({ success: false, error }, 400);
    const [updated] = await tx.update(membershipPlans)
      .set({ ...data, price: data.price?.toString(), updatedAt: new Date() })
      .where(scope)
      .returning(MEMBERSHIP_PLAN_RETURNING);
    return c.json({ success: true, data: updated });
  });
});

// Delete membership plan
app.delete('/:id', requireRole('admin', 'manager'), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  const scope = await managerBranchFilter(c, membershipPlans.branchId);

  // Soft delete atomically
  const [deleted] = await db.transaction(async tx => tx
    .update(membershipPlans)
    .set({
      isActive: false,
      updatedAt: new Date(),
    })
    .where(and(eq(membershipPlans.id, id), eq(membershipPlans.tenantId, tenantId), scope))
    .returning(MEMBERSHIP_PLAN_ID_RETURNING));

  if (!deleted) {
    return c.json({ success: false, error: '方案不存在' }, 404);
  }

  return c.json({ success: true, message: '方案已停用' });
});

export default app;
