import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { createStaffSession } from '../src/auth/staff-session.js';
import { db, branches, employees, users, sessions, leaveBalances, leaveApprovalLogs, leaveRequests, makeupRequests, makeupApprovalLogs, attendances, employeeShifts, salaryRecords, shiftSchedules } from '../src/db/index.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { authRequest, createTestFixtures, cleanupTestFixtures, TEST_TENANT_ID, TEST_JOB_TITLE_ID, TEST_BRANCH_ID, TEST_EMPLOYEE_ID, TEST_BRANCH_B_ID } from './helpers.js';

const employee = randomUUID();
const account = randomUUID();
const manager = randomUUID();
const shiftIds = [randomUUID(), randomUUID(), randomUUID()];
const day = addDays(localToday(), 7);
let applicant: string;
let reviewer: string;

const send = (token: string, path: string, method = 'GET', body?: unknown) =>
  authRequest('/api/' + path, { token, method, body: body === undefined ? undefined : JSON.stringify(body) });

beforeAll(async () => {
  await createTestFixtures();
  await db.insert(users).values({ id: manager, email: 'hr-reviewer@example.test', passwordHash: 'unused', role: 'manager', tenantId: TEST_TENANT_ID, employeeId: TEST_EMPLOYEE_ID });
  reviewer = (await createStaffSession({ id: manager, tenantId: null, tokenVersion: 0 }))!.token;
  await db.insert(employees).values({ id: employee, fullName: 'HR Applicant', employeeCode: 'HR-REQ',
    branchId: TEST_BRANCH_ID, jobTitleId: TEST_JOB_TITLE_ID, employmentType: 'FULL_TIME', hireDate: localToday() });
  await db.insert(users).values({ id: account, email: 'hr-request@example.test', passwordHash: 'unused', role: 'staff', tenantId: TEST_TENANT_ID, employeeId: employee });
  applicant = (await createStaffSession({ id: account, tenantId: null, tokenVersion: 0 }))!.token;
  await db.insert(leaveBalances).values({ employeeId: employee, year: Number(day.slice(0,4)), leaveType: 'ANNUAL', totalDays: '1' });
});

afterEach(async () => {
  await db.delete(attendances).where(eq(attendances.employeeId, employee));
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
  await db.delete(sessions).where(inArray(sessions.userId, [account, manager]));
  await db.delete(users).where(inArray(users.id, [account, manager]));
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

it('records a manager approving their own leave and forbids approving their own missed punch', async () => {
  const leave = await send(reviewer, 'leave_requests', 'POST', {
    employee_id: TEST_EMPLOYEE_ID, leave_type: 'PERSONAL', start_date: day, end_date: day,
  });
  expect(leave.status).toBe(201);
  const { data: { id } } = await leave.json();
  const makeup = await send(reviewer, 'makeup_requests', 'POST', {
    employee_id: TEST_EMPLOYEE_ID, branch_id: TEST_BRANCH_ID, target_date: addDays(localToday(), -2),
    makeup_type: 'CHECK_IN', requested_check_in: '08:00', reason: '補登',
  });
  expect(makeup.status).toBe(201);
  const { data: { id: makeupId } } = await makeup.json();
  try {
    const pending = await (await send(reviewer, 'leave_requests?reviewable=true')).json();
    expect(pending.data.map((row: { id: string }) => row.id)).toContain(id);
    expect((await send(reviewer, 'leave_requests/' + id, 'PATCH', { action: 'APPROVE' })).status).toBe(200);
    const audit = await db.select().from(leaveApprovalLogs).where(eq(leaveApprovalLogs.requestId, id));
    expect(audit).toContainEqual(expect.objectContaining({ action: 'APPROVE', actionBy: TEST_EMPLOYEE_ID }));
    expect((await send(reviewer, 'makeup_requests/' + makeupId, 'PATCH', { action: 'APPROVE' })).status).toBe(403);
  } finally {
    await db.delete(makeupApprovalLogs).where(eq(makeupApprovalLogs.requestId, makeupId));
    await db.delete(leaveApprovalLogs).where(eq(leaveApprovalLogs.requestId, id));
    await db.delete(makeupRequests).where(eq(makeupRequests.id, makeupId));
    await db.delete(leaveRequests).where(eq(leaveRequests.id, id));
  }
});

it('keeps another branch’s applications out of the manager’s queue and decisions', async () => {
  const branch = randomUUID();
  await db.insert(branches).values({ id: branch, tenantId: TEST_TENANT_ID, name: 'HR second branch', code: 'HR02' });
  try {
    await db.update(employees).set({ branchId: branch }).where(eq(employees.id, employee));
    const result = await send(applicant, 'makeup_requests', 'POST', { employee_id: employee, branch_id: branch,
      target_date: addDays(localToday(), -3), makeup_type: 'CHECK_IN', requested_check_in:'08:00', reason:'補登' });
    expect(result.status).toBe(201);
    const { data: { id } } = await result.json();
    const queue = await (await send(reviewer, 'makeup_requests?reviewable=true')).json();
    expect(queue.data.map((row: { id: string }) => row.id)).not.toContain(id);
    expect((await send(reviewer, 'makeup_requests/' + id, 'PATCH', { action: 'APPROVE' })).status).toBe(404);
  } finally {
    await db.update(employees).set({ branchId: TEST_BRANCH_ID }).where(eq(employees.id, employee));
    // The branch and its request are removed in the shared fixture cleanup.
  }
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
  const cancel = () => send(applicant, 'leave_requests/' + next, 'PATCH', {action:'CANCEL'});
  expect((await Promise.all([cancel(), cancel()])).map(r => r.status).sort()).toEqual([200,409]);
  expect(await balances()).toEqual([[0,0],[0,0]]);
  const history = await (await send(applicant, 'leave_approval_logs?leave_request_id=' + next)).json();
  expect(history.data.at(-1)).toMatchObject({action:'CANCEL', previous_status:'APPROVED'});
});

it('lets staff cancel approved leave until the day before it starts', async () => {
  const at = (offset: number) => new Date(addDays(localToday(), offset) + 'T00:00:00+08:00');
  const rows = await db.insert(leaveRequests).values([[-2, -1], [-1, 1], [0, 0], [1, 2]].map(([start, end]) => ({ employeeId: employee,
    leaveType: 'PERSONAL' as const, startDate: at(start!), endDate: at(end!), leaveStatus: 'APPROVED' as const }))).returning();
  const cancel = (id: string) => send(applicant, 'leave_requests/' + id, 'PATCH', { action: 'CANCEL' });
  for (const row of rows.slice(0, 3)) {
    const started = await cancel(row.id);
    expect([started.status, (await started.json()).error]).toEqual([409, '休假已開始，無法自行取消，請洽主管']);
  }
  expect((await cancel(rows[3]!.id)).status).toBe(200);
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
  ['BOTH', '09:00', '09:00:00'],
  ['CHECK_IN', '25:00', undefined],
])('rejects incomplete or invalid %s corrections (%s, %s)', async (type, start, end) => {
  expect((await requestMakeup(type!, start, end)).status).toBe(400);
});

it('shows the reviewer the shift each pending request results in, using the punch already recorded', async () => {
  const other = addDays(makeupDate, -3);
  const ids: string[] = [];
  const add = async (body: object) => {
    const response = await send(applicant, 'makeup_requests', 'POST', { employee_id: employee, branch_id: TEST_BRANCH_ID, reason: 'Review', ...body });
    expect(response.status).toBe(201);
    ids.push((await response.json()).data.id);
  };
  const [punch] = await db.insert(attendances).values({ employeeId: employee, branchId: TEST_BRANCH_ID, checkIn: new Date(other + 'T09:00:30+08:00') }).returning();
  try {
    await add({ target_date: makeupDate, makeup_type: 'BOTH', requested_check_in: '09:00', requested_check_out: '08:00' });
    await add({ target_date: makeupDate, makeup_type: 'BOTH', requested_check_in: '09:00', requested_check_out: '17:30' });
    await add({ target_date: makeupDate, makeup_type: 'CHECK_OUT', requested_check_out: '18:00' });
    await add({ target_date: other, makeup_type: 'CHECK_OUT', requested_check_out: '08:00' });
    await add({ target_date: other, makeup_type: 'CHECK_OUT', requested_check_out: '09:00' });
    const list = await (await send(reviewer, 'makeup_requests?request_status=PENDING&reviewable=true&limit=1000')).json();
    const shown = ids.map(id => list.data.find((r: { id: string }) => r.id === id));
    expect(shown.map(r => [r.work_hours, r.next_day_check_out])).toEqual([[23, true], [8.5, false], [null, false], [22.99, true], [null, false]]);
    expect(shown[0]).not.toHaveProperty('punch');
    expect((await changeMakeup(reviewer, ids[3]!, 'APPROVE')).status).toBe(200);
    const [saved] = await db.select().from(attendances).where(eq(attendances.id, punch!.id));
    expect(Number(saved!.workHours)).toBeCloseTo(22.99, 2);
  } finally {
    await db.delete(makeupApprovalLogs).where(inArray(makeupApprovalLogs.requestId, ids));
    await db.delete(makeupRequests).where(inArray(makeupRequests.id, ids));
    await db.delete(attendances).where(eq(attendances.id, punch!.id));
  }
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

  const conflict = await id('CHECK_OUT', undefined, '11:00');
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
  try {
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
    await db.insert(shiftSchedules).values({ ...shift, id: shiftIds[2], name: 'Weekend', startTime: '08:00', applicableDays: ['SUNDAY'] });
    await db.insert(employeeShifts).values({ employeeId: employee, shiftScheduleId: shiftIds[2]!, effectiveDate: shiftDay, tenantId: TEST_TENANT_ID });
    await db.update(shiftSchedules).set({ overtimeStartAfter: '17:30' }).where(eq(shiftSchedules.id, shiftIds[1]!));
    await db.update(attendances).set({ checkOut: new Date(shiftDay + 'T18:15:00+08:00') }).where(eq(attendances.id, punch!.id));
    expect(await detail()).toMatchObject({ late_minutes: 1, overtime_hours: 0.75 });
    expect((await summary()).late).toBe(1);
    await db.update(attendances).set({ checkIn: new Date('2032-07-06T16:11:00+08:00') }).where(eq(attendances.id, punch!.id));
    expect((await detail()).late_minutes).toBe(0);
    await db.update(shiftSchedules).set({ startTime: '22:00', endTime: '06:00', overtimeStartAfter: '06:15' })
      .where(eq(shiftSchedules.id, shiftIds[1]!));
    await db.update(attendances).set({ checkIn: new Date('2032-07-06T00:30:00+08:00'), checkOut: new Date('2032-07-06T06:45:00+08:00') })
      .where(eq(attendances.id, punch!.id));
    expect(await detail()).toMatchObject({ late_minutes: 140, early_leave_minutes: 0, overtime_hours: 0.5 });
  } finally {
    await db.delete(employeeShifts).where(eq(employeeShifts.employeeId, employee));
    await db.delete(shiftSchedules).where(inArray(shiftSchedules.id, shiftIds));
  }
});

it('rejects invalid direct balance writes in PostgreSQL', async () => {
  for (const invalid of [{ totalDays: '-1' }, { usedDays: '-1' }, { carriedOverDays: '-1' }, { pendingDays: '999' }]) {
    await expect(db.update(leaveBalances).set(invalid).where(eq(leaveBalances.employeeId, employee)))
      .rejects.toMatchObject({ cause: { code: '23514' } });
  }
});

it('refuses to approve or take back time in a month whose payroll is closed', async () => {
  const start = addDays(localToday(), 40), end = addDays(start, 31), worked = addDays(localToday(), -2);
  const submit = async (path: string, body: object) => {
    const response = await send(applicant, path, 'POST', { employee_id: employee, ...body });
    expect(response.status).toBe(201);
    return `${path}/${(await response.json()).data.id}`;
  };
  const leave = await submit('leave_requests', { leave_type: 'PERSONAL', start_date: start, end_date: end });
  const makeup = await submit('makeup_requests', { branch_id: TEST_BRANCH_ID, target_date: worked, makeup_type: 'CHECK_IN',
    requested_check_in: '09:00', reason: '補登' });
  const act = async (token: string, path: string, action: string) => {
    const response = await send(token, path, 'PATCH', { action });
    return [response.status, (await response.json()).error ?? null];
  };
  // The leave ends in a later month than it starts; either one being closed is enough.
  const slip = (date: string) => ({ employeeId: employee, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
    period: date.slice(0, 7), baseSalary: '30000', netSalary: '30000' });
  const setStatus = (status: 'PENDING' | 'APPROVED' | 'PAID') =>
    db.update(salaryRecords).set({ status }).where(eq(salaryRecords.employeeId, employee));
  await db.insert(salaryRecords).values([slip(end), slip(worked)]);
  try {
    for (const status of ['APPROVED', 'PAID'] as const) {
      await setStatus(status);
      expect(await act(reviewer, leave, 'APPROVE')).toEqual([409, expect.stringContaining(end.slice(0, 7) + ' 的薪資單已核准')]);
      expect(await act(reviewer, makeup, 'APPROVE')).toEqual([409, expect.stringContaining(worked.slice(0, 7) + ' 的薪資單已核准')]);
    }
    expect(await db.select().from(attendances).where(eq(attendances.employeeId, employee))).toHaveLength(0);

    await setStatus('PENDING');
    expect(await act(reviewer, leave, 'APPROVE')).toEqual([200, null]);
    await setStatus('APPROVED');
    expect((await act(applicant, leave, 'CANCEL'))[0]).toBe(409);
    // Rejecting changes nothing payroll reads.
    expect(await act(reviewer, makeup, 'REJECT')).toEqual([200, null]);
    await setStatus('PENDING');
    expect(await act(applicant, leave, 'CANCEL')).toEqual([200, null]);
  } finally {
    await db.delete(salaryRecords).where(eq(salaryRecords.employeeId, employee));
  }
});

it('reads an earlier check-out as the next day, for both punches or a forgotten clock-out', async () => {
  const submit = (type: string, start?: string, end?: string, target = makeupDate) => send(applicant, 'makeup_requests', 'POST', {
    employee_id: employee, branch_id: TEST_BRANCH_ID, target_date: target, makeup_type: type,
    requested_check_in: start, requested_check_out: end, reason: '夜班',
  });
  const approve = async (response: Response) => {
    expect(response.status).toBe(201);
    return changeMakeup(reviewer, (await response.json()).data.id, 'APPROVE');
  };
  const punch = async () => (await db.select().from(attendances).where(eq(attendances.employeeId, employee)))[0]!;

  expect((await approve(await submit('BOTH', '22:00', '06:00'))).status).toBe(200);
  expect(Number((await punch()).workHours)).toBe(8);
  await db.delete(attendances).where(eq(attendances.employeeId, employee));

  await db.insert(attendances).values({ employeeId: employee, branchId: TEST_BRANCH_ID, checkIn: new Date(makeupDate + 'T22:00:37+08:00') });
  expect((await approve(await submit('CHECK_OUT', undefined, '22:00'))).status).toBe(409);
  expect((await approve(await submit('CHECK_OUT', undefined, '06:00'))).status).toBe(200);
  expect((await punch()).checkOut?.toISOString()).toBe(new Date(addDays(makeupDate, 1) + 'T06:00:00+08:00').toISOString());
  await db.delete(attendances).where(eq(attendances.employeeId, employee));

  const yesterday = addDays(localToday(), -1);
  expect((await approve(await submit('BOTH', '23:59', '23:58', yesterday))).status).toBe(409);
  expect(await punch()).toBeUndefined();
});

it('lets reviewers set annual leave by hand, never their own or below what is used', async () => {
  const year = Number(localToday().slice(0, 4)) + 1;
  const mine = and(eq(leaveBalances.employeeId, employee), eq(leaveBalances.year, year), eq(leaveBalances.leaveType, 'ANNUAL'));
  const before = await db.delete(leaveBalances).where(mine).returning();
  const set = (token: string, total: number, carried = 0, body = {}) => send(token, 'leave_balances/annual', 'POST',
    { employee_id: employee, year, total_days: total, carried_over_days: carried, ...body });
  const list = async (token: string) => (await (await send(token, `leave_balances/annual?year=${year}`)).json()).data as { employee_id: string }[];
  const apply = () => send(applicant, 'leave_requests', 'POST', { employee_id: employee, leave_type: 'ANNUAL', start_date: `${year}-06-01`, end_date: `${year}-06-02` });

  const unset = await apply();
  expect([unset.status, (await unset.json()).error]).toEqual([409, `尚未設定 ${year} 年度的特休額度，請洽人資`]);
  expect((await list(reviewer)).find(row => row.employee_id === employee)).toMatchObject({ total_days: null, used_days: null });
  expect((await list(reviewer)).map(row => row.employee_id)).not.toContain(TEST_EMPLOYEE_ID);
  expect(await list(applicant)).toEqual([]);

  expect((await set(applicant, 10)).status).toBe(403);
  expect((await set(reviewer, 10, 0, { employee_id: TEST_EMPLOYEE_ID })).status).toBe(403);
  expect((await set(reviewer, 10, 0, { employee_id: randomUUID() })).status).toBe(403);
  for (const [total, body] of [[-1, {}], [1.25, {}], [366, {}], [10, { year: year + 1 }]] as const) expect((await set(reviewer, total, 0, body)).status).toBe(400);

  expect((await Promise.all([set(reviewer, 1), set(reviewer, 1)])).map(r => r.status)).toEqual([200, 200]);
  expect((await apply()).status).toBe(409);
  expect((await (await set(reviewer, 1, 1.5)).json()).data).toMatchObject({ total_days: 1, carried_over_days: 1.5, used_days: 0 });
  const applied = await apply();
  expect(applied.status).toBe(201);
  expect((await set(reviewer, 1.5)).status).toBe(409);
  expect((await (await set(reviewer, 2)).json()).data).toMatchObject({ total_days: 2, carried_over_days: 0, pending_days: 2 });

  await send(applicant, 'leave_requests/' + (await applied.json()).data.id, 'PATCH', { action: 'CANCEL' });
  await db.delete(leaveBalances).where(mine);
  if (before.length) await db.insert(leaveBalances).values(before);
});
