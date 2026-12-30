import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { auditLogs, bookings, classSessions, contractLogs, contracts, db, members, membershipPlans, notifications, tenants } from '../src/db/index.js';
import { closeOverdueClasses } from '../src/cron/class-attendance.js';
import * as bookingService from '../src/services/booking.js';
import { cancelClassSession, markBookingAttendance } from '../src/services/booking.js';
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

  it('closes the remaining classes when one fails, and retries it on the next run', async () => {
    const [failing, next] = [await schedule('2020-07-01', 1), await schedule('2020-07-02', 1)];
    const status = async (id: string) => (await db.select().from(classSessions).where(eq(classSessions.id, id)))[0].sessionStatus;
    const original = bookingService.completeClassSession;
    let broken = true;
    const complete = vi.spyOn(bookingService, 'completeClassSession').mockImplementation(async (...args) => {
      if (broken && args[1].id === failing.session.id) throw new Error('broken class');
      return original(...args);
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const now = new Date('2020-07-03T13:00:00+08:00');
      await closeOverdueClasses(now);
      expect([await status(failing.session.id), await status(next.session.id)]).toEqual(['SCHEDULED', 'COMPLETED']);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('class-attendance failed'), failing.session.id, expect.anything());
      broken = false;
      await closeOverdueClasses(now);
      expect(await status(failing.session.id)).toBe('COMPLETED');
    } finally {
      complete.mockRestore();
      log.mockRestore();
    }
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
    const correct = () => db.transaction(tx => markBookingAttendance(tx, booking.id, { attended: true, reason: '點名更正' }));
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
      attended, reason: '點名更正', now: new Date('2020-03-03T10:05:00+08:00'),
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
        attended, reason: '點名更正', now: new Date('2020-03-05T10:15:00+08:00'),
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
    await closeOverdueClasses(new Date('2020-03-10T11:00:00+08:00'));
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

  // promoteWaitlist and booking lock contracts latest expiry first; charging and refunding several must match.
  it.each(['close', 'cancel'] as const)('%s locks the session contracts latest expiry first', async (operation) => {
    await db.update(tenants).set({ settings: { system: { bookingSettings: { deductNoShow: true } } } }).where(eq(tenants.id, TEST_TENANT_ID));
    const day = operation === 'close' ? '2020-05-01' : '2020-05-02';
    const [session] = await db.insert(classSessions).values({ classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate: day,
      startTime: '10:00', endTime: '11:00', maxCapacity: 10, currentCount: 2 }).returning();
    // id order is the opposite of the expiry order
    const [first, last] = [randomUUID(), randomUUID()].sort();
    for (const [id, endDate] of [[first!, day], [last!, '2030-01-01']] as const) {
      const [member] = await db.insert(members).values({ memberCode: 'LK' + id.slice(0, 8), fullName: 'Lock', phone: '09' + id.slice(0, 8),
        tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, joinDate: day }).returning();
      await db.insert(contracts).values({ id, memberId: member!.id, tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID,
        planId: TEST_COUNT_PLAN_ID, contractNo: 'LK' + id.slice(0, 8), startDate: day, endDate, originalEndDate: endDate,
        status: 'ACTIVE', totalAmount: '500', remainingCounts: 1 });
      await db.insert(bookings).values({ sessionId: session!.id, memberId: member!.id, contractId: id,
        ...(operation === 'close' ? { bookingStatus: 'CONFIRMED' as const }
          : { bookingStatus: 'ATTENDED' as const, countDeducted: true, deductedCounts: 1 }) });
    }
    let run!: Promise<unknown>;
    try {
      await db.transaction(async tx => {
        const [holder] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid from contracts where id = ${last} for no key update`);
        run = operation === 'close' ? closeOverdueClasses(new Date('2020-05-02T11:00:00+08:00'))
          : db.transaction(other => cancelClassSession(other, session!, TEST_TENANT_ID, null, '測試'));
        await vi.waitFor(async () => {
          const [waiter] = await db.execute(sql`select pid from pg_locks where not granted and ${holder!.pid}::int = any(pg_blocking_pids(pid))`);
          expect(waiter).toBeDefined();
        }, { timeout: 5000 });
        await tx.execute(sql`select id from contracts where id = ${first} for no key update nowait`);
      });
    } finally {
      await Promise.allSettled([run]);
    }
    await run;
    const rows = await db.select({ left: contracts.remainingCounts }).from(contracts).where(inArray(contracts.id, [first!, last!]));
    expect(rows.map(row => row.left)).toEqual(operation === 'close' ? [0, 0] : [2, 2]);
  });
});
