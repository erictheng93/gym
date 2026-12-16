import { afterEach, beforeEach, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db, bookings, classSessions, coachAvailability, coachTimeOff, contracts, notifications, ptSessions } from '../src/db/index.js';
import { createBooking } from '../src/services/booking.js';
import { bookPtSession, openSlots } from '../src/services/personal-training.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { coachRequest, cleanupCoachTestFixtures, createCoachTestFixtures, getCoachToken, TEST_BOOKING_ID, TEST_BRANCH_ID,
  TEST_COACH_EMPLOYEE_ID, TEST_COACH_SESSION_ID, TEST_CONTRACT_ID, TEST_COUNT_PLAN_ID, TEST_MEMBER_ID, TEST_SESSION_ID,
  TEST_TENANT_ID } from './helpers.js';

const today = localToday();
const day = addDays(today, 1);
const now = new Date(`${today}T09:00+08:00`);
const dayOfWeek = new Date(day).getUTCDay();
const context = { tenantId: TEST_TENANT_ID, coachId: TEST_COACH_EMPLOYEE_ID };
const bookPt = (startTime: string) => db.transaction(tx => bookPtSession(tx, { ...context, memberId: TEST_MEMBER_ID,
  sessionDate: day, startTime, bookedBy: 'COACH', now }));
const bookGroup = () => createBooking({ tenantId: TEST_TENANT_ID, branchIds: [TEST_BRANCH_ID], sessionId: TEST_SESSION_ID, memberId: TEST_MEMBER_ID });
const insertPt = async (startTime: string, endTime: string, sessionDate = day) => (await db.insert(ptSessions).values({ ...context,
  memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID, branchId: TEST_BRANCH_ID, sessionDate, startTime, endTime, bookedBy: 'COACH' }).returning())[0]!;
const changeNotices = () => db.select().from(notifications).where(and(eq(notifications.tenantId, TEST_TENANT_ID),
  eq(notifications.notificationType, 'pt_schedule_changed')));
let token: string;
const req = async (path: string, method: string, data: unknown) => coachRequest('/api/coach/pt' + path, {
  token, method, body: JSON.stringify(data) });

beforeEach(async () => {
  await createCoachTestFixtures();
  token ??= await getCoachToken();
  await db.update(contracts).set({ planId: TEST_COUNT_PLAN_ID, remainingCounts: 5 }).where(eq(contracts.id, TEST_CONTRACT_ID));
  await db.insert(coachAvailability).values({ ...context, dayOfWeek, startTime: '00:00', endTime: '12:00' });
});
afterEach(async () => {
  await db.delete(notifications).where(eq(notifications.tenantId, TEST_TENANT_ID));
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
  await db.delete(bookings).where(eq(bookings.sessionId, TEST_SESSION_ID));
  await cleanupCoachTestFixtures();
});

it('refuses personal training over a group booking, including one that crosses midnight, and allows adjacent times', async () => {
  await db.update(classSessions).set({ sessionDate: day, startTime: '09:30', endTime: '10:30' }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
  expect(await bookPt('09:00')).toMatchObject({ ok: false, status: 409, code: 'MEMBER_OVERLAP', error: '學員在此時段已有團課' });
  expect(await bookPt('10:30')).toMatchObject({ ok: true });
  expect(await bookPt('08:30')).toMatchObject({ ok: true });
  await db.update(classSessions).set({ sessionDate: today, startTime: '23:30', endTime: '00:30' }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
  expect(await bookPt('00:00')).toMatchObject({ code: 'MEMBER_OVERLAP' });
  await db.update(bookings).set({ bookingStatus: 'CANCELLED' }).where(eq(bookings.id, TEST_BOOKING_ID));
  // The fixture coach teaches this class too.
  expect(await bookPt('00:00')).toMatchObject({ ok: false, status: 409, code: 'SLOT_TAKEN', error: '教練在此時段有團課' });
  await db.update(classSessions).set({ sessionStatus: 'CANCELLED' }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
  expect(await bookPt('00:00')).toMatchObject({ ok: true });
});

it('refuses a group class over a booked personal training session and allows adjacent times', async () => {
  const pt = await insertPt('09:30', '10:30');
  expect(await bookGroup()).toMatchObject({ ok: false, status: 400, error: '此課程與已預約的教練課時間重疊' });
  // Checking in early completes the lesson; it still holds the slot.
  await db.update(ptSessions).set({ status: 'COMPLETED' }).where(eq(ptSessions.id, pt.id));
  expect(await bookGroup()).toMatchObject({ ok: false, status: 400, error: '此課程與已預約的教練課時間重疊' });
  await db.update(ptSessions).set({ status: 'CANCELLED' }).where(eq(ptSessions.id, pt.id));
  await insertPt('09:00', '10:00');
  expect(await bookGroup()).toMatchObject({ ok: true });
});

it('keeps bookings on a new day off and notifies member and coach once', async () => {
  const pt = await insertPt('09:00', '10:00');
  const res = await req('/time-off', 'POST', { date: day });
  expect(await res.json()).toEqual({ success: true, data: { affectedSessions: 1 } });
  expect((await db.select().from(ptSessions).where(eq(ptSessions.id, pt.id)))[0]!.status).toBe('BOOKED');
  const notices = await changeNotices();
  expect(notices.map(n => n.targetMemberId ?? n.targetEmployeeId).sort()).toEqual([TEST_MEMBER_ID, TEST_COACH_EMPLOYEE_ID].sort());
  expect(notices.find(n => n.targetMemberId)).toMatchObject({ title: '教練課時段異動', referenceId: pt.id,
    message: `教練已調整 ${day} 的可約時間，您 09:00 的教練課仍保留；如需更改請聯絡教練或取消預約。` });
  expect(notices.find(n => n.targetEmployeeId)?.message).toBe(`${day} 09:00 的教練課仍保留，如不上課請取消預約。`);
  expect(await (await req('/time-off', 'POST', { date: day })).json()).toEqual({ success: true, data: { affectedSessions: 0 } });
  expect(await changeNotices()).toHaveLength(2);
  await db.delete(coachTimeOff).where(eq(coachTimeOff.tenantId, TEST_TENANT_ID));
});

it('notifies only sessions that fall out of narrowed weekly hours', async () => {
  await insertPt('08:00', '09:00');
  const dropped = await insertPt('11:00', '12:00');
  await insertPt('13:00', '14:00');
  await insertPt('11:00', '12:00', addDays(day, -7));
  const res = await req('/availability', 'PUT', { weekly: [{ dayOfWeek, startTime: '08:00', endTime: '10:00' }] });
  expect(await res.json()).toEqual({ success: true, data: { affectedSessions: 1 } });
  const notices = await changeNotices();
  expect(notices).toHaveLength(2);
  expect(notices.every(n => n.referenceId === dropped.id)).toBe(true);
});

it('does not offer slots over a group class the coach teaches, including one that crosses midnight', async () => {
  const starts = async () => (await openSlots(db, { ...context, from: day, to: day, now })).map(slot => slot.startTime);
  await db.update(classSessions).set({ sessionDate: day, startTime: '09:30', endTime: '10:30' }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
  expect(await starts()).toEqual(expect.arrayContaining(['08:30', '10:30']));
  expect(await starts()).not.toEqual(expect.arrayContaining(['09:00']));
  expect(await starts()).not.toEqual(expect.arrayContaining(['10:00']));
  await db.update(classSessions).set({ sessionDate: today, startTime: '23:30', endTime: '00:30' }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
  expect((await starts()).slice(0, 2)).toEqual(['00:30', '01:00']);
  await db.update(classSessions).set({ sessionStatus: 'CANCELLED' }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
  expect((await starts())[0]).toBe('00:00');
});
