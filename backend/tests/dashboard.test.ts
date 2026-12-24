import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, inArray, or } from 'drizzle-orm';
import app from '../src/app.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { db, payments, checkIns, contracts, classes, classSessions } from '../src/db/index.js';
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
  TEST_CLASS_ID,
  TEST_EMPLOYEE_B_ID,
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
    it("counts this tenant's members, contracts and check-ins only", async () => {
      const today = localToday();
      const own = eq(contracts.id, TEST_CONTRACT_ID);
      const both = or(own, eq(contracts.id, TEST_CONTRACT_B_ID))!;
      const originals = await db.select().from(contracts).where(both);
      await db.update(contracts).set({ endDate: addDays(today, 7) }).where(both);
      const at = (day: string) => new Date(`${day}T00:00:00+08:00`);
      const visit = { memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID };
      const earlierThisMonth = !today.endsWith('-01');
      await db.insert(checkIns).values([
        { ...visit, checkInTime: at(today) },
        // The last second of last month, and (except on the 1st) the first of this month
        { ...visit, checkInTime: new Date(at(`${today.slice(0, 7)}-01`).getTime() - 1000) },
        ...(earlierThisMonth ? [{ ...visit, checkInTime: at(`${today.slice(0, 7)}-01`) }] : []),
        { memberId: TEST_MEMBER_B_ID, branchId: TEST_BRANCH_B_ID, checkInTime: at(today) },
      ]);
      const overview = async (query = '') => {
        const response = await authRequest(`/api/dashboard/overview${query}`, { method: 'GET', token });
        expect(response.status).toBe(200);
        return (await response.json()).data;
      };

      try {
        expect(await overview()).toEqual({
          members: { total: 1, active: 1, newThisMonth: 1 },
          contracts: { active: 1, expiringSoon: 1 },
          revenue: { thisMonth: 0, lastMonth: 0, growth: 0 },
          checkIns: { today: 1, thisMonth: earlierThisMonth ? 2 : 1 },
        });
        await db.update(contracts).set({ endDate: addDays(today, 8) }).where(own);
        expect((await overview()).contracts).toEqual({ active: 1, expiringSoon: 0 });
        expect((await overview(`?branchId=${TEST_BRANCH_B_ID}`)).members.total).toBe(0);
      } finally {
        await db.delete(checkIns).where(or(eq(checkIns.branchId, TEST_BRANCH_ID), eq(checkIns.branchId, TEST_BRANCH_B_ID)));
        for (const row of originals) await db.update(contracts).set({ endDate: row.endDate }).where(eq(contracts.id, row.id));
      }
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

  it("lists today's sessions of this tenant only", async () => {
    const session = { sessionDate: localToday(), startTime: '07:00', endTime: '08:00', maxCapacity: 5 };
    const [classB] = await db.insert(classes).values({ name: 'Other Class', durationMinutes: 60, maxCapacity: 5,
      instructorId: TEST_EMPLOYEE_B_ID, branchId: TEST_BRANCH_B_ID }).returning({ id: classes.id });
    const rows = await db.insert(classSessions).values([
      { ...session, classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID },
      { ...session, classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate: addDays(localToday(), 1) },
      { ...session, classId: classB.id, branchId: TEST_BRANCH_B_ID },
    ]).returning({ id: classSessions.id });
    try {
      const response = await authRequest('/api/dashboard/todays-classes', { method: 'GET', token });
      expect(response.status).toBe(200);
      expect((await response.json()).data.map((s: { id: string }) => s.id)).toEqual([rows[0]!.id]);
    } finally {
      await db.delete(classSessions).where(inArray(classSessions.id, rows.map(row => row.id)));
      await db.delete(classes).where(eq(classes.id, classB.id));
    }
  });
});
