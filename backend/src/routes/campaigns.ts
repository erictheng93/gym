import { getStaffBranchIds, managerBranchFilter, requireNonCoachStaff } from '../middleware/staff-scope.js';
import { localToday } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, campaigns, branches, employees, CAMPAIGN_TYPE } from '../db/index.js';
import { eq, and, sql, desc, gte, lte } from 'drizzle-orm';
import { requireAuth, requireTenant, requireRole } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';
import { getCampaignRoi, summarize } from '../services/campaign-roi.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

app.use('*', requireAuth);
app.use('*', requireTenant, requireNonCoachStaff);

const campaignFieldsSchema = z.object({
  name: z.string().min(1, '活動名稱必填'),
  description: z.string().optional(),
  campaignType: z.enum(['PROMOTION', 'REFERRAL', 'SEASONAL', 'MEMBERSHIP', 'EVENT', 'OTHER']).optional(),
  startDate: z.string(),
  endDate: z.string(),
  targetAudience: z.string().optional(),
  budget: z.string().or(z.number()).optional(),
  actualCost: z.string().or(z.number()).optional(),
  discountType: z.enum(['PERCENTAGE', 'FIXED', 'FREE_TRIAL', 'GIFT']).optional(),
  discountValue: z.string().or(z.number()).optional(),
  branchId: z.string().uuid().optional(),
  isActive: z.boolean(),
  terms: z.string().optional(),
});

const createCampaignSchema = campaignFieldsSchema.extend({
  isActive: campaignFieldsSchema.shape.isActive.optional().default(true),
});

// Default-free: in zod v4 .partial() still applies .default()s, which would
// reset isActive on every PATCH that does not send it.
const updateCampaignSchema = campaignFieldsSchema.partial();

const COUNT_SELECT = { count: sql<number>`count(*)` };

const CAMPAIGN_SELECT = {
  id: campaigns.id,
  status: campaigns.status,
  createdAt: campaigns.createdAt,
  updatedAt: campaigns.updatedAt,
  tenantId: campaigns.tenantId,
  branchId: campaigns.branchId,
  name: campaigns.name,
  description: campaigns.description,
  campaignType: campaigns.campaignType,
  startDate: campaigns.startDate,
  endDate: campaigns.endDate,
  targetAudience: campaigns.targetAudience,
  budget: campaigns.budget,
  actualCost: campaigns.actualCost,
  discountType: campaigns.discountType,
  discountValue: campaigns.discountValue,
  isActive: campaigns.isActive,
  terms: campaigns.terms,
  createdById: campaigns.createdById,
};

const CAMPAIGN_RETURNING = CAMPAIGN_SELECT;

const CAMPAIGN_JOIN_SELECT = {
  campaign: CAMPAIGN_SELECT,
  branch: {
    id: branches.id,
    name: branches.name,
  },
  createdBy: {
    id: employees.id,
    fullName: employees.fullName,
  },
};

const CAMPAIGN_DELETE_RETURNING = { id: campaigns.id };

// List campaigns
app.get('/', async (c) => {
  const tenantId = c.get('tenantId')!;
  const branchId = c.req.query('branchId');
  const activeOnly = c.req.query('activeOnly') === 'true';
  const campaignType = c.req.query('campaignType');
  const page = Number(c.req.query('page')) || 1;
  const limit = Math.min(Number(c.req.query('limit')) || 20, 100);
  const offset = (page - 1) * limit;

  const conditions = [eq(campaigns.tenantId, tenantId)];
  const scope = await managerBranchFilter(c, campaigns.branchId, true);
  if (scope) conditions.push(scope);

  if (branchId) {
    conditions.push(eq(campaigns.branchId, branchId));
  }

  if (activeOnly) {
    const today = localToday();
    conditions.push(eq(campaigns.isActive, true));
    conditions.push(lte(campaigns.startDate, today));
    conditions.push(gte(campaigns.endDate, today));
  }

  if (campaignType && CAMPAIGN_TYPE.includes(campaignType as typeof CAMPAIGN_TYPE[number])) {
    conditions.push(eq(campaigns.campaignType, campaignType as typeof CAMPAIGN_TYPE[number]));
  }

  const [result, [countResult]] = await Promise.all([
    db
      .select(CAMPAIGN_JOIN_SELECT)
      .from(campaigns)
      .leftJoin(branches, eq(campaigns.branchId, branches.id))
      .leftJoin(employees, eq(campaigns.createdById, employees.id))
      .where(and(...conditions))
      .orderBy(desc(campaigns.startDate))
      .limit(limit)
      .offset(offset),
    db
      .select(COUNT_SELECT)
      .from(campaigns)
      .where(and(...conditions)),
  ]);

  const total = Number(countResult?.count || 0);

  return c.json({
    success: true,
    data: result.map(r => ({
      ...r.campaign,
      branch: r.branch,
      createdBy: r.createdBy,
    })),
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  });
});

const roiQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  branchId: z.string().uuid().optional(),
});

// ROI report (registered before /:id)
app.get('/roi-report', zValidator('query', roiQuerySchema), async (c) => {
  const query = c.req.valid('query');
  const [branchId] = ['manager', 'marketing'].includes(c.get('user')!.role) ? await getStaffBranchIds(c) : [];
  const rows = ['manager', 'marketing'].includes(c.get('user')!.role) && (!branchId || (query.branchId && query.branchId !== branchId))
    ? [] : await getCampaignRoi(c.get('tenantId')!, { ...query, branchId: branchId ?? query.branchId });
  return c.json({ success: true, data: summarize(rows) });
});

// Single campaign results
app.get('/:id/results', async (c) => {
  const id = c.req.param('id');
  if (!z.string().uuid().safeParse(id).success) return c.json({ success: false, error: '活動不存在' }, 404);
  const [branchId] = ['manager', 'marketing'].includes(c.get('user')!.role) ? await getStaffBranchIds(c) : [];
  const [row] = ['manager', 'marketing'].includes(c.get('user')!.role) && !branchId
    ? [] : await getCampaignRoi(c.get('tenantId')!, { campaignId: id, branchId });
  if (!row) return c.json({ success: false, error: '活動不存在' }, 404);
  return c.json({ success: true, data: row });
});

// Get single campaign
app.get('/:id', async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;

  const [result] = await db
    .select(CAMPAIGN_JOIN_SELECT)
    .from(campaigns)
    .leftJoin(branches, eq(campaigns.branchId, branches.id))
    .leftJoin(employees, eq(campaigns.createdById, employees.id))
    .where(and(eq(campaigns.id, id), eq(campaigns.tenantId, tenantId), await managerBranchFilter(c, campaigns.branchId, true)))
    .limit(1);

  if (!result) {
    return c.json({ success: false, error: '活動不存在' }, 404);
  }

  return c.json({
    success: true,
    data: {
      ...result.campaign,
      branch: result.branch,
      createdBy: result.createdBy,
    },
  });
});

// Create campaign
app.post('/', requireRole('admin', 'manager'), zValidator('json', createCampaignSchema), async (c) => {
  const tenantId = c.get('tenantId')!;
  const user = c.get('user')!;
  const data = c.req.valid('json');

  // Validate dates
  if (new Date(data.startDate) > new Date(data.endDate)) {
    return c.json({ success: false, error: '開始日期不能晚於結束日期' }, 400);
  }


  const branchIds = await getStaffBranchIds(c);
  const branchId = data.branchId ?? (c.get('user')?.role === 'manager' ? branchIds[0] : undefined);
  if ((branchId && !branchIds.includes(branchId)) || (c.get('user')?.role === 'manager' && !branchId)) {
    return c.json({ success: false, error: '無效的分店' }, 400);
  }

  const [newCampaign] = await db.transaction(async tx => tx.insert(campaigns).values({
    ...data,
    branchId,
    budget: data.budget != null && data.budget !== '' ? String(data.budget) : null,
    actualCost: data.actualCost != null && data.actualCost !== '' ? String(data.actualCost) : null,
    discountValue: data.discountValue ? String(data.discountValue) : null,
    tenantId,
    createdById: user.employeeId,
  }).returning(CAMPAIGN_RETURNING));

  return c.json({
    success: true,
    data: newCampaign,
  }, 201);
});

// Update campaign
app.patch('/:id', requireRole('admin', 'manager'), zValidator('json', updateCampaignSchema), async (c) => {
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

  const updateData: Record<string, unknown> = {
    ...data,
    updatedAt: new Date(),
  };

  if (data.budget !== undefined) {
    updateData.budget = data.budget !== '' ? String(data.budget) : null;
  }

  if (data.actualCost !== undefined) {
    updateData.actualCost = data.actualCost !== '' ? String(data.actualCost) : null;
  }

  if (data.discountValue !== undefined) {
    updateData.discountValue = data.discountValue ? String(data.discountValue) : null;
  }

  const scope = await managerBranchFilter(c, campaigns.branchId);
  const [updated] = await db.transaction(async tx => tx
    .update(campaigns)
    .set(updateData)
    .where(and(eq(campaigns.id, id), eq(campaigns.tenantId, tenantId), scope))
    .returning(CAMPAIGN_RETURNING));

  if (!updated) {
    return c.json({ success: false, error: '活動不存在' }, 404);
  }

  return c.json({
    success: true,
    data: updated,
  });
});

// Delete campaign
app.delete('/:id', requireRole('admin'), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;

  const [deleted] = await db.transaction(async tx => tx
    .delete(campaigns)
    .where(and(eq(campaigns.id, id), eq(campaigns.tenantId, tenantId)))
    .returning(CAMPAIGN_DELETE_RETURNING));

  if (!deleted) {
    return c.json({ success: false, error: '活動不存在' }, 404);
  }

  return c.json({ success: true, message: '活動已刪除' });
});

// Active campaigns
app.get('/active/list', async (c) => {
  const tenantId = c.get('tenantId')!;
  const branchId = c.req.query('branchId');
  const today = localToday();

  const conditions = [
    eq(campaigns.tenantId, tenantId),
    eq(campaigns.isActive, true),
    lte(campaigns.startDate, today),
    gte(campaigns.endDate, today),
  ];

  if (branchId) {
    conditions.push(eq(campaigns.branchId, branchId));
  }
  const scope = await managerBranchFilter(c, campaigns.branchId, true);
  if (scope) conditions.push(scope);

  const result = await db
    .select(CAMPAIGN_SELECT)
    .from(campaigns)
    .where(and(...conditions))
    .orderBy(campaigns.endDate);

  return c.json({
    success: true,
    data: result,
  });
});

export default app;
