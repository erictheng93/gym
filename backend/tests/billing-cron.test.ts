import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, invoices, subscriptions, usageRecords } from '../src/db/index.js';
import { runBillingTasks } from '../src/cron/billing.js';
import { addDays, addMonths, localToday } from '../src/utils/report-dates.js';
import { cleanupTestFixtures, createTestFixtures, TEST_TENANT_B_ID, TEST_TENANT_ID } from './helpers.js';

const addSubscription = async (overrides: Partial<typeof subscriptions.$inferInsert> = {}) => {
  const today = localToday();
  const [subscription] = await db.insert(subscriptions).values({
    tenantId: TEST_TENANT_ID,
    planType: 'starter',
    status: 'active',
    billingCycle: 'monthly',
    monthlyPrice: '1299',
    yearlyPrice: '12000',
    currentPeriodStart: addMonths(today, -1),
    currentPeriodEnd: today,
    ...overrides,
  }).returning();
  return subscription;
};

describe('Billing cron (real DB)', () => {
  beforeAll(createTestFixtures);
  afterAll(cleanupTestFixtures);

  afterEach(async () => {
    const testTenants = [TEST_TENANT_ID, TEST_TENANT_B_ID];
    await db.delete(invoices).where(inArray(invoices.tenantId, testTenants));
    await db.delete(subscriptions).where(inArray(subscriptions.tenantId, testTenants));
    await db.delete(usageRecords).where(inArray(usageRecords.tenantId, testTenants));
  });

  it.each([
    { billingCycle: 'monthly', months: 1, monthlyPrice: '1299', yearlyPrice: '12000', amount: '1299.00' },
    { billingCycle: 'yearly', months: 12, monthlyPrice: '1299', yearlyPrice: '12000', amount: '12000.00' },
    { billingCycle: 'monthly', months: 1, monthlyPrice: null, yearlyPrice: '12000', amount: '0.00' },
    { billingCycle: 'yearly', months: 12, monthlyPrice: '1299', yearlyPrice: null, amount: '0.00' },
  ] as const)('invoices a due $billingCycle subscription once for $amount', async ({
    billingCycle, months, monthlyPrice, yearlyPrice, amount,
  }) => {
    const today = localToday();
    const periodEnd = addMonths(today, months);
    const subscription = await addSubscription({ billingCycle, monthlyPrice, yearlyPrice });

    await runBillingTasks();
    await runBillingTasks();

    const rows = await db.select().from(invoices).where(eq(invoices.subscriptionId, subscription.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenantId: TEST_TENANT_ID, status: 'open', amountSubtotal: amount, amountTax: '0.00',
      amountTotal: amount, currency: 'TWD', periodStart: today, periodEnd, dueDate: addDays(today, 7),
      lineItems: [expect.objectContaining({ amount: Number(amount), quantity: 1 })],
    });
    const [updated] = await db.select().from(subscriptions).where(eq(subscriptions.id, subscription.id));
    expect(updated).toMatchObject({ currentPeriodStart: today, currentPeriodEnd: periodEnd });

    const usage = await db.select().from(usageRecords)
      .where(and(eq(usageRecords.tenantId, TEST_TENANT_ID), eq(usageRecords.recordDate, today)));
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ branchesCount: 1, membersCount: 1, employeesCount: 1, activeContractsCount: 1 });
  });

  it('leaves a failed invoice period unchanged and still bills another subscription', async () => {
    const blocked = await addSubscription();
    const healthy = await addSubscription();
    const today = localToday();
    await db.insert(invoices).values({
      subscriptionId: blocked.id,
      tenantId: TEST_TENANT_ID,
      invoiceNumber: `INV-${blocked.id.replace(/-/g, '')}-${today}`,
      amountSubtotal: '1299',
      amountTotal: '1299',
      dueDate: addDays(today, 7),
      periodStart: today,
      periodEnd: addMonths(today, 1),
    });

    await runBillingTasks();

    const [unchanged] = await db.select().from(subscriptions).where(eq(subscriptions.id, blocked.id));
    expect(unchanged.currentPeriodEnd).toBe(today);
    const healthyInvoices = await db.select().from(invoices).where(eq(invoices.subscriptionId, healthy.id));
    expect(healthyInvoices).toHaveLength(1);
    expect(healthyInvoices[0]).toMatchObject({ amountTotal: '1299.00', periodStart: today, periodEnd: addMonths(today, 1) });
  });

  it('does not bill subscriptions that are inactive or not due', async () => {
    const tomorrow = addDays(localToday(), 1);
    const future = await addSubscription({ currentPeriodEnd: tomorrow });
    const inactive = await addSubscription({ status: 'cancelled' });

    await runBillingTasks();

    expect(await db.select().from(invoices).where(eq(invoices.tenantId, TEST_TENANT_ID))).toHaveLength(0);
    const rows = await db.select().from(subscriptions).where(eq(subscriptions.tenantId, TEST_TENANT_ID));
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: future.id, currentPeriodEnd: tomorrow }),
      expect.objectContaining({ id: inactive.id, currentPeriodEnd: inactive.currentPeriodEnd }),
    ]));
  });

  it('rolls back the invoice when updating its period fails and still bills the other tenant', async () => {
    const blocked = await addSubscription({ monthlyPrice: '1301' });
    const healthy = await addSubscription({ tenantId: TEST_TENANT_B_ID });

    // Let PostgreSQL reject the period update after the invoice insert succeeds.
    await db.execute(sql`ALTER TABLE subscriptions ADD CONSTRAINT billing_test_reject_period_update
      CHECK (monthly_price IS DISTINCT FROM 1301 OR updated_at IS NULL) NOT VALID`);
    try {
      await runBillingTasks();

      const [unchanged] = await db.select().from(subscriptions).where(eq(subscriptions.id, blocked.id));
      expect(unchanged.currentPeriodEnd).toBe(blocked.currentPeriodEnd);
      const rows = await db.select().from(invoices)
        .where(inArray(invoices.subscriptionId, [blocked.id, healthy.id]));
      expect(rows).toMatchObject([{ tenantId: TEST_TENANT_B_ID, subscriptionId: healthy.id }]);
    } finally {
      await db.execute(sql`ALTER TABLE subscriptions DROP CONSTRAINT billing_test_reject_period_update`);
    }
  });
});
