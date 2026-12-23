import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, or } from 'drizzle-orm';
import app from '../src/app.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { db, payments } from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  getAuthToken,
  authRequest,
  TEST_TENANT_ID,
  TEST_BRANCH_ID,
  TEST_MEMBER_ID,
  TEST_CONTRACT_ID,
  TEST_TENANT_B_ID,
  TEST_BRANCH_B_ID,
  TEST_MEMBER_B_ID,
  TEST_CONTRACT_B_ID,
} from './helpers.js';

describe('Dashboard API', () => {
  let token: string;

  beforeAll(async () => {
    await createTestFixtures();
    token = await getAuthToken();
  });

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  describe('Authentication', () => {
    it('should reject unauthenticated requests to overview', async () => {
      const response = await app.request('/api/dashboard/overview', {
        method: 'GET',
      });

      expect(response.status).toBe(401);
    });
  });

  describe('GET /api/dashboard/overview', () => {
    it('should return overview metrics with consolidated structure', async () => {
      const response = await authRequest('/api/dashboard/overview', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data).toBeDefined();

      // Check members stats
      expect(data.data.members).toBeDefined();
      expect(typeof data.data.members.total).toBe('number');
      expect(typeof data.data.members.active).toBe('number');
      expect(typeof data.data.members.newThisMonth).toBe('number');

      // Check contracts stats
      expect(data.data.contracts).toBeDefined();
      expect(typeof data.data.contracts.active).toBe('number');
      expect(typeof data.data.contracts.expiringSoon).toBe('number');

      // Check revenue stats
      expect(data.data.revenue).toBeDefined();
      expect(typeof data.data.revenue.thisMonth).toBe('number');
      expect(typeof data.data.revenue.lastMonth).toBe('number');
      expect(typeof data.data.revenue.growth).toBe('number');

      // Check check-ins stats
      expect(data.data.checkIns).toBeDefined();
      expect(typeof data.data.checkIns.today).toBe('number');
      expect(typeof data.data.checkIns.thisMonth).toBe('number');
    });

    it("counts only this tenant's INCOME payments in this month's revenue", async () => {
      const common = { paymentMethod: 'CASH' as const, paymentDate: new Date() };
      await db.insert(payments).values([
        { ...common, contractId: TEST_CONTRACT_ID, memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, amount: '750.25', type: 'INCOME' },
        { ...common, contractId: TEST_CONTRACT_B_ID, memberId: TEST_MEMBER_B_ID, branchId: TEST_BRANCH_B_ID, tenantId: TEST_TENANT_B_ID, amount: '9999.00', type: 'INCOME' },
      ]);

      try {
        const response = await authRequest('/api/dashboard/overview', { method: 'GET', token });
        expect(response.status).toBe(200);
        const data = await response.json();
        expect(data.data.revenue.thisMonth).toBe(750.25);
      } finally {
        await db.delete(payments).where(or(eq(payments.branchId, TEST_BRANCH_ID), eq(payments.branchId, TEST_BRANCH_B_ID)));
      }
    });
  });

  it.each([
    ['month edge', `${localToday().slice(0, 7)}-01`],
    ['day edge', addDays(localToday(), -3)],
  ])('buckets a 07:00 payment on the Taiwan day in the revenue trend (%s)', async (_, day) => {
    const read = async (period: string, key: string) => {
      const response = await authRequest(`/api/dashboard/revenue-trend?period=${period}`, { method: 'GET', token });
      return (await response.json()).data.find((row: any) => row.period === key)?.amount ?? 0;
    };
    const daily = await read('daily', day);
    const monthly = await read('monthly', day.slice(0, 7));
    const [paid] = await db.insert(payments).values({ paymentDate: new Date(`${day}T07:00:00+08:00`), amount: '321.00',
      contractId: TEST_CONTRACT_ID, memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
      paymentMethod: 'CASH', type: 'INCOME', status: 'COMPLETED' }).returning({ id: payments.id });
    try {
      expect(await read('daily', day)).toBe(daily + 321);
      expect(await read('monthly', day.slice(0, 7))).toBe(monthly + 321);
    } finally {
      await db.delete(payments).where(eq(payments.id, paid.id));
    }
  });
});
