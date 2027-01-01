import { randomUUID } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { auditLogs, bookings, classes, classSessions, contracts, db, members, ptSessions, tenants } from '../src/db/index.js';
import { markPtAttendance } from '../src/services/personal-training.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { cleanupCoachTestFixtures, createAuthClient, createCoachTestFixtures, getAuthToken, TEST_BOOKING_ID, TEST_BRANCH_ID as branchId,
  TEST_COACH_EMPLOYEE_ID as coachId, TEST_CONTRACT_ID, TEST_COUNT_PLAN_ID, TEST_MEMBER_ID as memberId, TEST_PLAN_ID, TEST_TENANT_ID as tenantId } from './helpers.js';

// Decision 137: for the renewal rate and the churned members, a class pack ends on the day its last lesson was used.
const today = localToday(), day = (n: number) => addDays(today, n);
let api: ReturnType<typeof createAuthClient>;
let classIds: string[];
let laterContract: string;

type Values = Partial<typeof contracts.$inferInsert>;
async function contract(values: Values = {}) {
  const [row] = await db.insert(contracts).values({ memberId, tenantId, branchId, planId: TEST_COUNT_PLAN_ID, contractNo: 'PE-' + randomUUID().slice(0, 8),
    startDate: day(-60), endDate: day(-2), originalEndDate: day(-2), status: 'ACTIVE', totalAmount: '10000', soldCounts: 10, remainingCounts: 0,
    ...values }).returning();
  return row!.id;
}
const membership = { planId: TEST_PLAN_ID, soldCounts: null, remainingCounts: null };

const lesson = async (contractId: string, sessionDate: string, values: Partial<typeof ptSessions.$inferInsert> = {}) =>
  (await db.insert(ptSessions).values({ tenantId, branchId, coachId, memberId, contractId, sessionDate, startTime: '09:00', endTime: '10:00',
    bookedBy: 'COACH', status: 'COMPLETED', countDeducted: true, ...values }).returning())[0]!.id;
const openLesson = (contractId: string, sessionDate: string) => lesson(contractId, sessionDate, { status: 'BOOKED', countDeducted: false });
/** Roll call by the coach at `on`, 12:00, as the app does it. */
const mark = async (id: string, on: string, attended = true) => expect(await db.transaction(tx => markPtAttendance(tx, id, {
  coachId, attended, reason: '點錯人', now: new Date(`${on}T12:00+08:00`) }))).toMatchObject({ ok: true });

async function groupLesson(contractId: string, sessionDate: string, values: Partial<typeof bookings.$inferInsert> = {}) {
  const [course] = await db.insert(classes).values({ name: '虛構團課', branchId, instructorId: coachId }).returning();
  classIds.push(course!.id);
  const [session] = await db.insert(classSessions).values({ classId: course!.id, branchId, instructorId: coachId, sessionDate,
    startTime: '10:00', endTime: '11:00', maxCapacity: 5 }).returning();
  const [booking] = await db.insert(bookings).values({ sessionId: session!.id, memberId, contractId, bookingStatus: 'ATTENDED', countDeducted: true,
    deductedCounts: 1, ...values }).returning();
  return booking!.id;
}

/** [churned members, renewal rate] of the last 5 and the last 30 days. Another member always renewed yesterday: 0 and 100%. */
async function figures() {
  const read = async (days: number) => {
    const kpis = await (await api.get(`/api/admin/dashboard/export?type=kpis&format=json&days=${days}`)).json();
    return [kpis.members.churned, kpis.contracts.renewal_rate];
  };
  return { recent: await read(5), month: await read(30) };
}
const OUT = [0, 100], IN = [1, 50];

beforeEach(async () => {
  classIds = [];
  await createCoachTestFixtures();
  api = createAuthClient(await getAuthToken());
  await db.delete(bookings).where(eq(bookings.id, TEST_BOOKING_ID));
  await db.update(contracts).set({ status: 'CANCELLED' }).where(eq(contracts.id, TEST_CONTRACT_ID));
  const [renewed] = await db.insert(members).values({ tenantId, branchId, memberCode: 'PE' + randomUUID().slice(0, 8), fullName: '虛構續約會員',
    phone: '09' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0'), joinDate: today, status: 'ACTIVE' }).returning();
  await contract({ ...membership, memberId: renewed!.id, status: 'EXPIRED', endDate: day(-1) });
  laterContract = await contract({ ...membership, memberId: renewed!.id, startDate: today, endDate: day(30) });
});
afterEach(async () => {
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, tenantId));
  for (const id of classIds) {
    const sessions = await db.select({ id: classSessions.id }).from(classSessions).where(eq(classSessions.classId, id));
    for (const session of sessions) await db.delete(bookings).where(eq(bookings.sessionId, session.id));
    await db.delete(classSessions).where(eq(classSessions.classId, id));
    await db.delete(classes).where(eq(classes.id, id));
  }
  await cleanupCoachTestFixtures();
});

it('leaves out a pack with lessons left, also past its refund deadline', async () => {
  const id = await contract({ remainingCounts: 3 });
  await lesson(id, day(-3));
  expect(await figures()).toEqual({ recent: OUT, month: OUT });
});

it('counts a used-up pack on the day of its last lesson, whatever its refund deadline', async () => {
  const late = await contract({ endDate: day(-40), status: 'EXPIRED' });
  await lesson(late, day(-20));
  await lesson(late, day(-3));
  expect(await figures()).toEqual({ recent: IN, month: IN });

  await db.update(ptSessions).set({ countDeducted: false, status: 'NO_SHOW' }).where(eq(ptSessions.sessionDate, day(-3)));
  await db.update(contracts).set({ endDate: day(-2) }).where(eq(contracts.id, late));
  expect(await figures()).toEqual({ recent: OUT, month: IN });
});

it('counts a pack used up before its deadline, although it is still active', async () => {
  const id = await contract({ endDate: day(30) });
  await lesson(id, day(-3));
  expect(await figures()).toEqual({ recent: IN, month: IN });
});

it.each([
  ['a missed lesson that was charged', (id: string) => lesson(id, day(-3), { status: 'NO_SHOW' })],
  ['a group class', (id: string) => groupLesson(id, day(-3))],
  ['a cancelled booking that was charged', (id: string) => groupLesson(id, day(-3), { bookingStatus: 'CANCELLED' })],
])('ends a pack with %s', async (_, use) => {
  const id = await contract({ endDate: day(30) });
  await lesson(id, day(-20));
  await use(id);
  expect(await figures()).toEqual({ recent: IN, month: IN });
});

it('does not end a pack on a later class that was not charged', async () => {
  const id = await contract({ endDate: day(30) });
  await lesson(id, day(-20));
  await lesson(id, day(-3), { status: 'NO_SHOW', countDeducted: false });
  await groupLesson(id, day(-2), { bookingStatus: 'NO_SHOW', countDeducted: false, deductedCounts: 0 });
  expect(await figures()).toEqual({ recent: OUT, month: IN });
});

it.each([
  ['an active pack with lessons', { remainingCounts: 5 }],
  ['a paused pack', { status: 'PAUSED', remainingCounts: 5 }],
  ['an active membership', membership],
] as [string, Values][])('keeps a member who also has %s, and counts the renewal', async (_, values) => {
  await db.delete(contracts).where(eq(contracts.id, laterContract)); // the other member no longer renewed: 1 and 0%
  const id = await contract({ endDate: day(30) });
  await lesson(id, day(-3));
  await contract({ startDate: day(-2), endDate: day(60), ...values });
  expect(await figures()).toEqual({ recent: [1, 50], month: [1, 50] });
});

it('does not keep a member for another pack that is used up as well', async () => {
  await lesson(await contract({ endDate: day(30) }), day(-20));
  await lesson(await contract({ endDate: day(60) }), day(-3));
  expect((await figures()).month[0]).toBe(1);
});

it('uses the end date of an imported pack that was already used up', async () => {
  const id = await contract({ status: 'EXPIRED', endDate: day(-3) });
  expect(await figures()).toEqual({ recent: IN, month: IN });
  await db.update(contracts).set({ endDate: day(-20) }).where(eq(contracts.id, id));
  expect(await figures()).toEqual({ recent: OUT, month: IN });
});

it.each(['DRAFT', 'CANCELLED', 'TRANSFERRED'] as const)('ignores a used-up pack that is %s', async status => {
  await lesson(await contract({ status }), day(-3));
  expect(await figures()).toEqual({ recent: OUT, month: OUT });
});

it('changes nothing for a membership by the month', async () => {
  const id = await contract({ ...membership, status: 'EXPIRED', endDate: day(-20) });
  await lesson(id, day(-3)); // its lessons do not decide
  expect(await figures()).toEqual({ recent: OUT, month: IN });
  await db.update(contracts).set({ status: 'ACTIVE', endDate: day(-3) }).where(eq(contracts.id, id));
  expect(await figures()).toEqual({ recent: [0, 50], month: [0, 50] }); // not churned until the expiry job has closed it
});

it('is not moved by a class log entered by hand', async () => {
  const id = await contract();
  await lesson(id, day(-20));
  const logged = await api.post('/api/contract-logs', { contractId: id, logType: 'CLASS_USED', startDate: day(-1), endDate: day(-1), days: 1 });
  expect(logged.status).toBe(201);
  expect(await figures()).toEqual({ recent: OUT, month: IN });
});

it('follows roll call: a corrected lesson no longer counts, and marking late does not move the end back', async () => {
  const id = await contract({ remainingCounts: 1 });
  const [earlier, later] = [await openLesson(id, day(-8)), await openLesson(id, day(-3))];
  await db.update(contracts).set({ remainingCounts: 2 }).where(eq(contracts.id, id));
  await mark(later, day(-3));
  await mark(earlier, day(-8)); // marked second, held first
  expect(await figures()).toEqual({ recent: IN, month: IN });

  await mark(later, day(-3), false);
  expect(await figures()).toEqual({ recent: OUT, month: OUT }); // one lesson came back
  await mark(await openLesson(id, day(-9)), day(-9));
  expect(await figures()).toEqual({ recent: OUT, month: IN }); // used on an earlier day instead
});

it('follows a roll call that is undone and taken again', async () => {
  await db.update(tenants).set({ settings: { system: { bookingSettings: { groupClassesEnabled: true, attendanceCloseHours: 48 } } } }).where(eq(tenants.id, tenantId));
  const id = await contract({ remainingCounts: 1 });
  await lesson(id, day(-20));
  const booking = await groupLesson(id, day(-1), { bookingStatus: 'CONFIRMED', countDeducted: false, deductedCounts: 0 });
  const attend = async () => {
    const response = await api.post(`/api/bookings/${booking}/attend`, { attended: true });
    expect(response.status, await response.clone().text()).toBe(200);
  };
  await attend();
  expect(await figures()).toEqual({ recent: IN, month: IN });

  const [log] = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, booking)).orderBy(desc(auditLogs.createdAt)).limit(1);
  const undone = await api.post(`/api/audit-logs/operations/${log!.operationId}/revert`, { reason: '點錯人' });
  expect(undone.status, await undone.clone().text()).toBe(200);
  expect(await figures()).toEqual({ recent: OUT, month: OUT });
  await attend();
  expect(await figures()).toEqual({ recent: IN, month: IN });
});

it('shows the same figures on every page', async () => {
  await lesson(await contract({ endDate: day(30) }), day(-3));
  const read = async (path: string) => (await (await api.get(path)).json()).data;
  expect([(await read('/api/admin/reports/member-growth?days=5')).churnedMembers, (await read('/api/admin/analytics/contract-analytics?days=5')).renewal_rate])
    .toEqual((await figures()).recent);
});
