import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db, campaigns, users } from '../src/db/index.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import {
  createTestFixtures, cleanupTestFixtures, authRequest, getAuthToken,
  TEST_TENANT_ID, TEST_TENANT_B_ID, TEST_BRANCH_B_ID, TEST_BRANCH_ID, TEST_USER_ID, TEST_EMPLOYEE_ID,
} from './helpers.js';

describe('campaign create and delete', () => {
  let token: string;
  const today = localToday();
  const body = { name: '春季招生', startDate: today, endDate: addDays(today, 30), branchId: TEST_BRANCH_ID, budget: 5000 };
  const request = (path: string, method: string, data?: unknown) =>
    authRequest(path, { method, token, ...(data !== undefined && { body: JSON.stringify(data) }) });
  const setRole = (role: 'admin' | 'manager' | 'marketing') => db.update(users).set({ role }).where(eq(users.id, TEST_USER_ID));
  const find = (id: string) => db.select().from(campaigns).where(eq(campaigns.id, id));

  beforeAll(async () => {
    await createTestFixtures();
    token = await getAuthToken();
  });

  afterAll(async () => {
    await setRole('admin');
    await db.delete(campaigns).where(inArray(campaigns.tenantId, [TEST_TENANT_ID, TEST_TENANT_B_ID]));
    await cleanupTestFixtures();
  });

  it('stores the campaign under this gym, refuses a foreign branch, and only admin or manager may create', async () => {
    const res = await request('/api/campaigns', 'POST', body);
    expect(res.status).toBe(201);
    const [row] = await find((await res.json()).data.id);
    expect(row).toMatchObject({ name: '春季招生', startDate: today, endDate: body.endDate, budget: '5000.00',
      branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, createdById: TEST_EMPLOYEE_ID, isActive: true });

    expect((await request('/api/campaigns', 'POST', { ...body, name: 'x', branchId: TEST_BRANCH_B_ID })).status).toBe(400);
    await setRole('marketing');
    expect((await request('/api/campaigns', 'POST', { ...body, name: 'x' })).status).toBe(403);
    await setRole('admin');
    expect(await db.select().from(campaigns).where(eq(campaigns.name, 'x'))).toEqual([]);
  });

  it("lets only an admin delete, and never another gym's campaign", async () => {
    const [own, foreign] = await db.insert(campaigns).values([
      { ...body, budget: null, tenantId: TEST_TENANT_ID },
      { ...body, budget: null, branchId: TEST_BRANCH_B_ID, tenantId: TEST_TENANT_B_ID },
    ]).returning();

    await setRole('manager');
    expect((await request(`/api/campaigns/${own!.id}`, 'DELETE')).status).toBe(403);
    expect(await find(own!.id)).toHaveLength(1);
    await setRole('admin');
    expect((await request(`/api/campaigns/${foreign!.id}`, 'DELETE')).status).toBe(404);
    expect(await find(foreign!.id)).toHaveLength(1);
    expect((await request(`/api/campaigns/${own!.id}`, 'DELETE')).status).toBe(200);
    expect(await find(own!.id)).toEqual([]);
  });
});
