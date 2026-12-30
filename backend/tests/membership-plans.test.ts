import { eq, inArray } from 'drizzle-orm';
import { contracts, db, membershipPlans, users } from '../src/db/index.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  getAuthToken,
  TEST_PLAN_ID,
  TEST_CONTRACT_ID,
  TEST_BRANCH_ID,
  TEST_USER_ID,
  TEST_PLAN_B_ID,
} from './helpers.js';

describe('Membership Plans API', () => {
  let authToken: string;

  async function createDisposablePlan() {
    const res = await authRequest('/api/membership-plans', {
      method: 'POST',
      token: authToken,
      body: JSON.stringify({
        name: 'Disposable Quarterly Plan',
        code: `PLAN_${crypto.randomUUID().slice(0, 8)}`,
        planType: 'TIME_BASED',
        durationMonths: 3,
        price: 2500,
        branchId: TEST_BRANCH_ID,
      }),
    });
    expect(res.status).toBe(201);
    return (await res.json()).data.id as string;
  }

  beforeAll(async () => {
    await createTestFixtures();
    authToken = await getAuthToken();
  });

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  describe('GET /api/membership-plans', () => {
    it('should list membership plans', async () => {
      const response = await authRequest('/api/membership-plans', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(Array.isArray(data.data)).toBe(true);
      // Should have at least the 2 test plans (TIME_BASED + COUNT_BASED)
      expect(data.data.length).toBeGreaterThanOrEqual(2);
    });

    it('should filter by branchId', async () => {
      const chainWide = await createDisposablePlan();
      await db.update(membershipPlans).set({ branchId: null }).where(eq(membershipPlans.id, chainWide));
      try {
        const response = await authRequest(`/api/membership-plans?branchId=${TEST_BRANCH_ID}`, { token: authToken });
        expect(response.status).toBe(200);
        const { data } = await response.json();
        expect(data.map((plan: { id: string }) => plan.id)).toContain(TEST_PLAN_ID);
        expect(data.map((plan: { id: string }) => plan.id)).not.toContain(chainWide);
        data.forEach((plan: { branchId: string }) => expect(plan.branchId).toBe(TEST_BRANCH_ID));
      } finally {
        await db.delete(membershipPlans).where(eq(membershipPlans.id, chainWide));
      }
    });

    it('should filter by planType', async () => {
      const response = await authRequest('/api/membership-plans?planType=TIME_BASED', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      data.data.forEach((plan: { planType: string }) => {
        expect(plan.planType).toBe('TIME_BASED');
      });
    });

    it('should filter activeOnly', async () => {
      const retired = await createDisposablePlan();
      await db.update(membershipPlans).set({ isActive: false }).where(eq(membershipPlans.id, retired));
      try {
        const response = await authRequest('/api/membership-plans?activeOnly=true', { token: authToken });
        expect(response.status).toBe(200);
        const ids = (await response.json()).data.map((plan: { id: string }) => plan.id);
        expect(ids).toContain(TEST_PLAN_ID);
        expect(ids).not.toContain(retired);
      } finally {
        await db.delete(membershipPlans).where(eq(membershipPlans.id, retired));
      }
    });
  });

  it("neither shows nor changes another tenant's plan", async () => {
    const stored = async () => (await db.select().from(membershipPlans).where(eq(membershipPlans.id, TEST_PLAN_B_ID)))[0];
    const before = await stored();
    const list = await (await authRequest('/api/membership-plans', { token: authToken })).json();
    expect(list.data.map((plan: { id: string }) => plan.id)).not.toContain(TEST_PLAN_B_ID);
    for (const init of [{ method: 'GET' }, { method: 'PATCH', body: JSON.stringify({ price: 1 }) }, { method: 'DELETE' }]) {
      const res = await authRequest(`/api/membership-plans/${TEST_PLAN_B_ID}`, { ...init, token: authToken });
      expect(res.status, init.method).toBe(404);
    }
    expect(await stored()).toEqual(before);
  });

  describe('GET /api/membership-plans/:id', () => {
    it('should get a single plan with branch info', async () => {
      const response = await authRequest(`/api/membership-plans/${TEST_PLAN_ID}`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.id).toBe(TEST_PLAN_ID);
      expect(data.data.name).toBe('Test Monthly Plan');
      expect(data.data.planType).toBe('TIME_BASED');
      expect(data.data).toHaveProperty('branch');
    });

    it('should return 404 for non-existent plan', async () => {
      const response = await authRequest('/api/membership-plans/00000000-0000-4000-8000-999999999999', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });

  describe('plan group size', () => {
    const create = (groupSize: number, planType = 'COUNT_BASED') => authRequest('/api/membership-plans', {
      method: 'POST', token: authToken,
      body: JSON.stringify({
        name: '小班課', code: crypto.randomUUID().slice(0, 8), price: 500, planType, groupSize,
        ...(planType === 'COUNT_BASED' ? { classCounts: 10 } : { durationMonths: 1 }),
      }),
    });
    const patch = (id: string, body: object) => authRequest('/api/membership-plans/' + id, {
      method: 'PATCH', token: authToken, body: JSON.stringify(body),
    });

    it('preserves a pair plan on unrelated updates and freezes its size once sold', async () => {
      const created = await create(2);
      expect(created.status).toBe(201);
      const { data } = await created.json();
      expect(data.groupSize).toBe(2);
      expect((await (await patch(data.id, { price: 600 })).json()).data.groupSize).toBe(2);
      try {
        await db.update(contracts).set({ planId: data.id }).where(eq(contracts.id, TEST_CONTRACT_ID));
        expect((await patch(data.id, { groupSize: 3 })).status).toBe(409);
        expect((await patch(data.id, { groupSize: 2 })).status).toBe(200);
      } finally {
        await db.update(contracts).set({ planId: TEST_PLAN_ID }).where(eq(contracts.id, TEST_CONTRACT_ID));
      }
    });

    it.each([0, 5, 1.5])('rejects a group size of %s', async size => {
      expect((await create(size)).status).toBe(400);
    });

    it('only allows groups on count plans, including partial plan type changes', async () => {
      expect((await create(2, 'TIME_BASED')).status).toBe(400);
      const id = await createDisposablePlan();
      expect((await patch(id, { groupSize: 2 })).status).toBe(400);
      expect((await patch(id, { planType: 'COUNT_BASED', classCounts: 10, groupSize: 4 })).status).toBe(200);
      expect((await patch(id, { planType: 'TIME_BASED' })).status).toBe(400);
      expect((await patch(id, { planType: 'TIME_BASED', groupSize: 1 })).status).toBe(200);
    });
  });

  describe('count-based validity', () => {
    const create = (classCounts: number, daysPerCount?: number) => authRequest('/api/membership-plans', {
      method: 'POST', token: authToken,
      body: JSON.stringify({ name: '套票', code: crypto.randomUUID().slice(0, 8), planType: 'COUNT_BASED', classCounts, daysPerCount, price: 100 }),
    });
    const patch = (id: string, body: object) => authRequest(`/api/membership-plans/${id}`, {
      method: 'PATCH', token: authToken, body: JSON.stringify(body),
    });
    const limitError = '堂數 × 每堂可退費天數不可超過 3,650 天';

    it('enforces the term limit even on direct writes to count plans', async () => {
      const { data } = await (await create(10)).json();
      await expect(db.update(membershipPlans).set({ classCounts: 522 }).where(eq(membershipPlans.id, data.id)))
        .rejects.toMatchObject({ cause: { constraint_name: 'membership_plans_term_valid' } });
    });

    it('requires lesson counts when switching to a count plan', async () => {
      const id = await createDisposablePlan();
      expect((await patch(id, { planType: 'COUNT_BASED' })).status).toBe(400);
    });

    it('preserves a custom validity on price-only updates', async () => {
      const res = await create(10, 10);
      expect(res.status).toBe(201);
      const { data } = await res.json();
      expect(data.daysPerCount).toBe(10);
      const updated = await patch(data.id, { price: 200 });
      expect(updated.status).toBe(200);
      expect((await updated.json()).data.daysPerCount).toBe(10);
    });

    it.each([0, 366, 1.5])('rejects %s days per lesson', async days => {
      expect((await create(1, days)).status).toBe(400);
    });

    it.each([[100, 37], [522, undefined]])('limits the total term on create (%s × %s)', async (count, days) => {
      const res = await create(count, days);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe(limitError);
    });

    it.each([
      { classCounts: 100, daysPerCount: 7, change: { daysPerCount: 37 } },
      { classCounts: 10, daysPerCount: 365, change: { classCounts: 11 } },
    ])('checks a partial update against the saved term: $change', async ({ classCounts, daysPerCount, change }) => {
      const created = await create(classCounts, daysPerCount);
      expect(created.status).toBe(201);
      const { data } = await created.json();
      const res = await patch(data.id, change);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe(limitError);
      const [stored] = await db.select().from(membershipPlans).where(eq(membershipPlans.id, data.id));
      expect(stored).toMatchObject({ classCounts, daysPerCount });
    });
  });

  describe('POST /api/membership-plans', () => {
    it.each([-1, '-0.01', 'abc', '', '   ', 1.234, 100_000_000])('rejects invalid price %j before insertion', async (price) => {
      const code = 'INVALID_PRICE';
      const response = await authRequest('/api/membership-plans', {
        method: 'POST', token: authToken,
        body: JSON.stringify({ name: 'Invalid price', code, planType: 'COUNT_BASED', classCounts: 1, price }),
      });
      expect(response.status).toBe(400);
      expect(await db.select({ id: membershipPlans.id }).from(membershipPlans).where(eq(membershipPlans.code, code))).toHaveLength(0);
    });

    it.each([0, '1999.50', '1e2', 99_999_999.99])('stores valid price %j', async (price) => {
      const response = await authRequest('/api/membership-plans', {
        method: 'POST', token: authToken,
        body: JSON.stringify({ name: 'Valid price', code: 'PRICE_' + price, planType: 'COUNT_BASED', classCounts: 1, price }),
      });
      expect(response.status).toBe(201);
      expect(Number((await response.json()).data.price)).toBe(Number(price));
    });

    it('should create a TIME_BASED plan', async () => {
      const response = await authRequest('/api/membership-plans', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          name: 'New Quarterly Plan',
          code: 'PLAN_Q1',
          planType: 'TIME_BASED',
          durationMonths: 3,
          price: 2500,
          branchId: TEST_BRANCH_ID,
        }),
      });

      expect(response.status).toBe(201);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.name).toBe('New Quarterly Plan');
      expect(data.data.planType).toBe('TIME_BASED');
      expect(data.data.durationMonths).toBe(3);
    });

    it('should create a COUNT_BASED plan', async () => {
      const response = await authRequest('/api/membership-plans', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          name: 'New 20-Class Pack',
          code: 'PLAN_20C',
          planType: 'COUNT_BASED',
          classCounts: 20,
          price: 4000,
          branchId: TEST_BRANCH_ID,
        }),
      });

      expect(response.status).toBe(201);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.planType).toBe('COUNT_BASED');
      expect(data.data.classCounts).toBe(20);
      expect(data.data.daysPerCount).toBe(7);
      expect(data.data.groupSize).toBe(1);
    });

    it('should reject TIME_BASED without durationMonths', async () => {
      const response = await authRequest('/api/membership-plans', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          name: 'Bad Time Plan',
          code: 'BAD_T',
          planType: 'TIME_BASED',
          price: 1000,
          branchId: TEST_BRANCH_ID,
        }),
      });

      expect(response.status).toBe(400);

      const data = await response.json();
      expect(data.success).toBe(false);
    });

    it('should reject COUNT_BASED without classCounts', async () => {
      const response = await authRequest('/api/membership-plans', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          name: 'Bad Count Plan',
          code: 'BAD_C',
          planType: 'COUNT_BASED',
          price: 1000,
          branchId: TEST_BRANCH_ID,
        }),
      });

      expect(response.status).toBe(400);

      const data = await response.json();
      expect(data.success).toBe(false);
    });

    it('should reject invalid branchId', async () => {
      const response = await authRequest('/api/membership-plans', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          name: 'Orphan Plan',
          code: 'ORPHAN',
          planType: 'TIME_BASED',
          durationMonths: 1,
          price: 500,
          branchId: '00000000-0000-4000-8000-999999999999',
        }),
      });

      expect(response.status).toBe(400);
    });

    it('should validate required fields', async () => {
      const response = await authRequest('/api/membership-plans', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          // Missing name, code, planType, price
        }),
      });

      expect(response.status).toBe(400);
    });
  });

  describe('PATCH /api/membership-plans/:id', () => {
    it('rejects a negative price and preserves the price when omitted', async () => {
      const planId = await createDisposablePlan();
      try {
        const patch = (body: object) => authRequest('/api/membership-plans/' + planId, {
          method: 'PATCH', token: authToken, body: JSON.stringify(body),
        });
        expect((await patch({ price: -5 })).status).toBe(400);
        const renamed = await patch({ name: 'x' });
        expect(renamed.status).toBe(200);
        expect(Number((await renamed.json()).data.price)).toBe(2500);
      } finally {
        await db.delete(membershipPlans).where(eq(membershipPlans.id, planId));
      }
    });

    it('should update a plan', async () => {
      const planId = await createDisposablePlan();
      try {
        const response = await authRequest(`/api/membership-plans/${planId}`, {
          method: 'PATCH',
          token: authToken,
          body: JSON.stringify({
            name: 'Updated Quarterly Plan',
            price: 2800,
          }),
        });

        expect(response.status).toBe(200);

        const data = await response.json();
        expect(data.success).toBe(true);
        expect(data.data.name).toBe('Updated Quarterly Plan');
        expect(Number(data.data.price)).toBe(2800);
      } finally {
        await db.delete(membershipPlans).where(eq(membershipPlans.id, planId));
      }
    });

    it('refuses to change the type of a plan that contracts already use', async () => {
      const patch = (body: object) => authRequest(`/api/membership-plans/${TEST_PLAN_ID}`, {
        method: 'PATCH', token: authToken, body: JSON.stringify(body),
      });
      // TEST_PLAN_ID is TIME_BASED and the fixture contract uses it
      expect((await patch({ planType: 'COUNT_BASED', classCounts: 10 })).status).toBe(409);
      // Resending the unchanged type (the edit form always does) is fine
      expect((await patch({ planType: 'TIME_BASED' })).status).toBe(200);
    });

    it('allows changing the type of a plan no contract uses', async () => {
      const planId = await createDisposablePlan();
      try {
        const response = await authRequest(`/api/membership-plans/${planId}`, {
          method: 'PATCH',
          token: authToken,
          body: JSON.stringify({ planType: 'COUNT_BASED', classCounts: 8 }),
        });
        expect(response.status).toBe(200);
        expect((await response.json()).data.planType).toBe('COUNT_BASED');
      } finally {
        await db.delete(membershipPlans).where(eq(membershipPlans.id, planId));
      }
    });

    it('should return 404 for non-existent plan', async () => {
      const response = await authRequest('/api/membership-plans/00000000-0000-4000-8000-999999999999', {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ name: 'Ghost' }),
      });

      expect(response.status).toBe(404);
    });
  });

  describe('DELETE /api/membership-plans/:id', () => {
    it('should soft-delete a plan (set isActive=false)', async () => {
      const planId = await createDisposablePlan();
      try {
        const response = await authRequest(`/api/membership-plans/${planId}`, {
          method: 'DELETE',
          token: authToken,
        });

        expect(response.status).toBe(200);

        const data = await response.json();
        expect(data.success).toBe(true);

        // Verify the plan is now inactive
        const getResponse = await authRequest(`/api/membership-plans/${planId}`, {
          method: 'GET',
          token: authToken,
        });

        const getData = await getResponse.json();
        expect(getData.data.isActive).toBe(false);
      } finally {
        await db.delete(membershipPlans).where(eq(membershipPlans.id, planId));
      }
    });

    it('lets a manager retire plans of their own branch only (decision 43)', async () => {
      const own = await createDisposablePlan();
      const chainWide = await createDisposablePlan();
      await db.update(membershipPlans).set({ branchId: null }).where(eq(membershipPlans.id, chainWide));
      await db.update(users).set({ role: 'manager' }).where(eq(users.id, TEST_USER_ID));
      try {
        const del = (id: string) => authRequest(`/api/membership-plans/${id}`, { method: 'DELETE', token: authToken });
        await db.update(membershipPlans).set({ branchId: TEST_BRANCH_ID }).where(eq(membershipPlans.id, own));
        expect((await del(own)).status).toBe(200);
        expect((await del(chainWide)).status).toBe(404);
      } finally {
        await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
        await db.delete(membershipPlans).where(inArray(membershipPlans.id, [own, chainWide]));
      }
    });

    it('should return 404 for non-existent plan', async () => {
      const response = await authRequest('/api/membership-plans/00000000-0000-4000-8000-999999999999', {
        method: 'DELETE',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });
});
