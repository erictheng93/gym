import { Hono } from 'hono';
import { z } from 'zod';
import { and, eq, gte, lte } from 'drizzle-orm';
import { db, coachAvailability, coachTimeOff, employees, members, ptSessions } from '../db/index.js';
import { coachAuthMiddleware, requireCoach, type CoachVariables } from '../middleware/index.js';
import { bookPtSession, cancelPtSession, markPtAttendance, openSlots } from '../services/personal-training.js';
import type { DbTransaction } from '../services/contract-payment.js';
import { zValidator } from '../utils/member-validator.js';
import { addDays, localToday } from '../utils/report-dates.js';

const app = new Hono<{ Variables: CoachVariables }>();
app.use('*', coachAuthMiddleware, requireCoach);
const time = z.string().regex(/^(?:[01]\d|2[0-3]):(?:00|30)$/, '開始時間須以半小時為單位');
const weekly = z.array(z.object({ dayOfWeek: z.number().int().min(0).max(6), startTime: time,
  endTime: z.union([time, z.literal('24:00')]) })).max(168).refine(rows => {
  const sorted = [...rows].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime));
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  return sorted.every((row, i) => minutes(row.endTime) - minutes(row.startTime) >= 60 &&
    (sorted[i - 1]?.dayOfWeek !== row.dayOfWeek || sorted[i - 1]!.endTime <= row.startTime));
}, '每段至少 60 分鐘，同一天的時段不可重疊');
const dateRange = z.object({ from: z.iso.date(), to: z.iso.date() }).refine(q => q.from <= q.to, '結束日期不可早於開始日期');
const dateBody = z.object({ date: z.iso.date() });
const idParam = z.object({ id: z.uuid() });
const lockCoach = (tx: DbTransaction, coachId: string) => tx.select({ id: employees.id })
  .from(employees).where(eq(employees.id, coachId)).for('no key update');

app.get('/availability', async c => {
  const coach = c.get('coach')!;
  const [hours, days] = await Promise.all([
    db.select({ dayOfWeek: coachAvailability.dayOfWeek, startTime: coachAvailability.startTime, endTime: coachAvailability.endTime })
      .from(coachAvailability).where(and(eq(coachAvailability.tenantId, coach.tenantId), eq(coachAvailability.coachId, coach.id)))
      .orderBy(coachAvailability.dayOfWeek, coachAvailability.startTime),
    db.select({ date: coachTimeOff.offDate }).from(coachTimeOff)
      .where(and(eq(coachTimeOff.tenantId, coach.tenantId), eq(coachTimeOff.coachId, coach.id))).orderBy(coachTimeOff.offDate),
  ]);
  return c.json({ success: true, data: {
    weekly: hours.map(h => ({ ...h, startTime: h.startTime.slice(0, 5), endTime: h.endTime.slice(0, 5) })),
    timeOff: days.map(d => d.date),
  } });
});

app.put('/availability', zValidator('json', z.object({ weekly })), async c => {
  const coach = c.get('coach')!;
  const rows = c.req.valid('json').weekly;
  await db.transaction(async tx => {
    await lockCoach(tx, coach.id);
    await tx.delete(coachAvailability).where(and(eq(coachAvailability.coachId, coach.id), eq(coachAvailability.tenantId, coach.tenantId)));
    if (rows.length) await tx.insert(coachAvailability).values(rows.map(r => ({ ...r, coachId: coach.id, tenantId: coach.tenantId })));
  });
  return c.json({ success: true });
});

app.post('/time-off', zValidator('json', dateBody), async c => {
  const coach = c.get('coach')!;
  await db.transaction(async tx => {
    await lockCoach(tx, coach.id);
    await tx.insert(coachTimeOff).values({ coachId: coach.id, tenantId: coach.tenantId, offDate: c.req.valid('json').date }).onConflictDoNothing();
  });
  return c.json({ success: true });
});
app.delete('/time-off/:date', zValidator('param', dateBody), async c => {
  const coach = c.get('coach')!;
  await db.transaction(async tx => tx.delete(coachTimeOff).where(and(eq(coachTimeOff.tenantId, coach.tenantId), eq(coachTimeOff.coachId, coach.id),
    eq(coachTimeOff.offDate, c.req.valid('param').date))));
  return c.json({ success: true });
});

app.get('/slots', zValidator('query', dateRange.refine(q => q.to <= addDays(q.from, 13), '一次最多查詢 14 天')), async c => {
  const coach = c.get('coach')!;
  const data = await db.transaction(tx => openSlots(tx, { tenantId: coach.tenantId, coachId: coach.id, ...c.req.valid('query') }));
  return c.json({ success: true, data });
});

app.get('/sessions', zValidator('query', z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() })), async c => {
  const coach = c.get('coach')!;
  const { from = localToday(), to = addDays(from, 6) } = c.req.valid('query');
  if (to < from) return c.json({ success: false, error: '結束日期不可早於開始日期' }, 400);
  const data = await db.select({ id: ptSessions.id, memberId: members.id, memberName: members.fullName,
    sessionDate: ptSessions.sessionDate, startTime: ptSessions.startTime, endTime: ptSessions.endTime,
    status: ptSessions.status, attendanceCorrectedAt: ptSessions.attendanceCorrectedAt }).from(ptSessions)
    .innerJoin(members, eq(members.id, ptSessions.memberId)).where(and(eq(ptSessions.tenantId, coach.tenantId),
      eq(ptSessions.coachId, coach.id), gte(ptSessions.sessionDate, from), lte(ptSessions.sessionDate, to)))
    .orderBy(ptSessions.sessionDate, ptSessions.startTime);
  return c.json({ success: true, data });
});

app.post('/sessions', zValidator('json', z.object({ memberId: z.uuid(), sessionDate: z.iso.date(), startTime: time, contractId: z.uuid().optional() })), async c => {
  const coach = c.get('coach')!;
  const input = c.req.valid('json');
  const result = await db.transaction(tx => bookPtSession(tx, { ...input, coachId: coach.id, tenantId: coach.tenantId, bookedBy: 'COACH' }));
  if (!result.ok) return c.json({ success: false, error: result.error, code: result.code }, result.status);
  return c.json({ success: true, data: result.session }, 201);
});

app.post('/sessions/:id/attendance', zValidator('param', idParam), zValidator('json', z.object({ attended: z.boolean() })), async c => {
  const coach = c.get('coach')!;
  const result = await db.transaction(tx => markPtAttendance(tx, c.req.valid('param').id, { coachId: coach.id, attended: c.req.valid('json').attended }));
  if (!result.ok) return c.json({ success: false, code: result.code, error: result.error }, result.status);
  return c.json({ success: true, data: result.session });
});

app.post('/sessions/:id/cancel', zValidator('param', idParam), zValidator('json', z.object({ reason: z.string().trim().max(500).optional() })), async c => {
  const coach = c.get('coach')!;
  const result = await db.transaction(tx => cancelPtSession(tx, c.req.valid('param').id, {
    by: 'COACH', actorId: coach.id, reason: c.req.valid('json').reason, enforceDeadline: false,
  }));
  if (!result.ok) return c.json({ success: false, code: result.code, error: result.error }, result.status);
  return c.json({ success: true, data: result.session });
});

export default app;
