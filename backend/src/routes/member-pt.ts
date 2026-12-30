import { Hono } from 'hono';
import { z } from 'zod';
import { and, eq, gte, inArray } from 'drizzle-orm';
import { db, branches, coachAvailability, contracts, employees, jobTitles, ptSessions } from '../db/index.js';
import { memberAuthMiddleware, requireMember, rateLimiter, type MemberVariables } from '../middleware/index.js';
import { COACH_JOB_TITLES } from '../services/coach-jwt.js';
import { canTeachAt, memberBranchIds } from '../services/branch-memberships.js';
import { teachingBranch, bookPtSession, cancelPtSession, getPtGroup, joinPtGroup, openSlots, ptGroupCount,
  slotRevision, scanPtAttendance } from '../services/personal-training.js';
import { verifyPtQrToken } from '../services/checkin-qr.js';
import { mobilePhoneSchema } from '../services/member-phone.js';
import { invitePartner, openInvites } from '../services/pt-invites.js';
import { pushService } from '../services/push.js';
import { errorForLog } from '../utils/error-log.js';
import { getSystemSettings } from '../services/system-settings.js';
import { addDays, localToday } from '../utils/report-dates.js';
import { zValidator } from '../utils/member-validator.js';

const app = new Hono<{ Variables: MemberVariables }>();
app.use('*', memberAuthMiddleware, requireMember);

function availableCoaches(tenantId: string, branchIds: string[], coachId?: string) {
  return db.selectDistinct({ id: employees.id, name: employees.fullName }).from(employees)
    .innerJoin(jobTitles, eq(jobTitles.id, employees.jobTitleId))
    .innerJoin(coachAvailability, and(eq(coachAvailability.coachId, employees.id), eq(coachAvailability.tenantId, employees.tenantId)))
    .where(and(eq(employees.status, 'ACTIVE'), eq(employees.tenantId, tenantId),
      inArray(teachingBranch, branchIds), canTeachAt(teachingBranch),
      inArray(jobTitles.code, COACH_JOB_TITLES), coachId ? eq(employees.id, coachId) : undefined))
    .orderBy(employees.fullName, employees.id);
}

app.get('/coaches', async c => {
  const member = c.get('member')!;
  const ids = await memberBranchIds(db, member.tenantId, member.id);
  return c.json({ success: true, data: await availableCoaches(member.tenantId, ids) });
});

const slotRange = z.object({ from: z.iso.date(), to: z.iso.date() }).refine(
  q => q.to >= q.from && Date.parse(q.to) - Date.parse(q.from) <= 13 * 86_400_000,
  '一次最多查詢連續 14 天',
);
app.get('/coaches/:coachId/slots', zValidator('param', z.object({ coachId: z.uuid() })), zValidator('query', slotRange), async c => {
  const member = c.get('member')!;
  const { coachId } = c.req.valid('param');
  const ids = await memberBranchIds(db, member.tenantId, member.id);
  if (!(await availableCoaches(member.tenantId, ids, coachId)).length) return c.json({ success: false, error: '找不到可預約的教練' }, 404);
  const slots = await openSlots(db, { coachId, tenantId: member.tenantId, ...c.req.valid('query') });
  const data = slots.filter(slot => ids.includes(slot.branchId)).map(slot => ({ ...slot, slotRevision: slotRevision(coachId, slot) }));
  return c.json({ success: true, data });
});

app.get('/sessions', async c => {
  const member = c.get('member')!;
  const [{ bookingSettings }, sessions] = await Promise.all([
    getSystemSettings(member.tenantId),
    db.select({ id: ptSessions.id, branchName: branches.name, coachName: employees.fullName, sessionDate: ptSessions.sessionDate,
      groupId: ptSessions.groupId, groupSize: ptSessions.groupSize, groupCount: ptGroupCount,
      startTime: ptSessions.startTime, endTime: ptSessions.endTime, status: ptSessions.status, createdAt: ptSessions.createdAt,
    }).from(ptSessions).innerJoin(employees, eq(employees.id, ptSessions.coachId))
      .innerJoin(branches, and(eq(branches.id, ptSessions.branchId), eq(branches.tenantId, member.tenantId)))
      .where(and(eq(ptSessions.memberId, member.id), eq(ptSessions.tenantId, member.tenantId), gte(ptSessions.sessionDate, addDays(localToday(), -30))))
      .orderBy(ptSessions.sessionDate, ptSessions.startTime),
  ]);
  return c.json({ success: true, data: sessions.map(s => ({ ...s, cancelBeforeHours: bookingSettings.cancelBeforeHours })) });
});

const bookingLimit = rateLimiter({ windowMs: 60_000, max: 10, keyGenerator: c => c.get('member').id });
const groupParam = zValidator('param', z.object({ groupId: z.uuid().toLowerCase() }));

app.get('/invites', async c => {
  const member = c.get('member')!;
  return c.json({ success: true, data: await openInvites(db, { tenantId: member.tenantId, memberId: member.id }) });
});

app.post('/groups/:groupId/invite', rateLimiter({ windowMs: 3_600_000, max: 10, keyGenerator: c => c.get('member').id }),
  groupParam, zValidator('json', z.object({ phone: mobilePhoneSchema })), async c => {
    const member = c.get('member')!;
    const result = await db.transaction(tx => invitePartner(tx, {
      tenantId: member.tenantId, memberId: member.id, ...c.req.valid('param'), ...c.req.valid('json'),
    }));
    if (!result.ok) return c.json({ success: false, code: result.code, error: result.error }, result.status);
    if (result.notice) {
      const { memberId, title, message, url } = result.notice;
      void pushService.sendToMember(memberId, { title, body: message, data: { url } })
        .catch(error => console.error('[PT] Invitation push failed', errorForLog(error)));
    }
    return c.json({ success: true, message: '若對方是本館會員，會收到通知' }, 202);
  });

app.post('/sessions', bookingLimit,
  zValidator('json', z.object({ coachId: z.uuid().toLowerCase(), sessionDate: z.iso.date(), startTime: z.string().regex(/^(?:[01]\d|2[0-3]):(?:00|30)$/),
    groupSize: z.number().int().min(1).max(4).default(1), groupId: z.never().optional(),
    slotRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(), contractId: z.uuid().optional() })), async c => {
    const member = c.get('member')!;
    const { groupSize, ...booking } = c.req.valid('json');
    const result = await db.transaction(tx => bookPtSession(tx, {
      ...booking, tenantId: member.tenantId, memberId: member.id, bookedBy: 'MEMBER',
      group: groupSize > 1 ? { id: crypto.randomUUID(), size: groupSize } : undefined,
    }));
    if (!result.ok) return c.json({ success: false, code: result.code, error: result.error }, result.status);
    const { id, groupId } = result.session;
    return c.json({ success: true, data: groupId ? { id, groupId, groupSize, groupCount: 1 } : { id } }, 201);
  });

app.get('/groups/:groupId', groupParam, async c => {
  const member = c.get('member')!;
  const data = await getPtGroup(db, { ...c.req.valid('param'), tenantId: member.tenantId, memberId: member.id });
  if (!data) return c.json({ success: false, code: 'GROUP_NOT_FOUND', error: '找不到這堂課，可能已取消' }, 404);
  return c.json({ success: true, data });
});

app.post('/groups/:groupId', bookingLimit, groupParam,
  zValidator('json', z.object({ contractId: z.uuid().optional() })), async c => {
    const member = c.get('member')!;
    const result = await db.transaction(tx => joinPtGroup(tx, {
      ...c.req.valid('param'), ...c.req.valid('json'), tenantId: member.tenantId, memberId: member.id,
    }));
    if (!result.ok) return c.json({ success: false, code: result.code, error: result.error }, result.status);
    return c.json({ success: true, data: { id: result.session.id } }, 201);
  });

app.post('/sessions/:id/cancel', zValidator('param', z.object({ id: z.uuid() })), async c => {
  const member = c.get('member')!;
  const result = await db.transaction(tx => cancelPtSession(tx, c.req.valid('param').id, {
    by: 'MEMBER', actorId: member.id, enforceDeadline: true,
  }));
  if (!result.ok) return c.json({ success: false, code: result.code, error: result.error }, result.status);
  return c.json({ success: true, data: { id: result.session.id } });
});

app.post('/attend', rateLimiter({ windowMs: 60_000, max: 10, keyGenerator: c => `pt-attend:${c.get('member').id}` }),
  zValidator('json', z.object({ token: z.string().min(1).max(1000) })), async c => {
    const member = c.get('member')!;
    const verified = verifyPtQrToken(c.req.valid('json').token);
    if (!verified.ok) return c.json({ success: false, code: verified.code,
      error: verified.code === 'QR_EXPIRED' ? 'QR 已過期，請重新掃描' : '無效的 QR' }, 400);
    if (verified.payload.tid !== member.tenantId) return c.json({ success: false, code: 'QR_WRONG_TENANT', error: '此 QR 不屬於您的場館' }, 400);
    const result = await db.transaction(tx => scanPtAttendance(tx, verified.payload.sid, { memberId: member.id }));
    if (!result.ok) return c.json({ success: false, code: result.code, error: result.error }, result.status);
    const [info] = await db.select({ coachName: employees.fullName, remainingCounts: contracts.remainingCounts }).from(employees)
      .innerJoin(contracts, eq(contracts.id, result.session.contractId)).where(eq(employees.id, result.session.coachId));
    return c.json({ success: true, data: { status: 'COMPLETED', alreadyAttended: result.alreadyAttended,
      session: { coachName: info?.coachName, sessionDate: result.session.sessionDate, startTime: result.session.startTime.slice(0, 5) },
      remainingCounts: info?.remainingCounts ?? null } });
  });

export default app;
