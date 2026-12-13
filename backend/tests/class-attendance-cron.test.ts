import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLogs, bookings, classSessions, contractLogs, contracts, db, members, membershipPlans, notifications, tenants } from '../src/db/index.js';
import { closeOverdueClasses } from '../src/cron/class-attendance.js';
import { markBookingAttendance } from '../src/services/booking.js';
import { createTestFixtures, cleanupTestFixtures, TEST_BRANCH_ID, TEST_CLASS_ID, TEST_COUNT_PLAN_ID,
  TEST_MEMBER_ID, TEST_PLAN_ID, TEST_TENANT_ID } from './helpers.js';

describe('automatic class completion', () => {
  beforeAll(async () => {
    await createTestFixtures();
    await db.update(membershipPlans).set({ includesGroupClasses: false }).where(eq(membershipPlans.id, TEST_COUNT_PLAN_ID));
  });
  afterAll(cleanupTestFixtures);

  async function schedule(day: string, balance: number) {
    const [session] = await db.insert(classSessions).values({
      classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate: day,
      startTime: '10:00', endTime: '11:00', maxCapacity: 10, currentCount: 1,
    }).returning();
    const [contract] = await db.insert(contracts).values({
      memberId: TEST_MEMBER_ID, tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, planId: TEST_COUNT_PLAN_ID,
      contractNo: 'NOSHOW-' + day, startDate: day, endDate: day, originalEndDate: day,
      status: 'ACTIVE', totalAmount: '500', remainingCounts: balance,
    }).returning();
    const [booking] = await db.insert(bookings).values({ sessionId: session.id, memberId: TEST_MEMBER_ID,
      contractId: contract.id, bookingStatus: 'CONFIRMED' }).returning();
    return { session, contract, booking };
  }

  it.each([false, true])('closes at the deadline exactly once with deduction %s', async deductNoShow => {
    const day = deductNoShow ? '2020-03-02' : '2020-03-01';
    await db.update(tenants).set({ settings: { system: { bookingSettings: { attendanceCloseHours: 2, deductNoShow } } } })
      .where(eq(tenants.id, TEST_TENANT_ID));
    const { session, contract, booking } = await schedule(day, 1);
    const [waitingMember] = await db.insert(members).values({
      memberCode: 'W-' + day, fullName: 'Waiting', phone: '09122334' + day.slice(-2), tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, joinDate: day,
    }).returning();
    const [waiter] = await db.insert(bookings).values({ sessionId: session.id, memberId: waitingMember.id,
      bookingStatus: 'WAITLIST', waitlistPosition: 1 }).returning();
    const deadline = new Date(day + 'T13:00:00+08:00');
    await closeOverdueClasses(new Date(deadline.getTime() - 1));
    expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0].bookingStatus).toBe('CONFIRMED');
    await Promise.all([closeOverdueClasses(deadline), closeOverdueClasses(deadline)]);
    expect((await db.select().from(classSessions).where(eq(classSessions.id, session.id)))[0]).toMatchObject({
      sessionStatus: 'COMPLETED', waitlistCount: 0,
    });
    expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0]).toMatchObject({
      bookingStatus: 'NO_SHOW', countDeducted: deductNoShow, deductedCounts: deductNoShow ? 1 : 0,
    });
    expect((await db.select().from(contracts).where(eq(contracts.id, contract.id)))[0].remainingCounts).toBe(deductNoShow ? 0 : 1);
    const logs = await db.select().from(contractLogs).where(eq(contractLogs.contractId, contract.id));
    expect(logs).toHaveLength(deductNoShow ? 1 : 0);
    if (deductNoShow) expect(logs[0].reason).toBe(`未到扣堂 - ${booking.id}`);
    expect((await db.select().from(bookings).where(eq(bookings.id, waiter.id)))[0].bookingStatus).toBe('CANCELLED');
    expect(await db.select().from(notifications).where(eq(notifications.referenceId, waiter.id))).toHaveLength(1);
  });

  it('uses the following day for the end of a class crossing midnight', async () => {
    const { session, booking } = await schedule('2020-03-06', 1);
    await db.update(classSessions).set({ startTime: '23:30', endTime: '00:30' }).where(eq(classSessions.id, session.id));
    await db.update(tenants).set({ settings: { system: { bookingSettings: { attendanceCloseHours: 1 } } } })
      .where(eq(tenants.id, TEST_TENANT_ID));
    await closeOverdueClasses(new Date('2020-03-07T01:29:59+08:00'));
    expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0].bookingStatus).toBe('CONFIRMED');
    await closeOverdueClasses(new Date('2020-03-07T01:30:00+08:00'));
    expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0].bookingStatus).toBe('NO_SHOW');
  });

  it('allows staff to correct a past covered no-show after expiry but not during suspension', async () => {
    const { contract, booking, session } = await schedule('2020-04-09', 1);
    await db.update(bookings).set({ bookingStatus: 'NO_SHOW' }).where(eq(bookings.id, booking.id));
    await db.update(classSessions).set({ sessionStatus: 'COMPLETED' }).where(eq(classSessions.id, session.id));
    await db.update(contracts).set({ status: 'EXPIRED' }).where(eq(contracts.id, contract.id));
    const correct = () => db.transaction(tx => markBookingAttendance(tx, booking.id, { attended: true }));
    try {
      await db.update(members).set({ status: 'SUSPENDED' }).where(eq(members.id, TEST_MEMBER_ID));
      expect(await correct()).toMatchObject({ ok: false, status: 403 });
      await db.update(members).set({ status: 'EXPIRED' }).where(eq(members.id, TEST_MEMBER_ID));
      expect(await correct()).toMatchObject({ ok: true, status: 'ATTENDED', remainingCounts: 0 });
    } finally {
      await db.update(members).set({ status: 'ACTIVE' }).where(eq(members.id, TEST_MEMBER_ID));
    }
  });

  it('preserves a manual no-show charge across correction and completion', async () => {
    await db.update(tenants).set({ settings: { system: { bookingSettings: { attendanceCloseHours: 2, deductNoShow: true } } } })
      .where(eq(tenants.id, TEST_TENANT_ID));
    const { contract, booking } = await schedule('2020-03-03', 1);
    const mark = (attended: boolean) => db.transaction(tx => markBookingAttendance(tx, booking.id, {
      attended, now: new Date('2020-03-03T10:05:00+08:00'),
    }));
    expect((await mark(false)).ok).toBe(true);
    expect((await mark(true)).ok).toBe(true);
    await closeOverdueClasses(new Date('2020-03-03T13:00:00+08:00'));
    expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0]).toMatchObject({ bookingStatus: 'ATTENDED', deductedCounts: 1 });
    expect(await db.select().from(contractLogs).where(eq(contractLogs.contractId, contract.id))).toHaveLength(1);
  });

  it('charges a flagged count plan once whether the member attends or is penalized as a no-show', async () => {
    await db.update(tenants).set({ settings: { system: { bookingSettings: { deductNoShow: true } } } }).where(eq(tenants.id, TEST_TENANT_ID));
    await db.update(membershipPlans).set({ includesGroupClasses: true }).where(eq(membershipPlans.id, TEST_COUNT_PLAN_ID));
    try {
      const { contract, booking } = await schedule('2020-03-05', 1);
      const mark = (attended: boolean) => db.transaction(tx => markBookingAttendance(tx, booking.id, {
        attended, now: new Date('2020-03-05T10:15:00+08:00'),
      }));
      for (const [attended, remaining] of [[true, 0], [false, 0], [true, 0]] as const) {
        expect((await mark(attended)).ok).toBe(true);
        expect((await db.select().from(contracts).where(eq(contracts.id, contract.id)))[0].remainingCounts).toBe(remaining);
      }
      expect((await db.select().from(contractLogs).where(eq(contractLogs.contractId, contract.id))).map(row => row.logType))
        .toEqual(['CLASS_USED']);
    } finally {
      await db.update(membershipPlans).set({ includesGroupClasses: false }).where(eq(membershipPlans.id, TEST_COUNT_PLAN_ID));
    }
  });

  it('never debits a time-based contract or an approved booking without a contract', async () => {
    await db.update(tenants).set({ settings: { system: { bookingSettings: { deductNoShow: true } } } })
      .where(eq(tenants.id, TEST_TENANT_ID));
    const unlimited = await schedule('2020-03-08', 1);
    await db.update(contracts).set({ planId: TEST_PLAN_ID, remainingCounts: null }).where(eq(contracts.id, unlimited.contract.id));
    const override = await schedule('2020-03-09', 1);
    await db.update(bookings).set({ contractId: null }).where(eq(bookings.id, override.booking.id));
    await closeOverdueClasses(new Date('2020-03-09T13:00:00+08:00'));
    for (const { booking, contract } of [unlimited, override]) {
      expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0]).toMatchObject({
        bookingStatus: 'NO_SHOW', countDeducted: false, deductedCounts: 0,
      });
      expect(await db.select().from(contractLogs).where(eq(contractLogs.contractId, contract.id))).toHaveLength(0);
    }
  });

  it('records a legacy credit shortfall and still closes without a negative balance', async () => {
    await db.update(tenants).set({ settings: { system: { bookingSettings: { attendanceCloseHours: 0, deductNoShow: true } } } })
      .where(eq(tenants.id, TEST_TENANT_ID));
    const { session, contract, booking } = await schedule('2020-03-04', 0);
    await closeOverdueClasses(new Date('2020-03-04T11:00:00+08:00'));
    expect((await db.select().from(classSessions).where(eq(classSessions.id, session.id)))[0].sessionStatus).toBe('COMPLETED');
    expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0]).toMatchObject({ bookingStatus: 'NO_SHOW', countDeducted: false });
    expect((await db.select().from(contracts).where(eq(contracts.id, contract.id)))[0].remainingCounts).toBe(0);
    expect(await db.select().from(contractLogs).where(eq(contractLogs.contractId, contract.id))).toHaveLength(0);
    const [audit] = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, booking.id), eq(auditLogs.category, 'attendance')));
    expect(audit.description).toContain('剩餘次數不足');
  });
});
