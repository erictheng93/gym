import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  db, attendances, auditLogs, contractLogs, contracts, employees, jobTitles, leaveApprovalLogs, leaveBalances, leaveRequests,
  makeupApprovalLogs, makeupRequests, payments, performanceReviews, salaryRecords, sessions, users,
} from '../src/db/index.js';
import { createStaffSession } from '../src/auth/staff-session.js';
import { generateCoachTokens } from '../src/services/coach-jwt.js';
import { addDays, addMonths, localToday } from '../src/utils/report-dates.js';
import {
  authRequest, coachAuthRequest, cleanupTestFixtures, createTestFixtures, getAuthToken,
  TEST_BRANCH_ID, TEST_CONTRACT_ID, TEST_EMPLOYEE_ID, TEST_JOB_TITLE_ID, TEST_MEMBER_ID, TEST_TENANT_ID, TEST_USER_ID,
} from './helpers.js';

const [staffId, staffUser, bossId, bossUser, managerUser, coachTitle] = Array.from({ length: 6 }, () => randomUUID());
const today = localToday();
const month = today.slice(0, 7);
const last = addMonths(month + '-01', -1).slice(0, 7);
const first = addMonths(last + '-01', -1).slice(0, 7);
const before = addMonths(first + '-01', -1).slice(0, 7);
const at = (day: string, time = '12:00') => new Date(`${day}T${time}:00+08:00`);
const past = addDays(today, -1);
const future = addDays(today, 7);

let admin: string; // linked to TEST_EMPLOYEE_ID
let boss: string; // a second admin
let manager: string; // store manager, linked to the same employee as `boss`
let staff: string;
let coach: string;

beforeAll(async () => {
  await createTestFixtures();
  admin = await getAuthToken();
  await db.insert(jobTitles).values({ id: coachTitle, name: '教練', code: 'COACH', permissionsConfig: {}, tenantId: TEST_TENANT_ID });
  const person = (id: string, fullName: string, jobTitleId: string) => ({ id, fullName, employeeCode: fullName, branchId: TEST_BRANCH_ID,
    tenantId: TEST_TENANT_ID, jobTitleId, employmentType: 'FULL_TIME' as const, hireDate: '2020-01-01', basicSalary: '30000' });
  await db.insert(employees).values([person(staffId, '王小明', TEST_JOB_TITLE_ID), person(bossId, '林主管', TEST_JOB_TITLE_ID)]);
  await db.insert(users).values([
    { id: staffUser, email: 'revert-hr-staff@example.test', role: 'staff', tenantId: TEST_TENANT_ID, employeeId: staffId },
    { id: bossUser, email: 'revert-hr-admin@example.test', role: 'admin', tenantId: TEST_TENANT_ID, employeeId: bossId },
    { id: managerUser, email: 'revert-hr-manager@example.test', role: 'manager', tenantId: TEST_TENANT_ID, employeeId: bossId },
  ]);
  await db.update(employees).set({ userId: staffUser }).where(eq(employees.id, staffId));
  const login = async (id: string) => (await createStaffSession({ id, tenantId: null, tokenVersion: 0 }))!.token;
  [staff, boss, manager] = await Promise.all([login(staffUser), login(bossUser), login(managerUser)]);
  coach = generateCoachTokens({ id: staffId, employeeCode: '王小明', branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, jobTitle: '教練' }).accessToken;
});

beforeEach(async () => {
  await db.insert(leaveBalances).values([past, future].map(day => Number(day.slice(0, 4))).filter((y, i, all) => all.indexOf(y) === i)
    .map(year => ({ employeeId: staffId, year, leaveType: 'ANNUAL', totalDays: '10' })));
});

async function wipe() {
  for (const table of [leaveApprovalLogs, makeupApprovalLogs]) await db.delete(table).where(inArray(table.actionBy, [staffId, bossId, TEST_EMPLOYEE_ID]));
  for (const table of [leaveRequests, makeupRequests, leaveBalances, attendances, salaryRecords, performanceReviews]) {
    await db.delete(table).where(inArray(table.employeeId, [staffId, bossId, TEST_EMPLOYEE_ID]));
  }
  await db.delete(payments).where(eq(payments.tenantId, TEST_TENANT_ID));
  await db.delete(contractLogs).where(eq(contractLogs.contractId, TEST_CONTRACT_ID));
}
afterEach(async () => {
  await wipe();
  await db.update(contracts).set({ salesPersonId: null }).where(eq(contracts.id, TEST_CONTRACT_ID));
});
afterAll(async () => {
  await db.delete(sessions).where(inArray(sessions.userId, [staffUser, bossUser, managerUser]));
  await db.update(employees).set({ userId: null }).where(eq(employees.id, staffId));
  await db.delete(users).where(inArray(users.id, [staffUser, bossUser, managerUser]));
  await db.delete(employees).where(inArray(employees.id, [staffId, bossId]));
  await db.delete(jobTitles).where(eq(jobTitles.id, coachTitle));
  await cleanupTestFixtures();
});

/** Performs a request and returns the audit operation it produced. */
async function act(token: string, method: string, path: string, body?: unknown) {
  const marker = randomUUID();
  const init = { method, headers: { 'User-Agent': marker }, body: body === undefined ? undefined : JSON.stringify(body) };
  // A coach title would shut the same employee out of the staff app, so it is worn for the coach request only.
  const title = (jobTitleId: string) => db.update(employees).set({ jobTitleId }).where(eq(employees.id, staffId));
  if (token === coach) await title(coachTitle);
  const response = token === coach ? await coachAuthRequest(path, { ...init, token }) : await authRequest(path, { ...init, token });
  if (token === coach) await title(TEST_JOB_TITLE_ID);
  const json = await response.json();
  expect(response.status, JSON.stringify(json)).toBeLessThan(300);
  const [log] = await db.select().from(auditLogs).where(eq(auditLogs.userAgent, marker)).limit(1);
  return { operation: log!.operationId!, data: json.data };
}

const base = '/api/audit-logs/operations/';
const snapshot = async () => JSON.stringify(await Promise.all([attendances, leaveRequests, leaveBalances, makeupRequests, salaryRecords, performanceReviews]
  .map(table => db.select().from(table).where(inArray(table.employeeId, [staffId, TEST_EMPLOYEE_ID])).orderBy(asc(table.id)))
  .concat(db.select().from(payments).where(eq(payments.tenantId, TEST_TENANT_ID)).orderBy(asc(payments.id)) as never)));
const revert = (operation: string, token: string) =>
  authRequest(base + operation + '/revert', { token, method: 'POST', body: JSON.stringify({ reason: '誤按' }) });
async function preview(operation: string, token: string) {
  const unchanged = await snapshot();
  const response = await authRequest(base + operation, { token });
  expect(response.status).toBe(200);
  expect(await snapshot()).toBe(unchanged);
  return (await response.json()).revert;
}
async function succeeds(operation: string, token = admin) {
  const detail = await preview(operation, token);
  expect(detail).toMatchObject({ revertible: true, mode: 'flow', reason: null });
  expect(detail.effects.length).toBeGreaterThan(0);
  const response = await revert(operation, token);
  expect(response.status, await response.clone().text()).toBe(200);
}
async function refuses(operation: string, status: number, reason: RegExp, token = admin) {
  expect(await preview(operation, token)).toMatchObject({ revertible: false, reason: expect.stringMatching(reason) });
  const unchanged = await snapshot();
  const response = await revert(operation, token);
  expect((await response.json()).error).toMatch(reason);
  expect(response.status).toBe(status);
  expect(await snapshot()).toBe(unchanged);
}
const slip = (period: string, status: 'PENDING' | 'APPROVED' | 'PAID' = 'APPROVED', employeeId = staffId) => db.insert(salaryRecords)
  .values({ employeeId, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, period, status, baseSalary: '30000', netSalary: '30000' }).returning();
const unslip = () => db.delete(salaryRecords).where(eq(salaryRecords.employeeId, staffId));
const punches = () => db.select().from(attendances).where(eq(attendances.employeeId, staffId)).orderBy(asc(attendances.checkIn));
const punch = (day = past, from = '09:00', to: string | null = '18:00') => db.insert(attendances).values({
  employeeId: staffId, branchId: TEST_BRANCH_ID, checkIn: at(day, from), checkOut: to ? at(day, to) : null, workHours: to ? '9.00' : null,
}).returning();

// ---------------------------------------------------------------------------
// Attendance
// ---------------------------------------------------------------------------

it('undoes staff and coach clock-in and clock-out', async () => {
  for (const [token, clockIn, clockOut] of [
    [staff, (): Promise<{ operation: string }> => act(staff, 'POST', '/api/attendances', { employee_id: staffId }),
      (id: string) => act(staff, 'PATCH', '/api/attendances/' + id, { check_out: 'now' })],
    [coach, () => act(coach, 'POST', '/api/coach/attendance/clock-in', {}), () => act(coach, 'POST', '/api/coach/attendance/clock-out', {})],
  ] as const) {
    expect(token).toBeTruthy();
    const entered = await clockIn();
    const [row] = await punches();
    const left = await clockOut(row!.id);
    await refuses(entered.operation, 409, /請先還原下班打卡/);
    await succeeds(left.operation);
    expect((await punches())[0]).toMatchObject({ checkOut: null, workHours: null, checkoutIp: null });
    await succeeds(entered.operation);
    expect(await punches()).toEqual([]);
  }
});

it('refuses to reopen a punch followed by a later one, and to undo in an approved month', async () => {
  const entered = await act(staff, 'POST', '/api/attendances', { employee_id: staffId });
  const [row] = await punches();
  const left = await act(staff, 'PATCH', '/api/attendances/' + row!.id, { check_out: 'now' });
  const again = await act(staff, 'POST', '/api/attendances', { employee_id: staffId });
  await refuses(left.operation, 409, /又有新的打卡/);
  await slip(month);
  await refuses(again.operation, 409, /薪資單已核准/);
  await unslip();
  await slip(month, 'PAID');
  // Entry has a clock-out by now, which is refused before the payroll is looked at.
  await refuses(entered.operation, 409, /下班打卡/);
});

it('restores a corrected and a deleted record, with their refusals', async () => {
  const [row] = await punch();
  const corrected = await act(admin, 'PATCH', '/api/attendances/' + row!.id, { work_hours: 8 });
  await db.update(attendances).set({ workHours: '7.00' }).where(eq(attendances.id, row!.id));
  await refuses(corrected.operation, 409, /變更/);
  await db.update(attendances).set({ workHours: '8.00' }).where(eq(attendances.id, row!.id));
  await slip(past.slice(0, 7));
  await refuses(corrected.operation, 409, /薪資單已核准/);
  await unslip();
  await succeeds(corrected.operation, manager);
  expect((await punches())[0]).toMatchObject({ checkOut: at(past, '18:00'), workHours: '9.00' });

  const removed = await act(admin, 'DELETE', '/api/attendances/' + row!.id);
  const [other] = await punch(past, '10:00', '11:00');
  await refuses(removed.operation, 409, /同一時段/);
  await db.delete(attendances).where(eq(attendances.id, other!.id));
  await slip(past.slice(0, 7));
  await refuses(removed.operation, 409, /薪資單已核准/);
  await unslip();
  await succeeds(removed.operation);
  expect(await punches()).toMatchObject([{ id: row!.id, checkIn: at(past, '09:00'), workHours: '9.00' }]);
});

it('never lets someone undo a change to their own attendance', async () => {
  const [row] = await punch();
  const corrected = await act(admin, 'PATCH', '/api/attendances/' + row!.id, { work_hours: 8 });
  const removed = await act(admin, 'DELETE', '/api/attendances/' + row!.id);
  await db.update(users).set({ employeeId: staffId }).where(eq(users.id, bossUser));
  try {
    await refuses(removed.operation, 403, /自己的考勤/, boss);
    await refuses(corrected.operation, 409, /已被刪除/, boss);
  } finally {
    await db.update(users).set({ employeeId: bossId }).where(eq(users.id, bossUser));
  }
  expect((await revert(removed.operation, staff)).status).toBe(403);
});

// ---------------------------------------------------------------------------
// Leave
// ---------------------------------------------------------------------------

const balance = async (day = future) => (await db.select().from(leaveBalances)
  .where(and(eq(leaveBalances.employeeId, staffId), eq(leaveBalances.year, Number(day.slice(0, 4))))))[0]!;
const applyLeave = (start = future, end = start) => act(staff, 'POST', '/api/leave_requests',
  { employee_id: staffId, leave_type: 'ANNUAL', start_date: start, end_date: end });
const decide = (kind: 'leave' | 'makeup', id: string, action: string, token = admin) =>
  act(token, 'PATCH', `/api/${kind}_requests/${id}`, { action });
const leave = async (id: string) => (await db.select().from(leaveRequests).where(eq(leaveRequests.id, id)))[0]!;
const logs = async (id: string) => (await db.select().from(leaveApprovalLogs).where(eq(leaveApprovalLogs.requestId, id))
  .orderBy(asc(leaveApprovalLogs.createdAt))).map(row => row.action);

it('withdraws a leave application as cancelled and keeps its history', async () => {
  const applied = await applyLeave();
  const id = applied.data.id as string;
  const approved = await decide('leave', id, 'APPROVE');
  await refuses(applied.operation, 409, /之後又有異動/);
  await succeeds(approved.operation);
  expect(await leave(id)).toMatchObject({ leaveStatus: 'PENDING', approverId: null, approvedAt: null, approvalNotes: null });
  expect(await balance()).toMatchObject({ pendingDays: '1', usedDays: '0' });
  await succeeds(applied.operation, manager);
  expect((await leave(id)).leaveStatus).toBe('CANCELLED');
  expect(await balance()).toMatchObject({ pendingDays: '0', usedDays: '0' });
  expect(await logs(id)).toEqual(['SUBMIT', 'APPROVE', 'REVOKE', 'REVOKE']);
});

it('undoes a rejection and both kinds of cancellation, refusing overlaps and short balances', async () => {
  const id = (await applyLeave()).data.id as string;
  const rejected = await decide('leave', id, 'REJECT');
  const replacement = (await applyLeave()).data.id as string;
  await refuses(rejected.operation, 409, /其他請假申請/);
  await decide('leave', replacement, 'CANCEL', staff);
  await db.update(leaveBalances).set({ totalDays: '0' }).where(eq(leaveBalances.employeeId, staffId));
  await refuses(rejected.operation, 409, /餘額/);
  await db.update(leaveBalances).set({ totalDays: '10' }).where(eq(leaveBalances.employeeId, staffId));
  await succeeds(rejected.operation);
  expect(await balance()).toMatchObject({ pendingDays: '1', usedDays: '0' });

  const withdrawn = await decide('leave', id, 'CANCEL', staff);
  await succeeds(withdrawn.operation);
  expect((await leave(id)).leaveStatus).toBe('PENDING');

  await decide('leave', id, 'APPROVE');
  const approval = await leave(id);
  const cancelled = await decide('leave', id, 'CANCEL', staff);
  await slip(future.slice(0, 7));
  await refuses(cancelled.operation, 409, /薪資單已核准/);
  await unslip();
  await succeeds(cancelled.operation);
  expect(await leave(id)).toMatchObject({ leaveStatus: 'APPROVED', approverId: approval.approverId, approvedAt: approval.approvedAt });
  expect(await balance()).toMatchObject({ pendingDays: '0', usedDays: '1' });
});

/** Approves leave from `start` to `end`, which may lie in the past; returns its id and the approval's operation. */
async function takenLeave(start: string, end: string, type: 'ANNUAL' | 'PERSONAL' = 'ANNUAL', half = false) {
  const allocations: { year: number; days: number }[] = [];
  for (let day = start; type === 'ANNUAL' && day <= end; day = addDays(day, 1)) {
    const year = Number(day.slice(0, 4));
    if (allocations.at(-1)?.year === year) allocations.at(-1)!.days++;
    else allocations.push({ year, days: half ? 0.5 : 1 });
  }
  for (const { year, days } of allocations) {
    await db.insert(leaveBalances).values({ employeeId: staffId, year, leaveType: type, totalDays: '10' }).onConflictDoNothing();
    await db.update(leaveBalances).set({ pendingDays: String(days) }).where(and(eq(leaveBalances.employeeId, staffId), eq(leaveBalances.year, year)));
  }
  const days = half ? 0.5 : (Date.parse(end) - Date.parse(start)) / 86400000 + 1;
  const [row] = await db.insert(leaveRequests).values({ employeeId: staffId, leaveType: type, startDate: at(start, '00:00'), endDate: at(end, '00:00'),
    daysRequested: String(days), isHalfDay: half, halfDayType: half ? 'AM' : null, leaveStatus: 'PENDING', balanceAllocations: allocations }).returning();
  return { id: row!.id, approval: (await decide('leave', row!.id, 'APPROVE')).operation };
}
const returnPath = (id: string) => `/api/leave_requests/${id}/early-return`;
const comeBack = (id: string, day: string, token = manager) =>
  authRequest(returnPath(id), { token, method: 'POST', body: JSON.stringify({ return_date: day }) });

it('ends leave early, gives back only the days not taken, and undoes that', async () => {
  const start = addDays(today, -3), end = addDays(today, 1);
  const { id, approval } = await takenLeave(start, end);
  const used = async () => (await db.select().from(leaveBalances).where(eq(leaveBalances.employeeId, staffId)))
    .reduce((sum, row) => sum + Number(row.usedDays), 0);
  expect(await used()).toBe(5);

  expect((await comeBack(id, today, staff)).status).toBe(403);
  expect((await comeBack(id, addDays(start, -1))).status).toBe(400);
  expect((await comeBack(id, addDays(end, 1))).status).toBe(400);
  const listed = async (token: string) => (await (await authRequest('/api/leave_requests?early_return=true&reviewable=true', { token })).json())
    .data.map((row: { id: string }) => row.id);
  expect(await listed(manager)).toContain(id);
  expect(await listed(staff)).not.toContain(id);

  const early = await act(manager, 'POST', returnPath(id), { return_date: today, notes: '提早回來支援' });
  expect(await leave(id)).toMatchObject({ leaveStatus: 'APPROVED', daysRequested: '3.00', endDate: at(addDays(today, -1), '00:00') });
  expect(await used()).toBe(3);
  // A second click finds the leave already ended
  expect((await comeBack(id, today)).status).toBe(400);
  // Undoing the approval now would give the two returned days back twice
  await refuses(approval, 409, /先還原提早銷假/);

  const [other] = await db.insert(leaveRequests).values({ employeeId: staffId, leaveType: 'PERSONAL', startDate: at(end, '00:00'), endDate: at(end, '00:00'),
    daysRequested: '1', leaveStatus: 'PENDING' }).returning();
  await refuses(early.operation, 409, /其他請假申請/);
  await db.delete(leaveRequests).where(eq(leaveRequests.id, other!.id));
  await succeeds(early.operation);
  expect(await leave(id)).toMatchObject({ leaveStatus: 'APPROVED', daysRequested: '5.00', endDate: at(end, '00:00') });
  expect(await used()).toBe(5);
  expect(await logs(id)).toEqual(['APPROVE', 'END_EARLY', 'REVOKE']);
  await succeeds(approval);
  expect(await used()).toBe(0);
});

it('undoes a quota change until the days are used', async () => {
  const year = Number(today.slice(0, 4));
  await db.delete(leaveBalances).where(eq(leaveBalances.employeeId, staffId));
  const set = (total: number) => act(manager, 'POST', '/api/leave_balances/annual', { employee_id: staffId, year, total_days: total, carried_over_days: 0 });
  const created = await set(5);
  const raised = await set(8);
  await refuses(created.operation, 409, /./);
  await db.update(leaveBalances).set({ usedDays: '6' }).where(eq(leaveBalances.employeeId, staffId));
  await refuses(raised.operation, 409, /資料表限制/);
  await db.update(leaveBalances).set({ usedDays: '0' }).where(eq(leaveBalances.employeeId, staffId));
  await succeeds(raised.operation, manager);
  expect(Number((await balance(today)).totalDays)).toBe(5);
  await succeeds(created.operation);
  expect(await balance(today)).toBeUndefined();
});

it('keeps a new quota that an application charges while its creation is being undone', async () => {
  const year = Number(today.slice(0, 4));
  await db.delete(leaveBalances).where(eq(leaveBalances.employeeId, staffId));
  const created = await act(manager, 'POST', '/api/leave_balances/annual', { employee_id: staffId, year, total_days: 5, carried_over_days: 0 });
  let undo!: Promise<Response>;
  await db.transaction(async tx => {
    await tx.update(leaveBalances).set({ pendingDays: '1' }).where(eq(leaveBalances.employeeId, staffId));
    undo = Promise.resolve(revert(created.operation, admin));
    await new Promise(resolve => setTimeout(resolve, 500)); // long enough for the undo to reach the locked row
  });
  expect((await undo).status).toBe(409);
  expect(await balance(today)).toMatchObject({ pendingDays: '1' });
});

it('gives days back to the year they were charged to', async () => {
  const year = Number(today.slice(0, 4));
  const { id } = await takenLeave(`${year - 1}-12-30`, `${year}-01-03`);
  await act(manager, 'POST', returnPath(id), { return_date: `${year}-01-02` });
  expect((await balance(`${year - 1}-12-31`)).usedDays).toBe('2');
  expect((await balance(today)).usedDays).toBe('1');
  await act(manager, 'POST', returnPath(id), { return_date: `${year - 1}-12-31` });
  expect((await balance(`${year - 1}-12-31`)).usedDays).toBe('1');
  expect((await balance(today)).usedDays).toBe('0');
  expect((await leave(id)).balanceAllocations).toEqual([{ year: year - 1, days: 1 }]);
});

it.each([[false, 2], [true, 0.5]])('cancels leave when the employee is back on its first day (half day: %s)', async (half, days) => {
  const { id } = await takenLeave(today, half ? today : addDays(today, 1), 'ANNUAL', half);
  expect(Number((await leave(id)).daysRequested)).toBe(days);
  const early = await act(manager, 'POST', returnPath(id), { return_date: today });
  expect((await leave(id)).leaveStatus).toBe('CANCELLED');
  expect((await balance(today)).usedDays).toMatch(/^0(\.0)?$/);
  await succeeds(early.operation);
  expect((await leave(id)).leaveStatus).toBe('APPROVED');
  expect(Number((await balance(today)).usedDays)).toBe(half || today.slice(5) === '12-31' ? days / (half ? 1 : 2) : days);
});

it('refuses to end leave that has not started, and checks payroll only for the days given back', async () => {
  const coming = (await applyLeave()).data.id as string;
  expect((await comeBack(coming, future)).status).toBe(409);
  await decide('leave', coming, 'APPROVE');
  expect((await comeBack(coming, future)).status).toBe(409);

  const { id } = await takenLeave(`${first}-27`, `${last}-05`, 'PERSONAL');
  await slip(last);
  expect((await comeBack(id, `${last}-03`)).status).toBe(409);
  await unslip();
  await slip(first);
  expect((await comeBack(id, `${last}-03`)).status).toBe(200);
  expect((await leave(id)).endDate).toEqual(at(`${last}-02`, '00:00'));
  expect((await comeBack(id, `${first}-28`)).status).toBe(409);
  await unslip();
});

it('moves every year of a leave that spans two years and checks each month', async () => {
  const year = Number(today.slice(0, 4)) + 1;
  await db.insert(leaveBalances).values([year, year + 1].map(y => ({ employeeId: staffId, year: y, leaveType: 'ANNUAL', totalDays: '10' })))
    .onConflictDoNothing();
  const id = (await applyLeave(`${year}-12-31`, `${year + 1}-01-01`)).data.id as string;
  const approved = await decide('leave', id, 'APPROVE');
  await slip(`${year + 1}-01`);
  await refuses(approved.operation, 409, /薪資單已核准/);
  await unslip();
  await succeeds(approved.operation);
  for (const y of [year, year + 1]) expect(await balance(`${y}-01-01`)).toMatchObject({ pendingDays: '1', usedDays: '0' });
});

it('lets only someone who may review the request undo its review', async () => {
  const id = (await applyLeave()).data.id as string;
  const approved = await decide('leave', id, 'APPROVE');
  // The applicant cannot reach the audit log; a manager of another employee without the branch cannot review.
  expect((await revert(approved.operation, staff)).status).toBe(403);
  await db.update(users).set({ employeeId: staffId }).where(eq(users.id, bossUser));
  try {
    await refuses(approved.operation, 403, /權限不足/, boss);
  } finally {
    await db.update(users).set({ employeeId: bossId }).where(eq(users.id, bossUser));
  }
});

// ---------------------------------------------------------------------------
// Make-up punches
// ---------------------------------------------------------------------------

const makeupBody = { employee_id: staffId, branch_id: TEST_BRANCH_ID, target_date: past, makeup_type: 'BOTH',
  requested_check_in: '09:00', requested_check_out: '17:00', reason: '忘記打卡' };
const makeup = async (id: string) => (await db.select().from(makeupRequests).where(eq(makeupRequests.id, id)))[0]!;

it('undoes an overnight make-up by the month the shift started, not the month it ended', async () => {
  const eve = addDays(month + '-01', -1);
  await punch(eve, '22:00', null);
  const sent = await act(staff, 'POST', '/api/makeup_requests', { ...makeupBody, target_date: eve, makeup_type: 'CHECK_OUT',
    requested_check_in: undefined, requested_check_out: '00:00' });
  const approved = await decide('makeup', sent.data.id, 'APPROVE');
  await slip(month);
  await succeeds(approved.operation);
});

it('withdraws make-up requests from staff and coach, and undoes reject and cancel', async () => {
  const first_ = await act(staff, 'POST', '/api/makeup_requests', makeupBody);
  await succeeds(first_.operation);
  expect((await makeup(first_.data.id)).requestStatus).toBe('CANCELLED');

  const sent = await act(coach, 'POST', '/api/coach/me/makeup_requests', makeupBody);
  const id = sent.data.id as string;
  const rejected = await decide('makeup', id, 'REJECT');
  await refuses(sent.operation, 409, /之後又有異動/);
  await succeeds(rejected.operation);
  expect(await makeup(id)).toMatchObject({ requestStatus: 'PENDING', approverId: null, approvedAt: null });
  const cancelled = await decide('makeup', id, 'CANCEL', staff);
  await succeeds(cancelled.operation);
  expect((await makeup(id)).requestStatus).toBe('PENDING');
  await succeeds(sent.operation);
  expect((await makeup(id)).requestStatus).toBe('CANCELLED');
});

it('takes back the attendance an approved make-up created or changed, unless it was edited since', async () => {
  for (const existing of [false, true]) {
    await db.delete(attendances).where(eq(attendances.employeeId, staffId));
    if (existing) await punch(past, '09:00', null);
    const id = (await act(staff, 'POST', '/api/makeup_requests', makeupBody)).data.id as string;
    const approved = await decide('makeup', id, 'APPROVE');
    const [row] = await punches();
    await db.update(attendances).set({ workHours: '3.00' }).where(eq(attendances.id, row!.id));
    await refuses(approved.operation, 409, /又被修改/);
    await db.update(attendances).set({ workHours: '8.00' }).where(eq(attendances.id, row!.id));
    await slip(past.slice(0, 7));
    await refuses(approved.operation, 409, /薪資單已核准/);
    await unslip();
    await succeeds(approved.operation);
    expect((await makeup(id)).requestStatus).toBe('PENDING');
    expect(await punches()).toMatchObject(existing ? [{ checkOut: null, workHours: null }] : []);
  }
});

// ---------------------------------------------------------------------------
// Payroll
// ---------------------------------------------------------------------------

async function commission() {
  const response = await authRequest('/api/tenant/settings', { token: admin, method: 'PATCH', body: JSON.stringify({ system: { payrollSettings: {
    commissionPercent: 2.5, commissionStartDate: before + '-01', coachBonus: 0, seniorCoachBonus: 0, groupBonus: 0,
  } } }) });
  expect(response.status).toBe(200);
  await db.update(contracts).set({ salesPersonId: staffId }).where(eq(contracts.id, TEST_CONTRACT_ID));
}
const receipt = (day: string, amount = '4000', type: 'INCOME' | 'REFUND' = 'INCOME') => db.insert(payments).values({
  tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID,
  paymentMethod: 'CASH', type, amount, paymentDate: at(day),
}).returning();
const slips = () => db.select().from(salaryRecords).where(eq(salaryRecords.employeeId, staffId)).orderBy(asc(salaryRecords.period));
const generate = (period: string) => act(admin, 'POST', '/api/payroll/generate', { period, employee_ids: [staffId] });
const approve = (id: string) => act(admin, 'POST', `/api/payroll/salary-records/${id}/approve`, {});

it('undoes a generation: removes new slips and restores recalculated ones', async () => {
  await commission();
  const created = await generate(last);
  await receipt(last + '-05');
  const recalculated = await generate(last);
  expect((await slips())[0]!.commission).toBe('100.00');
  await refuses(created.operation, 409, /變更/);
  await succeeds(recalculated.operation);
  expect((await slips())[0]!.commission).toBe('0.00');

  const [row] = await slips();
  await db.update(salaryRecords).set({ status: 'APPROVED' }).where(eq(salaryRecords.id, row!.id));
  await refuses(created.operation, 409, /整批無法還原/);
  await db.update(salaryRecords).set({ status: 'PENDING' }).where(eq(salaryRecords.id, row!.id));
  await succeeds(created.operation);
  expect(await slips()).toEqual([]);
});

it('restores a manual edit of a pending slip', async () => {
  const [row] = await slip(last, 'PENDING');
  const edited = await act(admin, 'PATCH', '/api/payroll/salary-records/' + row!.id, { bonus: 500, notes: '獎金' });
  // Salary operations are admin-only: a store manager does not even see them.
  expect((await revert(edited.operation, manager)).status).toBe(404);
  await db.update(users).set({ employeeId: staffId }).where(eq(users.id, bossUser));
  try {
    await refuses(edited.operation, 403, /自己的薪資/, boss);
  } finally {
    await db.update(users).set({ employeeId: bossId }).where(eq(users.id, bossUser));
  }
  await db.update(salaryRecords).set({ status: 'APPROVED' }).where(eq(salaryRecords.id, row!.id));
  await refuses(edited.operation, 409, /已核准/);
  await db.update(salaryRecords).set({ status: 'PENDING' }).where(eq(salaryRecords.id, row!.id));
  await succeeds(edited.operation);
  expect((await slips())[0]).toMatchObject({ bonus: '0.00', netSalary: '30000.00', notes: null, manualFields: null });
});

it('takes back an approval and the late receipts it pulled in, then a payment mark', async () => {
  await commission();
  const [late] = await receipt(before + '-05');
  await db.update(payments).set({ commissionPeriod: before }).where(eq(payments.id, late!.id));
  await generate(first);
  const [row] = await slips();
  const approved = await approve(row!.id);
  const period = async () => (await db.select().from(payments).where(eq(payments.id, late!.id)))[0]!.commissionPeriod;
  expect(await period()).toBe(first);
  await db.update(users).set({ employeeId: staffId }).where(eq(users.id, bossUser));
  try {
    await refuses(approved.operation, 403, /自己的薪資/, boss);
  } finally {
    await db.update(users).set({ employeeId: bossId }).where(eq(users.id, bossUser));
  }
  const paid = await act(admin, 'POST', `/api/payroll/salary-records/${row!.id}/pay`, {});
  await refuses(approved.operation, 409, /已發放/);
  await succeeds(paid.operation);
  expect((await slips())[0]).toMatchObject({ status: 'APPROVED', paidAt: null, paidBy: null, paidByUserId: null });
  expect((await revert(paid.operation, admin)).status).toBe(409);
  await succeeds(approved.operation);
  expect((await slips())[0]).toMatchObject({ status: 'PENDING', approvedAt: null, approvedBy: null, approvedByUserId: null });
  expect(await period()).toBe(before);
});

it('takes back a batch approval entirely or not at all, never before a later approved month', async () => {
  await generate(first);
  await generate(last);
  const [a, b] = await slips();
  const batch = await act(admin, 'POST', '/api/payroll/batch-approve', { ids: [a!.id, b!.id] });
  const [later] = await slip(month);
  await refuses(batch.operation, 409, /較晚/);
  await db.delete(salaryRecords).where(eq(salaryRecords.id, later!.id));
  await db.update(salaryRecords).set({ status: 'PAID' }).where(eq(salaryRecords.id, b!.id));
  await refuses(batch.operation, 409, /已發放/);
  await db.update(salaryRecords).set({ status: 'APPROVED' }).where(eq(salaryRecords.id, b!.id));
  await succeeds(batch.operation);
  expect((await slips()).map(row => row.status)).toEqual(['PENDING', 'PENDING']);
});

it.each([
  ['a later receipt is posted past the closed month', async () => { await receipt(last + '-20', '2000'); }],
  ['a receipt of the month is voided', async (id: string) => { await db.update(payments).set({ status: 'VOIDED' }).where(eq(payments.id, id)); }],
  ['a refund is clawed back past the closed month', async () => { await receipt(last + '-20', '1000', 'REFUND'); }],
])('keeps an approval once %s', async (_, move) => {
  await commission();
  const [income] = await receipt(last + '-05');
  await generate(last);
  const approved = await approve((await slips())[0]!.id);
  await move(income!.id);
  await refuses(approved.operation, 409, /順延/);
});

it('keeps an approval once a voided refund gave its deduction back in a later month', async () => {
  await commission();
  await receipt(last + '-05');
  const [refund] = await receipt(last + '-20', '1000', 'REFUND');
  await generate(last);
  const approved = await approve((await slips())[0]!.id);
  await db.update(payments).set({ status: 'VOIDED' }).where(eq(payments.id, refund!.id));
  await refuses(approved.operation, 409, /順延/);
});

/** Runs the requests at once in a fixed order: each queues behind the row `held` before the next starts. */
async function queued(held: SQL, ...requests: (() => Promise<Response>)[]) {
  const running: Promise<Response>[] = [];
  await db.transaction(async tx => {
    await tx.execute(held);
    for (const request of requests) {
      running.push(request());
      await vi.waitFor(async () => {
        const [row] = await db.execute<{ waiting: number }>(sql`select count(*)::int as waiting from pg_stat_activity
          where datname=current_database() and cardinality(pg_blocking_pids(pid)) > 0`);
        expect(row!.waiting).toBe(running.length);
      }, { timeout: 5000 });
    }
  });
  return Promise.all((await Promise.all(running)).map(async response => [response.status, (await response.json()).error ?? null]));
}
const holdSlip = (id: string) => sql`select 1 from salary_records where id=${id} for update`;
const approval = (id: string) => () => authRequest(`/api/payroll/salary-records/${id}/approve`, { token: admin, method: 'POST', body: '{}' });

it('orders undoing a leave approval against a payroll approval', async () => {
  const day = last + '-10';
  for (const undoFirst of [false, true]) {
    const [request] = await db.insert(leaveRequests).values({ employeeId: staffId, leaveType: 'PERSONAL', startDate: at(day, '00:00'),
      endDate: at(day, '00:00'), daysRequested: '1', isHalfDay: false, leaveStatus: 'PENDING' }).returning();
    const { operation } = await act(boss, 'PATCH', '/api/leave_requests/' + request!.id, { action: 'APPROVE' });
    await generate(last);
    const [row] = await slips();
    expect(Number(row!.deductions)).toBeGreaterThan(0);
    const undo = () => revert(operation, boss);
    const state = async () => [(await db.select().from(leaveRequests).where(eq(leaveRequests.id, request!.id)))[0]!.leaveStatus, (await slips())[0]!.status];
    if (undoFirst) {
      expect(await queued(holdSlip(row!.id), undo, approval(row!.id))).toEqual([[200, null], [409, expect.stringMatching(/事假扣款有變動/)]]);
      expect(await state()).toEqual(['PENDING', 'PENDING']);
    } else {
      expect(await queued(holdSlip(row!.id), approval(row!.id), undo)).toEqual([[200, null], [409, expect.stringMatching(/薪資單已核准/)]]);
      expect(await state()).toEqual(['APPROVED', 'APPROVED']);
    }
    await wipe();
  }
});

it('blocks approval of a slip generated while a leave approval is being undone', async () => {
  const [request] = await db.insert(leaveRequests).values({ employeeId: staffId, leaveType: 'PERSONAL', startDate: at(last + '-10', '00:00'),
    endDate: at(last + '-10', '00:00'), daysRequested: '1', isHalfDay: false, leaveStatus: 'PENDING' }).returning();
  const { operation } = await act(boss, 'PATCH', '/api/leave_requests/' + request!.id, { action: 'APPROVE' });
  // The undo writes its log last, as `boss`: holding that row stops it after its payroll check, with no slip there yet.
  const [undone, approved] = await queued(sql`select 1 from employees where id=${bossId} for update`, () => revert(operation, boss), async () => {
    await generate(last);
    return approval((await slips())[0]!.id)();
  });
  expect([undone, approved]).toEqual([[200, null], [409, expect.stringMatching(/事假扣款有變動/)]]);
});

it('orders undoing a correction against another change to the same punch', async () => {
  for (const undoFirst of [false, true]) {
    for (const change of ['PATCH', 'DELETE']) {
      const [row] = await punch();
      const { operation } = await act(admin, 'PATCH', '/api/attendances/' + row!.id, { work_hours: 8 });
      await generate(past.slice(0, 7));
      const undo = () => revert(operation, boss);
      const edit = () => authRequest('/api/attendances/' + row!.id, { token: admin, method: change,
        body: change === 'PATCH' ? JSON.stringify({ work_hours: 7 }) : undefined });
      const outcomes = await queued(holdSlip((await slips())[0]!.id), ...undoFirst ? [undo, edit] : [edit, undo]);
      // A delete does not depend on the hours, so it still goes through after the undo.
      const second = undoFirst && change === 'DELETE' ? [200, null] : [409, expect.stringMatching(/變更/)];
      expect(outcomes, `${change}, undoFirst=${undoFirst}`).toEqual([[200, null], second]);
      expect((await punches()).map(p => p.workHours)).toEqual(change === 'DELETE' ? [] : [undoFirst ? '9.00' : '7.00']);
      await wipe();
    }
  }
});

it('orders undoing a correction against approving a make-up for the same punch', async () => {
  for (const undoFirst of [false, true]) {
    const [row] = await punch();
    const { operation } = await act(admin, 'PATCH', '/api/attendances/' + row!.id, { work_hours: 6 });
    const id = (await act(staff, 'POST', '/api/makeup_requests', makeupBody)).data.id as string;
    await generate(past.slice(0, 7));
    const undo = () => revert(operation, boss);
    const approveMakeup = () => authRequest('/api/makeup_requests/' + id, { token: admin, method: 'PATCH', body: JSON.stringify({ action: 'APPROVE' }) });
    const outcomes = await queued(holdSlip((await slips())[0]!.id), ...undoFirst ? [undo, approveMakeup] : [approveMakeup, undo]);
    expect(outcomes, `undoFirst=${undoFirst}`).toEqual([[200, null], undoFirst ? [200, null] : [409, expect.stringMatching(/變更/)]]);
    // Either way the approved times are what remains.
    expect(await punches()).toMatchObject([{ checkOut: at(past, '17:00'), workHours: '8.00' }]);
    expect((await makeup(id)).requestStatus).toBe('APPROVED');
    await wipe();
  }
});

it('orders undoing a refund against approving the payroll that deducts it', async () => {
  for (const undoFirst of [false, true]) {
    await commission();
    await receipt(last + '-05');
    await generate(last);
    expect((await approval((await slips())[0]!.id)()).status).toBe(200);
    const { operation } = await act(boss, 'POST', '/api/payments', { contractId: TEST_CONTRACT_ID, memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID,
      amount: 1000, paymentType: 'REFUND', paymentMethod: 'CASH' });
    await generate(month);
    const current = async () => (await slips()).find(row => row.period === month)!;
    const { id, commissionCarry } = await current();
    expect(commissionCarry).toBe('25.00');
    const undo = () => revert(operation, boss);
    const refund = async () => (await db.select().from(payments).where(and(eq(payments.tenantId, TEST_TENANT_ID), eq(payments.type, 'REFUND'))))[0]!;
    if (undoFirst) {
      // The undo has voided the refund and waits to write its contract log.
      const [undone, approved] = await queued(sql`select 1 from employees where id=${bossId} for update`, undo, approval(id));
      expect([undone, approved]).toEqual([[200, null], [409, expect.any(String)]]);
      expect(await refund()).toMatchObject({ status: 'VOIDED', commissionClawback: [] });
      await generate(month);
      expect(await current()).toMatchObject({ status: 'PENDING', commissionCarry: '0.00' });
    } else {
      expect(await queued(holdSlip(id), approval(id), undo)).toEqual([[200, null], [200, null]]);
      // The approved slip keeps its deduction, so the next month gives it back.
      const next = addMonths(month + '-01', 1).slice(0, 7);
      expect(await refund()).toMatchObject({ status: 'VOIDED', commissionClawback: [expect.objectContaining({ period: month, returned_period: next })] });
      expect(await current()).toMatchObject({ status: 'APPROVED', commissionCarry: '25.00' });
    }
    await wipe();
  }
});

it('orders undoing a payroll approval against marking it paid', async () => {
  for (const undoFirst of [false, true]) {
    await generate(last);
    const [row] = await slips();
    const { operation } = await approve(row!.id);
    const undo = () => revert(operation, boss);
    const pay = () => authRequest(`/api/payroll/salary-records/${row!.id}/pay`, { token: admin, method: 'POST', body: '{}' });
    const outcomes = await queued(holdSlip(row!.id), ...undoFirst ? [undo, pay] : [pay, undo]);
    expect(outcomes[0]).toEqual([200, null]);
    expect(outcomes[1]![0]).toBeGreaterThanOrEqual(400);
    expect(outcomes[1]![0]).toBeLessThan(500);
    expect((await slips())[0]!.status).toBe(undoFirst ? 'PENDING' : 'PAID');
    await wipe();
  }
});

// ---------------------------------------------------------------------------
// Performance reviews
// ---------------------------------------------------------------------------

const review = async () => (await db.select().from(performanceReviews).where(eq(performanceReviews.employeeId, staffId)))[0];
const reviews = '/api/performance/reviews';

it('walks a review back step by step', async () => {
  const created = await act(boss, 'POST', reviews, { employee_id: staffId, review_period: '2026-Q4', review_type: 'QUARTERLY', score: 80 });
  const id = created.data.id as string;
  const edited = await act(boss, 'PATCH', `${reviews}/${id}`, { score: 90 });
  const submitted = await act(boss, 'POST', `${reviews}/${id}/submit`);
  await refuses(edited.operation, 409, /已送出/);
  // Decision 63: the writer neither decides nor takes a decision step back.
  await refuses(submitted.operation, 403, /自己撰寫/, boss);
  expect((await revert(submitted.operation, manager)).status).toBe(404);

  const rejected = await act(admin, 'POST', `${reviews}/${id}/reject`, { reason: '補充' });
  const reedited = await act(boss, 'PATCH', `${reviews}/${id}`, { improvement_plan: '加強' });
  await refuses(rejected.operation, 409, /又有修改/);
  await succeeds(reedited.operation);
  await succeeds(rejected.operation);
  expect(await review()).toMatchObject({ status: 'SUBMITTED', reviewerComments: null });

  const approved = await act(admin, 'POST', `${reviews}/${id}/approve`);
  await refuses(submitted.operation, 409, /變更/);
  await refuses(approved.operation, 403, /自己撰寫/, boss);
  await db.update(users).set({ employeeId: staffId }).where(eq(users.id, TEST_USER_ID));
  try {
    await refuses(approved.operation, 403, /自己的績效/);
  } finally {
    await db.update(users).set({ employeeId: TEST_EMPLOYEE_ID }).where(eq(users.id, TEST_USER_ID));
  }
  await succeeds(approved.operation);
  expect(await review()).toMatchObject({ status: 'SUBMITTED', approvedAt: null, approvedBy: null, reviewedAt: null });
  await succeeds(submitted.operation);
  expect(await review()).toMatchObject({ status: 'DRAFT', submittedAt: null });
  await succeeds(edited.operation);
  expect((await review())!.overallScore).toBe('80.00');
  await succeeds(created.operation);
  expect(await review()).toBeUndefined();
});
