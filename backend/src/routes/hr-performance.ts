import { getStaffBranchIds } from '../middleware/staff-scope.js';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { eq, ne, and, or, sql, desc, inArray, isNull } from 'drizzle-orm';
import { db } from '../db/index.js';
import { REVIEW_TYPE, performanceReviews, kpiTemplates, employees, jobTitles, branches } from '../db/schema.js';
import { authMiddleware, requireAuth, requireTenant, requireRole } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';
import { outranksActor } from '../services/account-protection.js';

// =============================================================================
// HR PERFORMANCE ROUTES
// =============================================================================
// Endpoints for managing performance reviews and KPI templates.
// Reviews are scoped to the caller's tenant through the reviewed employee's
// branch; KPI templates through their tenantId (NULL = shared system template,
// readable by every tenant but never writable).

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

// Apply auth middleware
// Performance reviews are managed by managers; a manager may also approve/reject
// reviews in their own branch (reviewScope). Deleting a KPI template needs an admin.
const HR_READ_ROLES = ['super_admin', 'admin', 'hr', 'manager', 'vice_manager'];
const HR_ADMIN_ROLES = ['super_admin', 'admin', 'hr'];
const REVIEW_DECIDE_ROLES = [...HR_ADMIN_ROLES, 'manager'];
const OUTRANKED_REVIEW = '不可核准或退回職級高於自己的員工考核';
// Four-eyes: both the original creator and the current reviewer cannot also decide it, admins included
const OWN_WRITTEN_REVIEW = '不可核准或退回自己撰寫的考核，請由其他主管處理';

// A manager decides only for staff who do not outrank them (e.g. never the GM's review)
async function managerOutranked(c: Context<{ Variables: AuthVariables & TenantVariables }>, employeeId: string) {
  const user = c.get('user')!;
  return user.role === 'manager' && outranksActor(db, user, c.get('tenantId')!, { employeeId });
}

app.use('*', authMiddleware, requireAuth, requireTenant, requireRole(...HR_READ_ROLES));

// Overall scores are on a 0-100 scale (the dashboard buckets at 90 / 70).
const scoreSchema = z.number().min(0, '分數需介於 0 到 100').max(100, '分數需介於 0 到 100');

const TENANT_EMPLOYEE_ID_SELECT = { id: employees.id };

function tenantEmployeeIds(branchIds: string[]) {
  return db.select(TENANT_EMPLOYEE_ID_SELECT).from(employees).where(inArray(employees.branchId, branchIds));
}

async function reviewScope(c: Context<{ Variables: AuthVariables & TenantVariables }>) {
  const branchIds = await getStaffBranchIds(c);
  return inArray(performanceReviews.employeeId, tenantEmployeeIds(branchIds));
}

async function editScope(c: Context<{ Variables: AuthVariables & TenantVariables }>) {
  const scope = await reviewScope(c);
  const user = c.get('user')!;
  const otherEmployee = user.employeeId ? ne(performanceReviews.employeeId, user.employeeId) : undefined;
  if (!['manager', 'vice_manager'].includes(user.role)) return and(scope, otherEmployee);
  return and(scope, otherEmployee, user.employeeId ? eq(performanceReviews.reviewerId, user.employeeId) : sql`false`);
}

async function isTenantEmployee(employeeId: string, c: Context<{ Variables: AuthVariables & TenantVariables }>): Promise<boolean> {
  const branchIds = await getStaffBranchIds(c);
  const [row] = await db.select(TENANT_EMPLOYEE_ID_SELECT)
    .from(employees)
    .where(and(eq(employees.id, employeeId), inArray(employees.branchId, branchIds)))
    .limit(1);
  return Boolean(row);
}

function visibleTemplates(tenantId: string) {
  return or(eq(kpiTemplates.tenantId, tenantId), isNull(kpiTemplates.tenantId));
}

const REVIEW_RETURNING = {
  id: performanceReviews.id,
  employeeId: performanceReviews.employeeId,
  reviewerId: performanceReviews.reviewerId,
  reviewPeriod: performanceReviews.reviewPeriod,
  reviewType: performanceReviews.reviewType,
  status: performanceReviews.status,
  overallScore: performanceReviews.overallScore,
  reviewerComments: performanceReviews.reviewerComments,
  improvementPlan: performanceReviews.improvementPlan,
  approvedBy: performanceReviews.approvedBy,
  approvedAt: performanceReviews.approvedAt,
  submittedAt: performanceReviews.submittedAt,
  reviewedAt: performanceReviews.reviewedAt,
  kpiData: performanceReviews.kpiData,
  createdAt: performanceReviews.createdAt,
  updatedAt: performanceReviews.updatedAt,
};

const KPI_TEMPLATE_RETURNING = {
  id: kpiTemplates.id,
  name: kpiTemplates.name,
  description: kpiTemplates.description,
  jobTitleId: kpiTemplates.jobTitleId,
  reviewType: kpiTemplates.reviewType,
  kpis: kpiTemplates.kpis,
  isDefault: kpiTemplates.isDefault,
  isActive: kpiTemplates.isActive,
  createdBy: kpiTemplates.createdBy,
  createdAt: kpiTemplates.createdAt,
  updatedAt: kpiTemplates.updatedAt,
};

const KPI_TEMPLATE_ID_RETURNING = {
  id: kpiTemplates.id,
};

const PERFORMANCE_REVIEW_SELECT = {
  id: performanceReviews.id,
  employee_id: performanceReviews.employeeId,
  reviewer_id: performanceReviews.reviewerId,
  review_period: performanceReviews.reviewPeriod,
  review_type: performanceReviews.reviewType,
  kpi_data: performanceReviews.kpiData,
  score: performanceReviews.overallScore,
  comments: performanceReviews.reviewerComments,
  improvement_plan: performanceReviews.improvementPlan,
  status: performanceReviews.status,
  reviewed_at: performanceReviews.reviewedAt,
  date_created: performanceReviews.createdAt,
};

const REVIEW_EMPLOYEE_SELECT = {
  id: employees.id,
  full_name: employees.fullName,
  employee_code: employees.employeeCode,
  job_title_id: employees.jobTitleId,
  branch_id: employees.branchId,
  job_title_name: jobTitles.name,
  branch_name: branches.name,
};

const KPI_TEMPLATE_SELECT = {
  id: kpiTemplates.id,
  name: kpiTemplates.name,
  description: kpiTemplates.description,
  job_title_id: kpiTemplates.jobTitleId,
  review_type: kpiTemplates.reviewType,
  kpis: kpiTemplates.kpis,
  is_default: kpiTemplates.isDefault,
  is_active: kpiTemplates.isActive,
  date_created: kpiTemplates.createdAt,
};

const PERFORMANCE_COUNT_SELECT = { count: sql<number>`count(*)` };

const PERFORMANCE_TEMPLATE_KPIS_SELECT = { kpis: kpiTemplates.kpis };

const PERFORMANCE_ID_SELECT = { id: performanceReviews.id };

const PERFORMANCE_STATUS_SELECT = {
  creatorUserId: performanceReviews.creatorUserId, creatorEmployeeId: performanceReviews.creatorEmployeeId,
  employeeId: performanceReviews.employeeId,
  reviewerId: performanceReviews.reviewerId,
  status: performanceReviews.status,
};

const EMPLOYEE_ID_SELECT = { id: employees.id };

const JOB_TITLE_ID_SELECT = { id: jobTitles.id };

const PERFORMANCE_REJECT_SELECT = {
  creatorUserId: performanceReviews.creatorUserId, creatorEmployeeId: performanceReviews.creatorEmployeeId,
  id: performanceReviews.id,
  status: performanceReviews.status,
  employeeId: performanceReviews.employeeId,
  reviewerId: performanceReviews.reviewerId,
  reviewerComments: performanceReviews.reviewerComments,
};

const PERFORMANCE_STATS_STATUS_SELECT = {
  status: performanceReviews.status,
  count: sql<number>`count(*)`,
};

const PERFORMANCE_STATS_SCORE_SELECT = {
  avg: sql<string>`avg(${performanceReviews.overallScore})`,
  excellent: sql<number>`count(*) filter (where ${performanceReviews.overallScore} >= 90)`,
  good: sql<number>`count(*) filter (where ${performanceReviews.overallScore} >= 70 and ${performanceReviews.overallScore} < 90)`,
  poor: sql<number>`count(*) filter (where ${performanceReviews.overallScore} < 70)`,
};

const PERFORMANCE_STATS_TOP_PERFORMERS_SELECT = {
  id: performanceReviews.employeeId,
  full_name: employees.fullName,
  score: performanceReviews.overallScore,
};

// -----------------------------------------------------------------------------
// GET /reviews - List performance reviews with filters
// -----------------------------------------------------------------------------

app.get('/reviews', async (c) => {
  const {
    employee_id,
    reviewer_id,
    status,
    review_type,
    period,
    limit = '20',
    offset = '0'
  } = c.req.query();

  const conditions = [await reviewScope(c)];

  if (employee_id) {
    conditions.push(eq(performanceReviews.employeeId, employee_id));
  }

  if (reviewer_id) {
    conditions.push(eq(performanceReviews.reviewerId, reviewer_id));
  }

  if (status) {
    conditions.push(eq(performanceReviews.status, status as 'DRAFT' | 'SUBMITTED' | 'REVIEWED' | 'APPROVED'));
  }

  if (review_type) {
    conditions.push(eq(performanceReviews.reviewType, review_type));
  }

  if (period) {
    conditions.push(eq(performanceReviews.reviewPeriod, period));
  }

  const whereClause = and(...conditions);

  const [reviews, countResult] = await Promise.all([
    db.select(PERFORMANCE_REVIEW_SELECT)
      .from(performanceReviews)
      .where(whereClause)
      .orderBy(desc(performanceReviews.createdAt))
      .limit(parseInt(limit))
      .offset(parseInt(offset)),
    db.select(PERFORMANCE_COUNT_SELECT)
      .from(performanceReviews)
      .where(whereClause),
  ]);

  // Fetch employee and reviewer details with joined job title and branch
  const employeeIds = [...new Set([
    ...reviews.map(r => r.employee_id),
    ...reviews.filter(r => r.reviewer_id).map(r => r.reviewer_id as string),
  ])];

  const employeeDetails = employeeIds.length > 0
    ? await db.select(REVIEW_EMPLOYEE_SELECT)
        .from(employees)
        .leftJoin(jobTitles, eq(employees.jobTitleId, jobTitles.id))
        .leftJoin(branches, eq(employees.branchId, branches.id))
        .where(inArray(employees.id, employeeIds))
    : [];

  const employeeMap = new Map(employeeDetails.map(e => [e.id, {
    id: e.id,
    full_name: e.full_name,
    employee_code: e.employee_code,
    job_title_id: e.job_title_id,
    branch_id: e.branch_id,
    job_title: e.job_title_id && e.job_title_name ? { id: e.job_title_id, name: e.job_title_name } : undefined,
    branch: e.branch_id && e.branch_name ? { id: e.branch_id, name: e.branch_name } : undefined,
  }]));

  const enrichedReviews = reviews.map(r => ({
    ...r,
    employee: employeeMap.get(r.employee_id),
    reviewer: r.reviewer_id ? employeeMap.get(r.reviewer_id) : undefined,
  }));

  return c.json({
    success: true,
    data: enrichedReviews,
    meta: { total: countResult[0]?.count || 0 },
  });
});

// -----------------------------------------------------------------------------
// GET /reviews/:id - Get single performance review
// -----------------------------------------------------------------------------

app.get('/reviews/:id', async (c) => {
  const id = c.req.param('id');

  const actor = c.get('user')!;
  const review = await db.select({
    ...PERFORMANCE_REVIEW_SELECT,
    created_by_me: sql<boolean>`coalesce(${performanceReviews.creatorUserId} = ${actor.id}
      or ${performanceReviews.creatorEmployeeId} = ${actor.employeeId}, false)`,
  })
    .from(performanceReviews)
    .where(and(eq(performanceReviews.id, id), await reviewScope(c)))
    .limit(1);

  if (review.length === 0) {
    return c.json({ success: false, error: '找不到績效考核記錄' }, 404);
  }

  // Fetch employee details with joined job title and branch
  const employeeIds = [review[0].employee_id];
  if (review[0].reviewer_id) employeeIds.push(review[0].reviewer_id);

  const employeeDetails = await db.select(REVIEW_EMPLOYEE_SELECT)
    .from(employees)
    .leftJoin(jobTitles, eq(employees.jobTitleId, jobTitles.id))
    .leftJoin(branches, eq(employees.branchId, branches.id))
    .where(inArray(employees.id, employeeIds));

  const employeeMap = new Map(employeeDetails.map(e => [e.id, {
    id: e.id,
    full_name: e.full_name,
    employee_code: e.employee_code,
    job_title_id: e.job_title_id,
    branch_id: e.branch_id,
    job_title: e.job_title_id && e.job_title_name ? { id: e.job_title_id, name: e.job_title_name } : undefined,
    branch: e.branch_id && e.branch_name ? { id: e.branch_id, name: e.branch_name } : undefined,
  }]));

  const enrichedReview = {
    ...review[0],
    employee: employeeMap.get(review[0].employee_id),
    reviewer: review[0].reviewer_id ? employeeMap.get(review[0].reviewer_id) : undefined,
  };

  return c.json({ success: true, data: enrichedReview });
});

// -----------------------------------------------------------------------------
// POST /reviews - Create performance review
// -----------------------------------------------------------------------------

app.post('/reviews', zValidator('json', z.object({
  employee_id: z.string(), review_period: z.string(), review_type: z.string(),
  template_id: z.string().nullish(), score: scoreSchema.nullish(), comments: z.string().nullish(),
})), async (c) => {
  const body = c.req.valid('json');
  const { employee_id, review_period, review_type, template_id, score, comments } = body;
  const tenantId = c.get('tenantId')!;
  const user = c.get('user');

  if (!employee_id || !review_period || !review_type) {
    return c.json({
      success: false,
      error: '缺少必要欄位: employee_id, review_period, review_type'
    }, 400);
  }

  if (!(await isTenantEmployee(employee_id, c))) {
    return c.json({ success: false, error: '找不到員工' }, 404);
  }

  // The creator becomes the reviewer. An account without an employee record
  // (e.g. a pure admin login) may still create reviews: reviewer stays null and
  // can be assigned later via PATCH, rather than locking those admins out.
  const reviewerId = user?.employeeId ?? null;
  if (reviewerId && String(employee_id).toLowerCase() === reviewerId) return c.json({ success: false, error: '不可考核自己' }, 403);

  // If template_id is provided, fetch KPIs from template
  let kpiData: unknown[] = [];
  if (template_id) {
    const template = await db.select(PERFORMANCE_TEMPLATE_KPIS_SELECT)
      .from(kpiTemplates)
      .where(and(eq(kpiTemplates.id, template_id), visibleTemplates(tenantId)))
      .limit(1);

    if (template.length > 0 && template[0].kpis) {
      kpiData = template[0].kpis as unknown[];
    }
  }

  const [created] = await db.transaction(async tx => tx.insert(performanceReviews)
    .values({
      employeeId: employee_id,
      creatorUserId: user!.id, creatorEmployeeId: reviewerId,
      reviewerId,
      reviewPeriod: review_period,
      reviewType: review_type,
      kpiData,
      overallScore: score?.toString(),
      reviewerComments: comments,
      status: 'DRAFT',
      tenantId,
    })
    .returning(REVIEW_RETURNING));

  return c.json({ success: true, data: created }, 201);
});

// -----------------------------------------------------------------------------
// PATCH /reviews/:id - Update performance review
// -----------------------------------------------------------------------------

app.patch('/reviews/:id', zValidator('json', z.object({
  score: scoreSchema.nullish(), kpi_data: z.unknown().optional(), comments: z.string().nullish(),
  improvement_plan: z.string().nullish(), reviewer_id: z.string().nullish(),
})), async (c) => {
  const id = c.req.param('id');
  const body = c.req.valid('json');

  const updateData: Record<string, unknown> = {
    updatedAt: new Date(),
  };

  if (body.kpi_data !== undefined) updateData.kpiData = body.kpi_data;
  if (body.score !== undefined) updateData.overallScore = body.score?.toString();
  if (body.comments !== undefined) updateData.reviewerComments = body.comments;
  if (body.improvement_plan !== undefined) updateData.improvementPlan = body.improvement_plan;
  if (body.reviewer_id !== undefined) updateData.reviewerId = body.reviewer_id;

  if (body.reviewer_id && !(await isTenantEmployee(body.reviewer_id, c))) {
    return c.json({ success: false, error: '無效的考核人' }, 400);
  }

  const scope = await editScope(c);
  const [updated] = await db.transaction(async tx => tx.update(performanceReviews)
    .set(updateData)
    .where(and(eq(performanceReviews.id, id), eq(performanceReviews.status, 'DRAFT'), body.reviewer_id ? ne(performanceReviews.employeeId, body.reviewer_id) : undefined, scope))
    .returning(REVIEW_RETURNING));

  if (!updated) {
    return c.json({ success: false, error: '找不到績效考核記錄' }, 404);
  }

  return c.json({ success: true, data: updated });
});

// -----------------------------------------------------------------------------
// POST /reviews/:id/submit - Submit review for approval
// -----------------------------------------------------------------------------

app.post('/reviews/:id/submit', async (c) => {
  const id = c.req.param('id');
  const scope = await editScope(c);

  // Fast-path atomic update if in DRAFT status
  const [updated] = await db.transaction(async tx => tx.update(performanceReviews)
    .set({
      status: 'SUBMITTED',
      submittedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(
      eq(performanceReviews.id, id),
      eq(performanceReviews.status, 'DRAFT'),
      scope
    ))
    .returning(REVIEW_RETURNING));

  if (updated) {
    return c.json({ success: true, data: updated });
  }

  // Discriminate between 404 and 400
  const existing = await db.select(PERFORMANCE_ID_SELECT)
    .from(performanceReviews)
    .where(and(eq(performanceReviews.id, id), scope))
    .limit(1);

  if (existing.length === 0) {
    return c.json({ success: false, error: '找不到績效考核記錄' }, 404);
  }

  return c.json({ success: false, error: '只有草稿狀態才能提交' }, 400);
});

// -----------------------------------------------------------------------------
// POST /reviews/:id/approve - Approve performance review
// -----------------------------------------------------------------------------

app.post('/reviews/:id/approve', requireRole(...REVIEW_DECIDE_ROLES), async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const scope = await reviewScope(c);

  const [review] = await db.select(PERFORMANCE_STATUS_SELECT)
    .from(performanceReviews)
    .where(and(eq(performanceReviews.id, id), scope))
    .limit(1);

  if (!review) {
    return c.json({ success: false, error: '找不到績效考核記錄' }, 404);
  }
  if (review.employeeId === user?.employeeId) {
    return c.json({ success: false, error: '不能核准自己的績效考核' }, 403);
  }
  if (review.creatorUserId === user!.id || (user?.employeeId && [review.creatorEmployeeId, review.reviewerId].includes(user.employeeId))) {
    return c.json({ success: false, error: OWN_WRITTEN_REVIEW }, 403);
  }
  if (await managerOutranked(c, review.employeeId)) {
    return c.json({ success: false, error: OUTRANKED_REVIEW }, 403);
  }
  if (review.status !== 'SUBMITTED') {
    return c.json({ success: false, error: '只有已提交狀態才能核准' }, 400);
  }

  const [updated] = await db.transaction(async tx => tx.update(performanceReviews)
    .set({
      status: 'APPROVED',
      approvedBy: user?.employeeId ?? null,
      approvedAt: new Date(),
      reviewedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(performanceReviews.id, id), eq(performanceReviews.status, 'SUBMITTED'), scope))
    .returning(REVIEW_RETURNING));

  if (!updated) {
    return c.json({ success: false, error: '只有已提交狀態才能核准' }, 400);
  }

  return c.json({ success: true, data: updated });
});

// -----------------------------------------------------------------------------
// POST /reviews/:id/reject - Reject performance review
// -----------------------------------------------------------------------------

app.post('/reviews/:id/reject', requireRole(...REVIEW_DECIDE_ROLES), zValidator('json', z.object({
  reason: z.string().nullish(),
})), async (c) => {
  const id = c.req.param('id');
  const body = c.req.valid('json');
  const { reason } = body;
  // Same scope as approve: any branch review except the caller's own
  const user = c.get('user')!;
  const scope = and(await reviewScope(c), user.employeeId ? ne(performanceReviews.employeeId, user.employeeId) : undefined);

  const existing = await db.select(PERFORMANCE_REJECT_SELECT)
    .from(performanceReviews)
    .where(and(eq(performanceReviews.id, id), scope))
    .limit(1);

  if (existing.length === 0) {
    return c.json({ success: false, error: '找不到績效考核記錄' }, 404);
  }

  if (existing[0].creatorUserId === user.id || (user.employeeId && [existing[0].creatorEmployeeId, existing[0].reviewerId].includes(user.employeeId))) {
    return c.json({ success: false, error: OWN_WRITTEN_REVIEW }, 403);
  }
  if (await managerOutranked(c, existing[0].employeeId)) {
    return c.json({ success: false, error: OUTRANKED_REVIEW }, 403);
  }
  if (existing[0].status !== 'SUBMITTED') {
    return c.json({ success: false, error: '只有已提交狀態才能退回' }, 400);
  }

  const [updated] = await db.transaction(async tx => tx.update(performanceReviews)
    .set({
      status: 'DRAFT',
      reviewerComments: reason ? `退回原因: ${reason}` : existing[0].reviewerComments,
      updatedAt: new Date(),
    })
    .where(and(eq(performanceReviews.id, id), eq(performanceReviews.status, 'SUBMITTED'), scope))
    .returning(REVIEW_RETURNING));

  if (!updated) {
    return c.json({ success: false, error: '只有已提交狀態才能退回' }, 400);
  }

  return c.json({ success: true, data: updated });
});

// -----------------------------------------------------------------------------
// GET /kpi-templates - List KPI templates
// -----------------------------------------------------------------------------

app.get('/kpi-templates', async (c) => {
  const templates = await db.select(KPI_TEMPLATE_SELECT)
    .from(kpiTemplates)
    .where(and(eq(kpiTemplates.isActive, true), visibleTemplates(c.get('tenantId')!)))
    .orderBy(desc(kpiTemplates.createdAt));

  return c.json({ success: true, data: templates });
});

// -----------------------------------------------------------------------------
// POST /kpi-templates - Create KPI template
// -----------------------------------------------------------------------------

app.post('/kpi-templates', zValidator('json', z.object({
  name: z.string(), description: z.string().nullish(), job_title_id: z.string().nullish(),
  review_type: z.enum(REVIEW_TYPE).nullish(), kpis: z.array(z.unknown()), is_default: z.boolean().nullish(),
})), async (c) => {
  const body = c.req.valid('json');
  const { name, description, job_title_id, review_type, kpis, is_default } = body;
  const user = c.get('user');
  const tenantId = c.get('tenantId')!;

  if (!name || !kpis) {
    return c.json({ success: false, error: '缺少必要欄位: name, kpis' }, 400);
  }

  if (job_title_id) {
    const [jobTitle] = await db.select(JOB_TITLE_ID_SELECT)
      .from(jobTitles)
      .where(and(eq(jobTitles.id, job_title_id), eq(jobTitles.tenantId, tenantId)))
      .limit(1);
    if (!jobTitle) {
      return c.json({ success: false, error: '無效的職稱' }, 400);
    }
  }

  // Find creator's employee record
  let createdBy: string | null = null;
  if (user?.id) {
    const creatorEmployee = await db.select(EMPLOYEE_ID_SELECT)
      .from(employees)
      .where(eq(employees.userId, user.id))
      .limit(1);

    if (creatorEmployee.length > 0) {
      createdBy = creatorEmployee[0].id;
    }
  }

  const [created] = await db.transaction(async tx => tx.insert(kpiTemplates)
    .values({
      name,
      description,
      jobTitleId: job_title_id,
      reviewType: review_type || 'QUARTERLY',
      kpis,
      isDefault: is_default || false,
      createdBy,
      tenantId,
    })
    .returning(KPI_TEMPLATE_RETURNING));

  return c.json({ success: true, data: created }, 201);
});

// -----------------------------------------------------------------------------
// DELETE /kpi-templates/:id - Delete KPI template (soft delete)
// -----------------------------------------------------------------------------

app.delete('/kpi-templates/:id', requireRole(...HR_ADMIN_ROLES), async (c) => {
  const id = c.req.param('id');

  const [updated] = await db.transaction(async tx => tx.update(kpiTemplates)
    .set({
      isActive: false,
      updatedAt: new Date(),
    })
    // Only the tenant's own templates; shared (NULL tenant) ones are read-only
    .where(and(eq(kpiTemplates.id, id), eq(kpiTemplates.tenantId, c.get('tenantId')!)))
    .returning(KPI_TEMPLATE_ID_RETURNING));

  if (!updated) {
    return c.json({ success: false, error: '找不到 KPI 範本' }, 404);
  }

  return c.json({ success: true });
});

// -----------------------------------------------------------------------------
// GET /team-dashboard - Team performance dashboard
// -----------------------------------------------------------------------------

app.get('/team-dashboard', async (c) => {
  const { period, branch_id } = c.req.query();
  const conditions = [await reviewScope(c)];
  if (branch_id) {
    // A branch outside the caller's tenant is indistinguishable from a missing one
    const branchIds = await getStaffBranchIds(c);
    if (!branchIds.includes(branch_id)) {
      return c.json({ success: false, error: '找不到分店' }, 404);
    }
    conditions.push(inArray(performanceReviews.employeeId,
      db.select(TENANT_EMPLOYEE_ID_SELECT).from(employees).where(eq(employees.branchId, branch_id))));
  }
  if (period) {
    conditions.push(eq(performanceReviews.reviewPeriod, period));
  }

  const whereClause = and(...conditions);
  const approvedWhere = and(
    eq(performanceReviews.status, 'APPROVED'),
    whereClause,
  );

  // Parallelize:
  // 1. status counts
  // 2. average score & score distribution in a single combined query
  // 3. top performers with left-joined employee names (no separate query)
  const [stats, [scoreStats], topPerformers] = await Promise.all([
    db.select(PERFORMANCE_STATS_STATUS_SELECT)
      .from(performanceReviews)
      .where(whereClause)
      .groupBy(performanceReviews.status),

    db.select(PERFORMANCE_STATS_SCORE_SELECT)
      .from(performanceReviews)
      .where(approvedWhere),

    db.select(PERFORMANCE_STATS_TOP_PERFORMERS_SELECT)
      .from(performanceReviews)
      .leftJoin(employees, eq(performanceReviews.employeeId, employees.id))
      .where(approvedWhere)
      .orderBy(desc(performanceReviews.overallScore))
      .limit(5),
  ]);

  const statusMap = new Map(stats.map(s => [s.status, Number(s.count)]));
  const totalReviews = Array.from(statusMap.values()).reduce((sum, count) => sum + count, 0);

  return c.json({
    success: true,
    data: {
      total_reviews: totalReviews,
      pending_reviews: (statusMap.get('DRAFT') || 0) + (statusMap.get('SUBMITTED') || 0),
      completed_reviews: statusMap.get('APPROVED') || 0,
      average_score: scoreStats?.avg ? parseFloat(scoreStats.avg) : null,
      score_distribution: {
        excellent: Number(scoreStats?.excellent) || 0,
        good: Number(scoreStats?.good) || 0,
        poor: Number(scoreStats?.poor) || 0,
      },
      top_performers: topPerformers.map(t => ({
        id: t.id,
        full_name: t.full_name || 'Unknown',
        score: Number(t.score) || 0,
      })),
    },
  });
});

export default app;
