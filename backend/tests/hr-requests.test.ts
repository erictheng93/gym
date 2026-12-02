import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { lucia } from '../src/auth/lucia.js';
import { db, employees, users, sessions, leaveBalances, leaveApprovalLogs, leaveRequests, makeupRequests, makeupApprovalLogs, attendances, employeeShifts, shiftSchedules } from '../src/db/index.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { authRequest, createTestFixtures, cleanupTestFixtures, getAuthToken, TEST_TENANT_ID, TEST_JOB_TITLE_ID, TEST_BRANCH_ID, TEST_EMPLOYEE_ID, TEST_BRANCH_B_ID } from './helpers.js';

const employee = randomUUID();
const account = randomUUID();
const shiftIds = [randomUUID(), randomUUID()];
const day = addDays(localToday(), 7);
let applicant: string;
let reviewer: string;

const send = (token: string, path: string, method = 'GET', body?: unknown) =>
  authRequest('/api/' + path, { token, method, body: body === undefined ? undefined : JSON.stringify(body) });

beforeAll(async () => {
  await createTestFixtures();
  reviewer = await getAuthToken();
  await db.insert(employees).values({ id: employee, fullName: 'HR Applicant', employeeCode: 'HR-REQ',
    branchId: TEST_BRANCH_ID, jobTitleId: TEST_JOB_TITLE_ID, supervisorId: TEST_EMPLOYEE_ID, employmentType: 'FULL_TIME', hireDate: localToday() });
  await db.insert(users).values({ id: account, email: 'hr-request@example.test', passwordHash: 'unused', role: 'staff', tenantId: TEST_TENANT_ID, employeeId: employee });
  applicant = (await lucia.createSession(account, {})).id;
  await db.insert(leaveBalances).values({ employeeId: employee, year: Number(day.slice(0,4)), leaveType: 'ANNUAL', totalDays: '1' });
});

afterAll(async () => {
  for (const table of [leaveApprovalLogs, makeupApprovalLogs]) {
    await db.delete(table).where(eq(table.actionBy, employee));
    await db.delete(table).where(eq(table.actionBy, TEST_EMPLOYEE_ID));
  }
  for (const table of [leaveBalances, leaveRequests, makeupRequests, attendances]) {
    await db.delete(table).where(eq(table.employeeId, employee));
  }
  await db.delete(employeeShifts).where(eq(employeeShifts.employeeId, employee));
  await db.delete(shiftSchedules).where(inArray(shiftSchedules.id, shiftIds));
  await db.delete(sessions).where(eq(sessions.userId, account));
  await db.delete(users).where(eq(users.id, account));
  await db.delete(employees).where(eq(employees.id, employee));
  await cleanupTestFixtures();
});

it('serializes applications and reviews, scopes lists and counts distinct employees on leave', async () => {
  const body = { employee_id: employee, leave_type: 'ANNUAL', start_date: day, end_date: day };
  const create = () => send(applicant, 'leave_requests', 'POST', body);
  const replies = await Promise.all([create(), create()]);
  expect(replies.map(r => r.status).sort()).toEqual([201,409]);
  const id = (await replies.find(r => r.status === 201)!.json()).data.id;
  const pending = await (await send(reviewer, 'leave_requests?reviewable=true&leave_status=PENDING')).json();
  expect(pending.data.map((r: {id:string}) => r.id)).toContain(id);
  expect((await send(applicant, 'leave_requests/' + id, 'PATCH', { action:'APPROVE' })).status).toBe(403);
  const review = () => send(reviewer, 'leave_requests/' + id, 'PATCH', { action:'APPROVE' });
  expect((await Promise.all([review(),review()])).map(r => r.status).sort()).toEqual([200,409]);
  const balances = await (await send(applicant, `leave_balances?employee_id=${employee}&year=${day.slice(0,4)}`)).json();
  expect(balances.data[0]).toMatchObject({used_days:1,pending_days:0});
  const history = await (await send(applicant, 'leave_approval_logs?leave_request_id=' + id)).json();
  expect(history.data.map((r: {action:string}) => r.action)).toEqual(['SUBMIT','APPROVE']);
  const summary = await (await send(reviewer, `hr/attendance-summary?date=${day}&branch_id=${TEST_BRANCH_ID}`)).json();
  expect(summary.data.onLeave).toBe(1);
  const foreign = await (await send(reviewer, `hr/attendance-summary?date=${day}&branch_id=${TEST_BRANCH_B_ID}`)).json();
  expect(foreign.data.totalEmployees).toBe(0);
});

it('applies approved makeup times once and leaves attendance intact on cancellation', async () => {
  const makeupDay = addDays(localToday(), -1);
  const body = { employee_id: employee, branch_id: TEST_BRANCH_ID, target_date: makeupDay, makeup_type: 'BOTH',
    requested_check_in:'09:00',requested_check_out:'18:00',reason:'補登' };
  const submit = async () => {
    const response = await send(applicant,'makeup_requests','POST',body);
    expect(response.status).toBe(201);
    return (await response.json()).data.id as string;
  };
  const id = await submit();
  const approve = () => send(reviewer, 'makeup_requests/' + id, 'PATCH', {action:'APPROVE'});
  expect((await Promise.all([approve(), approve()])).map(r => r.status).sort()).toEqual([200,409]);
  const cancelled = await submit();
  expect((await send(applicant,'makeup_requests/' + cancelled,'PATCH',{action:'CANCEL'})).status).toBe(200);
  expect((await send(reviewer,'makeup_requests/' + cancelled,'PATCH',{action:'APPROVE'})).status).toBe(409);
  const rows = await db.select().from(attendances).where(eq(attendances.employeeId,employee));
  expect(rows).toHaveLength(1);
  expect(rows[0]?.checkIn?.toISOString()).toBe(makeupDay + 'T01:00:00.000Z');
  expect(Number(rows[0]?.workHours)).toBe(9);
  const history = await (await send(applicant, 'makeup_approval_logs?makeup_request_id=' + id)).json();
  expect(history.data.map((r: {action:string}) => r.action)).toEqual(['SUBMIT','APPROVE']);
});

it('allocates cross-year leave atomically and releases the same balances on cancellation', async () => {
  const year = Number(day.slice(0, 4)) + 2;
  const body = { employee_id: employee, leave_type: 'ANNUAL', start_date: `${year}-12-31`, end_date: `${year+1}-01-02` };
  const submit = () => send(applicant, 'leave_requests', 'POST', body);
  const balances = async () => (await db.select().from(leaveBalances)
    .where(eq(leaveBalances.employeeId, employee)).orderBy(leaveBalances.year))
    .filter(row => row.year >= year).map(row => [Number(row.pendingDays), Number(row.usedDays)]);
  await db.insert(leaveBalances).values({employeeId: employee, year, leaveType: 'ANNUAL',totalDays: '1'});
  expect((await submit()).status).toBe(409);
  expect(await balances()).toEqual([[0,0]]);
  await db.insert(leaveBalances).values({employeeId: employee, year:year+1, leaveType:'ANNUAL', totalDays:'2'});
  const id = (await (await submit()).json()).data.id;
  expect(await balances()).toEqual([[1,0],[2,0]]);
  expect((await send(applicant, 'leave_requests/' + id, 'PATCH', {action:'CANCEL'})).status).toBe(200);
  expect(await balances()).toEqual([[0,0],[0,0]]);
  const next = (await (await submit()).json()).data.id;
  expect((await send(reviewer, 'leave_requests/' + next, 'PATCH', {action:'APPROVE'})).status).toBe(200);
  expect(await balances()).toEqual([[0,1],[0,2]]);
});

const makeupDate = addDays(localToday(), -10);
function requestMakeup(type: string, start?: string, end?: string) {
  return send(applicant, 'makeup_requests', 'POST', {
    employee_id: employee, branch_id: TEST_BRANCH_ID, target_date: makeupDate, makeup_type: type,
    requested_check_in: start, requested_check_out: end, reason: 'Clock correction',
  });
}
const changeMakeup = (token: string, id: string, action: string) =>
  send(token, 'makeup_requests/' + id, 'PATCH', { action, notes: 'Reviewed' });

it.each([
  ['CHECK_IN', undefined, undefined],
  ['CHECK_OUT', undefined, undefined],
  ['BOTH', '08:00', undefined],
  ['BOTH', '09:00', '08:00'],
  ['CHECK_IN', '25:00', undefined],
])('rejects incomplete or invalid %s corrections (%s, %s)', async (type, start, end) => {
  expect((await requestMakeup(type!, start, end)).status).toBe(400);
});

it('preserves the other punch on a one-sided correction and rolls back a conflicting approval', async () => {
  const id = async (type: string, start?: string, end?: string) => {
    const response = await requestMakeup(type, start, end);
    expect(response.status).toBe(201);
    return (await response.json()).data.id as string;
  };
  const out = await id('CHECK_OUT', undefined, '19:00');
  expect((await changeMakeup(applicant, out, 'APPROVE')).status).toBe(403);
  expect((await changeMakeup(reviewer, out, 'CANCEL')).status).toBe(403);
  expect((await changeMakeup(reviewer, out, 'APPROVE')).status).toBe(200);
  const checkIn = await id('CHECK_IN', '11:00');
  expect((await changeMakeup(reviewer, checkIn, 'APPROVE')).status).toBe(200);

  const conflict = await id('CHECK_OUT', undefined, '10:00');
  expect((await changeMakeup(reviewer, conflict, 'APPROVE')).status).toBe(409);
  const [pending] = await db.select().from(makeupRequests).where(eq(makeupRequests.id, conflict));
  expect(pending?.requestStatus).toBe('PENDING');
  expect((await changeMakeup(reviewer, conflict, 'REJECT')).status).toBe(200);
  expect((await changeMakeup(applicant, conflict, 'CANCEL')).status).toBe(409);
  const logs = await (await send(applicant, 'makeup_approval_logs?makeup_request_id=' + conflict)).json();
  expect(logs.data.map((r: { action: string; notes: string | null }) => [r.action, r.notes])).toEqual([['SUBMIT', null], ['REJECT', 'Reviewed']]);
  const rows = await db.select().from(attendances).where(eq(attendances.employeeId, employee));
  const matching = rows.filter(row => row.checkIn && localToday(row.checkIn) === makeupDate);
  expect(matching).toHaveLength(1);
  expect(matching[0]?.checkOut?.toISOString()).toBe(makeupDate + 'T11:00:00.000Z');
  expect(Number(matching[0]?.workHours)).toBe(8);
});

it.each(['APPROVE', 'REJECT', 'CANCEL'])('returns 404 on %s for an unknown makeup request', async action => {
  expect((await changeMakeup(action === 'CANCEL' ? applicant : reviewer, randomUUID(), action)).status).toBe(404);
});

it.each(['APPROVE', 'REJECT', 'CANCEL'])('records %s once and prevents subsequent changes', async action => {
  const submitted = await requestMakeup('BOTH', '10:00', '16:30');
  const id = (await submitted.json()).data.id;
  expect((await changeMakeup(action === 'CANCEL' ? applicant : reviewer, id, action)).status).toBe(200);
  for (const next of ['APPROVE', 'REJECT', 'CANCEL']) {
    expect((await changeMakeup(next === 'CANCEL' ? applicant : reviewer, id, next)).status).toBe(409);
  }
  const history = await (await send(applicant, 'makeup_approval_logs?makeup_request_id=' + id)).json();
  expect(history.data.map((row: {action: string}) => row.action)).toEqual(['SUBMIT', action]);
  if (action === 'APPROVE') {
    const punches = (await db.select().from(attendances).where(eq(attendances.employeeId, employee)))
      .filter(row => row.checkIn && localToday(row.checkIn) === makeupDate);
    expect(punches).toHaveLength(1);
    expect(punches[0]?.checkIn?.toISOString()).toBe(makeupDate + 'T02:00:00.000Z');
    expect(punches[0]?.checkOut?.toISOString()).toBe(makeupDate + 'T08:30:00.000Z');
    expect(Number(punches[0]?.workHours)).toBe(6.5);
  }
});

it('commits only the winning action when the employee cancels during review', async () => {
  const target = addDays(localToday(), -15);
  const result = await send(applicant, 'makeup_requests', 'POST', {
    employee_id: employee, branch_id: TEST_BRANCH_ID, target_date: target, makeup_type: 'CHECK_IN',
    requested_check_in: '09:15', reason: 'Missed punch',
  });
  expect(result.status).toBe(201);
  const { data: { id } } = await result.json();
  const [approve, cancel] = await Promise.all([
    changeMakeup(reviewer, id, 'APPROVE'), changeMakeup(applicant, id, 'CANCEL'),
  ]);
  expect([approve.status, cancel.status].sort()).toEqual([200, 409]);
  const approved = approve.status === 200;
  const history = await (await send(applicant, 'makeup_approval_logs?makeup_request_id=' + id)).json();
  expect(history.data).toHaveLength(2);
  expect(history.data[1]).toMatchObject({
    action_by: approved ? TEST_EMPLOYEE_ID : employee, previous_status: 'PENDING',
    new_status: approved ? 'APPROVED' : 'CANCELLED', notes: 'Reviewed',
  });
  const punches = await db.select().from(attendances).where(eq(attendances.employeeId, employee));
  expect(punches.filter(row => row.checkIn && localToday(row.checkIn) === target)).toHaveLength(approved ? 1 : 0);
});

it('uses published shifts and grace periods consistently in attendance details and totals', async () => {
  const shiftDay = '2032-07-05'; // Monday in Taiwan
  const shift = { branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, endTime: '17:00',
    gracePeriodMinutes: 10, applicableDays: ['MONDAY' as const] };
  await db.insert(shiftSchedules).values([
    { ...shift, id: shiftIds[0], name: 'Branch morning', startTime: '08:00', isDefault: true },
    { ...shift, id: shiftIds[1], name: 'Assigned evening', startTime: '16:00' },
  ]);
  const [punch] = await db.insert(attendances).values({
    employeeId: employee, branchId: TEST_BRANCH_ID, checkIn: new Date(shiftDay + 'T16:10:59+08:00'),
  }).returning({ id: attendances.id });
  const detail = async () => (await (await send(reviewer, 'attendances/' + punch!.id)).json()).data;
  const summary = async () => (await (await send(reviewer, 'hr/attendance-summary?date=' + shiftDay)).json()).data;
  expect((await detail()).late_minutes).toBe(480);
  expect((await summary()).late).toBe(1);
  await db.insert(employeeShifts).values({ employeeId: employee, shiftScheduleId: shiftIds[1]!,
    effectiveDate: shiftDay, endDate: shiftDay, tenantId: TEST_TENANT_ID });
  expect((await detail()).late_minutes).toBe(0);
  expect((await summary()).late).toBe(0);
  await db.update(attendances).set({ checkIn: new Date(shiftDay + 'T16:11:00+08:00') }).where(eq(attendances.id, punch!.id));
  expect((await detail()).late_minutes).toBe(1);
  expect((await summary()).late).toBe(1);
  await db.update(attendances).set({ checkIn: new Date('2032-07-06T16:11:00+08:00') }).where(eq(attendances.id, punch!.id));
  expect((await detail()).late_minutes).toBe(0);
});

it('rejects invalid direct balance writes in PostgreSQL', async () => {
  for (const invalid of [{ totalDays: '-1' }, { usedDays: '-1' }, { carriedOverDays: '-1' }, { pendingDays: '999' }]) {
    await expect(db.update(leaveBalances).set(invalid).where(eq(leaveBalances.employeeId, employee)))
      .rejects.toMatchObject({ cause: { code: '23514' } });
  }
});
