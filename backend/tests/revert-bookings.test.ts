import { randomUUID } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import app from '../src/app.js';
import { auditLogs, bookings, branches, checkIns, classes, classRecords, classSchedules, classSessions, coachAvailability, coachMemberAssignments,
  coachTimeOff, contractLogs, contracts, db, employees, jobTitles, members, notifications, ptSessions, salaryRecords, tenants,
  users } from '../src/db/index.js';
import { closeOverdueClasses } from '../src/cron/class-attendance.js';
import { closeOverduePtSessions } from '../src/cron/pt-attendance.js';
import { runAsSystem } from '../src/services/audit-context.js';
import { lockCoach } from '../src/services/branch-memberships.js';
import { recordAttendance } from '../src/services/personal-training.js';
import { signClassQrToken, signPtQrToken } from '../src/services/checkin-qr.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { whileUncommitted } from './blocked-by.js';
import { authRequest, coachRequest, cleanupCoachTestFixtures, createCoachTestFixtures, getAuthToken, getCoachToken, memberAuthRequest,
  TEST_BRANCH_ID as branchId, TEST_CLASS_ID as classId, TEST_COACH_EMPLOYEE_ID as coachId, TEST_COACH_JOB_TITLE_ID, TEST_CONTRACT_ID as contractId,
  TEST_COUNT_PLAN_ID, TEST_JOB_TITLE_ID, TEST_MEMBER_ID as memberId, TEST_PLAN_ID, TEST_TENANT_ID } from './helpers.js';

const today = localToday();
const future = addDays(today, 2);
const past = addDays(today, -1);
const overdue = addDays(today, -2); // past the default 24 hour roll call
const hour = Number(new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei' }).slice(0, 2));
const now = { sessionDate: today, startTime: String(hour).padStart(2, '0') + ':00', endTime: hour === 23 ? '23:59' : String(hour + 1).padStart(2, '0') + ':00' };
const other = randomUUID(), otherContract = randomUUID(), secondCoach = randomUUID();
const otherBranch = randomUUID(), restrictedUser = randomUUID(), strangerUser = randomUUID();
const restrictedEmployee = randomUUID(), strangerEmployee = randomUUID(), restrictedTitle = randomUUID();
let token: string, coachToken: string, restricted: string, stranger: string;

async function login(email: string) {
  const response = await app.request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'Manager123!' }) });
  return (await response.json()).data.token as string;
}

async function reset() {
  const sessionIds = (await db.select({ id: classSessions.id }).from(classSessions).where(eq(classSessions.branchId, branchId))).map(r => r.id);
  if (sessionIds.length) {
    const ids = (await db.select({ id: bookings.id }).from(bookings).where(inArray(bookings.sessionId, sessionIds))).map(r => r.id);
    if (ids.length) await db.delete(classRecords).where(inArray(classRecords.bookingId, ids));
    await db.delete(bookings).where(inArray(bookings.sessionId, sessionIds));
  }
  await db.delete(classSessions).where(eq(classSessions.branchId, branchId));
  await db.delete(classSchedules).where(eq(classSchedules.branchId, branchId));
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
  await db.delete(checkIns).where(eq(checkIns.branchId, branchId));
  await db.delete(contractLogs).where(inArray(contractLogs.contractId, [contractId, otherContract]));
  await db.delete(salaryRecords).where(eq(salaryRecords.branchId, branchId));
  await db.delete(coachTimeOff).where(eq(coachTimeOff.tenantId, TEST_TENANT_ID));
  await db.update(contracts).set({ status: 'ACTIVE', planId: TEST_COUNT_PLAN_ID, soldCounts: 100, remainingCounts: 6,
    totalAmount: '10000', startDate: addDays(today, -30),
    endDate: addDays(today, 60) }).where(inArray(contracts.id, [contractId, otherContract]));
  await db.update(members).set({ status: 'ACTIVE' }).where(inArray(members.id, [memberId, other]));
  await db.update(coachMemberAssignments).set({ unassignedAt: null }).where(eq(coachMemberAssignments.coachId, coachId));
  await db.update(tenants).set({ settings: { system: { bookingSettings: { groupClassesEnabled: true } } } }).where(eq(tenants.id, TEST_TENANT_ID));
}

beforeAll(async () => {
  await createCoachTestFixtures();
  await db.insert(members).values({ id: other, fullName: '第二會員', phone: '0900000002', memberCode: 'RB0002', branchId,
    status: 'ACTIVE', joinDate: today, tenantId: TEST_TENANT_ID });
  await db.insert(contracts).values({ id: otherContract, contractNo: 'RB00002', memberId: other, planId: TEST_COUNT_PLAN_ID, startDate: today,
    originalEndDate: future, endDate: future, status: 'ACTIVE', totalAmount: '0', paidAmount: '0', paymentStatus: 'PAID', branchId, tenantId: TEST_TENANT_ID });
  await db.insert(employees).values({ id: secondCoach, fullName: '代課教練', employeeCode: 'RBC002', jobTitleId: TEST_COACH_JOB_TITLE_ID,
    branchId, tenantId: TEST_TENANT_ID, status: 'ACTIVE', employmentType: 'FULL_TIME', hireDate: today });
  await db.insert(coachAvailability).values([0, 1, 2, 3, 4, 5, 6].map(dayOfWeek => (
    { coachId, tenantId: TEST_TENANT_ID, dayOfWeek, startTime: '00:00', endTime: '24:00' })));
  await db.insert(branches).values({ id: otherBranch, name: '別分店', code: 'RB002', type: 'HEADQUARTER', tenantId: TEST_TENANT_ID, status: 'published' });
  await db.insert(jobTitles).values({ id: restrictedTitle, name: '限制店長', code: 'RB_MANAGER', permissionsConfig: {}, tenantId: TEST_TENANT_ID });
  const passwordHash = await hash('Manager123!');
  for (const [userId, employeeId, branch, email] of [[restrictedUser, restrictedEmployee, branchId, 'rb-restricted@gym.test'],
    [strangerUser, strangerEmployee, otherBranch, 'rb-stranger@gym.test']] as const) {
    // The stranger holds every permission, so only the branch keeps them out.
    const jobTitleId = userId === strangerUser ? TEST_JOB_TITLE_ID : restrictedTitle;
    await db.insert(users).values({ id: userId, email, passwordHash, role: 'manager', tenantId: TEST_TENANT_ID, isActive: true, emailVerified: true });
    await db.insert(employees).values({ id: employeeId, fullName: email, employeeCode: userId.slice(-8), jobTitleId,
      branchId: branch, tenantId: TEST_TENANT_ID, userId, status: 'ACTIVE', employmentType: 'FULL_TIME', hireDate: today });
    await db.update(users).set({ employeeId }).where(eq(users.id, userId));
  }
  token = await getAuthToken();
  coachToken = await getCoachToken();
  restricted = await login('rb-restricted@gym.test');
  stranger = await login('rb-stranger@gym.test');
});
beforeEach(reset);
afterAll(async () => {
  await reset();
  await db.delete(coachAvailability).where(eq(coachAvailability.tenantId, TEST_TENANT_ID));
  await db.delete(notifications).where(eq(notifications.tenantId, TEST_TENANT_ID));
  await db.delete(contracts).where(eq(contracts.id, otherContract));
  await db.delete(members).where(eq(members.id, other));
  for (const userId of [restrictedUser, strangerUser]) await db.execute(sql`delete from sessions where user_id=${userId}`);
  await db.update(users).set({ employeeId: null }).where(inArray(users.id, [restrictedUser, strangerUser]));
  await db.delete(employees).where(inArray(employees.id, [restrictedEmployee, strangerEmployee, secondCoach]));
  await db.delete(users).where(inArray(users.id, [restrictedUser, strangerUser]));
  await db.delete(jobTitles).where(eq(jobTitles.id, restrictedTitle));
  await db.delete(branches).where(eq(branches.id, otherBranch));
  await cleanupCoachTestFixtures();
});

// --- requests ---------------------------------------------------------------

/** Runs one request and returns the audit operation it wrote. */
async function operation(send: (marker: string) => Response | Promise<Response>) {
  const marker = randomUUID();
  const response = await send(marker);
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBeLessThan(300);
  const [row] = await db.select().from(auditLogs).where(eq(auditLogs.userAgent, marker));
  return { id: row!.operationId!, body };
}
const init = (marker: string, body?: object, method = 'POST') => ({ method, headers: { 'User-Agent': marker }, ...body && { body: JSON.stringify(body) } });
const staff = (path: string, body?: object, method?: string) => operation(marker => authRequest(path, { token, ...init(marker, body, method) }));
const coach = (path: string, body?: object) => operation(marker => coachRequest(path, { token: coachToken, ...init(marker, body) }));
const member = (path: string, body?: object, method?: string) => operation(marker => memberAuthRequest(path, init(marker, body, method)));
const otherMemberToken = () => generateMemberTokens({ id: other, memberCode: 'RB0002', branchId, tenantId: TEST_TENANT_ID }).accessToken;

/** Everything a revert in this file may write. */
async function snapshot() {
  const inBranch = db.select({ id: classSessions.id }).from(classSessions).where(eq(classSessions.branchId, branchId));
  return {
    bookings: await db.select().from(bookings).where(inArray(bookings.sessionId, inBranch)).orderBy(asc(bookings.id)),
    sessions: await db.select().from(classSessions).where(eq(classSessions.branchId, branchId)).orderBy(asc(classSessions.id)),
    schedules: await db.select().from(classSchedules).where(eq(classSchedules.branchId, branchId)).orderBy(asc(classSchedules.id)),
    pt: await db.select().from(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID)).orderBy(asc(ptSessions.id)),
    checkIns: await db.select().from(checkIns).where(eq(checkIns.branchId, branchId)).orderBy(asc(checkIns.id)),
    credits: await db.select({ id: contracts.id, left: contracts.remainingCounts }).from(contracts)
      .where(inArray(contracts.id, [contractId, otherContract])).orderBy(asc(contracts.id)),
    logs: await db.select().from(contractLogs).where(inArray(contractLogs.contractId, [contractId, otherContract])).orderBy(asc(contractLogs.id)),
    notices: (await db.select({ id: notifications.id }).from(notifications).where(eq(notifications.tenantId, TEST_TENANT_ID))).length,
    records: await db.select().from(classRecords).where(eq(classRecords.coachId, coachId)).orderBy(asc(classRecords.id)),
  };
}
const path = (id: string) => '/api/audit-logs/operations/' + id;
const detail = async (id: string, as = token) => (await (await authRequest(path(id), { token: as })).json()).revert;
const revert = (id: string, as = token) => authRequest(path(id) + '/revert', { token: as, method: 'POST', body: JSON.stringify({ reason: '登錄錯誤' }) });

/** Preview explains and changes nothing, another branch cannot reach it, then the revert succeeds. */
async function undo(id: string, effect: RegExp) {
  const before = await snapshot();
  expect((await revert(id, stranger)).status).toBe(404);
  const preview = await detail(id);
  expect(preview, preview.reason).toMatchObject({ revertible: true, mode: 'flow' });
  expect(preview.effects.join('\n')).toMatch(effect);
  expect(await snapshot()).toEqual(before);
  const response = await revert(id);
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  expect(body.effects.length).toBeGreaterThan(0);
}
async function refuses(id: string, reason: RegExp, status = 409, as = token) {
  const before = await snapshot();
  const preview = await detail(id, as);
  expect(preview.revertible).toBe(false);
  expect(preview.reason).toMatch(reason);
  const response = await revert(id, as);
  expect(response.status).toBe(status);
  expect((await response.json()).error).toMatch(reason);
  expect(await snapshot()).toEqual(before);
}

// --- data -------------------------------------------------------------------

async function session(values: Partial<typeof classSessions.$inferInsert> = {}) {
  const [row] = await db.insert(classSessions).values({ classId, branchId, instructorId: coachId, sessionDate: future, startTime: '10:00',
    endTime: '11:00', maxCapacity: 5, currentCount: 0, waitlistCount: 0, sessionStatus: 'SCHEDULED', ...values }).returning();
  return row!;
}
const setSession = (id: string, values: Partial<typeof classSessions.$inferInsert>) => db.update(classSessions).set(values).where(eq(classSessions.id, id));
const getSession = async (id: string) => (await db.select().from(classSessions).where(eq(classSessions.id, id)))[0]!;
const getBooking = async (id: string) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0]!;
const credits = async () => (await db.select().from(contracts).where(eq(contracts.id, contractId)))[0]!.remainingCounts;
const book = (sessionId: string, who = memberId) => staff('/api/bookings', { sessionId, memberId: who });
const approveSalary = (date: string) => db.insert(salaryRecords).values({ employeeId: coachId, branchId, tenantId: TEST_TENANT_ID,
  period: date.slice(0, 7), baseSalary: '0', netSalary: '0', status: 'APPROVED' });
const transfer = () => db.update(contracts).set({ status: 'TRANSFERRED' }).where(eq(contracts.id, contractId));

// --- bookings ---------------------------------------------------------------

it('undoes staff and member bookings, including a waitlisted one', async () => {
  const lesson = await session({ maxCapacity: 1 });
  const first = await book(lesson.id);
  const queued = await book(lesson.id, other);
  await refuses(first.id, /權限不足|需由管理員/, 403, restricted);
  await undo(queued.id, /第二會員.*候補/);
  expect((await getBooking(queued.body.data.id)).bookingStatus).toBe('CANCELLED');
  expect(await getSession(lesson.id)).toMatchObject({ currentCount: 1, waitlistCount: 0 });

  const again = await book(lesson.id, other);
  await undo(first.id, /遞補/);
  expect((await getBooking(first.body.data.id)).bookingStatus).toBe('CANCELLED');
  expect((await getBooking(again.body.data.id)).bookingStatus).toBe('CONFIRMED');

  const mine = await member('/api/member/bookings', { sessionId: (await session({ startTime: '12:00', endTime: '13:00' })).id });
  await refuses(mine.id, /權限不足/, 403, restricted);
  await undo(mine.id, /Test Member/);
  expect((await getBooking(mine.body.data.booking.id)).bookingStatus).toBe('CANCELLED');
});

it('refuses to undo a booking once used, started or cancelled', async () => {
  const lesson = await session();
  const made = await book(lesson.id);
  const id = made.body.data.id;
  await setSession(lesson.id, { sessionDate: past });
  await refuses(made.id, /已開始/);
  await db.update(bookings).set({ bookingStatus: 'ATTENDED' }).where(eq(bookings.id, id));
  await refuses(made.id, /已點名/);
  await db.update(bookings).set({ bookingStatus: 'CANCELLED' }).where(eq(bookings.id, id));
  await refuses(made.id, /已取消/);
});

it('restores staff and member cancellations on the original contract', async () => {
  const lesson = await session();
  const made = await book(lesson.id);
  const id = made.body.data.id;
  const cancelled = await staff(`/api/bookings/${id}/cancel`, {});
  await refuses(cancelled.id, /權限不足|需由管理員/, 403, restricted);
  await undo(cancelled.id, /正式預約/);
  expect(await getBooking(id)).toMatchObject({ bookingStatus: 'CONFIRMED', contractId });
  expect((await getSession(lesson.id)).currentCount).toBe(1);

  const own = await member(`/api/member/bookings/${id}`, undefined, 'DELETE');
  await refuses(own.id, /權限不足/, 403, restricted);
  await undo(own.id, /正式預約/);
  expect((await getBooking(id)).bookingStatus).toBe('CONFIRMED');
});

it.each([false, true])('restores a booking under the cancellation rule it was made with (non-cancellable: %s)', async nonCancellable => {
  const lesson = await session();
  const id = (await book(lesson.id)).body.data.id;
  const cancelled = await staff(`/api/bookings/${id}/cancel`, {});
  await db.update(bookings).set({ nonCancellable }).where(eq(bookings.id, id));
  const setClass = (value: boolean) => db.update(classes).set({ nonCancellable: value }).where(eq(classes.id, classId));
  await setClass(!nonCancellable);
  try {
    await undo(cancelled.id, /正式預約/);
    expect(await getBooking(id)).toMatchObject({ bookingStatus: 'CONFIRMED', nonCancellable });
  } finally {
    await setClass(false);
  }
});

it('refuses to restore a cancellation that today\'s booking rules would not allow', async () => {
  const lesson = await session({ maxCapacity: 1 });
  const id = (await book(lesson.id)).body.data.id;
  const cancelled = await staff(`/api/bookings/${id}/cancel`, {});

  await setSession(lesson.id, { currentCount: 1 });
  await refuses(cancelled.id, /額滿/);
  await setSession(lesson.id, { currentCount: 0, waitlistCount: 2 });
  await refuses(cancelled.id, /候補/);
  await setSession(lesson.id, { waitlistCount: 0, sessionDate: past });
  await refuses(cancelled.id, /已開始/);
  await setSession(lesson.id, { sessionDate: future });

  await db.update(contracts).set({ remainingCounts: 0 }).where(eq(contracts.id, contractId));
  await refuses(cancelled.id, /堂數不足/);
  await db.update(contracts).set({ remainingCounts: 6, status: 'PAUSED' }).where(eq(contracts.id, contractId));
  await refuses(cancelled.id, /合約/);
  await db.update(contracts).set({ status: 'ACTIVE' }).where(eq(contracts.id, contractId));
  await db.update(members).set({ status: 'SUSPENDED' }).where(eq(members.id, memberId));
  await refuses(cancelled.id, /會員/);
  await db.update(members).set({ status: 'ACTIVE' }).where(eq(members.id, memberId));

  await db.insert(ptSessions).values({ tenantId: TEST_TENANT_ID, branchId, coachId, memberId, contractId, sessionDate: future,
    startTime: '10:00', endTime: '11:00', bookedBy: 'COACH' });
  await refuses(cancelled.id, /重疊/);
  await db.delete(ptSessions).where(eq(ptSessions.memberId, memberId));
  await db.update(bookings).set({ cancelledAt: new Date(0) }).where(eq(bookings.id, id));
  await refuses(cancelled.id, /資料已變更/);
});

it('never exceeds capacity when a restore races another member for the last seat', async () => {
  for (const restoreFirst of [true, false]) {
    await reset();
    const lesson = await session({ maxCapacity: 1 });
    const id = (await book(lesson.id)).body.data.id;
    const cancelled = await staff(`/api/bookings/${id}/cancel`, {});
    const restore = () => revert(cancelled.id);
    const take = () => memberAuthRequest('/api/member/bookings', { token: otherMemberToken(), method: 'POST', body: JSON.stringify({ sessionId: lesson.id }) });
    // Both queue behind the held session row in a fixed order, so each side wins once.
    const running: (Response | Promise<Response>)[] = [];
    await db.transaction(async tx => {
      await tx.execute(sql`select 1 from class_sessions where id=${lesson.id} for update`);
      for (const send of restoreFirst ? [restore, take] : [take, restore]) {
        running.push(send());
        await vi.waitFor(async () => {
          const [row] = await db.execute<{ waiting: number }>(sql`select count(*)::int as waiting from pg_stat_activity
            where datname=current_database() and cardinality(pg_blocking_pids(pid)) > 0`);
          expect(row!.waiting).toBe(running.length);
        }, { timeout: 5000 });
      }
    });
    const [first, second] = await Promise.all(running);
    const [restored, booked] = restoreFirst ? [first!, second!] : [second!, first!];
    expect(booked.status).toBe(201);
    expect(restored.status).toBe(restoreFirst ? 200 : 409);
    if (!restoreFirst) expect((await restored.json()).error).toMatch(/額滿/);
    const rows = await db.select().from(bookings).where(eq(bookings.sessionId, lesson.id));
    expect(Object.fromEntries(rows.map(row => [row.memberId, row.bookingStatus]))).toEqual(
      { [memberId]: restoreFirst ? 'CONFIRMED' : 'CANCELLED', [other]: restoreFirst ? 'WAITLIST' : 'CONFIRMED' });
    expect(await getSession(lesson.id)).toMatchObject({ currentCount: 1, waitlistCount: restoreFirst ? 1 : 0 });
  }
});

// --- attendance -------------------------------------------------------------

async function booked(date: string, values: Partial<typeof classSessions.$inferInsert> = {}) {
  const lesson = await session({ sessionDate: date, ...values });
  const [row] = await db.insert(bookings).values({ sessionId: lesson.id, memberId, contractId, bookingStatus: 'CONFIRMED' }).returning();
  await setSession(lesson.id, { currentCount: 1 });
  return { lesson, id: row!.id };
}

it('returns a mark on a scheduled class to booked and refunds the lesson', async () => {
  const { id } = await booked(past);
  const marked = await staff(`/api/bookings/${id}/attend`, { attended: true });
  expect(await credits()).toBe(5);
  expect(await getBooking(id)).toMatchObject({ recognizedAmount: '100.00', attendanceCorrectionReason: null });
  await refuses(marked.id, /權限不足|需由管理員/, 403, restricted);
  await approveSalary(past);
  await refuses(marked.id, /薪資單已核准/);
  await db.delete(salaryRecords).where(eq(salaryRecords.employeeId, coachId));
  await transfer();
  await refuses(marked.id, /已轉讓/);
  await db.update(contracts).set({ status: 'ACTIVE' }).where(eq(contracts.id, contractId));
  await undo(marked.id, /回到已預約，退回 1 堂/);
  expect(await getBooking(id)).toMatchObject({ bookingStatus: 'CONFIRMED', countDeducted: false, attendedAt: null, attendanceMethod: null,
    recognizedAmount: null, attendanceCorrectionReason: '由操作紀錄還原' });
  expect(await credits()).toBe(6);
  expect(await db.select().from(contractLogs).where(and(eq(contractLogs.contractId, contractId), eq(contractLogs.logType, 'CLASS_REFUND'))))
    .toMatchObject([{ daysAffected: 1 }]);
});

it('corrects a mark on a completed class and returns a correction to what it was before', async () => {
  const { id, lesson } = await booked(past);
  const marked = await staff(`/api/bookings/${id}/attend`, { attended: true });
  await setSession(lesson.id, { sessionStatus: 'COMPLETED' });
  await undo(marked.id, /更正為未到/);
  const reverted = { bookingStatus: 'NO_SHOW', recognizedAmount: null, attendanceCorrectionReason: '由操作紀錄還原' };
  expect(await getBooking(id)).toMatchObject(reverted);

  const corrected = await staff(`/api/bookings/${id}/attend`, { attended: true, reason: '有到' });
  expect(await getBooking(id)).toMatchObject({ recognizedAmount: '100.00', attendanceCorrectionReason: '有到' });
  await undo(corrected.id, /更正為未到/);
  expect(await getBooking(id)).toMatchObject(reverted);
  await setSession(lesson.id, { sessionStatus: 'CANCELLED' });
  const next = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, id), isNotNull(auditLogs.requestPath)));
  await refuses(next.find(row => row.operationId === corrected.id)!.operationId!, /已被還原/);
});

it('refuses to undo a mark that was changed again or whose class was cancelled', async () => {
  const { id, lesson } = await booked(past);
  const marked = await staff(`/api/bookings/${id}/attend`, { attended: false });
  await setSession(lesson.id, { sessionStatus: 'CANCELLED' });
  await refuses(marked.id, /課堂已取消/);
  await setSession(lesson.id, { sessionStatus: 'SCHEDULED' });
  await staff(`/api/bookings/${id}/attend`, { attended: true, reason: '有到' });
  await refuses(marked.id, /資料已變更/);
});

it('undoes coach attendance together with its class record, and member QR attendance', async () => {
  const { id } = await booked(now.sessionDate, now);
  const marked = await coach(`/api/coach/classes/${id}/attendance`, { attended: true, notes: '狀況好' });
  await undo(marked.id, /上課紀錄/);
  expect((await getBooking(id)).bookingStatus).toBe('CONFIRMED');
  expect(await db.select().from(classRecords).where(eq(classRecords.bookingId, id))).toHaveLength(0);
  expect(await credits()).toBe(6);

  const [row] = await db.select().from(bookings).where(eq(bookings.id, id));
  const qr = signClassQrToken({ id: row!.sessionId, classId }, { id: coachId, tenantId: TEST_TENANT_ID }).token;
  const scanned = await member('/api/member/classes/attend', { token: qr });
  await refuses(scanned.id, /權限不足/, 403, restricted);
  await undo(scanned.id, /回到已預約/);
  expect((await getBooking(id)).bookingStatus).toBe('CONFIRMED');
  expect(await credits()).toBe(6);
});

it('corrects the no-shows the class job marked', async () => {
  const { id } = await booked(overdue);
  const other = await session({ sessionDate: overdue, startTime: '20:00', endTime: '21:00' });
  await db.update(tenants).set({ settings: { system: { bookingSettings: { groupClassesEnabled: true, deductNoShow: true } } } })
    .where(eq(tenants.id, TEST_TENANT_ID));
  await runAsSystem('cron:class-attendance', () => closeOverdueClasses(new Date()));
  const [mark] = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, id), eq(auditLogs.actorType, 'system')));
  expect((await getBooking(id)).bookingStatus).toBe('NO_SHOW');
  const [closed] = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, other.id), eq(auditLogs.actorType, 'system')));
  expect(closed!.operationId).not.toBe(mark!.operationId);
  await undo(mark!.operationId!, /更正為出席/);
  expect(await getBooking(id)).toMatchObject({ bookingStatus: 'ATTENDED', recognizedAmount: '100.00', attendanceCorrectionReason: '由操作紀錄還原' });
  expect(await credits()).toBe(5);
});

it('locks the contracts latest expiry first when undoing several marks', async () => {
  await db.update(tenants).set({ settings: { system: { bookingSettings: { groupClassesEnabled: true, deductNoShow: true } } } })
    .where(eq(tenants.id, TEST_TENANT_ID));
  const [first, last] = [contractId, otherContract].sort();
  await db.update(contracts).set({ endDate: addDays(today, 90) }).where(eq(contracts.id, last!));
  const [session] = await db.insert(classSessions).values({ classId, branchId, sessionDate: overdue, startTime: '10:00', endTime: '11:00',
    maxCapacity: 10, currentCount: 2 }).returning();
  const [seat] = await db.insert(bookings).values([{ sessionId: session!.id, memberId, contractId, bookingStatus: 'CONFIRMED' as const },
    { sessionId: session!.id, memberId: other, contractId: otherContract, bookingStatus: 'CONFIRMED' as const }]).returning();
  await runAsSystem('cron:class-attendance', () => closeOverdueClasses(new Date()));
  const [mark] = await db.select({ id: auditLogs.operationId }).from(auditLogs).where(and(eq(auditLogs.resourceId, seat!.id), eq(auditLogs.actorType, 'system')));
  let run!: ReturnType<typeof revert>;
  try {
    await db.transaction(async tx => {
      const [holder] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid from contracts where id = ${last} for no key update`);
      run = revert(mark!.id!);
      await vi.waitFor(async () => {
        const [waiter] = await db.execute(sql`select pid from pg_locks where not granted and ${holder!.pid}::int = any(pg_blocking_pids(pid))`);
        expect(waiter).toBeDefined();
      }, { timeout: 5000 });
      await tx.execute(sql`select id from contracts where id = ${first} for no key update nowait`);
    });
  } finally {
    await Promise.allSettled([run]);
  }
  expect((await run).status).toBe(200);
});

it('denies reverting a coach completing a class', async () => {
  const lesson = await session({ sessionDate: past });
  const completed = await coach(`/api/coach/classes/${lesson.id}/complete`);
  await refuses(completed.id, /手動結課無法還原/, 400);
});

// --- personal training ------------------------------------------------------

const slot = { sessionDate: future, startTime: '14:00' };
const getPt = async (id: string) => (await db.select().from(ptSessions).where(eq(ptSessions.id, id)))[0]!;

const assignPartner = () => db.insert(coachMemberAssignments).values({ tenantId: TEST_TENANT_ID, coachId, memberId: other }).onConflictDoNothing();
const pair = { ...slot, memberId, partnerIds: [other], groupSize: 2 };
const liveGroup = (id: string) => db.select().from(ptSessions).where(and(eq(ptSessions.groupId, id), eq(ptSessions.status, 'BOOKED')));

it('undoes four small-group dates as four lessons for two people, refusing a marked partner', async () => {
  await assignPartner();
  const dates = Array.from({ length: 4 }, (_, i) => addDays(future, i * 7));
  const booked = await coach('/api/coach/pt/sessions/recurring', { ...pair, dates });
  const rows = (await snapshot()).pt;
  expect(rows).toHaveLength(8);
  const partner = rows.find(row => row.memberId === other)!;
  await db.update(ptSessions).set({ status: 'COMPLETED' }).where(eq(ptSessions.id, partner.id));
  await refuses(booked.id, /點名/);
  await db.update(ptSessions).set({ status: 'BOOKED' }).where(eq(ptSessions.id, partner.id));
  await undo(booked.id, /4 堂.*2 人/);
  expect((await snapshot()).pt.filter(row => row.status === 'CANCELLED')).toHaveLength(8);
});

it('recreates a whole small-group lesson with the original group, capacity and contracts', async () => {
  await assignPartner();
  const { body: { data } } = await coach('/api/coach/pt/sessions', pair);
  const cancelled = await staff(`/api/pt-sessions/${data.id}/cancel`, { wholeGroup: true });
  const replacement = await coach('/api/coach/pt/sessions', { ...slot, memberId });
  await refuses(cancelled.id, /已被預約/);
  await undo(replacement.id, /取消/);
  await undo(cancelled.id, /1 堂.*2 人/);
  const rows = await liveGroup(data.groupId);
  expect(rows).toHaveLength(2);
  expect(rows).toContainEqual(expect.objectContaining({ memberId, contractId, groupSize: 2 }));
  expect(rows).toContainEqual(expect.objectContaining({ memberId: other, contractId: otherContract, groupSize: 2 }));
});

it('restores a single cancelled small-group seat only if the lesson still has room', async () => {
  await assignPartner();
  const { body: { data } } = await coach('/api/coach/pt/sessions', pair);
  const cancelled = await member(`/api/member/pt/sessions/${data.id}/cancel`);
  const [third] = await db.insert(members).values({ fullName: '第三會員', phone: '0900000003', memberCode: 'RB0003',
    branchId, status: 'ACTIVE', joinDate: today, tenantId: TEST_TENANT_ID }).returning();
  const [base] = await db.select().from(contracts).where(eq(contracts.id, contractId));
  await db.insert(contracts).values({ ...base!, id: randomUUID(), contractNo: 'RB00003', memberId: third!.id });
  const thirdToken = generateMemberTokens({ id: third!.id, memberCode: 'RB0003', branchId, tenantId: TEST_TENANT_ID }).accessToken;
  const joined = await operation(marker => memberAuthRequest('/api/member/pt/groups/' + data.groupId, { token: thirdToken, ...init(marker, {}) }));
  await refuses(cancelled.id, /額滿/);
  await undo(joined.id, /1 堂.*1 人/);
  expect(await liveGroup(data.groupId)).toMatchObject([{ memberId: other }]);
  await undo(cancelled.id, /1 堂.*1 人/);
  expect(await liveGroup(data.groupId)).toContainEqual(expect.objectContaining({ memberId, contractId, groupSize: 2 }));
});

it('refuses to undo a lesson when a member joins while waiting for the coach lock', async () => {
  const original = await coach('/api/coach/pt/sessions', { ...slot, memberId, groupSize: 2 });
  const { groupId } = original.body.data;
  const response = await whileUncommitted(async tx => {
    await lockCoach(tx, coachId);
    await tx.insert(ptSessions).values({ ...slot, tenantId: TEST_TENANT_ID, branchId, coachId, groupId, groupSize: 2,
      memberId: other, contractId: otherContract, endTime: '15:00', bookedBy: 'MEMBER' });
  }, () => revert(original.id));
  expect(response.status).toBe(409);
  expect((await response.json()).error).toBe('名單剛有變動，請重新操作');
  expect(await liveGroup(groupId)).toHaveLength(2);
});

it('undoes an added small-group seat separately but cancels all later joins when undoing the original lesson', async () => {
  await assignPartner();
  const original = await coach('/api/coach/pt/sessions', { ...slot, memberId, groupSize: 2 });
  const { groupId } = original.body.data;
  const added = await coach('/api/coach/pt/sessions', { ...slot, memberId: other, groupId });
  await undo(added.id, /1 堂.*1 人/);
  expect(await liveGroup(groupId)).toMatchObject([{ memberId }]);
  const joined = await operation(marker => memberAuthRequest('/api/member/pt/groups/' + groupId, { token: otherMemberToken(), ...init(marker, {}) }));
  await db.update(ptSessions).set({ status: 'NO_SHOW' }).where(eq(ptSessions.id, joined.body.data.id));
  await refuses(original.id, /點名/);
  await db.update(ptSessions).set({ status: 'BOOKED' }).where(eq(ptSessions.id, joined.body.data.id));
  await undo(original.id, /1 堂.*2 人/);
  expect(await liveGroup(groupId)).toHaveLength(0);
});

it('undoes coach and member PT bookings unless marked, cancelled or started', async () => {
  const byCoach = await coach('/api/coach/pt/sessions', { ...slot, memberId });
  const id = byCoach.body.data.id;
  await db.update(ptSessions).set({ sessionDate: past }).where(eq(ptSessions.id, id));
  await refuses(byCoach.id, /已開始/);
  await db.update(ptSessions).set({ status: 'COMPLETED' }).where(eq(ptSessions.id, id));
  await refuses(byCoach.id, /已點名/);
  await db.update(ptSessions).set({ status: 'CANCELLED' }).where(eq(ptSessions.id, id));
  await refuses(byCoach.id, /已取消/);
  await db.update(ptSessions).set({ sessionDate: future, status: 'BOOKED' }).where(eq(ptSessions.id, id));
  await undo(byCoach.id, /取消 Test Member/);
  expect((await getPt(id)).status).toBe('CANCELLED');

  const byMember = await member('/api/member/pt/sessions', { ...slot, coachId });
  await undo(byMember.id, /內容包含你填寫的還原原因/);
  expect((await getPt(byMember.body.data.id)).status).toBe('CANCELLED');
});

it('re-books a cancelled PT lesson from all three cancel routes with the same checks', async () => {
  const make = async () => (await coach('/api/coach/pt/sessions', { ...slot, memberId })).body.data.id as string;
  const live = async () => db.select().from(ptSessions).where(and(eq(ptSessions.memberId, memberId), eq(ptSessions.status, 'BOOKED')));
  for (const cancel of [(id: string) => staff(`/api/pt-sessions/${id}/cancel`, {}), (id: string) => coach(`/api/coach/pt/sessions/${id}/cancel`, {}),
    (id: string) => member(`/api/member/pt/sessions/${id}/cancel`)]) {
    const cancelled = await cancel(await make());
    await undo(cancelled.id, /重新預約/);
    expect(await live()).toMatchObject([{ coachId, sessionDate: future, startTime: '14:00:00', contractId, bookedBy: 'COACH' }]);
    await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
  }
  const cancelled = await staff(`/api/pt-sessions/${await make()}/cancel`, {});
  await db.insert(coachTimeOff).values({ coachId, tenantId: TEST_TENANT_ID, offDate: future });
  await refuses(cancelled.id, /無法預約/);
  await db.delete(coachTimeOff).where(eq(coachTimeOff.coachId, coachId));
  await db.update(contracts).set({ remainingCounts: 0 }).where(eq(contracts.id, contractId));
  await refuses(cancelled.id, /堂數不足/);
  await db.update(contracts).set({ remainingCounts: 6 }).where(eq(contracts.id, contractId));
  await db.update(coachMemberAssignments).set({ unassignedAt: new Date() }).where(eq(coachMemberAssignments.coachId, coachId));
  await refuses(cancelled.id, /找不到指派/);
});

it('corrects PT attendance from the coach and from a member scan, only once', async () => {
  const make = async () => {
    const [row] = await db.insert(ptSessions).values({ tenantId: TEST_TENANT_ID, branchId, coachId, memberId, contractId, ...now, bookedBy: 'COACH' }).returning();
    return row!.id;
  };
  const id = await make();
  const marked = await coach(`/api/coach/pt/sessions/${id}/attendance`, { attended: true });
  await approveSalary(today);
  await refuses(marked.id, /薪資單已核准/);
  await db.delete(salaryRecords).where(eq(salaryRecords.employeeId, coachId));
  await transfer();
  await refuses(marked.id, /已轉讓/);
  await db.update(contracts).set({ status: 'ACTIVE' }).where(eq(contracts.id, contractId));
  await undo(marked.id, /更正為未到，退回 1 堂/);
  expect(await getPt(id)).toMatchObject({ status: 'NO_SHOW', countDeducted: false, recognizedAmount: null,
    attendanceCorrectionReason: '由操作紀錄還原' });
  expect(await credits()).toBe(6);

  // The operation that corrected it cannot be corrected back.
  await db.delete(ptSessions).where(eq(ptSessions.id, id));
  const second = await make();
  await coach(`/api/coach/pt/sessions/${second}/attendance`, { attended: true });
  const correction = await coach(`/api/coach/pt/sessions/${second}/attendance`, { attended: false, reason: '點錯人' });
  await refuses(correction.id, /只能更正一次/);

  await db.delete(ptSessions).where(eq(ptSessions.id, second));
  const third = await make();
  const scanned = await member('/api/member/pt/attend', { token: signPtQrToken({ sessionId: third, tenantId: TEST_TENANT_ID }).token });
  await undo(scanned.id, /更正為未到/);
  expect((await getPt(third)).status).toBe('NO_SHOW');
});

it('corrects the no-shows the PT job marked', async () => {
  const [row] = await db.insert(ptSessions).values({ tenantId: TEST_TENANT_ID, branchId, coachId, memberId, contractId,
    sessionDate: overdue, startTime: '14:00', endTime: '15:00', bookedBy: 'COACH' }).returning();
  await runAsSystem('cron:pt-attendance', () => closeOverduePtSessions(new Date()));
  const [mark] = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, row!.id), eq(auditLogs.actorType, 'system')));
  await undo(mark!.operationId!, /更正為出席，扣 1 堂/);
  expect(await getPt(row!.id)).toMatchObject({ status: 'COMPLETED', recognizedAmount: '100.00', attendanceCorrectionReason: '由操作紀錄還原' });
  expect(await credits()).toBe(5);
});

it('locks the contracts of several PT marks latest expiry first', async () => {
  await db.update(contracts).set({ endDate: addDays(today, 30) }).where(eq(contracts.id, otherContract));
  // Lesson id order is the opposite of the expiry order
  const [firstLesson, lastLesson] = [randomUUID(), randomUUID()].sort();
  const lessons = await db.insert(ptSessions).values([
    { id: firstLesson, memberId: other, contractId: otherContract, startTime: '14:00', endTime: '15:00' },
    { id: lastLesson, memberId, contractId, startTime: '15:00', endTime: '16:00' },
  ].map(row => ({ ...row, tenantId: TEST_TENANT_ID, branchId, coachId, sessionDate: past, bookedBy: 'COACH' as const }))).returning();
  await runAsSystem('cron:pt-attendance', () => db.transaction(async tx => {
    for (const lesson of lessons) await recordAttendance(tx, lesson, true, false, new Date());
  }));
  const [mark] = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, lessons[0]!.id), eq(auditLogs.actorType, 'system')));
  let run: ReturnType<typeof revert> | undefined;
  try {
    await db.transaction(async tx => {
      const [holder] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid from contracts where id = ${contractId} for no key update`);
      run = revert(mark!.operationId!);
      await vi.waitFor(async () => {
        const [waiter] = await db.execute(sql`select pid from pg_locks where not granted and ${holder!.pid}::int = any(pg_blocking_pids(pid))`);
        expect(waiter).toBeDefined();
      }, { timeout: 5000 });
      await tx.execute(sql`select id from contracts where id = ${otherContract} for no key update nowait`);
    });
  } finally {
    await Promise.allSettled([run]);
  }
  expect((await run!).status).toBe(200);
  for (const lesson of lessons) expect((await getPt(lesson.id)).status).toBe('NO_SHOW');
});

// --- check-ins --------------------------------------------------------------

it('removes a check-in so the member can enter again', async () => {
  await db.update(contracts).set({ planId: TEST_PLAN_ID }).where(eq(contracts.id, contractId));
  const entry = { memberId, branchId };
  const made = await staff('/api/check-ins', entry);
  await refuses(made.id, /權限不足|需由管理員/, 403, restricted);
  await undo(made.id, /入場紀錄/);
  expect(await db.select().from(checkIns).where(eq(checkIns.memberId, memberId))).toHaveLength(0);
  expect((await authRequest('/api/check-ins', { token, method: 'POST', body: JSON.stringify(entry) })).status).toBe(201);
  expect((await revert(made.id)).status).toBe(409);
});

// --- class sessions and schedules -------------------------------------------

it('reopens a cancelled session without restoring its bookings', async () => {
  const lesson = await session();
  const id = (await book(lesson.id)).body.data.id;
  const cancelled = await staff(`/api/classes/${classId}/sessions/${lesson.id}`, { reason: '場地維修' }, 'PATCH');

  await db.insert(coachTimeOff).values({ coachId, tenantId: TEST_TENANT_ID, offDate: future });
  await refuses(cancelled.id, /排休/);
  await db.delete(coachTimeOff).where(eq(coachTimeOff.coachId, coachId));
  const clash = await session({ classId: TEST_CLASS_FOR_CLASH, startTime: '10:30', endTime: '11:30' });
  await refuses(cancelled.id, /已有其他課程/);
  await db.delete(classSessions).where(eq(classSessions.id, clash.id));
  await setSession(lesson.id, { sessionDate: past });
  await refuses(cancelled.id, /已過開課時間/);
  await setSession(lesson.id, { sessionDate: future });

  await undo(cancelled.id, /1 位會員不會自動恢復.*Test Member/);
  expect(await getSession(lesson.id)).toMatchObject({ sessionStatus: 'SCHEDULED', currentCount: 0, cancelledReason: null });
  expect((await getBooking(id)).bookingStatus).toBe('CANCELLED');
});
const TEST_CLASS_FOR_CLASH = '00000000-0000-4000-8000-000000000023';

it('reopens a session a coach cancelled, and gives a reassigned session back', async () => {
  const mine = await session();
  const cancelled = await coach(`/api/coach/classes/${mine.id}/cancel`, { reason: '身體不適' });
  await undo(cancelled.id, /重新開放/);
  expect((await getSession(mine.id)).sessionStatus).toBe('SCHEDULED');

  const moved = await staff(`/api/classes/${classId}/sessions/${mine.id}`, { instructorId: secondCoach }, 'PATCH');
  await db.insert(coachTimeOff).values({ coachId, tenantId: TEST_TENANT_ID, offDate: future });
  await refuses(moved.id, /排休/);
  await db.delete(coachTimeOff).where(eq(coachTimeOff.coachId, coachId));
  await undo(moved.id, /教練改回 Test Coach/);
  expect((await getSession(mine.id)).instructorId).toBe(coachId);
});

const weeklyBody = () => ({ classId, branchId, instructorId: coachId, dayOfWeek: new Date(future).getUTCDay(), startTime: '16:00', endTime: '17:00' });
const generated = (id: string) => db.select().from(classSessions).where(eq(classSessions.scheduleId, id)).orderBy(asc(classSessions.sessionDate));

it('removes sessions it created, and a schedule without sessions', async () => {
  const schedule = await staff('/api/classes/schedules', weeklyBody());
  await undo(schedule.id, /刪除/);
  expect(await db.select().from(classSchedules).where(eq(classSchedules.branchId, branchId))).toHaveLength(0);

  const kept = await staff('/api/classes/schedules', weeklyBody());
  const batch = await staff(`/api/classes/${classId}/sessions`, { weeks: 2 });
  await refuses(kept.id, /已依此排程產生場次/);
  const [first] = await generated(kept.body.data.id);
  const id = (await book(first!.id)).body.data.id;
  await refuses(batch.id, /筆預約/);
  await db.delete(bookings).where(eq(bookings.id, id));
  await setSession(first!.id, { currentCount: 0 });
  await undo(batch.id, /移除本次建立的/);
  expect(await generated(kept.body.data.id)).toHaveLength(0);

  const single = await staff(`/api/classes/${classId}/sessions`, { sessionDate: future, startTime: '18:00', endTime: '19:00', instructorId: coachId });
  await undo(single.id, /移除本次建立的 1 堂課/);
  expect(await db.select().from(classSessions).where(eq(classSessions.branchId, branchId))).toHaveLength(0);
});

it('puts a schedule edit and its unbooked sessions back, or refuses', async () => {
  const id = (await staff('/api/classes/schedules', weeklyBody())).body.data.id;
  await staff(`/api/classes/${classId}/sessions`, { weeks: 2 });
  const original = await generated(id);
  const shape = (rows: typeof original) => rows.map(r => [r.sessionDate, r.startTime, r.endTime, r.sessionStatus]);

  const moved = await staff(`/api/classes/schedules/${id}`, { startTime: '17:00', endTime: '18:00' }, 'PATCH');
  const booking = (await book(original[0]!.id)).body.data.id;
  await refuses(moved.id, /筆預約/);
  await db.delete(bookings).where(eq(bookings.id, booking));
  await setSession(original[0]!.id, { currentCount: 0 });
  await undo(moved.id, /每週排程回到修改前/);
  expect(shape(await generated(id))).toEqual(shape(original));

  const stopped = await staff(`/api/classes/schedules/${id}`, { status: 'inactive' }, 'PATCH');
  await db.insert(coachTimeOff).values({ coachId, tenantId: TEST_TENANT_ID, offDate: original[0]!.sessionDate });
  await refuses(stopped.id, /排休/);
  await db.delete(coachTimeOff).where(eq(coachTimeOff.coachId, coachId));
  const later = await session({ scheduleId: id, sessionDate: addDays(future, 28), startTime: '16:00', endTime: '17:00' });
  await refuses(stopped.id, /產生場次/);
  await db.delete(classSessions).where(eq(classSessions.id, later.id));
  await undo(stopped.id, /恢復原狀/);
  expect(shape(await generated(id))).toEqual(shape(original));
  expect((await db.select().from(classSchedules).where(eq(classSchedules.id, id)))[0]!.status).toBe('active');
});

it('undoes a recurring PT booking batch and skips already-cancelled rows, or refuses when any lesson is marked or started', async () => {
  await db.update(contracts).set({ remainingCounts: 20, endDate: addDays(today, 120) }).where(eq(contracts.id, contractId));
  const dates = Array.from({ length: 5 }, (_, i) => addDays(future, i * 7));
  const created = await coach('/api/coach/pt/sessions/recurring', {
    memberId, startTime: '19:00', dates, preview: false,
  });
  const ids = (created.body.data.created as { id: string }[]).map(c => c.id);
  expect(ids).toHaveLength(5);

  // If one lesson was marked COMPLETED, refuse the whole batch with hint
  await db.update(ptSessions).set({ status: 'COMPLETED' }).where(eq(ptSessions.id, ids[0]!));
  await refuses(created.id, /取消這堂與之後的同一時段/);
  await db.update(ptSessions).set({ status: 'BOOKED' }).where(eq(ptSessions.id, ids[0]!));

  // If one lesson already started, refuse the whole batch
  await db.update(ptSessions).set({ sessionDate: past }).where(eq(ptSessions.id, ids[0]!));
  await refuses(created.id, /取消這堂與之後的同一時段/);
  await db.update(ptSessions).set({ sessionDate: dates[0]! }).where(eq(ptSessions.id, ids[0]!));

  // If one lesson was already cancelled individually, undo cancels the remaining 4 and sends 1 notice per recipient
  await db.update(ptSessions).set({ status: 'CANCELLED' }).where(eq(ptSessions.id, ids[4]!));
  await db.delete(notifications).where(eq(notifications.tenantId, TEST_TENANT_ID));
  await undo(created.id, /取消本次建立的 4 堂教練課/);
  const rows = await db.select().from(ptSessions).where(inArray(ptSessions.id, ids));
  expect(rows.every(r => r.status === 'CANCELLED')).toBe(true);
  const notices = await db.select().from(notifications).where(and(
    eq(notifications.tenantId, TEST_TENANT_ID), eq(notifications.notificationType, 'pt_cancelled'),
  ));
  expect(notices.filter(n => n.targetMemberId === memberId)).toHaveLength(1);
  expect(notices.filter(n => n.targetEmployeeId === coachId)).toHaveLength(1);
});

it('undoes a bulk PT cancellation including day-60 lessons, refuses if any slot is taken or out of branch', async () => {
  await db.update(contracts).set({ remainingCounts: 20, endDate: addDays(today, 120) }).where(eq(contracts.id, contractId));
  const day60 = addDays(today, 60);
  const dates = [day60, addDays(day60, 7), addDays(day60, 14)];
  const booked = await coach('/api/coach/pt/sessions/recurring', {
    memberId, startTime: '19:00', dates, preview: false,
  });
  const ids = (booked.body.data.created as { id: string }[]).map(c => c.id);

  const cancelled = await coach(`/api/coach/pt/sessions/${ids[0]}/cancel`, { following: true, reason: '誤按' });
  expect(cancelled.body.data.dates).toEqual(dates);

  // Another member takes day 2 -> refuses whole revert with that date
  await db.insert(ptSessions).values({
    tenantId: TEST_TENANT_ID, branchId, coachId, memberId: other, contractId: otherContract,
    sessionDate: dates[1]!, startTime: '19:00', endTime: '20:00', status: 'BOOKED', bookedBy: 'COACH',
  });
  await refuses(cancelled.id, new RegExp(dates[1]!));
  await db.delete(ptSessions).where(eq(ptSessions.memberId, other));

  // Stranger manager (otherBranch) cannot revert
  expect((await revert(cancelled.id, stranger)).status).toBe(404);

  // Admin reverts -> all 3 rebooked on day 60+ with original contract, branch, bookedBy
  await db.delete(notifications).where(eq(notifications.tenantId, TEST_TENANT_ID));
  await undo(cancelled.id, /重新預約 3 堂教練課/);
  const restored = await db.select().from(ptSessions).where(and(
    eq(ptSessions.tenantId, TEST_TENANT_ID), eq(ptSessions.status, 'BOOKED'),
  ));
  expect(restored.map(r => r.sessionDate).sort()).toEqual(dates);
  expect(restored.every(r => r.contractId === contractId && r.branchId === branchId && r.bookedBy === 'COACH')).toBe(true);
  const notices = await db.select().from(notifications).where(and(
    eq(notifications.tenantId, TEST_TENANT_ID), eq(notifications.notificationType, 'pt_booked'),
  ));
  expect(notices.filter(n => n.targetMemberId === memberId)).toHaveLength(1);
  expect(notices.filter(n => n.targetEmployeeId === coachId)).toHaveLength(1);
});

it('restores bulk-cancelled PT lessons to their original contract even when a sooner-expiring contract exists', async () => {
  const earlierContract = randomUUID();
  await db.update(contracts).set({ remainingCounts: 20, endDate: addDays(today, 120) }).where(eq(contracts.id, contractId));
  await db.insert(contracts).values({
    id: earlierContract, contractNo: 'RB-EARLIER', memberId, planId: TEST_COUNT_PLAN_ID,
    startDate: today, originalEndDate: addDays(today, 30), endDate: addDays(today, 30),
    status: 'ACTIVE', remainingCounts: 10, totalAmount: '0', paidAmount: '0',
    paymentStatus: 'PAID', branchId, tenantId: TEST_TENANT_ID,
  });
  try {
    const dates = [addDays(future, 0), addDays(future, 7)];
    const booked = await coach('/api/coach/pt/sessions/recurring', {
      memberId, startTime: '19:00', dates, contractId, preview: false,
    });
    const ids = (booked.body.data.created as { id: string }[]).map(c => c.id);
    const cancelled = await coach(`/api/coach/pt/sessions/${ids[0]}/cancel`, { following: true, reason: '誤按' });
    await undo(cancelled.id, /重新預約 2 堂教練課/);

    const restored = await db.select().from(ptSessions).where(and(
      eq(ptSessions.tenantId, TEST_TENANT_ID), eq(ptSessions.status, 'BOOKED'),
    ));
    expect(restored).toHaveLength(2);
    expect(restored.every(r => r.contractId === contractId)).toBe(true);
  } finally {
    await db.delete(ptSessions).where(eq(ptSessions.contractId, earlierContract));
    await db.delete(contractLogs).where(eq(contractLogs.contractId, earlierContract));
    await db.delete(contracts).where(eq(contracts.id, earlierContract));
  }
});

it('rejects a branch manager undoing a recurring PT booking when one lesson belongs to another branch', async () => {
  await db.update(contracts).set({ remainingCounts: 20, endDate: addDays(today, 120) }).where(eq(contracts.id, contractId));
  const dates = [addDays(future, 0), addDays(future, 7)];
  const created = await coach('/api/coach/pt/sessions/recurring', {
    memberId, startTime: '19:00', dates, preview: false,
  });
  const ids = (created.body.data.created as { id: string }[]).map(c => c.id);
  // Lesson[0] is in branchId (manager's branch), lesson[1] is in otherBranch
  await db.update(ptSessions).set({ branchId: otherBranch }).where(eq(ptSessions.id, ids[1]!));
  await db.update(employees).set({ jobTitleId: TEST_JOB_TITLE_ID }).where(eq(employees.id, restrictedEmployee));
  try {
    const res = await revert(created.id, restricted);
    expect(res.status).toBe(403);
    const rows = await db.select().from(ptSessions).where(inArray(ptSessions.id, ids));
    expect(rows.every(r => r.status === 'BOOKED')).toBe(true);
  } finally {
    await db.update(employees).set({ jobTitleId: restrictedTitle }).where(eq(employees.id, restrictedEmployee));
  }
});
