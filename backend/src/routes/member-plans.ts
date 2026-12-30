import { Hono } from 'hono';
import { z } from 'zod';
import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import { db, leads, leadActivities, members, membershipPlans } from '../db/index.js';
import { memberAuthMiddleware, requireMember, rateLimiter, limitMax } from '../middleware/index.js';
import type { MemberVariables } from '../middleware/index.js';
import type { MemberInfo } from '../services/member-jwt.js';

// =============================================================================
// MEMBER PLAN CATALOGUE (decision 24)
// =============================================================================
// GET  /                 active plans the member can buy at their branch
// POST /:id/interest     「我有興趣」→ a NEW lead for the front desk (no online purchase)

const app = new Hono<{ Variables: MemberVariables }>();

app.use('*', memberAuthMiddleware);
app.use('*', requireMember);

const PLAN_SELECT = {
  id: membershipPlans.id,
  name: membershipPlans.name,
  planType: membershipPlans.planType,
  description: membershipPlans.description,
  durationMonths: membershipPlans.durationMonths,
  classCounts: membershipPlans.classCounts,
  daysPerCount: membershipPlans.daysPerCount,
  groupSize: membershipPlans.groupSize,
  includesGroupClasses: membershipPlans.includesGroupClasses,
  price: membershipPlans.price,
};

const visiblePlans = (member: MemberInfo) => and(
  eq(membershipPlans.tenantId, member.tenantId),
  eq(membershipPlans.isActive, true),
  or(isNull(membershipPlans.branchId), eq(membershipPlans.branchId, member.branchId)),
);

const notFound = { success: false, error: '方案不存在', code: 'PLAN_NOT_FOUND' } as const;

app.get('/', async (c) => {
  const rows = await db.select(PLAN_SELECT).from(membershipPlans)
    .where(visiblePlans(c.get('member')!))
    .orderBy(sql`${membershipPlans.sort} asc nulls last`, asc(membershipPlans.price), asc(membershipPlans.name));
  return c.json({ success: true, data: rows.map(r => ({ ...r, price: Number(r.price) })) });
});

app.post(
  '/:id/interest',
  rateLimiter({
    windowMs: 60 * 60 * 1000,
    max: limitMax(5),
    keyGenerator: c => `plan:interest:${c.get('member')?.id || 'unknown'}`,
    message: '操作過於頻繁，請稍後再試',
  }),
  async (c) => {
    const memberInfo = c.get('member')!;
    const planId = c.req.param('id');
    if (!z.string().uuid().safeParse(planId).success) return c.json(notFound, 404);

    const [plan] = await db.select({ name: membershipPlans.name }).from(membershipPlans)
      .where(and(eq(membershipPlans.id, planId), visiblePlans(memberInfo))).limit(1);
    if (!plan) return c.json(notFound, 404);

    const [member] = await db.select({
      fullName: members.fullName, phone: members.phone, email: members.email,
      memberCode: members.memberCode, branchId: members.branchId,
    }).from(members).where(and(eq(members.id, memberInfo.id), eq(members.tenantId, memberInfo.tenantId))).limit(1);
    if (!member) return c.json({ success: false, error: '會員不存在', code: 'MEMBER_NOT_FOUND' }, 404);

    const notes = `會員 ${member.memberCode} 對方案「${plan.name}」有興趣`;
    const created = await db.transaction(async (tx) => {
      // Serialise double taps so the dedupe check below sees the first insert
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('plan-interest'), hashtext(${memberInfo.id + planId}))`);
      // Pipeline stage is `leads.status` (what staff edit); `lead_status` is legacy
      const [open] = await tx.select({ id: leads.id }).from(leads).where(and(
        eq(leads.branchId, member.branchId),
        eq(leads.source, 'MEMBER_APP'),
        eq(leads.status, 'NEW'),
        eq(leads.memberId, memberInfo.id),
        sql`${leads.interests} @> ${JSON.stringify([plan.name])}::jsonb`,
      )).limit(1);
      if (open) return false;

      const [lead] = await tx.insert(leads).values({
        fullName: member.fullName,
        phone: member.phone,
        email: member.email,
        branchId: member.branchId,
        memberId: memberInfo.id,
        source: 'MEMBER_APP',
        sourceDetail: '會員 App 方案目錄',
        status: 'NEW',
        leadStatus: 'NEW',
        interests: [plan.name],
        notes,
      }).returning({ id: leads.id });
      await tx.insert(leadActivities).values({
        leadId: lead.id, tenantId: memberInfo.tenantId, activityType: 'NOTE', content: notes, createdBy: null,
      });
      return true;
    });

    return c.json({ success: true, data: { created } }, created ? 201 : 200);
  },
);

export default app;
