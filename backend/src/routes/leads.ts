import { recordExport } from '../services/audit-context.js';
import { NEW_MEMBER_STATUS } from '../services/member-status.js';
import { nextMemberCode } from '../services/member-code.js';
import { getStaffBranchIds, invalidStaffBranch, managerBranchFilter } from '../middleware/staff-scope.js';
import { claimMemberPhone, contactPhoneSchema, isPhoneTakenError } from '../services/member-phone.js';
import { localToday } from '../utils/report-dates.js';
import { generateCsv, exportIds } from '../services/export.js';
import { Hono, type Context } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, leads, leadActivities, campaigns, branches, employees, members } from '../db/index.js';
import type { DbTransaction } from '../services/contract-payment.js';
import { diffLeadChanges, type LeadActivityDraft } from '../services/lead-activity.js';
import { eq, and, sql, desc, ilike, or, inArray, isNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { requireAuth, requireRole, requireTenant } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

app.use('*', requireAuth);
app.use('*', requireTenant);

const leadFieldsSchema = z.object({
  fullName: z.string().trim().min(1, '姓名必填').max(100, '姓名最多 100 個字元'),
  phone: z.literal('').or(contactPhoneSchema).optional(),
  email: z.string().email().optional(),
  source: z.enum(['WALK_IN', 'REFERRAL', 'WEBSITE', 'SOCIAL_MEDIA', 'EVENT', 'AD', 'OTHER']).optional(),
  sourceDetail: z.string().optional(),
  branchId: z.string().uuid(),
  assignedToId: z.string().uuid().optional(),
  campaignId: z.string().uuid().optional(),
  status: z.enum(['NEW', 'CONTACTED', 'QUALIFIED', 'TRIAL', 'NEGOTIATION', 'CONVERTED', 'LOST']),
  notes: z.string().optional(),
  interests: z.array(z.string()).optional(),
  expectedBudget: z.string().or(z.number()).optional(),
});

const createLeadSchema = leadFieldsSchema.extend({
  status: leadFieldsSchema.shape.status.optional().default('NEW'),
});

// Default-free: in zod v4 .partial() still applies .default()s, which would
// reset the pipeline status to NEW on every PATCH that does not send it.
const updateLeadSchema = leadFieldsSchema.partial();

class AlreadyConvertedError extends Error {}

const existingMembers = alias(members, 'existing_members');


const COUNT_SELECT = { count: sql<number>`count(*)` };

const LEAD_SELECT = {
  id: leads.id,
  status: leads.status,
  createdAt: leads.createdAt,
  updatedAt: leads.updatedAt,
  fullName: leads.fullName,
  phone: leads.phone,
  email: leads.email,
  source: leads.source,
  sourceDetail: leads.sourceDetail,
  branchId: leads.branchId,
  assignedToId: leads.assignedToId,
  leadStatus: leads.leadStatus,
  notes: leads.notes,
  interests: leads.interests,
  expectedBudget: leads.expectedBudget,
  convertedMemberId: leads.convertedMemberId,
  convertedAt: leads.convertedAt,
  campaignId: leads.campaignId,
  memberId: leads.memberId,
};

const LEAD_RETURNING = LEAD_SELECT;

const LEAD_LIST_SELECT = {
  lead: LEAD_SELECT,
  branch: {
    id: branches.id,
    name: branches.name,
  },
  assignedTo: {
    id: employees.id,
    fullName: employees.fullName,
  },
};

const LEAD_BY_ID_SELECT = {
  lead: LEAD_SELECT,
  branch: {
    id: branches.id,
    name: branches.name,
  },
  assignedTo: {
    id: employees.id,
    fullName: employees.fullName,
  },
  convertedMember: {
    id: members.id,
    fullName: members.fullName,
    memberCode: members.memberCode,
  },
  existingMember: {
    id: existingMembers.id,
    fullName: existingMembers.fullName,
    memberCode: existingMembers.memberCode,
  },
};


const NEW_MEMBER_RETURNING = {
  id: members.id,
  fullName: members.fullName,
  phone: members.phone,
  email: members.email,
  memberCode: members.memberCode,
  branchId: members.branchId,
  status: members.status,
  joinDate: members.joinDate,
  notes: members.notes,
};

const LEAD_DELETE_RETURNING = { id: leads.id };

const LEAD_STATS_SELECT = {
  status: leads.status,
  count: sql<number>`count(*)`,
};

const ACTIVITY_TYPES = ['NOTE', 'CALL', 'EMAIL', 'VISIT', 'TRIAL', 'FOLLOW_UP', 'OTHER'] as const;
const createActivitySchema = z.object({
  type: z.enum(ACTIVITY_TYPES),
  content: z.string().trim().min(1).max(2000),
});

const ACTIVITY_SELECT = {
  id: leadActivities.id,
  type: leadActivities.activityType,
  content: leadActivities.content,
  oldValue: leadActivities.oldValue,
  newValue: leadActivities.newValue,
  createdAt: leadActivities.createdAt,
  actorId: employees.id,
  actorName: employees.fullName,
};

function toActivityItem(r: { id: string; type: string; content: string | null; oldValue: string | null; newValue: string | null; createdAt: Date | null; actorId: string | null; actorName: string | null }) {
  const { actorId, actorName, ...rest } = r;
  return { ...rest, actor: actorId ? { id: actorId, fullName: actorName } : null };
}

function activityRows(leadId: string, tenantId: string, actorId: string | null | undefined, drafts: LeadActivityDraft[]) {
  return drafts.map((d) => ({ leadId, tenantId, createdBy: actorId ?? null, activityType: d.type, content: d.content ?? null, oldValue: d.oldValue ?? null, newValue: d.newValue ?? null }));
}

async function employeeNames(tx: DbTransaction, ids: (string | null | undefined)[], branchIds: string[]) {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (!wanted.length) return new Map<string, string>();
  const rows = await tx.select({ id: employees.id, fullName: employees.fullName }).from(employees).where(and(inArray(employees.id, wanted), inArray(employees.branchId, branchIds)));
  return new Map(rows.map((r) => [r.id, r.fullName]));
}

// List leads
const sourceLabels: Record<string, string> = {
  WALK_IN: '現場來訪', REFERRAL: '轉介紹', WEBSITE: '官網', SOCIAL_MEDIA: '社群媒體', EVENT: '活動', AD: '廣告', OTHER: '其他',
};
const stageLabels: Record<string, string> = {
  NEW: '新建', CONTACTED: '已聯繫', QUALIFIED: '有意願', TRIAL: '體驗中', NEGOTIATION: '洽談中', CONVERTED: '已轉換', LOST: '已流失',
};

async function listLeads(c: Context<{ Variables: AuthVariables & TenantVariables }>, csv = false) {
  const branchId = c.req.query('branchId');
  const status = c.req.query('status');
  const assignedToId = c.req.query('assignedToId');
  const search = c.req.query('search');
  const page = Number(c.req.query('page')) || 1;
  const limit = Math.min(Number(c.req.query('limit')) || 20, 100);
  const offset = (page - 1) * limit;

  const branchIds = await getStaffBranchIds(c);

  const allowed = branchId ? branchIds.filter(id => id === branchId.toLowerCase()) : branchIds;
  const conditions = [allowed.length ? inArray(leads.branchId, allowed) : sql`false`];

  if (status) {
    conditions.push(eq(leads.status, status));
  }

  if (assignedToId) {
    conditions.push(eq(leads.assignedToId, assignedToId));
  }

  if (search) {
    conditions.push(
      or(
        ilike(leads.fullName, `%${search}%`),
        ilike(leads.phone, `%${search}%`),
        ilike(leads.email, `%${search}%`)
      )!
    );
  }

  if (csv) {
    const ids = exportIds.safeParse(c.req.query('ids'));
    if (!ids.success) return c.json({ success: false, error: '選取資料無效' }, 400);
    if (ids.data) conditions.push(inArray(leads.id, ids.data));
    const rows = await db.select({
      fullName: leads.fullName, phone: leads.phone, email: leads.email,
      source: leads.source, status: leads.status, createdAt: leads.createdAt,
    }).from(leads).where(and(...conditions)).orderBy(desc(leads.createdAt));
    const result = generateCsv([
      { key: 'fullName', header: '姓名' }, { key: 'phone', header: '電話' }, { key: 'email', header: 'Email' },
      { key: 'source', header: '來源' }, { key: 'status', header: '狀態' }, { key: 'createdAt', header: '建立日期' },
    ], rows.map(row => ({ ...row, source: row.source ? sourceLabels[row.source] ?? row.source : '未填寫',
      status: stageLabels[row.status ?? ''] ?? row.status })));
    if (!result.buffer) return c.json({ success: false, error: '匯出失敗' }, 500);
    await recordExport(c, 'leads', { branchId, status, assignedToId, search, ids: ids.data }, rows.length, branchIds);
    return new Response(result.buffer, { headers: {
      'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="leads.csv"',
    } });
  }

  const [result, [countResult]] = await Promise.all([
    db
      .select(LEAD_LIST_SELECT)
      .from(leads)
      .innerJoin(branches, eq(leads.branchId, branches.id))
      .leftJoin(employees, and(eq(leads.assignedToId, employees.id), inArray(employees.branchId, branchIds)))
      .where(and(...conditions))
      .orderBy(desc(leads.createdAt))
      .limit(limit)
      .offset(offset),
    db
      .select(COUNT_SELECT)
      .from(leads)
      .where(and(...conditions)),
  ]);

  const total = Number(countResult?.count || 0);

  const data = new Array(result.length);
  for (let i = 0; i < result.length; i++) {
    const r = result[i]!;
    data[i] = {
      ...r.lead,
      branch: r.branch,
      assignedTo: r.assignedTo,
    };
  }

  return c.json({
    success: true,
    data,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  });
}

app.get('/', c => listLeads(c));
app.get('/export', requireRole('admin', 'manager'), c => listLeads(c, true));

// Get single lead
app.get('/:id', async (c) => {
  const id = c.req.param('id');

  const branchIds = await getStaffBranchIds(c);
  if (branchIds.length === 0) {
    return c.json({ success: false, error: '潛在客戶不存在' }, 404);
  }

  const branchCondition = branchIds.length === 1 ? eq(leads.branchId, branchIds[0]) : inArray(leads.branchId, branchIds);

  const [result] = await db
    .select(LEAD_BY_ID_SELECT)
    .from(leads)
    .leftJoin(branches, eq(leads.branchId, branches.id))
    .leftJoin(employees, and(eq(leads.assignedToId, employees.id), inArray(employees.branchId, branchIds)))
    .leftJoin(members, and(eq(leads.convertedMemberId, members.id), inArray(members.branchId, branchIds)))
    .leftJoin(existingMembers, and(eq(leads.memberId, existingMembers.id), inArray(existingMembers.branchId, branchIds)))
    .where(and(eq(leads.id, id), branchCondition))
    .limit(1);

  if (!result) {
    return c.json({ success: false, error: '潛在客戶不存在' }, 404);
  }

  const activities = await db
    .select(ACTIVITY_SELECT)
    .from(leadActivities)
    .leftJoin(employees, and(eq(leadActivities.createdBy, employees.id), inArray(employees.branchId, branchIds)))
    .where(eq(leadActivities.leadId, id))
    .orderBy(desc(leadActivities.createdAt), desc(leadActivities.id))
    .limit(100);

  return c.json({
    success: true,
    data: {
      ...result.lead,
      branch: result.branch,
      assignedTo: result.assignedTo,
      convertedMember: result.convertedMember,
      existingMember: result.existingMember,
      activities: activities.map(toActivityItem),
    },
  });
});

async function validateLeadLinks(c: Context<{ Variables: AuthVariables & TenantVariables }>,
  data: { assignedToId?: string; campaignId?: string }, branchIds: string[]) {
  const tenantId = c.get('tenantId')!;
  if (data.assignedToId) {
    const [assignee] = await db.select({ id: employees.id }).from(employees)
      .where(and(eq(employees.id, data.assignedToId), inArray(employees.branchId, branchIds))).limit(1);
    if (!assignee) return c.json({ success: false, error: '無效的負責員工' }, 400);
  }
  if (data.campaignId) {
    const [camp] = await db.select({ id: campaigns.id }).from(campaigns).where(and(eq(campaigns.id, data.campaignId), eq(campaigns.tenantId, tenantId), await managerBranchFilter(c, campaigns.branchId, true))).limit(1);
    if (!camp) return c.json({ success: false, error: '無效的行銷活動' }, 400);
  }
  return null;
}

// Create lead
app.post('/', zValidator('json', createLeadSchema), async (c) => {
  const data = c.req.valid('json');

  // Verify branch
  const branchIds = await getStaffBranchIds(c);

  if (!branchIds.includes(data.branchId.toLowerCase())) {
    return invalidStaffBranch(c);
  }

  const linkError = await validateLeadLinks(c, data, branchIds);
  if (linkError) return linkError;

  const [newLead] = await db.transaction(async tx => tx.insert(leads).values({
    ...data,
    expectedBudget: data.expectedBudget ? String(data.expectedBudget) : null,
  }).returning(LEAD_RETURNING));

  return c.json({
    success: true,
    data: newLead,
  }, 201);
});

// Update lead
app.patch('/:id', zValidator('json', updateLeadSchema), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  const data = c.req.valid('json');

  const branchIds = await getStaffBranchIds(c);
  if (branchIds.length === 0) {
    return c.json({ success: false, error: '潛在客戶不存在' }, 404);
  }

  if (data.branchId && !branchIds.includes(data.branchId.toLowerCase())) return invalidStaffBranch(c);

  const updateData: Record<string, unknown> = {
    ...data,
    updatedAt: new Date(),
  };

  if (data.expectedBudget !== undefined) {
    updateData.expectedBudget = data.expectedBudget ? String(data.expectedBudget) : null;
  }

  const branchCondition = branchIds.length === 1 ? eq(leads.branchId, branchIds[0]) : inArray(leads.branchId, branchIds);

  const linkError = await validateLeadLinks(c, data, branchIds);
  if (linkError) return linkError;

  const actorId = c.get('user')?.employeeId;
  const updated = await db.transaction(async (tx) => {
    const [before] = await tx.select(LEAD_SELECT).from(leads).where(and(eq(leads.id, id), branchCondition)).for('update').limit(1);
    if (!before) return null;
    const [row] = await tx.update(leads).set(updateData).where(eq(leads.id, id)).returning(LEAD_RETURNING);
    const names = await employeeNames(tx, [before.assignedToId, row.assignedToId], branchIds);
    const drafts = diffLeadChanges(before, row, names);
    if (drafts.length) await tx.insert(leadActivities).values(activityRows(id, tenantId, actorId, drafts));
    return row;
  });

  if (!updated) {
    return c.json({ success: false, error: '潛在客戶不存在' }, 404);
  }

  return c.json({
    success: true,
    data: updated,
  });
});

// Add a manual activity (note / call / ...) to a lead
app.post('/:id/activities', zValidator('json', createActivitySchema), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  const { type, content } = c.req.valid('json');
  const branchIds = await getStaffBranchIds(c);
  if (!z.string().uuid().safeParse(id).success || branchIds.length === 0) {
    return c.json({ success: false, error: '潛在客戶不存在' }, 404);
  }
  const created = await db.transaction(async tx => {
    // Locked so a concurrent delete finishes first (404) or waits, instead of failing the foreign key
    const [lead] = await tx.select({ id: leads.id }).from(leads)
      .where(and(eq(leads.id, id), inArray(leads.branchId, branchIds))).for('key share');
    if (!lead) return null;
    const [activity] = await tx.insert(leadActivities)
      .values(activityRows(id, tenantId, c.get('user')?.employeeId, [{ type, content }]))
      .returning({ id: leadActivities.id });
    return activity;
  });
  if (!created) return c.json({ success: false, error: '潛在客戶不存在' }, 404);
  const [row] = await db.select(ACTIVITY_SELECT).from(leadActivities)
    .leftJoin(employees, and(eq(leadActivities.createdBy, employees.id), inArray(employees.branchId, branchIds))).where(eq(leadActivities.id, created.id));
  return c.json({ success: true, data: toActivityItem(row) }, 201);
});

// Convert lead to member
app.post('/:id/convert', async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;

  const branchIds = await getStaffBranchIds(c);
  if (branchIds.length === 0) {
    return c.json({ success: false, error: '潛在客戶不存在' }, 404);
  }

  const branchCondition = branchIds.length === 1 ? eq(leads.branchId, branchIds[0]) : inArray(leads.branchId, branchIds);

  const [lead] = await db.select(LEAD_SELECT).from(leads)
    .where(and(eq(leads.id, id), branchCondition)).limit(1);

  if (!lead) {
    return c.json({ success: false, error: '潛在客戶不存在' }, 404);
  }

  // The pipeline stage lives in `status`, the field the create/update/list/stats handlers
  // read and write; the legacy `lead_status` column is only kept in sync below.
  if (lead.status === 'CONVERTED' || lead.convertedMemberId) {
    return c.json({ success: false, error: '此潛在客戶已轉換' }, 400);
  }
  if (lead.memberId) {
    const [existing] = await db.select({ memberCode: members.memberCode }).from(members).where(eq(members.id, lead.memberId)).limit(1);
    return c.json({ success: false, error: `此潛在客戶已是既有會員（${existing?.memberCode ?? ''}），無須轉換` }, 400);
  }

  const parsedPhone = z.literal('').or(contactPhoneSchema).safeParse(lead.phone ?? '');
  if (!parsedPhone.success) {
    return c.json({ success: false, error: '需要有效的電話號碼才能轉換為會員' }, 400);
  }

  const fullName = lead.fullName.trim();
  if (!fullName) return c.json({ success: false, error: '姓名必填' }, 400);

  const now = new Date();
  // The member insert and the lead update commit together. The update only matches a lead
  // that is still unconverted, so a concurrent second convert rolls back its member.
  const newMember = await db.transaction(async (tx) => {
    const phone = parsedPhone.data;
    if (phone) await claimMemberPhone(tx, tenantId, phone);
    const [member] = await tx.insert(members).values({
      fullName,
      phone,
      email: lead.email,
      memberCode: await nextMemberCode(tx),
      branchId: lead.branchId,
      tenantId,
      status: NEW_MEMBER_STATUS,
      notes: lead.source ? `來源: ${lead.source}` : undefined,
      joinDate: localToday(now),
    }).returning(NEW_MEMBER_RETURNING);

    const [converted] = await tx.update(leads).set({
      status: 'CONVERTED',
      leadStatus: 'CONVERTED',
      convertedMemberId: member.id,
      convertedAt: now,
      updatedAt: now,
    }).where(and(eq(leads.id, id), isNull(leads.convertedMemberId))).returning(LEAD_DELETE_RETURNING);

    if (!converted) throw new AlreadyConvertedError();
    await tx.insert(leadActivities).values(activityRows(id, tenantId, c.get('user')?.employeeId, [
      { type: 'STATUS_CHANGE', oldValue: lead.status, newValue: 'CONVERTED', content: '轉換為會員' },
    ]));
    return member;
  }).catch((error: unknown) => {
    if (error instanceof AlreadyConvertedError) return null;
    if (isPhoneTakenError(error)) return false;
    throw error;
  });

  if (newMember === false) return c.json({ success: false, error: '此電話已由其他會員使用' }, 409);
  if (!newMember) {
    return c.json({ success: false, error: '此潛在客戶已轉換' }, 400);
  }

  return c.json({
    success: true,
    data: {
      lead: { ...lead, status: 'CONVERTED', leadStatus: 'CONVERTED', convertedMemberId: newMember.id, convertedAt: now },
      member: newMember,
    },
    message: '潛在客戶已成功轉換為會員',
  });
});

// Delete lead
app.delete('/:id', requireRole('admin', 'manager'), async (c) => {
  const id = c.req.param('id');

  const branchIds = await getStaffBranchIds(c);
  if (branchIds.length === 0) {
    return c.json({ success: false, error: '潛在客戶不存在' }, 404);
  }

  const branchCondition = branchIds.length === 1 ? eq(leads.branchId, branchIds[0]) : inArray(leads.branchId, branchIds);

  const [deleted] = await db.transaction(async tx => {
    const scope = and(eq(leads.id, id), branchCondition);
    const [lead] = await tx.select({ id: leads.id }).from(leads).where(scope).for('update');
    if (!lead) return [];
    // Capture the activities' branch in the audit trigger while their parent still exists.
    await tx.delete(leadActivities).where(eq(leadActivities.leadId, id));
    return tx.delete(leads).where(scope).returning(LEAD_DELETE_RETURNING);
  });

  if (!deleted) {
    return c.json({ success: false, error: '潛在客戶不存在' }, 404);
  }

  return c.json({ success: true, message: '潛在客戶已刪除' });
});

// Lead stats
app.get('/stats/summary', async (c) => {
  const branchId = c.req.query('branchId');

  const branchIds = await getStaffBranchIds(c);
  if (branchIds.length === 0) {
    return c.json({
      success: true,
      data: {
        total: 0,
        byStatus: {},
        conversionRate: '0.0',
      },
    });
  }

  const targetBranchIds = branchId ? branchIds.filter(id => id === branchId) : branchIds;
  if (targetBranchIds.length === 0) {
    return c.json({
      success: true,
      data: {
        total: 0,
        byStatus: {},
        conversionRate: '0.0',
      },
    });
  }

  const branchCondition = targetBranchIds.length === 1 ? eq(leads.branchId, targetBranchIds[0]) : inArray(leads.branchId, targetBranchIds);

  const stats = await db
    .select(LEAD_STATS_SELECT)
    .from(leads)
    .where(branchCondition)
    .groupBy(leads.status);

  const statusCounts: Record<string, number> = {};
  let total = 0;

  for (const stat of stats) {
    const count = Number(stat.count);
    statusCounts[stat.status ?? 'unknown'] = count;
    total += count;
  }

  return c.json({
    success: true,
    data: {
      total,
      byStatus: statusCounts,
      conversionRate: total > 0 ? ((statusCounts['CONVERTED'] || 0) / total * 100).toFixed(1) : '0.0',
    },
  });
});

export default app;
