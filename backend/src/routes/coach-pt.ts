import { Hono } from 'hono';
import { z } from 'zod';
import { and, eq, gte, lte } from 'drizzle-orm';
import { db, branches, classRecords, coachAvailability, coachTimeOff, members, ptSessions } from '../db/index.js';
import { coachAuthMiddleware, requireCoach, type CoachVariables } from '../middleware/index.js';
import {
  bookPtGroup, bookRecurringPt, cancelPtSessions, COACH_PT_HORIZON_DAYS, localTime, lockedSession,
  markPtAttendance, notifyPtScheduleChanged, openSlots, ptGroupCount, signPtAttendance, weeklyHours,
} from '../services/personal-training.js';
import { correctionReason } from '../services/booking.js';
import { classRecordSchema, decryptHealthText, saveClassRecord } from '../services/class-record.js';
import { runPreviewable } from '../services/preview.js';
import { lockCoach, teachableBranches } from '../services/branch-memberships.js';
import { CHECKIN_QR_TTL_SECONDS, signPtQrToken } from '../services/checkin-qr.js';
import { zValidator } from '../utils/member-validator.js';
import { addDays, localToday } from '../utils/report-dates.js';

const app = new Hono<{ Variables: CoachVariables }>();
app.use('*', coachAuthMiddleware, requireCoach);
const time = z.string().regex(/^(?:[01]\d|2[0-3]):(?:00|30)$/, '開始時間須以半小時為單位');
const branchId = z.uuid().toLowerCase().optional();
const weekly = z.array(z.object({ branchId, dayOfWeek: z.number().int().min(0).max(6), startTime: time,
  endTime: z.union([time, z.literal('24:00')]) })).max(168).refine(rows => {
  const sorted = [...rows].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime));
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  return sorted.every((row, i) => minutes(row.endTime) - minutes(row.startTime) >= 60 &&
    (sorted[i - 1]?.dayOfWeek !== row.dayOfWeek || sorted[i - 1]!.endTime <= row.startTime));
}, '每段至少 60 分鐘，同一天的時段不可重疊');
const dateRange = z.object({ from: z.iso.date(), to: z.iso.date() }).refine(q => q.from <= q.to, '結束日期不可早於開始日期');
const dateBody = z.object({ date: z.iso.date() });
const idParam = z.object({ id: z.uuid() });

app.get('/availability', async c => {
  const coach = c.get('coach')!;
  const [hours, options, days] = await Promise.all([
    weeklyHours(db, coach.tenantId, coach.id),
    teachableBranches(db, coach.tenantId, coach.id),
    db.select({ date: coachTimeOff.offDate }).from(coachTimeOff)
      .where(and(eq(coachTimeOff.tenantId, coach.tenantId), eq(coachTimeOff.coachId, coach.id))).orderBy(coachTimeOff.offDate),
  ]);
  return c.json({ success: true, data: {
    weekly: hours.map(h => ({ ...h, startTime: h.startTime.slice(0, 5), endTime: h.endTime.slice(0, 5) })),
    timeOff: days.map(d => d.date), branches: options,
  } });
});

app.put('/availability', zValidator('json', z.object({ weekly })), async c => {
  const coach = c.get('coach')!;
  const rows = c.req.valid('json').weekly;
  return db.transaction(async tx => {
    await lockCoach(tx, coach.id);
    const options = await teachableBranches(tx, coach.tenantId, coach.id);
    const mainId = options[0]?.id;
    if (!mainId) return c.json({ success: false, error: '教練目前不可在此分店授課' }, 400);
    const old = await weeklyHours(tx, coach.tenantId, coach.id);
    // A legacy client cannot distinguish main hours from retained hours at another branch.
    if ((options.length > 1 || old.some(h => h.branchId !== mainId)) && rows.some(r => !r.branchId)) {
      return c.json({ success: false, error: '請重新整理後再儲存' }, 400);
    }
    const next = rows.map(r => ({ ...r, branchId: r.branchId ?? mainId }));
    for (const row of next) {
      if (options.some(b => b.id === row.branchId)) continue;
      const retained = old.some(h => h.branchId === row.branchId && h.dayOfWeek === row.dayOfWeek
        && h.startTime.slice(0, 5) === row.startTime && h.endTime.slice(0, 5) === row.endTime);
      if (!retained) return c.json({ success: false, error: '教練目前不可在此分店授課' }, 400);
    }

    await tx.delete(coachAvailability).where(and(eq(coachAvailability.coachId, coach.id), eq(coachAvailability.tenantId, coach.tenantId)));
    if (next.length) await tx.insert(coachAvailability).values(next.map(({ branchId, ...r }) => ({
      ...r, coachId: coach.id, tenantId: coach.tenantId, teachingBranchId: branchId === mainId ? null : branchId,
    })));
    // Only notify sessions pushed outside their original branch's hours by this edit.
    const fits = (periods: typeof next, s: typeof ptSessions.$inferSelect) => periods.some(p =>
      p.branchId === s.branchId && p.dayOfWeek === new Date(s.sessionDate).getUTCDay() &&
      p.startTime.slice(0, 5) <= s.startTime.slice(0, 5) && s.endTime.slice(0, 5) <= p.endTime.slice(0, 5));
    const booked = await tx.select().from(ptSessions).where(and(eq(ptSessions.tenantId, coach.tenantId), eq(ptSessions.coachId, coach.id),
      eq(ptSessions.status, 'BOOKED'), gte(ptSessions.sessionDate, localToday())));
    const affectedSessions = await notifyPtScheduleChanged(tx, booked.filter(s => fits(old, s) && !fits(next, s)));
    return c.json({ success: true, data: { affectedSessions } });
  });
});

app.post('/time-off', zValidator('json', dateBody), async c => {
  const coach = c.get('coach')!;
  const { date } = c.req.valid('json');
  const affectedSessions = await db.transaction(async tx => {
    await lockCoach(tx, coach.id);
    const inserted = await tx.insert(coachTimeOff).values({ coachId: coach.id, tenantId: coach.tenantId, offDate: date }).onConflictDoNothing().returning();
    if (!inserted.length) return 0;
    return notifyPtScheduleChanged(tx, await tx.select().from(ptSessions).where(and(eq(ptSessions.tenantId, coach.tenantId),
      eq(ptSessions.coachId, coach.id), eq(ptSessions.status, 'BOOKED'), eq(ptSessions.sessionDate, date))));
  });
  return c.json({ success: true, data: { affectedSessions } });
});
app.delete('/time-off/:date', zValidator('param', dateBody), async c => {
  const coach = c.get('coach')!;
  await db.transaction(async tx => tx.delete(coachTimeOff).where(and(eq(coachTimeOff.tenantId, coach.tenantId), eq(coachTimeOff.coachId, coach.id),
    eq(coachTimeOff.offDate, c.req.valid('param').date))));
  return c.json({ success: true });
});

app.get('/slots', zValidator('query', dateRange.refine(q => q.to <= addDays(q.from, 13), '一次最多查詢 14 天')), async c => {
  const coach = c.get('coach')!;
  const data = await db.transaction(tx => openSlots(tx, {
    tenantId: coach.tenantId, coachId: coach.id, ...c.req.valid('query'), horizonDays: COACH_PT_HORIZON_DAYS,
  }));
  return c.json({ success: true, data });
});

app.get('/sessions', zValidator('query', z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() })), async c => {
  const coach = c.get('coach')!;
  const { from = localToday(), to = addDays(from, 6) } = c.req.valid('query');
  if (to < from) return c.json({ success: false, error: '結束日期不可早於開始日期' }, 400);
  const data = await db.select({ id: ptSessions.id, branchName: branches.name, memberId: members.id, memberName: members.fullName,
    groupId: ptSessions.groupId, groupSize: ptSessions.groupSize, groupCount: ptGroupCount,
    sessionDate: ptSessions.sessionDate, startTime: ptSessions.startTime, endTime: ptSessions.endTime,
    status: ptSessions.status, attendanceCorrectedAt: ptSessions.attendanceCorrectedAt, attendanceMethod: ptSessions.attendanceMethod }).from(ptSessions)
    .innerJoin(branches, and(eq(branches.id, ptSessions.branchId), eq(branches.tenantId, coach.tenantId)))
    .innerJoin(members, eq(members.id, ptSessions.memberId)).where(and(eq(ptSessions.tenantId, coach.tenantId),
      eq(ptSessions.coachId, coach.id), gte(ptSessions.sessionDate, from), lte(ptSessions.sessionDate, to)))
    .orderBy(ptSessions.sessionDate, ptSessions.startTime);
  return c.json({ success: true, data });
});

const lesson = z.object({
  branchId,
  memberId: z.uuid().toLowerCase(),
  partnerIds: z.array(z.uuid().toLowerCase()).max(3).default([]),
  groupSize: z.number().int().min(1).max(4).optional(),
  startTime: time,
  contractId: z.uuid().optional(),
});
const uniqueMembers = ({ memberId, partnerIds }: z.infer<typeof lesson>) =>
  new Set([memberId, ...partnerIds]).size === 1 + partnerIds.length;
const singleBody = lesson.extend({ sessionDate: z.iso.date(), groupId: z.uuid().toLowerCase().optional() })
  .refine(uniqueMembers, '學員不可重複')
  .refine(d => d.partnerIds.length < (d.groupSize ?? (d.groupId ? 4 : 1)), '學員人數超過上課人數');
const recurringBody = lesson.extend({
  dates: z.array(z.iso.date()).min(2, '一次請選擇 2 到 24 個日期').max(24, '一次請選擇 2 到 24 個日期'),
  preview: z.boolean().default(false),
}).refine(uniqueMembers, '學員不可重複')
  .refine(d => d.partnerIds.length < (d.groupSize ?? 1), '學員人數超過上課人數')
  .refine(d => new Set(d.dates).size === d.dates.length, '日期不可重複')
  .refine(d => new Set(d.dates.map(day => new Date(day).getUTCDay())).size === 1, '所有日期須為同一星期幾');

app.post('/sessions/recurring', zValidator('json', recurringBody), async c => {
  const coach = c.get('coach')!;
  const input = c.req.valid('json');
  const today = localToday();
  const maxDate = addDays(today, COACH_PT_HORIZON_DAYS);
  if (input.dates.some(d => d < today || d > maxDate)) {
    return c.json({ success: false, code: 'INVALID_DATE', error: `日期須介於今天至 ${COACH_PT_HORIZON_DAYS} 天內` }, 400);
  }
  const result = await runPreviewable(input.preview, tx => bookRecurringPt(tx, {
    tenantId: coach.tenantId, coachId: coach.id, memberId: input.memberId,
    groupSize: input.groupSize ?? 1, partnerIds: input.partnerIds,
    startTime: input.startTime, dates: input.dates, branchId: input.branchId, contractId: input.contractId,
  }));
  if (!result.ok) return c.json({ success: false, code: result.code, error: result.error }, result.status);
  const data = {
    created: result.created.map(s => ({ id: s.id, date: s.sessionDate })),
    skipped: result.skipped,
  };
  if (input.preview) return c.json({ success: true, data }, 200);
  if (!data.created.length) {
    return c.json({ success: false, code: 'ALL_SKIPPED', error: '沒有可預約的日期', data }, 409);
  }
  return c.json({ success: true, data }, 201);
});

app.post('/sessions', zValidator('json', singleBody), async c => {
  const coach = c.get('coach')!;
  const { memberId, partnerIds, groupSize = 1, ...input } = c.req.valid('json');
  return db.transaction(async tx => {
    const result = await bookPtGroup(tx, {
      ...input, coachId: coach.id, tenantId: coach.tenantId, memberIds: [memberId, ...partnerIds], groupSize,
    });
    if (!result.ok) return c.json({ success: false, error: result.error, code: result.code }, result.status);
    const session = result.sessions[0]!;
    const [row] = await tx.select({ groupCount: ptGroupCount }).from(ptSessions).where(eq(ptSessions.id, session.id));
    return c.json({ success: true, data: { ...session, groupCount: row!.groupCount } }, 201);
  });
});

app.post('/sessions/:id/attendance', zValidator('param', idParam), zValidator('json', z.object({ attended: z.boolean(), reason: correctionReason })), async c => {
  const coach = c.get('coach')!;
  const result = await db.transaction(tx => markPtAttendance(tx, c.req.valid('param').id, { coachId: coach.id, ...c.req.valid('json') }));
  if (!result.ok) return c.json({ success: false, code: result.code, error: result.error }, result.status);
  // Coaches do not see what a lesson is worth.
  const { recognizedAmount: _, ...session } = result.session;
  return c.json({ success: true, data: session });
});

const coordinate = z.number().min(0).max(4096);
const signatureBody = z.object({
  strokes: z.array(z.array(z.strictObject({ x: coordinate, y: coordinate })).min(1)).min(1).max(200)
    .refine(strokes => strokes.reduce((total, stroke) => total + stroke.length, 0) <= 5000, '簽名過長，請清除後重簽')
    .refine(strokes => strokes.flat().some(({ x, y }) => x !== strokes[0]?.[0]?.x || y !== strokes[0]?.[0]?.y), '簽名空白，請重新簽名'),
});

app.post('/sessions/:id/signature', zValidator('param', idParam), zValidator('json', signatureBody), async c => {
  const coach = c.get('coach')!;
  const result = await db.transaction(tx => signPtAttendance(tx, c.req.valid('param').id, { coachId: coach.id, ...c.req.valid('json') }));
  if (!result.ok) return c.json({ success: false, code: result.code, error: result.error }, result.status);
  const { recognizedAmount: _, ...session } = result.session;
  return c.json({ success: true, data: { ...session, alreadyAttended: result.alreadyAttended } });
});

function formatRecord(row: typeof classRecords.$inferSelect) {
  const record = decryptHealthText(row);
  return { warmup: record.warmupContent, main: record.mainContent, cooldown: record.cooldownContent,
    member_condition: record.memberCondition, coach_notes: record.coachNotes, next_plan: record.nextPlan };
}

app.get('/sessions/:id/record', zValidator('param', idParam), async c => {
  const coach = c.get('coach')!;
  const [row] = await db.select({ record: classRecords }).from(ptSessions).leftJoin(classRecords, eq(classRecords.ptSessionId, ptSessions.id))
    .where(and(eq(ptSessions.id, c.req.valid('param').id), eq(ptSessions.tenantId, coach.tenantId), eq(ptSessions.coachId, coach.id)));
  if (!row) return c.json({ success: false, code: 'NOT_FOUND', error: '教練課預約不存在' }, 404);
  return c.json({ success: true, data: row.record && formatRecord(row.record) });
});

/** Omitted fields keep their value; an empty string clears one. Attendance, credits and revenue are never touched. */
app.put('/sessions/:id/record', zValidator('param', idParam), zValidator('json', classRecordSchema), async c => {
  const coach = c.get('coach')!;
  return db.transaction(async tx => {
    const session = (await lockedSession(tx, c.req.valid('param').id))?.session;
    if (session?.coachId !== coach.id || session.tenantId !== coach.tenantId) {
      return c.json({ success: false, code: 'NOT_FOUND', error: '教練課預約不存在' }, 404);
    }
    if (session.status === 'CANCELLED' || session.status === 'NO_SHOW') {
      return c.json({ success: false, code: 'INVALID_STATUS', error: '已取消或未到的課不能寫執課紀錄' }, 400);
    }
    if (Date.now() < localTime(session.sessionDate, session.startTime)) {
      return c.json({ success: false, code: 'NOT_STARTED', error: '課程開始後才能寫執課紀錄' }, 400);
    }
    const record = await saveClassRecord(tx, { ptSessionId: session.id }, c.req.valid('json'),
      { coachId: coach.id, classDate: session.sessionDate });
    return c.json({ success: true, data: formatRecord(record) });
  });
});

const cancelBody = z.object({
  reason: z.string().trim().max(500).optional(),
  following: z.boolean().default(false),
  wholeGroup: z.boolean().default(false),
  preview: z.boolean().default(false),
});

app.post('/sessions/:id/cancel', zValidator('param', idParam), zValidator('json', cancelBody), async c => {
  const coach = c.get('coach')!;
  const body = c.req.valid('json');
  const result = await runPreviewable(body.preview, tx => cancelPtSessions(tx, c.req.valid('param').id, {
    by: 'COACH', actorId: coach.id, tenantId: coach.tenantId, reason: body.reason, following: body.following, wholeGroup: body.wholeGroup,
  }));
  if (!result.ok) return c.json({ success: false, code: result.code, error: result.error }, result.status);
  return c.json({ success: true, data: { ...result.session, dates: [...new Set(result.sessions.map(s => s.sessionDate))], affected: result.sessions.length } });
});

app.get('/sessions/:id/qr-token', zValidator('param', idParam), async c => {
  const coach = c.get('coach')!;
  const { id } = c.req.valid('param');
  const [session] = await db.select({ status: ptSessions.status }).from(ptSessions)
    .where(and(eq(ptSessions.id, id), eq(ptSessions.tenantId, coach.tenantId), eq(ptSessions.coachId, coach.id)));
  if (!session) return c.json({ success: false, code: 'NOT_FOUND', error: '教練課預約不存在' }, 404);
  if (session.status !== 'BOOKED') return c.json({ success: false, code: 'INVALID_STATUS', error: '只有已預約的教練課可以顯示簽到 QR' }, 400);
  const { token, expiresAt } = signPtQrToken({ sessionId: id, tenantId: coach.tenantId });
  return c.json({ success: true, data: { token, expiresAt, ttlSeconds: CHECKIN_QR_TTL_SECONDS } });
});

export default app;
