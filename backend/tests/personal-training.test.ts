import { afterEach, beforeEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, auditLogs, bookings, coachAvailability, coachMemberAssignments, coachTimeOff, contractLogs, contracts, employees, members, membershipPlans,
  notifications, ptSessions, tenants } from '../src/db/index.js';
import { createBooking } from '../src/services/booking.js';
import { bookPtSession, cancelPtSession, closeOverduePtSession, markPtAttendance, openSlots } from '../src/services/personal-training.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { memberAuthRequest, cleanupCoachTestFixtures, createCoachTestFixtures, TEST_BOOKING_ID, TEST_BRANCH_ID, TEST_BRANCH_B_ID, TEST_COACH_EMPLOYEE_ID,
  TEST_CONTRACT_ID, TEST_COUNT_PLAN_ID, TEST_EMPLOYEE_ID, TEST_MEMBER_ID, TEST_PLAN_ID, TEST_SESSION_ID, TEST_TENANT_ID } from './helpers.js';

const secondCoachId = '00000000-0000-4000-8000-000000000099';
const today = localToday();
const day = addDays(today, 1);
const now = new Date(`${today}T09:00+08:00`);
const atStart = new Date(`${day}T09:00+08:00`);
const context = { tenantId: TEST_TENANT_ID, coachId: TEST_COACH_EMPLOYEE_ID };
const input = { ...context, memberId: TEST_MEMBER_ID, sessionDate: day, startTime: '09:00', bookedBy: 'MEMBER' as const, now };
const book = (patch: Partial<Parameters<typeof bookPtSession>[1]> = {}) => db.transaction(tx => bookPtSession(tx, { ...input, ...patch }));
async function confirmed() {
  const result = await book();
  if (!result.ok) throw new Error(result.error);
  return result.session.id;
}
const mark = (id: string, attended: boolean, time = atStart) => db.transaction(tx =>
  markPtAttendance(tx, id, { coachId: context.coachId, attended, reason: '點名更正', now: time }));
const slots = () => db.transaction(tx => openSlots(tx, { ...context, from: day, to: day, now }));
const remaining = async () => (await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID)))[0]!.remainingCounts;

beforeEach(async () => {
  await createCoachTestFixtures();
  await db.delete(bookings).where(eq(bookings.id, TEST_BOOKING_ID));
  await db.update(contracts).set({ planId: TEST_COUNT_PLAN_ID, remainingCounts: 2 }).where(eq(contracts.id, TEST_CONTRACT_ID));
  await db.insert(coachAvailability).values({ ...context, dayOfWeek: new Date(day).getUTCDay(), startTime: '09:00', endTime: '12:00' });
});
afterEach(async () => {
  await db.delete(notifications).where(eq(notifications.tenantId, TEST_TENANT_ID));
  await db.delete(contractLogs).where(eq(contractLogs.tenantId, TEST_TENANT_ID));
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
  await db.delete(employees).where(eq(employees.id, secondCoachId));
  await cleanupCoachTestFixtures();
});

it('expands half-hour starts, omits overlapping slots and keeps an existing booking on a day off', async () => {
  expect((await slots()).map(s => s.startTime)).toEqual(['09:00', '09:30', '10:00', '10:30', '11:00']);
  const id = await confirmed();
  expect(await remaining()).toBe(2);
  expect((await slots()).map(s => s.startTime)).toEqual(['10:00', '10:30', '11:00']);
  await db.insert(coachTimeOff).values({ ...context, offDate: day });
  expect(await slots()).toEqual([]);
  expect(await book({ startTime: '10:00' })).toMatchObject({ code: 'SLOT_UNAVAILABLE' });
  expect((await db.select().from(ptSessions).where(eq(ptSessions.id, id)))[0]?.status).toBe('BOOKED');
  const notices = await db.select().from(notifications).where(eq(notifications.referenceId, id));
  expect(notices.map(n => n.targetMemberId ?? n.targetEmployeeId).sort()).toEqual([input.memberId, input.coachId].sort());
});

it('checks instructor, member, contract validity and booking horizon', async () => {
  expect(await book({ coachId: TEST_EMPLOYEE_ID })).toMatchObject({ code: 'INVALID_COACH' });
  await db.update(employees).set({ status: 'LEAVE' }).where(eq(employees.id, context.coachId));
  expect(await book()).toMatchObject({ code: 'INVALID_COACH' });
  await db.update(employees).set({ status: 'ACTIVE' }).where(eq(employees.id, context.coachId));
  expect(await book({ sessionDate: addDays(day, 21) })).toMatchObject({ code: 'SLOT_UNAVAILABLE' });
  expect(await book({ now: atStart })).toMatchObject({ code: 'SLOT_UNAVAILABLE' });
  // a coach may only book assigned members; a member only coaches of their own branch
  await db.delete(coachMemberAssignments).where(eq(coachMemberAssignments.coachId, context.coachId));
  expect(await book({ bookedBy: 'COACH' })).toMatchObject({ status: 404 });
  await db.update(members).set({ branchId: TEST_BRANCH_B_ID }).where(eq(members.id, input.memberId));
  expect(await book()).toMatchObject({ code: 'INVALID_COACH', error: '只能預約所屬分店的教練' });
  await db.update(members).set({ branchId: TEST_BRANCH_ID }).where(eq(members.id, input.memberId));
  await db.update(members).set({ status: 'SUSPENDED' }).where(eq(members.id, input.memberId));
  expect(await book()).toMatchObject({ code: 'MEMBER_INACTIVE' });
  await db.update(members).set({ status: 'ACTIVE' }).where(eq(members.id, input.memberId));
  await db.update(contracts).set({ planId: TEST_PLAN_ID }).where(eq(contracts.id, TEST_CONTRACT_ID));
  expect(await book()).toMatchObject({ code: 'NO_VALID_CONTRACT' });
});

it('serializes competing overlapping starts for two different members', async () => {
  const [other] = await db.insert(members).values({ tenantId: context.tenantId, branchId: TEST_BRANCH_ID,
    memberCode: 'PT-2', fullName: '另一位學員', phone: '0988888123', joinDate: today, status: 'ACTIVE' }).returning();
  const [contract] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
  await db.insert(contracts).values({ ...contract!, id: crypto.randomUUID(), memberId: other!.id, contractNo: 'PT-2' });
  const results = await Promise.all([book(), book({ memberId: other!.id, startTime: '09:30' })]);
  expect(results.filter(r => r.ok)).toHaveLength(1);
  expect(results.find(r => !r.ok)).toMatchObject({ code: 'SLOT_TAKEN', status: 409 });
});

it('reserves credits across both group and PT bookings', async () => {
  await db.update(contracts).set({ remainingCounts: 1 }).where(eq(contracts.id, TEST_CONTRACT_ID));
  await createCoachTestFixtures();
  expect(await book()).toMatchObject({ code: 'NO_CREDITS' });
  await db.delete(bookings).where(eq(bookings.id, TEST_BOOKING_ID));
  await confirmed();
  const list = await (await memberAuthRequest('/api/member/contracts')).json();
  expect(list.data.contracts).toContainEqual(expect.objectContaining({ id: TEST_CONTRACT_ID, availableCounts: 0 }));
  expect(await book({ startTime: '10:00' })).toMatchObject({ code: 'NO_CREDITS' });
});

it('only the owner can cancel and the member deadline does not apply to staff', async () => {
  await db.update(tenants).set({ settings: { system: { bookingSettings: { cancelBeforeHours: 2 } } } }).where(eq(tenants.id, context.tenantId));
  const id = await confirmed();
  const cancel = (by: 'MEMBER' | 'STAFF', actorId: string) => db.transaction(tx => cancelPtSession(tx, id,
    { by, actorId, reason: '改期', enforceDeadline: by === 'MEMBER', now: atStart }));
  expect(await cancel('MEMBER', TEST_EMPLOYEE_ID)).toMatchObject({ status: 404 });
  expect(await cancel('MEMBER', input.memberId)).toMatchObject({ status: 400, error: '已超過可取消的時間' });
  expect(await cancel('STAFF', TEST_EMPLOYEE_ID)).toMatchObject({ session: { status: 'CANCELLED', countDeducted: false } });
  expect(await cancel('STAFF', TEST_EMPLOYEE_ID)).toMatchObject({ status: 400 });
  expect(await remaining()).toBe(2);
});

it('records attendance only in the window, charges once and allows one correction', async () => {
  await db.update(contracts).set({ soldCounts: 10, remainingCounts: 10 }).where(eq(contracts.id, TEST_CONTRACT_ID));
  const id = await confirmed();
  expect(await mark(id, true, now)).toMatchObject({ code: 'ATTENDANCE_CLOSED' });
  expect(await mark(id, true, new Date(`${addDays(day, 3)}T09:00+08:00`))).toMatchObject({ code: 'ATTENDANCE_CLOSED' });
  // the automatic close leaves a lesson alone while the coach can still mark it
  await db.transaction(tx => closeOverduePtSession(tx, id, atStart));
  expect((await db.select().from(ptSessions).where(eq(ptSessions.id, id)))[0]?.status).toBe('BOOKED');
  expect(await db.transaction(tx => markPtAttendance(tx, id, { attended: true, coachId: TEST_EMPLOYEE_ID, now: atStart }))).toMatchObject({ status: 404 });
  expect(await mark(id, true)).toMatchObject({ session: { status: 'COMPLETED', countDeducted: true } });
  expect(await mark(id, true)).toMatchObject({ ok: true });
  expect(await remaining()).toBe(9);
  expect(await mark(id, false)).toMatchObject({ session: { status: 'NO_SHOW', countDeducted: false } });
  expect(await mark(id, true)).toMatchObject({ status: 400 });
  expect(await remaining()).toBe(10);
  expect((await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID)))[0].soldCounts).toBe(10);
  expect((await db.select().from(contractLogs).where(eq(contractLogs.contractId, TEST_CONTRACT_ID))).map(l => l.logType).sort())
    .toEqual(['CLASS_REFUND', 'CLASS_USED']);
});

it.each(['PAUSED', 'CANCELLED'] as const)('charges attendance on a contract %s after booking', async status => {
  const id = await confirmed();
  await db.update(contracts).set({ status }).where(eq(contracts.id, TEST_CONTRACT_ID));
  expect(await mark(id, true)).toMatchObject({ session: { status: 'COMPLETED', countDeducted: true, attendanceMethod: 'MANUAL' } });
  expect(await remaining()).toBe(1);
});

it('does not charge a no-show against a contract paused after booking', async () => {
  await db.update(tenants).set({ settings: { system: { bookingSettings: { deductNoShow: true } } } }).where(eq(tenants.id, context.tenantId));
  const id = await confirmed();
  await db.update(contracts).set({ status: 'PAUSED' }).where(eq(contracts.id, TEST_CONTRACT_ID));
  expect(await mark(id, false)).toMatchObject({ code: 'CHARGE_UNAVAILABLE' });
  expect(await remaining()).toBe(2);
});

it('keeps attendance pending after an unavailable charge and records a warning on automatic close', async () => {
  await db.update(tenants).set({ settings: { system: { bookingSettings: { deductNoShow: true } } } }).where(eq(tenants.id, context.tenantId));
  const id = await confirmed();
  await db.update(contracts).set({ status: 'TRANSFERRED' }).where(eq(contracts.id, TEST_CONTRACT_ID));
  expect(await mark(id, true)).toMatchObject({ code: 'CHARGE_UNAVAILABLE' });
  expect((await db.select().from(ptSessions).where(eq(ptSessions.id, id)))[0]?.status).toBe('BOOKED');
  await db.transaction(tx => closeOverduePtSession(tx, id, new Date(`${addDays(day, 1)}T15:00+08:00`)));
  expect((await db.select().from(ptSessions).where(eq(ptSessions.id, id)))[0]).toMatchObject({ status: 'NO_SHOW', countDeducted: false });
  expect((await db.select().from(auditLogs).where(eq(auditLogs.resourceId, id))).find(row => row.category === 'attendance')?.severity).toBe('warning');
});

it('picks the earliest available expiration and respects an explicit contract choice', async () => {
  const [original] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
  const [earlier] = await db.insert(contracts).values({ ...original!, id: crypto.randomUUID(), contractNo: 'PT-EARLY',
    startDate: day, endDate: day, remainingCounts: 1 }).returning();
  expect(await book()).toMatchObject({ session: { contractId: earlier!.id } });
  expect(await book({ startTime: '10:00', contractId: earlier!.id })).toMatchObject({ code: 'NO_CREDITS' });
  expect(await book({ startTime: '10:00' })).toMatchObject({ session: { contractId: TEST_CONTRACT_ID } });
});

it.each(['automatic', 'only pair package', 'explicit'] as const)(
  'selects the right contract for one-to-one PT and group classes (%s)', async mode => {
    const [pair] = await db.insert(membershipPlans).values({
      tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, code: 'PAIR', name: '一對二', groupSize: 2,
      planType: 'COUNT_BASED', classCounts: 2, price: '1000', includesGroupClasses: false,
    }).returning();
    const [original] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
    const pairId = crypto.randomUUID();
    await db.insert(contracts).values({ ...original!, id: pairId, planId: pair!.id, contractNo: 'PT-PAIR',
      originalEndDate: day, endDate: day, soldCounts: 2, remainingCounts: 2 });
    if (mode === 'only pair package') await db.delete(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));

    const contractId = mode === 'explicit' ? pairId : undefined;
    const expected = mode === 'automatic' ? TEST_CONTRACT_ID : pairId;
    const pt = await book({ contractId });
    const group = await createBooking({ tenantId: TEST_TENANT_ID, branchIds: [TEST_BRANCH_ID],
      memberId: TEST_MEMBER_ID, sessionId: TEST_SESSION_ID, contractId });
    expect(pt).toMatchObject({ session: { contractId: expected } });
    expect(group).toMatchObject({ booking: { contractId: expected } });
    // The two bookings reserve both credits on the selected package.
    if (mode === 'automatic') expect(await book({ startTime: '11:00' })).toMatchObject({ session: { contractId: pairId } });
  });

it('prefers a matching pair plan over an earlier single plan, unless explicitly selected', async () => {
  const [pair] = await db.insert(membershipPlans).values({
    tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, code: 'PAIR', name: '一對二', groupSize: 2,
    planType: 'COUNT_BASED', classCounts: 2, price: '1000',
  }).returning();
  const [original] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
  const pairId = crypto.randomUUID();
  const endDate = addDays(original!.endDate, 1);
  await db.insert(contracts).values({ ...original!, id: pairId, planId: pair!.id, contractNo: 'PT-PAIR',
    originalEndDate: endDate, endDate });
  const group = { id: crypto.randomUUID(), size: 2 };
  expect(await book({ group })).toMatchObject({ session: { groupId: group.id, groupSize: 2, contractId: pairId } });
  expect(await book({ group: { id: crypto.randomUUID(), size: 2 }, contractId: TEST_CONTRACT_ID, startTime: '10:00' }))
    .toMatchObject({ session: { contractId: TEST_CONTRACT_ID } });
});

it('prevents a member holding overlapping bookings with different coaches', async () => {
  const [coach] = await db.select().from(employees).where(eq(employees.id, context.coachId));
  const [second] = await db.insert(employees).values({ ...coach!, id: secondCoachId, employeeCode: 'PT-2',
    email: null, userId: null }).returning();
  await db.insert(coachAvailability).values({ ...context, coachId: second!.id, dayOfWeek: new Date(day).getUTCDay(),
    startTime: '09:00', endTime: '12:00' });
  const results = await Promise.all([book(), book({ coachId: second!.id, startTime: '09:30' })]);
  expect(results.filter(r => r.ok)).toHaveLength(1);
  expect(results.find(r => !r.ok)).toMatchObject({ code: 'MEMBER_OVERLAP' });
});

it('charges one no-show credit when configured and keeps the charge on correction to attended', async () => {
  await db.update(tenants).set({ settings: { system: { bookingSettings: { deductNoShow: true } } } }).where(eq(tenants.id, context.tenantId));
  const id = await confirmed();
  expect(await mark(id, false)).toMatchObject({ session: { countDeducted: true } });
  expect(await mark(id, true)).toMatchObject({ session: { status: 'COMPLETED', countDeducted: true } });
  expect(await remaining()).toBe(1);
  expect((await db.select().from(contractLogs).where(eq(contractLogs.contractId, TEST_CONTRACT_ID))).map(l => l.reason))
    .toEqual([`教練課未到扣堂 - ${id}`]);
});

it.each([true, false])('keeps a lesson occupied after recording attendance (%s) while correction is possible', async attended => {
  const id = await confirmed();
  expect(await mark(id, attended)).toMatchObject({ ok: true });
  const options = await openSlots(db, { ...context, from: day, to: day, now: atStart });
  expect(options.map(s => s.startTime)).not.toContain('09:30');
  expect(await book({ startTime: '09:30', now: atStart })).toMatchObject({ code: 'SLOT_TAKEN' });
});

it.each([['EXPIRED', true, 1], ['CANCELLED', false, 2]] as const)('closing a past no-show on a %s contract charges: %s', async (status, charged, left) => {
  await db.update(tenants).set({ settings: { system: { bookingSettings: { deductNoShow: true } } } }).where(eq(tenants.id, context.tenantId));
  const id = await confirmed();
  const lessonDay = addDays(today, -2);
  await db.update(ptSessions).set({ sessionDate: lessonDay }).where(eq(ptSessions.id, id));
  await db.update(contracts).set({ status, startDate: addDays(today, -10), endDate: lessonDay }).where(eq(contracts.id, TEST_CONTRACT_ID));
  await db.transaction(tx => closeOverduePtSession(tx, id, now));
  expect((await db.select().from(ptSessions).where(eq(ptSessions.id, id)))[0]).toMatchObject({ status: 'NO_SHOW', countDeducted: charged });
  expect(await remaining()).toBe(left);
});
