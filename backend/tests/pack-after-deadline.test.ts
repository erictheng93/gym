import { randomUUID } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runContractExpiryCheck } from '../src/cron/contract-expiry.js';
import { runMemberReminders } from '../src/cron/reminders.js';
import { auditLogs, bookings, checkIns, classes, classSessions, coachAvailability, contractLogs, contracts, db, members, membershipPlans, notifications, payments,
  ptSessions, tenants, users } from '../src/db/index.js';
import { markBookingAttendance } from '../src/services/booking.js';
import { emailService } from '../src/services/email.js';
import { contractSummary, loadContractDocument } from '../src/services/pdf.js';
import { bookPtSession, markPtAttendance, signPtAttendance } from '../src/services/personal-training.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { cleanupCoachTestFixtures, createAuthClient, createCoachTestFixtures, getAuthToken, TEST_BOOKING_ID, TEST_BRANCH_ID as branchId,
  TEST_COACH_EMPLOYEE_ID as coachId, TEST_CONTRACT_ID, TEST_COUNT_PLAN_ID, TEST_MEMBER_ID as memberId, TEST_PLAN_ID,
  TEST_TENANT_ID as tenantId, TEST_USER_ID as userId } from './helpers.js';

// Decision 133: past its end date a class pack can no longer be refunded, but its lessons can still be taken.
const today = localToday(), yesterday = addDays(today, -1), tomorrow = addDays(today, 1);
const morning = new Date(`${today}T09:00+08:00`);
let api: ReturnType<typeof createAuthClient>;
let classIds: string[];

async function pack(values: Partial<typeof contracts.$inferInsert> = {}) {
  const [row] = await db.insert(contracts).values({ memberId, tenantId, branchId, planId: TEST_COUNT_PLAN_ID, contractNo: 'PD-' + randomUUID().slice(0, 8),
    startDate: addDays(today, -71), endDate: yesterday, originalEndDate: yesterday, status: 'ACTIVE', totalAmount: '10000', soldCounts: 10,
    remainingCounts: 3, ...values }).returning();
  return row!.id;
}
const monthly = { planId: TEST_PLAN_ID, soldCounts: null, remainingCounts: null };
const one = async (id: string) => (await db.select().from(contracts).where(eq(contracts.id, id)))[0]!;
const memberStatus = async () => (await db.select().from(members).where(eq(members.id, memberId)))[0]!.status;
const bookingStatus = async (id: string) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0]!.bookingStatus;

async function classOn(sessionDate: string, maxCapacity = 5) {
  const [course] = await db.insert(classes).values({ name: '期限後', maxCapacity, branchId, instructorId: coachId }).returning();
  classIds.push(course!.id);
  const [session] = await db.insert(classSessions).values({ classId: course!.id, branchId, instructorId: coachId, sessionDate,
    startTime: '18:00', endTime: '19:00', maxCapacity }).returning();
  return session!.id;
}
const bookClass = async (contractId: string) => api.post('/api/bookings', { memberId, contractId, sessionId: await classOn(tomorrow) });
const bookPt = (contractId: string, bookedBy: 'MEMBER' | 'COACH') => db.transaction(tx => bookPtSession(tx, {
  tenantId, coachId, memberId, contractId, sessionDate: tomorrow, startTime: '09:00', bookedBy, now: morning }));

beforeEach(async () => {
  classIds = [];
  await createCoachTestFixtures();
  api = createAuthClient(await getAuthToken());
  await db.update(users).set({ role: 'manager' }).where(eq(users.id, userId));
  await db.delete(bookings).where(eq(bookings.id, TEST_BOOKING_ID));
  // Only the contracts of each test decide what the member may do.
  await db.update(contracts).set({ status: 'CANCELLED' }).where(eq(contracts.id, TEST_CONTRACT_ID));
  await db.insert(coachAvailability).values({ tenantId, coachId, dayOfWeek: new Date(tomorrow).getUTCDay(), startTime: '09:00', endTime: '12:00' });
});
afterEach(async () => {
  await db.delete(notifications).where(eq(notifications.tenantId, tenantId));
  await db.delete(checkIns).where(eq(checkIns.memberId, memberId));
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, tenantId));
  for (const id of classIds) {
    const sessions = await db.select({ id: classSessions.id }).from(classSessions).where(eq(classSessions.classId, id));
    for (const session of sessions) await db.delete(bookings).where(eq(bookings.sessionId, session.id));
    await db.delete(classSessions).where(eq(classSessions.classId, id));
    await db.delete(classes).where(eq(classes.id, id));
  }
  await db.delete(payments).where(eq(payments.tenantId, tenantId));
  await cleanupCoachTestFixtures();
});

it('stays usable: coach, member and front desk can book it, and roll call uses it', async () => {
  const id = await pack();
  await runContractExpiryCheck();
  expect(await one(id)).toMatchObject({ status: 'ACTIVE' });

  const byMember = await bookPt(id, 'MEMBER');
  expect(byMember).toMatchObject({ ok: true, session: { contractId: id } });
  await db.delete(ptSessions).where(eq(ptSessions.contractId, id));
  const byCoach = await bookPt(id, 'COACH');
  if (!byCoach.ok) throw new Error(byCoach.error);
  const booked = await bookClass(id);
  expect(booked.status, await booked.clone().text()).toBe(201);

  await runContractExpiryCheck(); // lessons already booked stay booked
  expect(await db.select().from(ptSessions).where(eq(ptSessions.contractId, id))).toMatchObject([{ status: 'BOOKED' }]);
  expect(await bookingStatus((await booked.json()).data.id)).toBe('CONFIRMED');

  const marked = await db.transaction(tx => markPtAttendance(tx, byCoach.session.id, { coachId, attended: true, now: new Date(`${tomorrow}T09:00+08:00`) }));
  expect(marked).toMatchObject({ ok: true });
  expect(await one(id)).toMatchObject({ status: 'ACTIVE', remainingCounts: 2 });
});

it('charges a group class held after the deadline, attended or missed', async () => {
  await db.update(tenants).set({ settings: { system: { bookingSettings: { deductNoShow: true, groupClassesEnabled: true } } } }).where(eq(tenants.id, tenantId));
  const id = await pack();
  for (const [attended, left] of [[true, 2], [false, 1]] as const) {
    const [booking] = await db.insert(bookings).values({ sessionId: await classOn(today), memberId, contractId: id, bookingStatus: 'CONFIRMED' }).returning();
    const marked = await db.transaction(tx => markBookingAttendance(tx, booking!.id, { attended, branchIds: [branchId],
      now: new Date(`${today}T18:30+08:00`) }));
    expect(marked).toMatchObject({ ok: true, remainingCounts: left });
  }
});

it('is promoted from the waitlist, while a membership ending before the class is not', async () => {
  const [id, membership] = [await pack(), await pack({ ...monthly, endDate: today })];
  for (const [contractId, expected] of [[id, 'CONFIRMED'], [membership, 'CANCELLED']] as const) {
    const sessionId = await classOn(tomorrow, 1);
    const [other] = await db.insert(members).values({ memberCode: 'W' + randomUUID().slice(0, 8), fullName: '佔位會員', phone: '09' + String(Math.random()).slice(2, 10),
      joinDate: today, tenantId, branchId, status: 'ACTIVE' }).returning();
    try {
      const [seat] = await db.insert(bookings).values({ sessionId, memberId: other!.id, bookingStatus: 'CONFIRMED', overrideReason: '體驗' }).returning();
      const [waiting] = await db.insert(bookings).values({ sessionId, memberId, contractId, bookingStatus: 'WAITLIST', waitlistPosition: 1 }).returning();
      await db.update(classSessions).set({ currentCount: 1, waitlistCount: 1 }).where(eq(classSessions.id, sessionId));
      expect((await api.post(`/api/bookings/${seat!.id}/cancel`, {})).status).toBe(200);
      expect(await bookingStatus(waiting!.id)).toBe(expected);
    } finally {
      await db.delete(notifications).where(eq(notifications.targetMemberId, other!.id));
      await db.delete(bookings).where(eq(bookings.memberId, other!.id));
      await db.delete(members).where(eq(members.id, other!.id));
    }
  }
});

it('lets the member in, and calls a paused pack paused rather than expired', async () => {
  const id = await pack();
  const lookup = async () => (await (await api.get('/api/check-ins/member-lookup?q=' + encodeURIComponent((await db.select().from(members)
    .where(eq(members.id, memberId)))[0]!.memberCode!))).json()).data.find((row: { id: string }) => row.id === memberId);
  expect((await lookup()).contract).toMatchObject({ id });
  const entered = await api.post('/api/check-ins', { memberId, branchId, checkInMethod: 'MANUAL' });
  expect(entered.status, await entered.clone().text()).toBe(201);
  await db.delete(checkIns).where(eq(checkIns.memberId, memberId));

  await db.update(contracts).set({ status: 'PAUSED' }).where(eq(contracts.id, id));
  expect(await lookup()).toMatchObject({ contract: null, contractRefusal: 'paused' });
  expect(await (await api.post('/api/check-ins', { memberId, branchId, checkInMethod: 'MANUAL' })).json()).toMatchObject({ code: 'CONTRACT_PAUSED' });
});

it('expires once the last lesson is used, and comes back when a correction returns one', async () => {
  const id = await pack({ remainingCounts: 1 });
  const [lesson] = await db.insert(ptSessions).values({ tenantId, branchId, coachId, memberId, contractId: id, sessionDate: today,
    startTime: '09:00', endTime: '10:00', bookedBy: 'COACH' }).returning();
  const now = new Date(`${today}T10:00+08:00`);
  const mark = (attended: boolean) => db.transaction(tx => markPtAttendance(tx, lesson!.id, { coachId, attended, reason: '點錯人', now }));
  await runContractExpiryCheck();
  expect((await one(id)).status).toBe('ACTIVE');
  expect(await mark(true)).toMatchObject({ ok: true });
  await runContractExpiryCheck();
  expect(await one(id)).toMatchObject({ status: 'EXPIRED', remainingCounts: 0 });
  expect(await memberStatus()).toBe('EXPIRED');

  expect(await mark(false)).toMatchObject({ ok: true });
  expect(await one(id)).toMatchObject({ status: 'ACTIVE', remainingCounts: 1 });
  expect(await memberStatus()).toBe('ACTIVE');
});

it('lets the member sign for the last lesson, and comes back when that is corrected', async () => {
  const id = await pack({ remainingCounts: 1 });
  const [lesson] = await db.insert(ptSessions).values({ tenantId, branchId, coachId, memberId, contractId: id, sessionDate: today,
    startTime: '09:00', endTime: '10:00', bookedBy: 'COACH' }).returning();
  const now = new Date(`${today}T10:00+08:00`);
  expect(await db.transaction(tx => signPtAttendance(tx, lesson!.id, { coachId, strokes: [[{ x: 1, y: 1 }, { x: 9, y: 9 }]], now })))
    .toMatchObject({ ok: true, alreadyAttended: false, session: { status: 'COMPLETED', attendanceMethod: 'SIGNATURE', countDeducted: true } });
  await runContractExpiryCheck();
  expect(await one(id)).toMatchObject({ status: 'EXPIRED', remainingCounts: 0 });

  expect(await db.transaction(tx => markPtAttendance(tx, lesson!.id, { coachId, attended: false, reason: '點錯人', now }))).toMatchObject({ ok: true });
  expect(await one(id)).toMatchObject({ status: 'ACTIVE', remainingCounts: 1 });
  expect(await memberStatus()).toBe('ACTIVE');
});

it('also comes back when a group class is corrected, but never lifts a ban', async () => {
  const id = await pack({ remainingCounts: 0, status: 'EXPIRED' });
  await db.update(members).set({ status: 'BANNED' }).where(eq(members.id, memberId));
  const [booking] = await db.insert(bookings).values({ sessionId: await classOn(today), memberId, contractId: id, bookingStatus: 'ATTENDED',
    countDeducted: true, deductedCounts: 1 }).returning();
  const corrected = await db.transaction(tx => markBookingAttendance(tx, booking!.id, { attended: false, reason: '點錯人', branchIds: [branchId],
    now: new Date(`${today}T20:00+08:00`) }));
  expect(corrected).toMatchObject({ ok: true, remainingCounts: 1 });
  expect((await one(id)).status).toBe('ACTIVE');
  expect(await memberStatus()).toBe('BANNED');
});

it('is active again when its cancellation is undone', async () => {
  for (const [values, expected] of [[{}, 'ACTIVE'], [{ remainingCounts: 0 }, 'EXPIRED'], [monthly, 'EXPIRED']] as const) {
    const id = await pack(values);
    expect((await api.post(`/api/contracts/${id}/cancel`, { reason: '誤按' })).status).toBe(200);
    const [{ operationId }] = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, id)).orderBy(desc(auditLogs.createdAt)) as { operationId: string | null }[] as [{ operationId: string }];
    const undone = await api.post(`/api/audit-logs/operations/${operationId}/revert`, { reason: '誤按' });
    expect(undone.status, await undone.clone().text()).toBe(200);
    expect((await one(id)).status).toBe(expected);
  }
});

it('keeps lessons booked past the deadline when an extension is taken back', async () => {
  const id = await pack({ endDate: today });
  expect((await api.post(`/api/contracts/${id}/extend`, { days: 7, reason: '補償' })).status).toBe(200);
  const [log] = await db.select().from(contractLogs).where(eq(contractLogs.contractId, id));
  expect(await bookPt(id, 'COACH')).toMatchObject({ ok: true });
  const [{ operationId }] = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, log!.id)) as { operationId: string | null }[] as [{ operationId: string }];
  const undone = await api.post(`/api/audit-logs/operations/${operationId}/revert`, { reason: '誤按' });
  expect(undone.status, await undone.clone().text()).toBe(200);
  expect(await one(id)).toMatchObject({ status: 'ACTIVE', endDate: today });
});

const undoLast = async (id: string) => {
  const rows = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, id)).orderBy(desc(auditLogs.createdAt)).limit(1);
  return api.post(`/api/audit-logs/operations/${rows[0]!.operationId}/revert`, { reason: '誤按' });
};
const pause = async (id: string, startDate: string) => {
  const response = await api.post(`/api/contracts/${id}/pause`, { startDate, endDate: addDays(today, 30), reason: '出國' });
  expect(response.status, await response.clone().text()).toBe(200);
  return (await one(id)).endDate;
};

it('is not refundable again through a pause that starts after the deadline', async () => {
  await db.update(membershipPlans).set({ allowPause: true }).where(eq(membershipPlans.id, TEST_COUNT_PLAN_ID));
  const id = await pack();
  expect(await pause(id, today)).toBe(yesterday);
  expect((await api.post(`/api/contracts/${id}/resume`, {})).status).toBe(200);
  expect(await one(id)).toMatchObject({ status: 'ACTIVE', endDate: yesterday });
  expect((await undoLast(id)).status).toBe(200); // back to paused
  expect(await one(id)).toMatchObject({ status: 'PAUSED', endDate: yesterday });

  const undone = await pack();
  await pause(undone, today);
  expect((await undoLast(undone)).status).toBe(200);
  expect(await one(undone)).toMatchObject({ status: 'ACTIVE', endDate: yesterday });

  // The first day of the pause decides, also when it is dated back.
  const lastDay = await pack();
  expect(await pause(lastDay, yesterday)).toBe(addDays(yesterday, 31));
  const dayAfter = await pack({ endDate: addDays(today, -2) });
  expect(await pause(dayAfter, yesterday)).toBe(addDays(today, -2));
  const membership = await pack(monthly);
  expect(await pause(membership, today)).toBe(addDays(yesterday, 30));
});

it('does not go back to a pause that would reopen a deadline passed since', async () => {
  const day = (n: number) => addDays(today, n);
  // Paused 20 days ago for 40 days: resuming today puts the deadline back to 10 days ago.
  const id = await pack({ endDate: day(10), status: 'PAUSED' });
  await db.insert(contractLogs).values({ contractId: id, tenantId, branchId, logType: 'PAUSE', startDate: day(-20), endDate: day(20), daysAffected: 40 });
  expect((await api.post(`/api/contracts/${id}/resume`, {})).status).toBe(200);
  expect((await one(id)).endDate).toBe(day(-10));
  const refused = await undoLast(id);
  expect(refused.status).toBe(409);
  expect((await refused.json()).error).toContain('可退費期限');
  expect(await one(id)).toMatchObject({ status: 'ACTIVE', endDate: day(-10) });
});

it('cannot be extended after the deadline, and taking an extension back never moves it forward', async () => {
  const id = await pack();
  const refused = await api.post(`/api/contracts/${id}/extend`, { days: 30 });
  expect(refused.status).toBe(400);
  expect((await refused.json()).error).toBe('可退費期限已過，套票仍可上課，不需展延');
  expect((await one(id)).endDate).toBe(yesterday);
  const membership = await pack(monthly);
  expect((await api.post(`/api/contracts/${membership}/extend`, { days: 30 })).status).toBe(200);

  const extended = await pack({ endDate: today });
  expect((await api.post(`/api/contracts/${extended}/extend`, { days: 1 })).status).toBe(200);
  expect((await undoLast(extended)).status).toBe(200);
  expect((await one(extended)).endDate).toBe(today);
});

/** Sends a request two days ago, when a contract that ended yesterday was still within its dates. */
async function twoDaysAgo(path: string, body: object) {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${addDays(today, -2)}T09:00+08:00`) });
  try {
    // Its own session: activity on this clock would leave the shared one already expired today.
    const response = await createAuthClient(await getAuthToken()).post(path, body);
    expect(response.ok, await response.clone().text()).toBe(true);
  } finally {
    vi.useRealTimers();
  }
}

it('is active again when a transfer made before the deadline is undone after it', async () => {
  await db.update(membershipPlans).set({ allowTransfer: true }).where(eq(membershipPlans.tenantId, tenantId));
  for (const [values, expected] of [[{}, 'ACTIVE'], [monthly, 'EXPIRED']] as const) {
    const [taker] = await db.insert(members).values({ tenantId, branchId, memberCode: 'PD' + randomUUID().slice(0, 8), fullName: '虛構受讓人',
      phone: '09' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0'), joinDate: today, status: 'INACTIVE' }).returning();
    const id = await pack({ paidAmount: '10000', paymentStatus: 'PAID', ...values });
    await twoDaysAgo(`/api/contracts/${id}/transfer`, { toMemberId: taker!.id });
    expect((await one(id)).status).toBe('TRANSFERRED');
    const undone = await undoLast(id);
    expect(undone.status, await undone.clone().text()).toBe(200);
    expect(await one(id)).toMatchObject({ status: expected, endDate: yesterday });
  }
});

it('takes back an extension after the original deadline has passed, unlike for a membership', async () => {
  const [id, membership] = [await pack(), await pack(monthly)];
  for (const contractId of [id, membership]) {
    await twoDaysAgo(`/api/contracts/${contractId}/extend`, { days: 7 });
    expect((await one(contractId)).endDate).toBe(addDays(yesterday, 7));
  }
  const undone = await undoLast(id);
  expect(undone.status, await undone.clone().text()).toBe(200);
  expect(await one(id)).toMatchObject({ status: 'ACTIVE', remainingCounts: 3, endDate: yesterday });
  const refused = await undoLast(membership);
  expect(refused.status).toBe(409);
  expect((await refused.json()).error).toContain('已早於今天');
  expect((await one(membership)).endDate).toBe(addDays(yesterday, 7));
});

it('reminds about the refund deadline of a pack, not about losing the lessons', async () => {
  const expiryMail = vi.spyOn(emailService, 'sendContractExpiry').mockResolvedValue(true);
  const mail = vi.spyOn(emailService, 'send').mockResolvedValue(true);
  try {
    const endDate = addDays(today, 7);
    const [id, membership] = [await pack({ endDate }), await pack({ ...monthly, endDate })];
    await runMemberReminders();
    const reminder = async (contractId: string) => (await db.select().from(notifications).where(eq(notifications.referenceId, contractId)))
      .find(row => row.targetMemberId === memberId)!;
    expect(await reminder(id)).toMatchObject({ title: '可退費期限將屆 - 7 天', notificationType: 'expiring_7d' });
    expect((await reminder(id)).message).toMatch(new RegExp(`可退費至 ${endDate}，之後仍可上完剩餘堂數`));
    expect((await reminder(membership)).title).toBe('會籍即將到期 - 7 天');
    expect(mail.mock.calls.map(([message]) => message.subject)).toEqual(['可退費期限將屆 - 7 天']);
    expect(expiryMail).toHaveBeenCalledTimes(1);
  } finally {
    expiryMail.mockRestore();
    mail.mockRestore();
  }
});

it('prints the refund period on the contract summary', async () => {
  const id = await pack();
  const summary = contractSummary((await loadContractDocument(id, tenantId, [branchId]))!.data);
  expect(summary).toContainEqual({ label: '可退費期間', value: `${addDays(today, -71)} 至 ${yesterday}` });
  expect(summary.map(row => row.label)).not.toContain('合約期間');
});

it('changes nothing for a membership by the month', async () => {
  const id = await pack(monthly);
  expect((await bookClass(id)).status).toBe(400);
  expect(await (await api.post('/api/check-ins', { memberId, branchId, checkInMethod: 'MANUAL' })).json()).toMatchObject({ code: 'CONTRACT_EXPIRED' });
  await runContractExpiryCheck();
  expect((await one(id)).status).toBe('EXPIRED');
});
