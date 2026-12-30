import { runContractExpiryCheck } from '../src/cron/contract-expiry.js';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db, contracts, bookings, checkIns, classSessions, members, notifications, payments, ptSessions } from '../src/db/index.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { createTestFixtures, cleanupTestFixtures, createAuthClient, getAuthToken, memberAuthRequest, TEST_TENANT_ID, TEST_BRANCH_ID,
  TEST_MEMBER_ID, TEST_CONTRACT_ID, TEST_CLASS_ID, TEST_SESSION_ID, TEST_EMPLOYEE_ID } from './helpers.js';

const statusOf = async (id: string) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0]?.bookingStatus;
let api: ReturnType<typeof createAuthClient>;
beforeAll(async () => {
  await createTestFixtures();
  api = createAuthClient(await getAuthToken());
});
afterAll(async () => {
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
  await db.delete(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
  await cleanupTestFixtures();
});

it('full refund of the last contract cancels all future group bookings, promotes the waitlist and stops new bookings and entry', async () => {
  const identity = { tenantId: TEST_TENANT_ID, memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, contractId: TEST_CONTRACT_ID };
  await db.insert(payments).values({ ...identity, amount: '1000', paymentMethod: 'CASH', type: 'INCOME', status: 'COMPLETED' });
  const refund = (amount: number) => api.post('/api/payments', { memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID,
    contractId: TEST_CONTRACT_ID, amount, paymentMethod: 'CASH', paymentType: 'REFUND' });
  const today = localToday();
  const [futurePt, pastPt] = await db.insert(ptSessions).values([
    { ...identity, coachId: TEST_EMPLOYEE_ID, bookedBy: 'MEMBER', sessionDate: addDays(today, 1), startTime: '09:00', endTime: '10:00' },
    { ...identity, coachId: TEST_EMPLOYEE_ID, bookedBy: 'MEMBER', sessionDate: addDays(today, -1), startTime: '09:00', endTime: '10:00', status: 'COMPLETED' },
  ]).returning();
  const [other] = await db.insert(members).values({ tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID,
    memberCode: 'M-REFUND-QUEUE', fullName: 'Waitlisted Member', phone: '0911123456', joinDate: today, status: 'ACTIVE' }).returning();
  const [queued, past, racing] = await db.insert(classSessions).values([1, -1, 2].map(days => ({
    classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, instructorId: TEST_EMPLOYEE_ID, sessionDate: addDays(today, days),
    startTime: '14:00', endTime: '15:00', maxCapacity: 1, currentCount: days === -1 ? 1 : 0,
  }))).returning();
  await db.update(classSessions).set({ maxCapacity: 1 }).where(eq(classSessions.id, TEST_SESSION_ID));
  const book = (sessionId: string, memberId = TEST_MEMBER_ID, override = false) => api.post('/api/bookings', {
    memberId, sessionId, ...(override ? { override: { reason: '體驗課程' } } : { contractId: TEST_CONTRACT_ID }),
  });
  const reserve = async (sessionId: string, memberId: string, override: boolean, status: string) => {
    const response = await book(sessionId, memberId, override);
    expect(response.status).toBe(201);
    const { data } = await response.json();
    expect(data.bookingStatus).toBe(status);
    return data.id as string;
  };
  const confirmed = await reserve(TEST_SESSION_ID, TEST_MEMBER_ID, false, 'CONFIRMED');
  const promoted = await reserve(TEST_SESSION_ID, other!.id, true, 'WAITLIST');
  const otherSeat = await reserve(queued!.id, other!.id, true, 'CONFIRMED');
  // Decision 73: the override survives a partial refund but ends with membership.
  const waitlisted = await reserve(queued!.id, TEST_MEMBER_ID, true, 'WAITLIST');
  const [history] = await db.insert(bookings).values({ sessionId: past!.id, memberId: TEST_MEMBER_ID,
    contractId: TEST_CONTRACT_ID, bookingStatus: 'ATTENDED' }).returning();

  expect((await refund(100)).status).toBe(201);
  expect((await db.select().from(ptSessions).where(eq(ptSessions.id, futurePt!.id)))[0]?.status).toBe('BOOKED');
  expect(await statusOf(confirmed)).toBe('CONFIRMED');
  expect(await statusOf(waitlisted)).toBe('WAITLIST');

  const [finalRefund, concurrentBooking] = await Promise.all([refund(900), book(racing!.id)]);
  expect(finalRefund.status).toBe(201);
  expect([201, 400]).toContain(concurrentBooking.status);
  if (concurrentBooking.status === 201) expect(await statusOf((await concurrentBooking.json()).data.id)).toBe('CANCELLED');
  expect(await statusOf(confirmed)).toBe('CANCELLED');
  expect(await statusOf(waitlisted)).toBe('CANCELLED');
  expect(await statusOf(promoted)).toBe('CONFIRMED');
  expect(await statusOf(otherSeat)).toBe('CONFIRMED');
  expect(await statusOf(history!.id)).toBe('ATTENDED');
  for (const row of await db.select().from(classSessions).where(inArray(classSessions.id, [TEST_SESSION_ID, queued!.id]))) {
    expect(row).toMatchObject({ currentCount: 1, waitlistCount: 0 });
  }

  expect((await db.select().from(ptSessions).where(eq(ptSessions.id, futurePt!.id)))[0])
    .toMatchObject({ status: 'CANCELLED', cancelledByType: 'SYSTEM' });
  expect((await db.select().from(ptSessions).where(eq(ptSessions.id, pastPt!.id)))[0]?.status).toBe('COMPLETED');
  const ptNotices = await db.select().from(notifications).where(eq(notifications.referenceId, futurePt!.id));
  expect(ptNotices.map(n => n.targetMemberId ?? n.targetEmployeeId).sort()).toEqual([TEST_MEMBER_ID, TEST_EMPLOYEE_ID].sort());
  const notices = await db.select().from(notifications).where(inArray(notifications.referenceId, [confirmed, waitlisted, promoted]));
  expect(notices).toHaveLength(3);
  for (const id of [confirmed, waitlisted]) expect(notices).toContainEqual(expect.objectContaining({
    referenceId: id, tenantId: TEST_TENANT_ID, targetMemberId: TEST_MEMBER_ID, notificationType: 'booking_cancelled',
  }));
  expect(notices).toContainEqual(expect.objectContaining({ referenceId: promoted, targetMemberId: other!.id, notificationType: 'waitlist_promoted' }));
  const inbox = await memberAuthRequest('/api/member/notifications/history');
  expect(inbox.status).toBe(200);
  const visible = (await inbox.json()).data.notifications.map((notice: { reference: { id: string } | null }) => notice.reference?.id);
  expect(visible).toContain(confirmed);
  expect(visible).toContain(waitlisted);
  expect(visible).not.toContain(promoted);
  const deniedBooking = await book(racing!.id);
  expect(deniedBooking.status).toBe(400);
  expect((await deniedBooking.json()).error).toBe('會員不存在或狀態無效');
  const entry = await api.post('/api/check-ins', { memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, contractId: TEST_CONTRACT_ID });
  expect(entry.status).toBe(403);
  expect((await entry.json()).code).toBe('MEMBER_EXPIRED');
  expect(await db.select().from(checkIns).where(eq(checkIns.memberId, TEST_MEMBER_ID))).toHaveLength(0);
});

it.each(['SUSPENDED', 'BANNED'] as const)('cancels only the ended contract until the last one, preserving %s', async status => {
  const [base] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
  const [owner] = await db.insert(members).values({ tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID,
    memberCode: status, fullName: '限制會員', phone: status === 'BANNED' ? '0911234510' : '0911234511', joinDate: localToday(), status }).returning();
  const passes = await db.insert(contracts).values(['ACTIVE', 'PAUSED'].map((state, index) => ({
    ...base, id: crypto.randomUUID(), memberId: owner.id, contractNo: status + index, status: state as 'ACTIVE' | 'PAUSED',
  }))).returning();
  const dates = [5, 6, 7].map(n => addDays(localToday(), n + (status === 'BANNED' ? 5 : 0)));
  const slots = await db.insert(classSessions).values(dates.map(sessionDate => ({ branchId: TEST_BRANCH_ID, classId: TEST_CLASS_ID,
    sessionDate, startTime: '15:00', endTime: '16:00', maxCapacity: 3, currentCount: 1 }))).returning();
  const reservations = await db.insert(bookings).values(slots.map((slot, i) => ({ sessionId: slot.id, memberId: owner.id,
    contractId: passes[i]?.id ?? null, bookingStatus: 'CONFIRMED' as const }))).returning();
  const pts = await db.insert(ptSessions).values(passes.map((pass, i) => ({ tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID,
    contractId: pass.id, memberId: owner.id, coachId: TEST_EMPLOYEE_ID, bookedBy: 'COACH' as const,
    sessionDate: dates[i], startTime: '13:00', endTime: '14:00' }))).returning();
  const cancel = (index: number) => api.post('/api/contracts/' + passes[index].id + '/cancel', { reason: '終止' });
  const ptStatus = async (i: number) => (await db.select().from(ptSessions).where(eq(ptSessions.id, pts[i].id)))[0].status;
  if (status === 'SUSPENDED') {
    await db.update(contracts).set({ startDate: addDays(localToday(), -10), endDate: addDays(localToday(), -1) })
      .where(eq(contracts.id, passes[0].id));
    await runContractExpiryCheck();
    expect((await db.select().from(contracts).where(eq(contracts.id, passes[0].id)))[0].status).toBe('EXPIRED');
  } else {
    const ongoing = { sessionDate: localToday(), startTime: '00:00', endTime: '24:00' };
    await db.update(classSessions).set(ongoing).where(eq(classSessions.id, slots[0].id));
    await db.update(ptSessions).set(ongoing).where(eq(ptSessions.id, pts[0].id));
    expect((await cancel(0)).status).toBe(409); // decision 133: roll call first
    const ahead = { sessionDate: dates[0], startTime: '15:00', endTime: '16:00' };
    await db.update(classSessions).set(ahead).where(eq(classSessions.id, slots[0].id));
    await db.update(ptSessions).set(ahead).where(eq(ptSessions.id, pts[0].id));
    expect((await cancel(0)).status).toBe(200);
  }
  expect(await statusOf(reservations[0].id)).toBe('CANCELLED');
  expect(await ptStatus(0)).toBe('CANCELLED');
  expect(await ptStatus(1)).toBe('BOOKED');
  expect(await statusOf(reservations[1].id)).toBe('CONFIRMED');
  expect(await statusOf(reservations[2].id)).toBe('CONFIRMED');
  expect((await cancel(1)).status).toBe(200);
  expect(await ptStatus(1)).toBe('CANCELLED');
  for (const booking of reservations) {
    expect(await statusOf(booking.id)).toBe('CANCELLED');
    expect(await db.select().from(notifications).where(eq(notifications.referenceId, booking.id))).toHaveLength(1);
  }
  expect((await db.select().from(members).where(eq(members.id, owner.id)))[0].status).toBe(status);
});
