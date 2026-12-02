/**
 * Runs the cron jobs against the real test database. The unit tests in
 * rfm-analytics-cron.test.ts mock the DB and only inspect rendered SQL, which
 * cannot catch driver-level problems (e.g. binding a Date in a raw sql param).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db, cronJobSlots, contracts, contractLogs, members, payments, usageRecords } from '../src/db/index.js';
import cron from 'node-cron';
import * as billing from '../src/cron/billing.js';
import { initCronJobs, runAsLeader } from '../src/cron/index.js';
import { runRFMSegmentation } from '../src/cron/rfm.js';
import { runContractExpiryCheck } from '../src/cron/contract-expiry.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { runAnalyticsTasks } from '../src/cron/analytics.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  TEST_MEMBER_ID,
  TEST_TENANT_ID,
  TEST_BRANCH_ID,
  TEST_CONTRACT_ID,
} from './helpers.js';

describe('cron jobs against the real database', () => {
  beforeAll(async () => {
    await createTestFixtures();
  });

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  it('logs a rejected scheduled job and allows the next tick to run', async () => {
    const original = cron.schedule.bind(cron);
    const schedule = vi.spyOn(cron, 'schedule').mockImplementation((expression, task, options) =>
      original(expression, task, { ...options, scheduled: false }));
    const failure = new Error('billing unavailable');
    const job = vi.spyOn(billing, 'runBillingTasks').mockRejectedValueOnce(failure).mockResolvedValueOnce(undefined);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      initCronJobs();
      const callback = schedule.mock.calls[0][1];
      if (typeof callback !== 'function') throw new Error('Expected billing callback');
      await callback(new Date(2026, 11, 1, 3));
      expect(log).toHaveBeenCalledWith('[Cron] billing failed', failure);
      await callback(new Date(2026, 11, 1, 3));
      await callback(new Date(2026, 11, 1, 3, 0, 15));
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
    const tick = new Date(2026, 11, 1, 3);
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
    await runAsLeader(name, job, new Date(2026, 11, 1, 4));
    expect(runs).toBe(3);
    log.mockRestore();
    await db.delete(cronJobSlots).where(eq(cronJobSlots.name, name));
  });

  it('RFM segmentation runs and rewrites changed tags via the batched UPDATE', async () => {
    await db.update(members).set({ tags: ['stale-tag'] }).where(eq(members.id, TEST_MEMBER_ID));

    await expect(runRFMSegmentation()).resolves.not.toThrow();

    const [member] = await db.select({ tags: members.tags }).from(members).where(eq(members.id, TEST_MEMBER_ID));
    const tags = member?.tags as string[];
    expect(tags).toContain('stale-tag'); // non-RFM tags are kept
    expect(tags.some(t => t.startsWith('RFM:'))).toBe(true);
  });

  it('expires active contracts only after their last Taiwan calendar day', async () => {
    for (const [endDate, expected] of [[localToday(), 'ACTIVE'], [addDays(localToday(), -1), 'EXPIRED']]) {
      await db.update(contracts).set({ status: 'ACTIVE', endDate }).where(eq(contracts.id, TEST_CONTRACT_ID));
      await runContractExpiryCheck();
      const [row] = await db.select({ status: contracts.status }).from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
      expect(row.status).toBe(expected);
    }
    await runContractExpiryCheck();
    const logs = await db.select().from(contractLogs).where(and(eq(contractLogs.contractId, TEST_CONTRACT_ID), eq(contractLogs.logType, 'EXPIRE')));
    expect(logs).toHaveLength(1);
    const [member] = await db.select().from(members).where(eq(members.id, TEST_MEMBER_ID));
    expect(member.status).toBe('EXPIRED');
  });

  it.each(['ACTIVE', 'PAUSED'] as const)('preserves a second %s contract and never unbans a member', async status => {
    const [original] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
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
      await db.delete(contracts).where(eq(contracts.id, otherId));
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
});
