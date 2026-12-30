import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { bookings, classes, classSessions, contractLogs, contracts, db, members, notifications, ptSessions, tenants } from '../src/db/index.js';
import { runContractExpiryCheck } from '../src/cron/contract-expiry.js';
import { localToday, addDays } from '../src/utils/report-dates.js';
import { createCoachTestFixtures, cleanupCoachTestFixtures, authRequest, coachRequest, memberAuthRequest, getAuthToken, getCoachToken, TEST_BRANCH_ID,
  TEST_COACH_EMPLOYEE_ID, TEST_COUNT_PLAN_ID, TEST_MEMBER_ID, TEST_PLAN_ID, TEST_TENANT_ID } from './helpers.js';

let token: string;
let coachToken: string;
const classIds: string[] = [];
const contractIds: string[] = [];

beforeAll(async () => {
  await createCoachTestFixtures();
  [token, coachToken] = [await getAuthToken(), await getCoachToken()];
});
afterAll(async () => {
  const sessions = db.select({ id: classSessions.id }).from(classSessions).where(inArray(classSessions.classId, classIds));
  await db.delete(bookings).where(inArray(bookings.sessionId, sessions));
  await db.delete(classSessions).where(inArray(classSessions.classId, classIds));
  await db.delete(classes).where(inArray(classes.id, classIds));
  await db.delete(ptSessions).where(inArray(ptSessions.contractId, contractIds));
  await db.delete(contractLogs).where(inArray(contractLogs.contractId, contractIds));
  await db.delete(contracts).where(inArray(contracts.id, contractIds));
  await cleanupCoachTestFixtures();
});

// Taipei wall clock `minutes` from now: [date, 'HH:MM'].
function taipei(minutes: number) {
  const stamp = new Date(Date.now() + minutes * 60_000 + 8 * 3600_000).toISOString();
  return [stamp.slice(0, 10), stamp.slice(11, 16)] as const;
}

// A session `from`..`to` minutes around now on one Taipei day: sessions never cross midnight, so the part containing now is kept.
function span(from: number, to: number) {
  const [start, end, now] = [taipei(from), taipei(to), taipei(0)];
  if (start[0] === end[0]) return [start[0], start[1], end[1]] as const;
  return start[0] < now[0] ? [end[0], '00:00', end[1]] as const : [start[0], start[1], '23:59:59'] as const;
}

async function contract(values: Partial<typeof contracts.$inferInsert> = {}) {
  const [row] = await db.insert(contracts).values({ memberId: TEST_MEMBER_ID, tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID,
    planId: TEST_COUNT_PLAN_ID, contractNo: 'RUN-' + crypto.randomUUID().slice(0, 8), startDate: addDays(localToday(), -10),
    endDate: addDays(localToday(), 30), originalEndDate: addDays(localToday(), 30), status: 'ACTIVE', totalAmount: '500',
    remainingCounts: 4, ...values }).returning();
  contractIds.push(row.id);
  return row;
}

async function booking(contractId: string, fromMinutes: number, toMinutes: number, values: Partial<typeof bookings.$inferInsert> = {},
  sessionDate?: string, times?: [string, string]) {
  const [date, startTime, endTime] = span(fromMinutes, toMinutes);
  // Before 00:44 several running sessions are clipped to 00:00. Give each
  // scenario its own class so their (class, branch, date, start) keys stay distinct.
  const [course] = await db.insert(classes).values({ name: '進行中', maxCapacity: 10, branchId: TEST_BRANCH_ID,
    instructorId: TEST_COACH_EMPLOYEE_ID }).returning();
  classIds.push(course.id);
  const [session] = await db.insert(classSessions).values({ classId: course.id, branchId: TEST_BRANCH_ID, instructorId: TEST_COACH_EMPLOYEE_ID,
    sessionDate: sessionDate ?? date, startTime: times?.[0] ?? startTime, endTime: times?.[1] ?? endTime,
    maxCapacity: 10, currentCount: 1 }).returning();
  const [row] = await db.insert(bookings).values({ sessionId: session.id, memberId: TEST_MEMBER_ID, contractId,
    bookingStatus: 'CONFIRMED', ...values }).returning();
  return row;
}

const status = async (id: string) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];
const balance = async (id: string) => (await db.select().from(contracts).where(eq(contracts.id, id)))[0].remainingCounts;

it('decision 133: a contract with an unmarked lesson in progress is cancelled only after roll call, attended stay charged', async () => {
  const cancelled = await contract();
  const running = await booking(cancelled.id, -30, 30);
  const attended = await booking(cancelled.id, -31, 30, { bookingStatus: 'ATTENDED', countDeducted: true, deductedCounts: 1 });
  const [pDate, pStart, pEnd] = span(-20, 40);
  const [pt] = await db.insert(ptSessions).values({ tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_COACH_EMPLOYEE_ID,
    memberId: TEST_MEMBER_ID, contractId: cancelled.id, sessionDate: pDate, startTime: pStart, endTime: pEnd, bookedBy: 'COACH' }).returning();
  const cancel = async () => (await authRequest('/api/contracts/' + cancelled.id + '/cancel', { token, method: 'POST', body: JSON.stringify({ reason: '解約' }) })).status;
  expect(await cancel()).toBe(409);
  expect(await status(running.id)).toMatchObject({ bookingStatus: 'CONFIRMED' });
  await db.update(bookings).set({ bookingStatus: 'NO_SHOW' }).where(eq(bookings.id, running.id));
  expect(await cancel()).toBe(409); // the personal lesson
  await db.update(ptSessions).set({ status: 'NO_SHOW' }).where(eq(ptSessions.id, pt.id));
  expect(await cancel()).toBe(200);
  expect(await status(attended.id)).toMatchObject({ bookingStatus: 'ATTENDED', countDeducted: true });
  expect(await balance(cancelled.id)).toBe(4);
  expect(await db.select().from(contractLogs).where(and(eq(contractLogs.contractId, cancelled.id), eq(contractLogs.logType, 'CLASS_USED')))).toHaveLength(0);
});

it('audit F5: expiry keeps a booking whose session has already started and cancels the next one', async () => {
  const yesterday = addDays(localToday(), -1);
  const expiring = await contract({ planId: TEST_PLAN_ID, remainingCounts: null, endDate: yesterday, originalEndDate: yesterday });
  const running = await booking(expiring.id, -29, 30);
  const next = await booking(expiring.id, 60 * 24, 60 * 24 + 60);
  await runContractExpiryCheck();
  expect((await db.select().from(contracts).where(eq(contracts.id, expiring.id)))[0].status).toBe('EXPIRED');
  expect((await status(running.id)).bookingStatus).toBe('CONFIRMED');
  expect((await status(next.id)).bookingStatus).toBe('CANCELLED');
  await db.delete(notifications).where(eq(notifications.referenceId, next.id));
});

it('audit F4: the session coach may correct a past no-show of an expired member once, with the same limits as staff', async () => {
  const yesterday = addDays(localToday(), -1);
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, TEST_TENANT_ID));
  await db.update(tenants).set({ settings: { system: { bookingSettings: { groupClassesEnabled: true, attendanceCloseHours: 48 } } } })
    .where(eq(tenants.id, TEST_TENANT_ID));
  const old = await contract({ status: 'EXPIRED', startDate: addDays(yesterday, -10), endDate: yesterday, remainingCounts: 3 });
  const noShow = await booking(old.id, 0, 0, { bookingStatus: 'NO_SHOW' }, yesterday, ['10:00', '11:00']);
  const mark = (id: string) => coachRequest('/api/coach/classes/' + id + '/attendance', {
    token: coachToken, method: 'POST', body: JSON.stringify({ attended: true, reason: '點名更正' }) });
  try {
    await db.update(members).set({ status: 'SUSPENDED' }).where(eq(members.id, TEST_MEMBER_ID));
    expect((await mark(noShow.id)).status).toBe(403);
    await db.update(members).set({ status: 'EXPIRED' }).where(eq(members.id, TEST_MEMBER_ID));
    await db.update(contracts).set({ status: 'CANCELLED' }).where(eq(contracts.id, old.id));
    expect((await mark(noShow.id)).status).toBe(400);
    await db.update(contracts).set({ status: 'EXPIRED' }).where(eq(contracts.id, old.id));
    expect((await mark(noShow.id)).status).toBe(200);
    // Already ATTENDED: no second correction, no second credit.
    expect((await mark(noShow.id)).status).toBe(403);
    expect(await status(noShow.id)).toMatchObject({ bookingStatus: 'ATTENDED', countDeducted: true, attendanceMethod: 'MANUAL' });
    expect(await balance(old.id)).toBe(2);
    const current = await contract({ status: 'EXPIRED' });
    expect((await mark((await booking(current.id, 20, 80)).id)).status).toBe(403);
  } finally {
    await db.update(members).set({ status: 'ACTIVE' }).where(eq(members.id, TEST_MEMBER_ID));
    await db.update(tenants).set({ settings: tenant.settings }).where(eq(tenants.id, TEST_TENANT_ID));
  }
});

it('decision 91: a member who expired during a class in progress can still be marked present that day, charged once', async () => {
  const current = await contract({ remainingCounts: 10 });
  const staffMark = (id: string) => authRequest('/api/bookings/' + id + '/attend', { token, method: 'POST', body: JSON.stringify({ attended: true }) });
  const coachMark = (id: string) => coachRequest('/api/coach/classes/' + id + '/attendance', {
    token: coachToken, method: 'POST', body: JSON.stringify({ attended: true }) });
  // Exercise the shared start time that midnight clipping produces, even during daytime CI.
  const byStaff = await booking(current.id, -40, 20);
  const byCoach = await booking(current.id, -40, 20);
  const byScan = await booking(current.id, -40, 20);
  const notStarted = await booking(current.id, 25, 85);
  const suspended = await booking(current.id, -43, 20);
  const cancelledContract = await contract({ status: 'CANCELLED' });
  const underCancelled = await booking(cancelledContract.id, -44, 20);
  try {
    await db.update(members).set({ status: 'EXPIRED' }).where(eq(members.id, TEST_MEMBER_ID));
    expect((await staffMark(notStarted.id)).status).toBe(403);
    expect((await staffMark(underCancelled.id)).status).toBe(400);
    expect((await staffMark(byStaff.id)).status).toBe(200);
    expect((await coachMark(byCoach.id)).status).toBe(200);
    const qr = await coachRequest('/api/coach/classes/' + byScan.sessionId + '/qr-token', { token: coachToken });
    const scan = await memberAuthRequest('/api/member/classes/attend', { method: 'POST', body: JSON.stringify({ token: (await qr.json()).data.token }) });
    expect(scan.status).toBe(200);
    for (const row of [byStaff, byCoach, byScan]) expect(await status(row.id)).toMatchObject({ bookingStatus: 'ATTENDED', countDeducted: true });
    expect(await balance(current.id)).toBe(7);
    await db.update(members).set({ status: 'SUSPENDED' }).where(eq(members.id, TEST_MEMBER_ID));
    expect((await staffMark(suspended.id)).status).toBe(403);
    expect((await coachMark(suspended.id)).status).toBe(403);
    expect(await status(notStarted.id)).toMatchObject({ bookingStatus: 'CONFIRMED', countDeducted: false });
    expect(await balance(current.id)).toBe(7);
  } finally {
    await db.update(members).set({ status: 'ACTIVE' }).where(eq(members.id, TEST_MEMBER_ID));
  }
});
