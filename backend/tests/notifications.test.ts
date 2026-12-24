import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db, notifications } from '../src/db/index.js';
import { createTestFixtures, cleanupTestFixtures, getAuthToken, authRequest, TEST_TENANT_ID, TEST_BRANCH_ID, TEST_MEMBER_ID, TEST_TENANT_B_ID, TEST_BRANCH_B_ID } from './helpers.js';

describe('Staff notification inbox', () => {
  let token: string;
  let memberNotice: string;
  let staffNotice: string;
  const ids = () => [memberNotice, staffNotice];
  const request = (path: string, method = 'GET') => authRequest(`/api/notifications${path}`, { method, token });
  const stored = async (id: string) => (await db.select().from(notifications).where(eq(notifications.id, id)))[0];

  beforeAll(async () => {
    await createTestFixtures();
    token = await getAuthToken();
  });

  beforeEach(async () => {
    const common = { tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, notificationType: 'pt_booked', title: 't', message: 'm' };
    [memberNotice, staffNotice] = (await db.insert(notifications).values([
      { ...common, targetMemberId: TEST_MEMBER_ID }, common,
    ]).returning({ id: notifications.id })).map(row => row.id);
  });

  afterEach(async () => {
    await db.delete(notifications).where(inArray(notifications.id, ids()));
  });

  afterAll(cleanupTestFixtures);

  it("leaves members' notices out of the list and unread count", async () => {
    const list = await (await request('?limit=100')).json();
    const listed = list.data.map((row: { id: string }) => row.id);
    expect(listed).toContain(staffNotice);
    expect(listed).not.toContain(memberNotice);
    expect(list.pagination.total).toBe(list.data.length);
    expect(list.unreadCount).toBe(list.data.filter((row: { readAt: string | null }) => !row.readAt).length);
    expect((await (await request('/count/unread')).json()).data.count).toBe(list.unreadCount);
  });

  it("does not let staff read or delete a member's notice", async () => {
    expect((await request(`/${memberNotice}/read`, 'POST')).status).toBe(404);
    expect((await request('/read-all', 'POST')).status).toBe(200);
    expect((await stored(memberNotice)).readAt).toBeNull();
    expect((await stored(staffNotice)).readAt).not.toBeNull();
    expect((await request(`/${memberNotice}`, 'DELETE')).status).toBe(404);
    expect(await stored(memberNotice)).toBeDefined();
    expect((await request(`/${staffNotice}`, 'DELETE')).status).toBe(200);
  });

  it("does not show or change another gym's notices", async () => {
    const [other] = await db.insert(notifications).values({
      tenantId: TEST_TENANT_B_ID, branchId: TEST_BRANCH_B_ID, notificationType: 'pt_booked', title: 't', message: 'm',
    }).returning({ id: notifications.id });
    try {
      const list = await (await request(`?limit=100&branchId=${TEST_BRANCH_B_ID}`)).json();
      expect(list.data).toEqual([]);
      const all = await (await request('?limit=100')).json();
      expect(all.data.map((row: { id: string }) => row.id)).not.toContain(other!.id);
      expect((await request(`/${other!.id}`)).status).toBe(404);
      expect((await request(`/${other!.id}/read`, 'POST')).status).toBe(404);
      expect((await request('/read-all', 'POST')).status).toBe(200);
      expect((await request(`/${other!.id}`, 'DELETE')).status).toBe(404);
      expect((await stored(other!.id))!.readAt).toBeNull();
    } finally {
      await db.delete(notifications).where(eq(notifications.id, other!.id));
    }
  });
});
