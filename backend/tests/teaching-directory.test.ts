import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { eq, ne, and } from 'drizzle-orm';
import { branches, classes, classSessions, contracts, db, employeeBranches, employees, memberBranches, members, payments, ptSessions, users } from '../src/db/index.js';
import { createStaffSession } from '../src/auth/staff-session.js';
import { invalidateTenantBranchesCache } from '../src/utils/tenant-cache.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { authRequest, cleanupCoachTestFixtures, coachRequest, createCoachTestFixtures, getAuthToken, getCoachToken,
  TEST_BRANCH_ID as main, TEST_COACH_EMPLOYEE_ID as coachId, TEST_COACH_JOB_TITLE_ID as title, TEST_TENANT_ID as tenantId,
  TEST_JOB_TITLE_ID, TEST_MEMBER_ID as memberId, TEST_CONTRACT_ID as contractId, TEST_BRANCH_B_ID, TEST_MEMBER_B_ID,
  TEST_COACH_SESSION_ID } from './helpers.js';

const other = crypto.randomUUID();
const unassigned = crypto.randomUUID();
const local = crypto.randomUUID();
const today = localToday();
const tomorrow = addDays(today, 1);
const directory = '/api/classes/instructors';
const at = (branch: string) => directory + '?branchId=' + branch;
const forMember = (id: string) => '/api/members/' + id + '/instructors';
const pending = '/api/classes/pending-lessons';
const read = (token: string, path: string) => authRequest(path, { token });
const list = async (token: string, path: string) => {
  const response = await read(token, path);
  expect(response.status).toBe(200);
  return (await response.json()).data;
};
let admin: string, manager: string, visiting: string;
const allow = (canTeach: boolean) => db.update(employeeBranches).set({ canTeach }).where(eq(employeeBranches.employeeId, coachId));

async function staff(role: 'staff' | 'manager' | 'vice_manager', branchId: string, customPermissions?: object) {
  const id = crypto.randomUUID();
  await db.insert(employees).values({ id, fullName: role, employeeCode: id.slice(0, 10), branchId, tenantId,
    jobTitleId: TEST_JOB_TITLE_ID, employmentType: 'FULL_TIME', hireDate: today, customPermissions });
  const [user] = await db.insert(users).values({ tenantId, role, employeeId: id, email: id + '@gym.test' }).returning();
  return { id, token: (await createStaffSession(user))!.token };
}

beforeAll(async () => {
  await createCoachTestFixtures();
  await db.insert(branches).values({ id: other, name: 'Other', code: 'OTHER', tenantId });
  invalidateTenantBranchesCache(tenantId);
  admin = await getAuthToken();
  const home = await staff('manager', main);
  manager = home.token;
  visiting = (await staff('manager', other)).token;
  const coach = { branchId: other, jobTitleId: title, tenantId, employmentType: 'FULL_TIME' as const, hireDate: today };
  await db.insert(employees).values([
    { ...coach, id: local, fullName: 'Local', employeeCode: 'LOCAL' },
    { ...coach, fullName: 'Former', employeeCode: 'FORMER', status: 'RESIGNED' },
  ]);
  await db.insert(employeeBranches).values([coachId, home.id].map(employeeId => ({ tenantId, employeeId, otherBranchId: other, canTeach: true })));
  await db.insert(memberBranches).values({ tenantId, memberId, otherBranchId: other });
  await db.insert(members).values({ id: unassigned, tenantId, branchId: other, fullName: 'Other member', phone: '0912345699', memberCode: 'OTHER', joinDate: today });
});

afterEach(async () => {
  await allow(true);
  await db.update(employees).set({ branchId: main }).where(eq(employees.id, coachId));
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, tenantId));
  await db.delete(classes).where(eq(classes.branchId, other));
});
afterAll(async () => {
  await db.delete(employees).where(and(eq(employees.jobTitleId, title), ne(employees.id, coachId)));
  await cleanupCoachTestFixtures();
  invalidateTenantBranchesCache(tenantId);
});

it('returns only active instructors and three display fields, once per coach across member branches', async () => {
  const options = [{ id: local, fullName: 'Local', jobTitle: '教練' }, { id: coachId, fullName: 'Test Coach', jobTitle: '教練' }];
  expect(await list(visiting, at(other))).toEqual(options);
  expect(await list(manager, forMember(memberId))).toEqual(options);
  await allow(false);
  expect(await list(visiting, at(other))).toEqual([options[0]]);
});

it('checks branch and tenant scope before exposing names', async () => {
  expect((await read(admin, directory)).status).toBe(400);
  for (const [token, branch, id] of [[manager, other, unassigned], [admin, TEST_BRANCH_B_ID, TEST_MEMBER_B_ID]]) {
    const denied = await read(token, at(branch));
    expect(denied.status).toBe(400);
    expect((await denied.json()).error).toBe('無效的分店');
    const missing = await read(token, forMember(id));
    expect(missing.status).toBe(404);
    expect((await missing.json()).error).toBe('會員不存在');
  }
});

it('allows assignment options with members permission alone, and restricts pending lessons by role', async () => {
  const supervisor = await staff('staff', main, { members: { read: true } });
  expect(await list(supervisor.token, forMember(memberId))).toHaveLength(2);
  expect((await read(supervisor.token, forMember(unassigned))).status).toBe(404);
  expect((await read(supervisor.token, at(main))).status).toBe(403);
  const desk = await staff('staff', main, { classes: { read: true } });
  expect((await read(desk.token, forMember(memberId))).status).toBe(403);
  for (const { token } of [desk, await staff('vice_manager', main)]) expect((await read(token, pending)).status).toBe(403);
});

it('lists only unresolved lessons in date order for the teaching branch, and drops resolved rows', async () => {
  const [course] = await db.insert(classes).values({ name: 'Yoga', branchId: other, maxCapacity: 5 }).returning();
  const group = { branchId: other, classId: course.id, instructorId: coachId, maxCapacity: 5, sessionDate: tomorrow, startTime: '10:00', endTime: '11:00' };
  const pt = { tenantId, memberId, contractId, branchId: other, coachId, sessionDate: today, startTime: '09:00', endTime: '10:00', bookedBy: 'MEMBER' as const };
  const [session] = await db.insert(classSessions).values([group, { ...group, sessionDate: addDays(today, -1) },
    { ...group, sessionDate: today, sessionStatus: 'COMPLETED' }, { ...group, sessionDate: addDays(today, 3), sessionStatus: 'CANCELLED' }]).returning();
  const [booking] = await db.insert(ptSessions).values([pt, { ...pt, sessionDate: addDays(today, -1) },
    { ...pt, sessionDate: tomorrow, status: 'COMPLETED' }, { ...pt, sessionDate: addDays(today, 3), status: 'CANCELLED' }]).returning();
  await allow(false);
  const common = { coachId, coachName: 'Test Coach', branchId: other, branchName: 'Other' };
  const expected = [
    { ...common, id: booking.id, type: 'PT', classId: null, title: '教練課', memberName: 'Test Member', sessionDate: today, startTime: '09:00:00', endTime: '10:00:00' },
    { ...common, id: session.id, type: 'GROUP', classId: course.id, title: 'Yoga', memberName: null, sessionDate: tomorrow, startTime: '10:00:00', endTime: '11:00:00' },
  ];
  expect(await list(admin, pending)).toEqual(expected);
  expect(await list(visiting, pending + '?coachId=' + coachId)).toEqual(expected);
  expect(await list(visiting, pending + '?coachId=' + local)).toEqual([]);
  expect(await list(manager, pending)).toEqual([]);
  await allow(true);
  expect(await list(admin, pending)).toEqual([]);
  await allow(false);
  await db.update(classSessions).set({ instructorId: local }).where(eq(classSessions.id, session.id));
  expect(await list(admin, pending)).toEqual([expected[0]]);
  await db.update(ptSessions).set({ status: 'CANCELLED' }).where(eq(ptSessions.id, booking.id));
  expect(await list(admin, pending)).toEqual([]);
});

it('keeps a transferred coach’s lessons in the original manager’s queue', async () => {
  const [pt] = await db.insert(ptSessions).values({ tenantId, memberId, contractId, branchId: main, coachId,
    sessionDate: tomorrow, startTime: '09:00', endTime: '10:00', bookedBy: 'MEMBER' }).returning();
  await db.update(employees).set({ branchId: other }).where(eq(employees.id, coachId));
  expect(await list(manager, pending)).toMatchObject([
    { id: TEST_COACH_SESSION_ID, branchId: main, type: 'GROUP' },
    { id: pt.id, branchId: main, type: 'PT' },
  ]);
  expect(await list(visiting, pending)).toEqual([]);
});

it('does not grant access to another branch’s students, contracts or receipts', async () => {
  const token = await getCoachToken();
  expect((await coachRequest('/api/coach/students/' + unassigned, { token })).status).toBe(403);
  expect((await coachRequest('/api/coach/pt/sessions', { token, method: 'POST', body: JSON.stringify({
    memberId: unassigned, branchId: other, sessionDate: tomorrow, startTime: '10:00',
  }) })).status).toBe(404);
  await db.update(contracts).set({ branchId: other }).where(eq(contracts.id, contractId));
  const [receipt] = await db.insert(payments).values({ tenantId, memberId, contractId, branchId: other, amount: '1', paymentMethod: 'CASH' }).returning();
  try {
    for (const path of ['members/' + unassigned, 'contracts/' + contractId, 'payments/' + receipt.id]) {
      expect((await read(manager, '/api/' + path)).status, path).toBe(404);
    }
  } finally {
    await db.delete(payments).where(eq(payments.id, receipt.id));
    await db.update(contracts).set({ branchId: main }).where(eq(contracts.id, contractId));
  }
});
