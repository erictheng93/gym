/**
 * Runs the cron jobs against the real test database. The unit tests in
 * rfm-analytics-cron.test.ts mock the DB and only inspect rendered SQL, which
 * cannot catch driver-level problems (e.g. binding a Date in a raw sql param).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { db, tenants, bookings, classSessions, cronJobSlots, contracts, contractLogs, members, payments, usageRecords, notifications, ptSessions, checkIns } from '../src/db/index.js';
import { emailService } from '../src/services/email.js';
import cron from 'node-cron';
import * as billing from '../src/cron/billing.js';
import { initCronJobs, runAsLeader } from '../src/cron/index.js';
import { runRFMSegmentation } from '../src/cron/rfm.js';
import { runContractExpiryCheck } from '../src/cron/contract-expiry.js';
import { runMemberReminders } from '../src/cron/reminders.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { runAnalyticsTasks } from '../src/cron/analytics.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  TEST_MEMBER_ID,
  TEST_EMPLOYEE_ID,
  TEST_TENANT_ID,
  TEST_BRANCH_ID,
  TEST_CLASS_ID,
  TEST_SESSION_ID,
  TEST_CONTRACT_ID,
} from './helpers.js';

describe('cron jobs against the real database', () => {
  beforeAll(async () => {
    await createTestFixtures();
  });

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  it('creates each expiry reminder and emails the member once per reminder', async () => {
    const [member] = await db.select().from(members).where(eq(members.id, TEST_MEMBER_ID));
    const [contract] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
    const send = vi.spyOn(emailService, 'sendContractExpiry').mockResolvedValue(true);
    try {
      const today = localToday();
      await db.update(contracts).set({ startDate: today, endDate: addDays(today, 7) }).where(eq(contracts.id, contract.id));
      await runMemberReminders();
      expect(await db.select().from(notifications).where(eq(notifications.referenceId, contract.id))).toHaveLength(0);
      expect(send).not.toHaveBeenCalled();

      await db.update(contracts).set({ startDate: addDays(today, -1) }).where(eq(contracts.id, contract.id));
      for (const days of [30, 14, 8, 6, 7, 3, 1]) {
        const endDate = addDays(localToday(), days);
        const shouldNotify = [30, 14, 7].includes(days);
        await db.update(contracts).set({ status: 'ACTIVE', endDate }).where(eq(contracts.id, contract.id));
        await runMemberReminders();
        await runMemberReminders();

        const rows = await db.select().from(notifications).where(and(eq(notifications.referenceId, contract.id), eq(notifications.targetMemberId, member.id)));
        expect(rows).toHaveLength(shouldNotify ? 1 : 0);
        expect(send).toHaveBeenCalledTimes(shouldNotify ? 1 : 0);
        if (shouldNotify) {
          expect(rows[0]).toMatchObject({
            targetMemberId: member.id, branchId: null, referenceType: 'contract_expiration', notificationType: `expiring_${days}d`,
          });
          expect(rows[0].message).toContain(endDate);
          expect(send).toHaveBeenCalledWith(member.email, member.fullName, contract.contractNo, endDate, days);
        }
        await db.delete(notifications).where(eq(notifications.referenceId, contract.id));
        send.mockClear();
      }
      await db.update(members).set({ notificationPreferences: { types: { contract_expiry: false } } }).where(eq(members.id, member.id));
      await db.update(contracts).set({ endDate: addDays(localToday(), 14), salesPersonId: TEST_EMPLOYEE_ID }).where(eq(contracts.id, contract.id));
      await runMemberReminders();
      await runMemberReminders();
      expect(send).not.toHaveBeenCalled();
      expect(await db.select().from(notifications).where(eq(notifications.referenceId, contract.id)))
        .toMatchObject([{ targetMemberId: null, targetEmployeeId: TEST_EMPLOYEE_ID, branchId: TEST_BRANCH_ID }]);
    } finally {
      await db.update(members).set({ notificationPreferences: null }).where(eq(members.id, member.id));
      await db.update(contracts).set({ salesPersonId: contract.salesPersonId }).where(eq(contracts.id, contract.id));
      send.mockRestore();
      await db.delete(notifications).where(eq(notifications.referenceId, contract.id));
      await db.update(contracts).set({ status: contract.status, startDate: contract.startDate, endDate: contract.endDate }).where(eq(contracts.id, contract.id));
    }
  });

  it('retries failed course reminders, skips opted-out members and deduplicates each milestone', async () => {
    const [member] = await db.select().from(members).where(eq(members.id, TEST_MEMBER_ID));
    const send = vi.spyOn(emailService, 'send').mockResolvedValue(true);
    try {
      for (const hours of [24, 2]) {
        const starts = new Date(Date.now() + hours * 3600_000 - 40 * 60_000);
        const [session] = await db.insert(classSessions).values({
          branchId: TEST_BRANCH_ID, classId: TEST_CLASS_ID, maxCapacity: 3,
          sessionDate: localToday(starts), startTime: starts.toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei' }), endTime: '23:59',
        }).returning();
        const [booking] = await db.insert(bookings).values({ sessionId: session.id, memberId: member.id, bookedAt: new Date(Date.now() - 86400_000), bookingStatus: 'CONFIRMED' }).returning();
        try {
          const read = () => db.select().from(notifications).where(eq(notifications.referenceId, booking.id));
          await db.update(members).set({ notificationPreferences: { types: { booking_reminder: false } } }).where(eq(members.id, member.id));
          await runMemberReminders();
          expect(await read()).toHaveLength(0);
          await db.update(members).set({ notificationPreferences: null }).where(eq(members.id, member.id));
          send.mockClear().mockResolvedValueOnce(false);
          await runMemberReminders();
          expect(await read()).toMatchObject([{ notificationType: `booking_reminder_${hours}h`, status: 'pending' }]);
          await runMemberReminders();
          await runMemberReminders();
          expect(await read()).toMatchObject([{ status: 'active' }]);
          expect(send).toHaveBeenCalledTimes(2);
        } finally {
          await db.delete(notifications).where(eq(notifications.referenceId, booking.id));
          await db.delete(bookings).where(eq(bookings.id, booking.id));
          await db.delete(classSessions).where(eq(classSessions.id, session.id));
        }
      }
    } finally {
      send.mockRestore();
      await db.update(members).set({ notificationPreferences: null }).where(eq(members.id, member.id));
    }
  });

  it('uses the tenant reminder offsets and email switch for both contracts and classes', async () => {
    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, TEST_TENANT_ID));
    const [contract] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
    const starts = new Date(Date.now() + 3.75 * 3600_000);
    const [session] = await db.insert(classSessions).values({
      branchId: TEST_BRANCH_ID, classId: TEST_CLASS_ID, maxCapacity: 3,
      sessionDate: localToday(starts), startTime: starts.toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei' }), endTime: '23:59',
    }).returning();
    const [booking] = await db.insert(bookings).values({ sessionId: session.id, memberId: TEST_MEMBER_ID,
      bookedAt: new Date(Date.now() - 86400_000), bookingStatus: 'CONFIRMED' }).returning();
    const mail = vi.spyOn(emailService, 'send').mockResolvedValue(true);
    const expiryMail = vi.spyOn(emailService, 'sendContractExpiry').mockResolvedValue(true);
    try {
      await db.update(tenants).set({ settings: { system: { notificationSettings: { contractExpiryDays: [9], classReminderHours: [4], emailEnabled: false } } } }).where(eq(tenants.id, tenant.id));
      await db.update(contracts).set({ status: 'ACTIVE', startDate: addDays(localToday(), -1), endDate: addDays(localToday(), 9) }).where(eq(contracts.id, contract.id));
      await runMemberReminders();
      for (const [referenceId, type] of [[contract.id, 'expiring_9d'], [booking.id, 'booking_reminder_4h']]) {
        expect(await db.select().from(notifications).where(and(eq(notifications.referenceId, referenceId), eq(notifications.targetMemberId, TEST_MEMBER_ID))))
          .toMatchObject([{ status: 'active', notificationType: type }]);
      }
      expect(mail).not.toHaveBeenCalled();
      expect(expiryMail).not.toHaveBeenCalled();
    } finally {
      mail.mockRestore();
      expiryMail.mockRestore();
      await db.update(tenants).set({ settings: tenant.settings }).where(eq(tenants.id, tenant.id));
      await db.update(contracts).set({ status: contract.status, startDate: contract.startDate, endDate: contract.endDate }).where(eq(contracts.id, contract.id));
      for (const id of [contract.id, booking.id]) await db.delete(notifications).where(eq(notifications.referenceId, id));
      await db.delete(bookings).where(eq(bookings.id, booking.id));
      await db.delete(classSessions).where(eq(classSessions.id, session.id));
    }
  });

  it('logs a rejected scheduled job and allows the next tick to run', async () => {
    const schedule = vi.spyOn(cron, 'schedule').mockImplementation(cron.createTask);
    const failure = new Error('billing unavailable');
    const job = vi.spyOn(billing, 'runBillingTasks').mockRejectedValueOnce(failure).mockResolvedValueOnce(undefined);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      initCronJobs();
      const callback = schedule.mock.calls[0][1];
      if (typeof callback !== 'function') throw new Error('Expected billing callback');
      const dateLocalIso = '2026-12-01T03:00:00.000+08:00';
      const tick = { date: new Date(dateLocalIso), dateLocalIso, triggeredAt: new Date() };
      await callback(tick);
      expect(log).toHaveBeenCalledWith('[Cron] billing failed', expect.objectContaining({ message: 'billing unavailable' }));
      await callback(tick);
      await callback({ ...tick, dateLocalIso: '2026-12-01T03:00:15.000+08:00' });
      expect(job).toHaveBeenCalledTimes(2);
    } finally {
      for (const result of schedule.mock.results) result.value?.stop();
      vi.restoreAllMocks();
      await db.delete(cronJobSlots).where(eq(cronJobSlots.name, 'billing'));
    }
  });

  it('skips an overlapping job and releases the lock when the leader fails', async () => {
    let ready!: () => void;
    let finish!: () => void;
    const started = new Promise<void>(resolve => { ready = resolve; });
    const release = new Promise<void>(resolve => { finish = resolve; });
    let runs = 0;
    const name = 'test-overlap-' + crypto.randomUUID();
    const tick = '2026-12-01T03:00';
    const log = vi.spyOn(console, 'info');
    const first = runAsLeader(name, async () => {
      runs++;
      ready();
      await release;
      throw new Error('test failure');
    }, tick);
    const job = async () => { runs++; };
    await started;
    try {
      await runAsLeader(name, job, tick);
      expect(runs).toBe(1);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('already running'));
    } finally {
      finish();
      await expect(first).rejects.toThrow('test failure');
    }
    await runAsLeader(name, job, tick);
    await runAsLeader(name, job, tick);
    expect(runs).toBe(2);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('slot already processed'));
    await runAsLeader(name, job, '2026-12-01T04:00');
    expect(runs).toBe(3);
    log.mockRestore();
    await db.delete(cronJobSlots).where(eq(cronJobSlots.name, name));
  });

  it('keeps the lock while a job outlasts the idle-in-transaction limit', async () => {
    const name = 'test-idle-' + crypto.randomUUID();
    const url = new URL(process.env.DATABASE_URL!);
    url.searchParams.set('idle_in_transaction_session_timeout', '200');
    vi.stubEnv('DATABASE_URL', url.href);
    vi.resetModules();
    try {
      const strict = await import('../src/cron/index.js');
      let overlapped = false;
      await strict.runAsLeader(name, async () => {
        await new Promise(resolve => setTimeout(resolve, 600));
        await runAsLeader(name, async () => { overlapped = true; }, '2026-12-01T03:05');
      }, '2026-12-01T03:00');
      expect(overlapped).toBe(false);
      const [slot] = await db.select().from(cronJobSlots).where(eq(cronJobSlots.name, name));
      expect(slot?.lastSlot).toContain('03:00');
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
      await db.delete(cronJobSlots).where(eq(cronJobSlots.name, name));
    }
  });

  it('RFM segmentation runs and rewrites changed tags via the batched UPDATE', async () => {
    const [original] = await db.select({ tags: members.tags }).from(members).where(eq(members.id, TEST_MEMBER_ID));
    try {
      const preferences = { types: { booking_reminder: false } };
      await db.update(members).set({ tags: ['stale-tag'], notificationPreferences: preferences }).where(eq(members.id, TEST_MEMBER_ID));

      await expect(runRFMSegmentation()).resolves.not.toThrow();

      const [member] = await db.select({ tags: members.tags, preferences: members.notificationPreferences }).from(members).where(eq(members.id, TEST_MEMBER_ID));
      expect(member?.preferences).toEqual(preferences); // the member's own settings survive the weekly job
      const tags = member?.tags as string[];
      expect(tags).toContain('stale-tag'); // non-RFM tags are kept
      expect(tags.some(t => t.startsWith('RFM:'))).toBe(true);
    } finally {
      await db.update(members).set({ tags: original.tags, notificationPreferences: null }).where(eq(members.id, TEST_MEMBER_ID));
    }
  });

  it('RFM counts only the last 90 days of visits and completed income of the last year', async () => {
    const [original] = await db.select({ tags: members.tags }).from(members).where(eq(members.id, TEST_MEMBER_ID));
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
    const visit = (days: number) => ({ memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, checkInTime: ago(days) });
    const paid = (amount: string, extra: Partial<typeof payments.$inferInsert> = {}) => ({
      contractId: TEST_CONTRACT_ID, memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
      amount, paymentMethod: 'CASH' as const, type: 'INCOME' as const, status: 'COMPLETED' as const, paymentDate: ago(10), ...extra,
    });
    const segment = async () => {
      await runRFMSegmentation();
      const [member] = await db.select({ tags: members.tags }).from(members).where(eq(members.id, TEST_MEMBER_ID));
      return (member!.tags as string[]).filter(tag => tag.startsWith('RFM:'));
    };
    try {
      // 3 recent visits score below "frequent"; the old fourth one must not lift them
      await db.insert(checkIns).values([visit(20), visit(21), visit(22), visit(100)]);
      await db.insert(payments).values(paid('15000'));
      expect(await segment()).toEqual(['RFM:POTENTIAL']);

      // 10,000 counted: the pending, refunded and two-year-old amounts must not reach 15,000
      await db.insert(checkIns).values(visit(23));
      await db.delete(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
      await db.insert(payments).values([paid('10000'), paid('10000', { status: 'PENDING' }),
        paid('10000', { type: 'REFUND' }), paid('10000', { paymentDate: ago(730) })]);
      expect(await segment()).toEqual(['RFM:POTENTIAL']);

      await db.insert(payments).values(paid('5000'));
      expect(await segment()).toEqual(['RFM:LOYAL']);
    } finally {
      await db.delete(checkIns).where(eq(checkIns.memberId, TEST_MEMBER_ID));
      await db.delete(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
      await db.update(members).set({ tags: original!.tags }).where(eq(members.id, TEST_MEMBER_ID));
    }
  });

  it('rolls back only the owner whose booking cancellation fails', async () => {
    const [original] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
    const [owner] = await db.insert(members).values({ fullName: '到期隔離', memberCode: 'CRON78', phone: '0911234500',
      status: 'ACTIVE', joinDate: localToday(), branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID }).returning();
    const endDate = addDays(localToday(), -1);
    const [other] = await db.insert(contracts).values({ ...original, id: crypto.randomUUID(), contractNo: 'CRON78',
      memberId: owner.id, status: 'ACTIVE', endDate }).returning();
    const [booking] = await db.insert(bookings).values({ memberId: TEST_MEMBER_ID, sessionId: TEST_SESSION_ID,
      bookingStatus: 'CONFIRMED', contractId: TEST_CONTRACT_ID }).returning();
    await db.update(contracts).set({ status: 'ACTIVE', endDate }).where(eq(contracts.id, TEST_CONTRACT_ID));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await db.execute(sql`create function fail_one_expiry() returns trigger language plpgsql as
        $$ begin raise exception 'expiry test'; end $$`);
      await db.execute(sql`create trigger fail_one_expiry before update on bookings for each row
        when (old.id = ${sql.raw("'" + booking.id + "'")}::uuid) execute function fail_one_expiry()`);
      await runContractExpiryCheck();
      expect((await db.select().from(contracts).where(eq(contracts.id, other.id)))[0].status).toBe('EXPIRED');
      expect((await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID)))[0].status).toBe('ACTIVE');
      expect(log).toHaveBeenCalled();
    } finally {
      log.mockRestore();
      await db.execute(sql`drop function if exists fail_one_expiry() cascade`);
      await db.update(contracts).set({ status: original.status, endDate: original.endDate }).where(eq(contracts.id, original.id));
      await db.delete(bookings).where(eq(bookings.id, booking.id));
      await db.delete(contractLogs).where(eq(contractLogs.contractId, other.id));
      await db.delete(contracts).where(eq(contracts.id, other.id));
      await db.delete(members).where(eq(members.id, owner.id));
    }
  });

  it('expires active contracts only after their last Taiwan calendar day', async () => {
    const [originalContract] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
    const [originalMember] = await db.select({ status: members.status }).from(members).where(eq(members.id, TEST_MEMBER_ID));
    const [originalSession] = await db.select({ currentCount: classSessions.currentCount }).from(classSessions).where(eq(classSessions.id, TEST_SESSION_ID));
    const [booking] = await db.insert(bookings).values({ sessionId: TEST_SESSION_ID, memberId: TEST_MEMBER_ID,
      bookingStatus: 'CONFIRMED', overrideReason: '體驗' }).returning();
    try {
      await db.update(classSessions).set({ currentCount: 1 }).where(eq(classSessions.id, TEST_SESSION_ID));
      for (const [endDate, expected] of [[localToday(), 'ACTIVE'], [addDays(localToday(), -1), 'EXPIRED']]) {
        await db.update(contracts).set({ status: 'ACTIVE', endDate }).where(eq(contracts.id, TEST_CONTRACT_ID));
        await runContractExpiryCheck();
        const [row] = await db.select({ status: contracts.status }).from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
        expect(row.status).toBe(expected);
        expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0].bookingStatus)
          .toBe(expected === 'EXPIRED' ? 'CANCELLED' : 'CONFIRMED');
      }
      await runContractExpiryCheck();
      const logs = await db.select().from(contractLogs).where(and(eq(contractLogs.contractId, TEST_CONTRACT_ID), eq(contractLogs.logType, 'EXPIRE')));
      expect(logs).toHaveLength(1);
      expect(await db.select().from(notifications).where(eq(notifications.referenceId, booking.id))).toHaveLength(1);
      const [member] = await db.select().from(members).where(eq(members.id, TEST_MEMBER_ID));
      expect(member.status).toBe('EXPIRED');
    } finally {
      await db.delete(notifications).where(eq(notifications.referenceId, booking.id));
      await db.delete(bookings).where(eq(bookings.id, booking.id));
      await db.delete(contractLogs).where(and(eq(contractLogs.contractId, TEST_CONTRACT_ID), eq(contractLogs.logType, 'EXPIRE')));
      await db.update(classSessions).set({ currentCount: originalSession.currentCount }).where(eq(classSessions.id, TEST_SESSION_ID));
      await db.update(contracts).set({ status: originalContract.status, endDate: originalContract.endDate }).where(eq(contracts.id, TEST_CONTRACT_ID));
      await db.update(members).set({ status: originalMember.status }).where(eq(members.id, TEST_MEMBER_ID));
    }
  });

  it.each(['ACTIVE', 'PAUSED'] as const)('preserves a second %s contract and never unbans a member', async status => {
    const [original] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
    const [originalMember] = await db.select({ status: members.status }).from(members).where(eq(members.id, TEST_MEMBER_ID));
    const otherId = crypto.randomUUID();
    const yesterday = addDays(localToday(), -1);
    try {
      await db.insert(contracts).values({ ...original, id: otherId, contractNo: otherId.slice(0, 20),
        status, endDate: localToday() });
      await db.update(members).set({ status: 'ACTIVE' }).where(eq(members.id, TEST_MEMBER_ID));
      await db.update(contracts).set({ status: 'ACTIVE', endDate: yesterday }).where(eq(contracts.id, TEST_CONTRACT_ID));
      await runContractExpiryCheck();
      let [member] = await db.select().from(members).where(eq(members.id, TEST_MEMBER_ID));
      expect(member.status).toBe('ACTIVE');
      await db.update(members).set({ status: 'BANNED' }).where(eq(members.id, TEST_MEMBER_ID));
      await db.update(contracts).set({ status: 'ACTIVE', endDate: yesterday }).where(eq(contracts.id, otherId));
      await runContractExpiryCheck();
      [member] = await db.select().from(members).where(eq(members.id, TEST_MEMBER_ID));
      expect(member.status).toBe('BANNED');
    } finally {
      await db.delete(contractLogs).where(eq(contractLogs.contractId, otherId));
      await db.delete(contractLogs).where(and(eq(contractLogs.contractId, TEST_CONTRACT_ID), eq(contractLogs.logType, 'EXPIRE')));
      await db.delete(contracts).where(eq(contracts.id, otherId));
      await db.update(contracts).set({ status: original.status, endDate: original.endDate }).where(eq(contracts.id, TEST_CONTRACT_ID));
      await db.update(members).set({ status: originalMember.status }).where(eq(members.id, TEST_MEMBER_ID));
    }
  });

  // runAnalyticsTasks swallows errors, so assert on the snapshot it writes
  it("daily analytics snapshots yesterday's INCOME revenue", async () => {
    const yesterdayStr = addDays(localToday(), -1);
    const dayBeforeStr = addDays(localToday(), -2);
    const base = {
      contractId: TEST_CONTRACT_ID,
      memberId: TEST_MEMBER_ID,
      branchId: TEST_BRANCH_ID,
      tenantId: TEST_TENANT_ID,
      paymentMethod: 'CASH' as const,
    };
    await db.insert(payments).values([
      // noon UTC stays inside the day for any DB session time zone within +/-12h
      { ...base, amount: '1500.00', type: 'INCOME', paymentDate: new Date(`${yesterdayStr}T12:00:00Z`) },
      { ...base, amount: '-300.00', type: 'REFUND', paymentDate: new Date(`${yesterdayStr}T12:00:00Z`) },
      { ...base, amount: '999.00', type: 'INCOME', paymentDate: new Date(`${dayBeforeStr}T12:00:00Z`) },
    ]);

    try {
      await runAnalyticsTasks();

      const [record] = await db
        .select()
        .from(usageRecords)
        .where(and(eq(usageRecords.tenantId, TEST_TENANT_ID), eq(usageRecords.recordDate, yesterdayStr)));
      expect(record).toMatchObject({ dailyRevenue: '1500.00', branchesCount: 1 });
    } finally {
      await db.delete(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
    }
  });

  it('reminds booked PT sessions once, and drops the reminder when cancelled, moved or opted out', async () => {
    const send = vi.spyOn(emailService, 'send').mockResolvedValue(true);
    const starts = new Date(Date.now() + 2 * 3600_000 - 40 * 60_000);
    const [session] = await db.insert(ptSessions).values({ tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID,
      coachId: TEST_EMPLOYEE_ID, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID, bookedBy: 'MEMBER',
      sessionDate: localToday(starts), startTime: starts.toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei' }),
      endTime: '23:59', createdAt: new Date(Date.now() - 86400_000) }).returning();
    const read = () => db.select().from(notifications).where(eq(notifications.referenceId, session.id));
    const setSession = (values: Partial<typeof ptSessions.$inferInsert>) => db.update(ptSessions).set(values).where(eq(ptSessions.id, session.id));
    try {
      await db.update(members).set({ notificationPreferences: { types: { booking_reminder: false } } }).where(eq(members.id, TEST_MEMBER_ID));
      await runMemberReminders();
      expect(await read()).toHaveLength(0);
      await db.update(members).set({ notificationPreferences: null }).where(eq(members.id, TEST_MEMBER_ID));

      send.mockResolvedValueOnce(false);
      await runMemberReminders();
      expect(await read()).toMatchObject([{ notificationType: 'booking_reminder_2h', referenceType: 'pt_session',
        targetMemberId: TEST_MEMBER_ID, branchId: null, status: 'pending', expiresAt: expect.any(Date) }]);
      await runMemberReminders();
      await runMemberReminders();
      expect(await read()).toMatchObject([{ status: 'active' }]);
      expect(send).toHaveBeenCalledTimes(2);

      // A pending reminder must not go out after the session is cancelled or moved
      const moved = new Date(starts.getTime() + 10 * 60_000);
      for (const change of [
        { status: 'CANCELLED' as const },
        { sessionDate: localToday(moved), startTime: moved.toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei' }) },
      ]) {
        await db.delete(notifications).where(eq(notifications.referenceId, session.id));
        await setSession({ status: 'BOOKED', sessionDate: session.sessionDate, startTime: session.startTime });
        send.mockClear().mockResolvedValueOnce(false);
        await runMemberReminders();
        const [pending] = await read();
        expect(pending.status).toBe('pending');
        await setSession(change);
        send.mockClear().mockResolvedValue(true);
        await runMemberReminders();
        expect((await read()).find(row => row.id === pending.id)).toMatchObject({ status: 'suppressed' });
        // Only a moved session gets a new reminder, for its new time
        expect(send).toHaveBeenCalledTimes('status' in change ? 0 : 1);
      }
    } finally {
      send.mockRestore();
      await db.update(members).set({ notificationPreferences: null }).where(eq(members.id, TEST_MEMBER_ID));
      await db.delete(notifications).where(eq(notifications.referenceId, session.id));
      await db.delete(ptSessions).where(eq(ptSessions.id, session.id));
    }
  });
});
