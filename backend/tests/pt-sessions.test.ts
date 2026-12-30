import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { branches, db, members, notifications, ptSessions, users } from '../src/db/index.js';
import { cleanupTestFixtures, createAuthClient, createTestFixtures, getAuthToken, TEST_BRANCH_ID, TEST_BRANCH_B_ID,
  TEST_CONTRACT_ID, TEST_CONTRACT_B_ID, TEST_EMPLOYEE_ID, TEST_EMPLOYEE_B_ID, TEST_MEMBER_ID, TEST_MEMBER_B_ID,
  TEST_TENANT_ID, TEST_TENANT_B_ID, TEST_USER_ID } from './helpers.js';

let api: ReturnType<typeof createAuthClient>;
const setRole = (role: 'marketing' | 'staff' | 'vice_manager' | 'manager' | 'admin') =>
  db.update(users).set({ role }).where(eq(users.id, TEST_USER_ID));
let id: string;
let other: string;
let sibling: string;
const SIBLING_BRANCH_ID = '00000000-0000-4000-8000-0000000000e1';
beforeAll(async () => {
  await createTestFixtures();
  api = createAuthClient(await getAuthToken());
  const slot = { sessionDate: '2030-01-03', startTime: '10:00', endTime: '11:00', bookedBy: 'MEMBER' as const };
  await db.insert(branches).values({ id: SIBLING_BRANCH_ID, name: '第二分店', code: 'PTS002', type: 'BRANCH', tenantId: TEST_TENANT_ID }).onConflictDoNothing();
  const rows = await db.insert(ptSessions).values([
    { ...slot, tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, contractId: TEST_CONTRACT_ID, memberId: TEST_MEMBER_ID, coachId: TEST_EMPLOYEE_ID },
    { ...slot, tenantId: TEST_TENANT_B_ID, branchId: TEST_BRANCH_B_ID, contractId: TEST_CONTRACT_B_ID, memberId: TEST_MEMBER_B_ID, coachId: TEST_EMPLOYEE_B_ID },
    { ...slot, startTime: '12:00', endTime: '13:00', tenantId: TEST_TENANT_ID, branchId: SIBLING_BRANCH_ID, contractId: TEST_CONTRACT_ID, memberId: TEST_MEMBER_ID, coachId: TEST_EMPLOYEE_ID },
  ]).returning({ id: ptSessions.id });
  id = rows[0]!.id;
  other = rows[1]!.id;
  sibling = rows[2]!.id;
});
afterAll(async () => {
  if (id) await db.delete(ptSessions).where(inArray(ptSessions.id, [id, other, sibling]));
  await db.delete(branches).where(eq(branches.id, SIBLING_BRANCH_ID));
  await cleanupTestFixtures();
});

it('limits whole-group cancellation and its preview to the manager’s branches', async () => {
  await setRole('manager');
  const [partner] = await db.insert(members).values({ tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID,
    fullName: '同行學員', phone: '0911000999', memberCode: 'PT0999', joinDate: '2026-01-01' }).returning();
  const rows = await db.insert(ptSessions).values([TEST_BRANCH_ID, SIBLING_BRANCH_ID].flatMap((branchId, i) => {
    const groupId = crypto.randomUUID();
    return [TEST_MEMBER_ID, partner!.id].map(memberId => ({
      tenantId: TEST_TENANT_ID, branchId, contractId: TEST_CONTRACT_ID, memberId, coachId: TEST_EMPLOYEE_ID,
      sessionDate: i ? '2030-01-10' : '2030-01-03', startTime: '15:00', endTime: '16:00',
      bookedBy: 'COACH' as const, groupId, groupSize: 2,
    }));
  })).returning();
  const ids = inArray(ptSessions.id, rows.map(s => s.id));
  const cancel = (i: number, preview: boolean) => api.post('/api/pt-sessions/' + rows[i]!.id + '/cancel',
    { wholeGroup: true, following: true, preview });
  try {
    expect((await cancel(2, false)).status).toBe(404);
    for (const preview of [true, false]) {
      const res = await cancel(0, preview);
      expect(res.status).toBe(200);
      expect((await res.json()).data).toMatchObject({ dates: ['2030-01-03'], affected: 2 });
      for (const row of await db.select().from(ptSessions).where(ids)) {
        expect(row.status).toBe(preview || row.branchId === SIBLING_BRANCH_ID ? 'BOOKED' : 'CANCELLED');
      }
    }
  } finally {
    await db.delete(notifications).where(inArray(notifications.referenceId, rows.map(s => s.id)));
    await db.delete(ptSessions).where(ids);
    await db.delete(members).where(eq(members.id, partner!.id));
  }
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
  // no filters: only the manager's own branch, never a sibling branch or another gym
  expect((await (await api.get(path)).json()).data.map((r: { id: string }) => r.id)).toEqual([id]);
  expect((await api.post(path + '/' + sibling + '/cancel', {})).status).toBe(404);
  expect((await (await api.get(path + '?status=COMPLETED')).json()).data).toEqual([]);
  expect((await (await api.get(path + '?from=2030-01-04')).json()).data).toEqual([]);
  expect((await api.post(path + '/' + other + '/cancel', {})).status).toBe(404);
  expect((await api.post(path + '/' + id + '/cancel', { reason: '學員來電取消' })).status).toBe(200);
  const rows = await db.select().from(ptSessions).where(inArray(ptSessions.id, [id, other, sibling]));
  expect(Object.fromEntries(rows.map(r => [r.id, r.status]))).toEqual({ [id]: 'CANCELLED', [other]: 'BOOKED', [sibling]: 'BOOKED' });
  const notices = await db.select().from(notifications).where(eq(notifications.referenceId, id));
  expect(notices).toContainEqual(expect.objectContaining({ targetMemberId: TEST_MEMBER_ID }));
  expect(notices).toContainEqual(expect.objectContaining({ targetEmployeeId: TEST_EMPLOYEE_ID }));
});
