import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db, notifications, ptSessions, users } from '../src/db/index.js';
import { cleanupTestFixtures, createAuthClient, createTestFixtures, getAuthToken, TEST_BRANCH_ID, TEST_BRANCH_B_ID,
  TEST_CONTRACT_ID, TEST_CONTRACT_B_ID, TEST_EMPLOYEE_ID, TEST_EMPLOYEE_B_ID, TEST_MEMBER_ID, TEST_MEMBER_B_ID,
  TEST_TENANT_ID, TEST_TENANT_B_ID, TEST_USER_ID } from './helpers.js';

let api: ReturnType<typeof createAuthClient>;
const setRole = (role: 'marketing' | 'staff' | 'vice_manager' | 'manager' | 'admin') =>
  db.update(users).set({ role }).where(eq(users.id, TEST_USER_ID));
let id: string;
let other: string;
beforeAll(async () => {
  await createTestFixtures();
  api = createAuthClient(await getAuthToken());
  const slot = { sessionDate: '2030-01-03', startTime: '10:00', endTime: '11:00', bookedBy: 'MEMBER' as const };
  const rows = await db.insert(ptSessions).values([
    { ...slot, tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, contractId: TEST_CONTRACT_ID, memberId: TEST_MEMBER_ID, coachId: TEST_EMPLOYEE_ID },
    { ...slot, tenantId: TEST_TENANT_B_ID, branchId: TEST_BRANCH_B_ID, contractId: TEST_CONTRACT_B_ID, memberId: TEST_MEMBER_B_ID, coachId: TEST_EMPLOYEE_B_ID },
  ]).returning({ id: ptSessions.id });
  id = rows[0]!.id;
  other = rows[1]!.id;
});
afterAll(async () => {
  if (id) await db.delete(ptSessions).where(inArray(ptSessions.id, [id, other]));
  await cleanupTestFixtures();
});

it('scopes the filtered list and reserves cancellation for managers', async () => {
  const path = '/api/pt-sessions';
  await setRole('marketing');
  expect((await api.get(path)).status).toBe(403);
  for (const role of ['staff', 'vice_manager', 'manager'] as const) {
    await setRole(role);
    const result = await api.get(path + '?page=1&limit=2&from=2030-01-03&to=2030-01-03&status=BOOKED' +
      '&branchId=' + TEST_BRANCH_ID + '&memberId=' + TEST_MEMBER_ID + '&coachId=' + TEST_EMPLOYEE_ID);
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ data: [{ id }], pagination: { total: 1 } });
    if (role !== 'manager') expect((await api.post(path + '/' + id + '/cancel', {})).status).toBe(403);
  }
  expect((await (await api.get(path + '?status=COMPLETED')).json()).data).toEqual([]);
  expect((await (await api.get(path + '?from=2030-01-04')).json()).data).toEqual([]);
  expect((await api.post(path + '/' + other + '/cancel', {})).status).toBe(404);
  expect((await api.post(path + '/' + id + '/cancel', { reason: '學員來電取消' })).status).toBe(200);
  const notices = await db.select().from(notifications).where(eq(notifications.referenceId, id));
  expect(notices).toContainEqual(expect.objectContaining({ targetMemberId: TEST_MEMBER_ID }));
  expect(notices).toContainEqual(expect.objectContaining({ targetEmployeeId: TEST_EMPLOYEE_ID }));
});
