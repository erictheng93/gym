import { beforeAll, beforeEach, afterAll, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db, users, branches, members, employees, coachMemberAssignments, ptSessions } from '../src/db/index.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { authRequest, coachRequest, createCoachTestFixtures, cleanupCoachTestFixtures, getAuthToken, getCoachToken,
  TEST_TENANT_ID, TEST_BRANCH_ID, TEST_USER_ID, TEST_EMPLOYEE_ID, TEST_MEMBER_ID,
  TEST_COACH_EMPLOYEE_ID, TEST_COACH_JOB_TITLE_ID,
  TEST_TENANT_B_ID, TEST_MEMBER_B_ID, TEST_EMPLOYEE_B_ID } from './helpers.js';

const OTHER_BRANCH_ID = '00000000-0000-4000-8000-0000000000c1';
const OTHER_MEMBER_ID = '00000000-0000-4000-8000-0000000000c2';
const SECOND_COACH_ID = '00000000-0000-4000-8000-0000000000c3';
const LEFT_COACH_ID = '00000000-0000-4000-8000-0000000000c4';

let token: string;
const path = (memberId = TEST_MEMBER_ID) => `/api/members/${memberId}/coaches`;
const request = (url: string, method = 'GET', body?: unknown) =>
  authRequest(url, { token, method, ...(body !== undefined && { body: JSON.stringify(body) }) });
const assign = (coachId: string, role = 'PRIMARY', memberId = TEST_MEMBER_ID) => request(path(memberId), 'POST', { coachId, role });
const setRole = (role: 'admin' | 'manager' | 'marketing') => db.update(users).set({ role }).where(eq(users.id, TEST_USER_ID));
const coachStudents = async () => (await (await coachRequest('/api/coach/students')).json()).data.map((s: { id: string }) => s.id);
const coachBooking = async () => (await coachRequest('/api/coach/pt/sessions', { method: 'POST',
  body: JSON.stringify({ memberId: TEST_MEMBER_ID, sessionDate: addDays(localToday(), 1), startTime: '08:00' }) })).json();

beforeAll(async () => {
  await createCoachTestFixtures();
  await db.delete(coachMemberAssignments).where(eq(coachMemberAssignments.memberId, TEST_MEMBER_ID));
  await db.insert(branches).values({ id: OTHER_BRANCH_ID, name: 'Other Branch', code: 'TST-C1', type: 'BRANCH', tenantId: TEST_TENANT_ID, status: 'published' }).onConflictDoNothing();
  await db.insert(members).values({ id: OTHER_MEMBER_ID, memberCode: 'M-C2', fullName: 'Other Branch Member', phone: '', branchId: OTHER_BRANCH_ID, joinDate: localToday(), tenantId: TEST_TENANT_ID }).onConflictDoNothing();
  const coach = { jobTitleId: TEST_COACH_JOB_TITLE_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, employmentType: 'FULL_TIME' as const, hireDate: localToday() };
  await db.insert(employees).values([
    { ...coach, id: SECOND_COACH_ID, fullName: 'Second Coach', employeeCode: 'COACH-C3' },
    { ...coach, id: LEFT_COACH_ID, fullName: 'Left Coach', employeeCode: 'COACH-C4', status: 'RESIGNED' },
  ]).onConflictDoNothing();
  token = await getAuthToken();
  await getCoachToken();
});

beforeEach(async () => {
  await db.delete(coachMemberAssignments).where(eq(coachMemberAssignments.memberId, TEST_MEMBER_ID));
});

afterAll(async () => {
  await setRole('admin');
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
  // These coaches use the coach job title, which the coach cleanup deletes before the tenant's employees.
  await db.delete(employees).where(inArray(employees.id, [SECOND_COACH_ID, LEFT_COACH_ID]));
  await cleanupCoachTestFixtures();
});

it('assigns a coach, who then sees the student and may book personal training for them', async () => {
  const before = await coachBooking();
  expect(before.error).toBe('找不到指派的學員');

  expect((await assign(TEST_COACH_EMPLOYEE_ID)).status).toBe(201);
  const { data } = await (await request(path())).json();
  expect(data).toEqual([expect.objectContaining({ coachId: TEST_COACH_EMPLOYEE_ID, coachName: 'Test Coach', role: 'PRIMARY' })]);
  expect(await coachStudents()).toContain(TEST_MEMBER_ID);
  expect((await coachBooking()).error).not.toBe('找不到指派的學員');
});

it('refuses a duplicate assignment and a second primary coach', async () => {
  expect((await assign(TEST_COACH_EMPLOYEE_ID)).status).toBe(201);
  const duplicate = await assign(TEST_COACH_EMPLOYEE_ID, 'SECONDARY');
  expect(duplicate.status).toBe(409);
  expect((await duplicate.json()).error).toBe('此教練已指派給這位會員');
  const primary = await assign(SECOND_COACH_ID);
  expect(primary.status).toBe(409);
  expect((await primary.json()).error).toBe('此會員已有主要教練');
  expect((await assign(SECOND_COACH_ID, 'SECONDARY')).status).toBe(201);
});

it('unassigns without deleting the row and reassigns the same pair on that row', async () => {
  expect((await assign(TEST_COACH_EMPLOYEE_ID)).status).toBe(201);
  expect((await assign(SECOND_COACH_ID, 'SECONDARY')).status).toBe(201);
  const pair = () => db.select().from(coachMemberAssignments).where(and(
    eq(coachMemberAssignments.coachId, TEST_COACH_EMPLOYEE_ID), eq(coachMemberAssignments.memberId, TEST_MEMBER_ID)));
  const [row] = await pair();
  expect((await request(`${path(OTHER_MEMBER_ID)}/${row!.id}`, 'DELETE')).status).toBe(404);
  expect((await request(`${path()}/${row!.id}`, 'DELETE')).status).toBe(200);
  expect((await pair())[0]!.unassignedAt).not.toBeNull();
  expect(await coachStudents()).not.toContain(TEST_MEMBER_ID);
  expect((await (await request(path())).json()).data.map((a: { coachId: string }) => a.coachId)).toEqual([SECOND_COACH_ID]);

  expect((await assign(TEST_COACH_EMPLOYEE_ID, 'SECONDARY')).status).toBe(201);
  const rows = await pair();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ id: row!.id, unassignedAt: null, role: 'SECONDARY' });
  expect(await coachStudents()).toContain(TEST_MEMBER_ID);
});

it("cannot end another gym's assignment, through either gym's member", async () => {
  const [foreign] = await db.insert(coachMemberAssignments)
    .values({ coachId: TEST_EMPLOYEE_B_ID, memberId: TEST_MEMBER_B_ID, role: 'PRIMARY', tenantId: TEST_TENANT_B_ID }).returning();
  try {
    for (const memberId of [TEST_MEMBER_B_ID, TEST_MEMBER_ID]) {
      expect((await request(`${path(memberId)}/${foreign!.id}`, 'DELETE')).status).toBe(404);
    }
    const [row] = await db.select().from(coachMemberAssignments).where(eq(coachMemberAssignments.id, foreign!.id));
    expect(row!.unassignedAt).toBeNull();
  } finally {
    await db.delete(coachMemberAssignments).where(eq(coachMemberAssignments.id, foreign!.id));
  }
});

it('rejects employees who are not active coaches of this gym', async () => {
  for (const coachId of [TEST_EMPLOYEE_ID, LEFT_COACH_ID, '00000000-0000-4000-8000-0000000000ff']) {
    const res = await assign(coachId, 'SECONDARY');
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('無效的教練');
  }
  expect((await request(path(), 'POST', { coachId: SECOND_COACH_ID, role: 'HEAD' })).status).toBe(400);
});

it.each(['staff', 'vice_manager', 'manager'] as const)('lets a %s who may edit members unassign a coach but not delete the member', async role => {
  await db.delete(coachMemberAssignments).where(eq(coachMemberAssignments.memberId, TEST_MEMBER_ID));
  try {
    await db.update(users).set({ role }).where(eq(users.id, TEST_USER_ID));
    await db.update(employees).set({ customPermissions: { members: { read: true, update: true } } }).where(eq(employees.id, TEST_EMPLOYEE_ID));
    const assigned = await assign(SECOND_COACH_ID, 'SECONDARY');
    expect(assigned.status).toBe(201);
    expect((await request(`${path()}/${(await assigned.json()).data.id}`, 'DELETE')).status).toBe(200);
    expect((await request(`/api/members/${TEST_MEMBER_ID}`, 'DELETE')).status).toBe(403);
  } finally {
    await db.update(employees).set({ customPermissions: null }).where(eq(employees.id, TEST_EMPLOYEE_ID));
    await setRole('admin');
  }
});

it('hides members outside the branch scope and refuses marketing', async () => {
  try {
    await setRole('manager');
    expect((await request(path(OTHER_MEMBER_ID))).status).toBe(404);
    expect((await assign(SECOND_COACH_ID, 'PRIMARY', OTHER_MEMBER_ID)).status).toBe(404);
    expect((await request(path())).status).toBe(200);
    await setRole('marketing');
    expect((await request(path())).status).toBe(403);
    expect((await assign(SECOND_COACH_ID, 'SECONDARY')).status).toBe(403);
  } finally {
    await setRole('admin');
  }
});
