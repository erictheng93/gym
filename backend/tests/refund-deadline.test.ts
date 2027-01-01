import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { closeOverduePtSessions } from '../src/cron/pt-attendance.js';
import { auditLogs, bookings, classSessions, contractLogs, contracts, db, payments, ptSessions, users } from '../src/db/index.js';
import { markPtAttendance } from '../src/services/personal-training.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { whileUncommitted } from './blocked-by.js';
import {
  cleanupCoachTestFixtures, createAuthClient, createCoachTestFixtures, getAuthToken, TEST_BOOKING_ID, TEST_BRANCH_ID as branchId, TEST_COACH_EMPLOYEE_ID as coachId,
  TEST_COACH_SESSION_ID, TEST_COUNT_PLAN_ID, TEST_MEMBER_ID as memberId, TEST_PLAN_ID, TEST_TENANT_ID as tenantId, TEST_USER_ID as userId,
} from './helpers.js';

const today = localToday(), yesterday = addDays(today, -1);
let api: ReturnType<typeof createAuthClient>;

const role = (value: 'manager' | 'staff') => db.update(users).set({ role: value }).where(eq(users.id, userId));
/** 10 lessons for 10,000, paid in full, 3 of them left. */
async function pack(values: Partial<typeof contracts.$inferInsert> = {}) {
  const [row] = await db.insert(contracts).values({ memberId, tenantId, branchId, planId: TEST_COUNT_PLAN_ID, contractNo: 'RD-' + randomUUID().slice(0, 8),
    startDate: addDays(today, -71), endDate: yesterday, originalEndDate: yesterday, status: 'ACTIVE', totalAmount: '10000', paidAmount: '10000',
    paymentStatus: 'PAID', soldCounts: 10, remainingCounts: 3, ...values }).returning();
  await db.insert(payments).values({ contractId: row!.id, memberId, branchId, tenantId, amount: '10000', paymentMethod: 'CASH', type: 'INCOME', status: 'COMPLETED' });
  return row!.id;
}
const refund = (contractId: string, amount: number, lateReason?: string) =>
  api.post('/api/payments', { contractId, memberId, branchId, amount, paymentMethod: 'CASH', paymentType: 'REFUND', lateReason });
const cancel = (contractId: string, amount?: number, lateReason?: string) =>
  api.post(`/api/contracts/${contractId}/cancel`, { reason: '會員搬家', ...(amount && { refund: { amount, paymentMethod: 'CASH', lateReason } }) });
const one = async (id: string) => (await db.select().from(contracts).where(eq(contracts.id, id)))[0]!;
const refunds = async (id: string) => (await db.select().from(payments).where(and(eq(payments.contractId, id), eq(payments.type, 'REFUND')))).map(row => row.amount);
const logs = async (id: string) => (await db.select().from(contractLogs).where(eq(contractLogs.contractId, id))).map(row => [row.logType, row.reason]);
const audit = async (resourceId: string) => (await db.select().from(auditLogs).where(eq(auditLogs.resourceId, resourceId)).orderBy(desc(auditLogs.createdAt)))[0]!;

beforeEach(async () => {
  await createCoachTestFixtures();
  api = createAuthClient(await getAuthToken());
  await role('manager');
});
afterEach(async () => {
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, tenantId));
  await db.delete(payments).where(eq(payments.tenantId, tenantId));
  await cleanupCoachTestFixtures();
});

it('refunds a class pack through its last day, and only with a reason afterwards', async () => {
  const lastDay = await pack({ endDate: today });
  expect((await refund(lastDay, 1000)).status).toBe(201);
  expect(await logs(lastDay)).toEqual([]);

  const late = await pack();
  for (const reason of [undefined, '', '   ']) {
    const refused = await refund(late, 1000, reason);
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toContain(yesterday);
  }
  expect(await refunds(late)).toEqual([]);
  const allowed = await refund(late, 1000, '教練離職');
  expect(allowed.status, await allowed.clone().text()).toBe(201);
  expect(await logs(late)).toEqual([['REFUND', '期限後例外退款 NT$ 1000.00：教練離職']]);
  expect((await audit((await allowed.json()).data.id)).metadata).toMatchObject({ reason: '教練離職' });
  await role('staff');
  expect((await refund(late, 1000, '教練離職')).status).toBe(403);
});

it('holds a refund given with a cancellation to the same deadline', async () => {
  const id = await pack();
  const refused = await cancel(id, 3000);
  expect(refused.status).toBe(400);
  expect((await refused.json()).error).toContain('期限');
  expect(await one(id)).toMatchObject({ status: 'ACTIVE' });
  expect([await refunds(id), await logs(id)]).toEqual([[], []]);

  await role('staff');
  expect((await cancel(id, 3000, '停業')).status).toBe(403);
  await role('manager');
  expect((await cancel(id, 3000, '停業')).status).toBe(200);
  expect(await one(id)).toMatchObject({ status: 'CANCELLED' });
  expect(await refunds(id)).toEqual(['3000.00']);
  expect((await logs(id)).sort()).toEqual([['CANCEL', '會員搬家'], ['REFUND', '期限後例外退款 NT$ 3000.00：停業']]);

  const unrefunded = await pack();
  expect((await cancel(unrefunded)).status).toBe(200); // the deadline limits money, not cancelling
});

it('can undo a refund given after the deadline', async () => {
  const id = await pack();
  const paymentId = (await (await refund(id, 1000, '教練離職')).json()).data.id;
  const undone = await api.post(`/api/audit-logs/operations/${(await audit(paymentId)).operationId}/revert`, { reason: '誤登' });
  expect(undone.status, await undone.clone().text()).toBe(200);
  expect((await db.select().from(payments).where(eq(payments.id, paymentId)))[0]).toMatchObject({ status: 'VOIDED' });
  expect(await one(id)).toMatchObject({ status: 'ACTIVE', paidAmount: '10000.00' });
  expect((await logs(id)).map(([type]) => type).sort()).toEqual(['REFUND', 'REVERT']);
});

it('leaves memberships by the month as they were', async () => {
  const refunded = await pack({ planId: TEST_PLAN_ID, remainingCounts: null, soldCounts: null });
  expect((await refund(refunded, 1000)).status).toBe(201);
  expect((await cancel(refunded, 1000)).status).toBe(200);
  expect((await logs(refunded)).map(([type]) => type)).toEqual(['CANCEL']);
});

const lesson = async (contractId: string, sessionDate: string, startTime: string, endTime: string) => (await db.insert(ptSessions).values({
  tenantId, branchId, coachId, memberId, contractId, sessionDate, startTime, endTime, bookedBy: 'COACH' }).returning())[0]!.id;

it.each([['class pack', {}], ['membership', { planId: TEST_PLAN_ID, remainingCounts: null, soldCounts: null }]] as const)(
  'waits for roll call before ending a %s, but not for a partial refund', async (_, plan) => {
    const id = await pack({ endDate: addDays(today, 30), ...plan });
    // Two days ago: the window has closed, whatever the time of day the test runs.
    const lessonId = await lesson(id, addDays(today, -2), '09:00', '10:00');
    const blocked = async () => {
      for (const response of [await cancel(id), await cancel(id, 3000), await refund(id, 9000)]) {
        expect(response.status).toBe(409);
        expect((await response.json()).error).toContain('請先完成點名（教練課可由店長在「教練課」頁補點名），逾時未點名的會由系統標為未到');
      }
      expect(await one(id)).toMatchObject({ status: 'ACTIVE' });
    };
    expect((await refund(id, 1000)).status).toBe(201);
    await blocked(); // 9,000 more would reach the full 10,000
    await db.update(ptSessions).set({ status: 'NO_SHOW' }).where(eq(ptSessions.id, lessonId));

    await db.update(classSessions).set({ sessionDate: yesterday, sessionStatus: 'SCHEDULED' }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
    const booking = (values: Partial<typeof bookings.$inferInsert>) => db.update(bookings).set(values).where(eq(bookings.id, TEST_BOOKING_ID));
    await booking({ contractId: id, bookingStatus: 'CONFIRMED' });
    await blocked();
    await booking({ bookingStatus: 'NO_SHOW' });
    await lesson(id, addDays(today, 1), '09:00', '10:00');
    expect((await refund(id, 9000)).status).toBe(201);
    expect(await one(id)).toMatchObject({ status: 'CANCELLED', paymentStatus: 'REFUNDED' });
  });

it('waits for a roll call in progress and keeps the lesson it recorded', async () => {
  const id = await pack({ endDate: addDays(today, 30) });
  const lessonId = await lesson(id, yesterday, '09:00', '10:00');
  const mark = (tx: Parameters<Parameters<typeof whileUncommitted>[0]>[0]) =>
    markPtAttendance(tx, lessonId, { coachId, attended: true, now: new Date(`${yesterday}T10:00+08:00`) });
  const response = await whileUncommitted(async tx => { expect(await mark(tx)).toMatchObject({ ok: true }); }, () => refund(id, 10000));
  expect(response.status, await response.clone().text()).toBe(201);
  expect(await one(id)).toMatchObject({ status: 'CANCELLED', paymentStatus: 'REFUNDED', remainingCounts: 2 });
  expect((await db.select().from(ptSessions).where(eq(ptSessions.id, lessonId)))[0]).toMatchObject({ status: 'COMPLETED', countDeducted: true });
});

it('lets a manager mark a lesson the system closed as taken before cancelling', async () => {
  const id = await pack({ endDate: addDays(today, 30) });
  const lessonId = await lesson(id, addDays(today, -2), '09:00', '10:00');
  expect((await cancel(id)).status).toBe(409);
  await closeOverduePtSessions();
  const session = async () => (await db.select().from(ptSessions).where(eq(ptSessions.id, lessonId)))[0]!;
  expect(await session()).toMatchObject({ status: 'NO_SHOW', countDeducted: false });

  const undone = await api.post(`/api/audit-logs/operations/${(await audit(lessonId)).operationId}/revert`, { reason: '當天有上課' });
  expect(undone.status, await undone.clone().text()).toBe(200);
  expect(await session()).toMatchObject({ status: 'COMPLETED', countDeducted: true });
  expect((await one(id)).remainingCounts).toBe(2);
  expect((await cancel(id, 2000)).status).toBe(200);
  expect(await one(id)).toMatchObject({ status: 'CANCELLED', remainingCounts: 2 });
  expect(await refunds(id)).toEqual(['2000.00']);
});
