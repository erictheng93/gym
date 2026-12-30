import { hash } from '@node-rs/argon2';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import app from '../src/app.js';
import { auditLogs, bookings, branches, classSessions, contracts, db, members, ptSessions, sessions, users } from '../src/db/index.js';
import { markBookingAttendance } from '../src/services/booking.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { invalidateTenantBranchesCache } from '../src/utils/tenant-cache.js';
import { authRequest, cleanupCoachTestFixtures, createCoachTestFixtures, getAuthToken, TEST_BRANCH_B_ID, TEST_BRANCH_ID as branchId,
  TEST_COACH_CLASS_ID, TEST_COACH_EMPLOYEE_ID as coachId, TEST_COACH_JOB_TITLE_ID, TEST_COUNT_PLAN_ID, TEST_EMPLOYEE_ID, TEST_PLAN_ID,
  TEST_TENANT_ID as tenantId } from './helpers.js';

// A fixed past week keeps every other fixture out of the range.
const day = addDays(localToday(), -30), nextDay = addDays(day, 1);
const at = new Date(day + 'T12:00:00+08:00');
const otherBranch = crypto.randomUUID(), managerId = crypto.randomUUID();
let token: string, managerToken: string, serial = 0;
let bookingIds: string[];
let transferredNo: string;

async function sell(total: string, sold: number | null, patch: Partial<typeof contracts.$inferInsert> = {}) {
  serial += 1;
  const [person] = await db.insert(members).values({ tenantId, branchId, fullName: '報表學員' + serial, memberCode: 'LR' + serial,
    phone: '097800000' + serial, joinDate: day, status: 'ACTIVE' }).returning();
  const [row] = await db.insert(contracts).values({ tenantId, branchId, memberId: person!.id, planId: sold === null ? TEST_PLAN_ID : TEST_COUNT_PLAN_ID,
    contractNo: 'LR-' + serial, startDate: day, endDate: '2099-01-01', originalEndDate: '2099-01-01', status: 'ACTIVE',
    totalAmount: total, soldCounts: sold, remainingCounts: sold, ...patch }).returning();
  return row!;
}
const report = async (query = '', as = token) => {
  const res = await authRequest(`/api/reports/lesson-revenue?startDate=${day}&endDate=${nextDay}${query}`, { token: as });
  return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
  await createCoachTestFixtures();
  token = await getAuthToken();
  await db.insert(branches).values({ id: otherBranch, tenantId, name: '報表二館', code: 'LR2' });
  invalidateTenantBranchesCache(tenantId);
  await db.insert(users).values({ id: managerId, email: 'lr-manager@gym-nexus.test', passwordHash: await hash('Manager-pass-123'), role: 'manager',
    employeeId: TEST_EMPLOYEE_ID, tenantId, isActive: true, emailVerified: true });
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'lr-manager@gym-nexus.test', password: 'Manager-pass-123' }) });
  managerToken = (await login.json()).data.token;

  // L05: 300 and 500 a lesson, one who only booked, one on a monthly plan.
  const sold = [await sell('3000', 10), await sell('5000', 10), await sell('3000', 10), await sell('1200', null)];
  const [session] = await db.insert(classSessions).values({ classId: TEST_COACH_CLASS_ID, branchId, instructorId: coachId, sessionDate: day,
    startTime: '10:00', endTime: '11:00', maxCapacity: 10, currentCount: 4 }).returning();
  const rows = await db.insert(bookings).values(sold.map(c => ({ sessionId: session!.id, memberId: c.memberId, contractId: c.id }))).returning();
  bookingIds = sold.map(c => rows.find(row => row.contractId === c.id)!.id);
  for (const index of [0, 1, 3]) {
    expect(await db.transaction(tx => markBookingAttendance(tx, bookingIds[index]!, { attended: true, coachId, now: at }))).toMatchObject({ ok: true });
  }
  // A home-branch member taught at the other branch, on a contract received from someone else.
  const origin = await sell('1000', 3, { status: 'TRANSFERRED', remainingCounts: 1 });
  const received = await sell('0', 1, { transferredFromContractId: origin.id, remainingCounts: 0 });
  transferredNo = received.contractNo;
  await db.insert(ptSessions).values({ tenantId, branchId: otherBranch, coachId, memberId: received.memberId, contractId: received.id, sessionDate: nextDay,
    startTime: '09:00', endTime: '10:00', bookedBy: 'COACH', status: 'COMPLETED', countDeducted: true, recognizedAmount: '333.34', attendedAt: at });
});
afterAll(async () => {
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, tenantId));
  await db.delete(bookings).where(inArray(bookings.id, bookingIds ?? []));
  await db.delete(sessions).where(eq(sessions.userId, managerId));
  await db.delete(users).where(eq(users.id, managerId));
  await db.update(contracts).set({ transferredFromContractId: null }).where(eq(contracts.tenantId, tenantId));
  await db.delete(branches).where(eq(branches.id, otherBranch));
  invalidateTenantBranchesCache(tenantId);
  await cleanupCoachTestFixtures();
});

it('adds up what was attended, by coach and by the branch that taught it', async () => {
  const { status, body } = await report();
  expect(status).toBe(200);
  expect(body.data).toMatchObject({
    total: 1133.34, lessons: 3,
    byCoach: [{ id: coachId, name: 'Test Coach', lessons: 3, amount: 1133.34 }],
    byBranch: [{ id: branchId, lessons: 2, amount: 800 }, { id: otherBranch, name: '報表二館', lessons: 1, amount: 333.34 }],
  });
  expect(body.data.rows).toHaveLength(3);
  expect(body.data.rows[0]).toEqual({ id: expect.any(String), date: nextDay, startTime: '09:00', memberName: '報表學員6', memberCode: 'LR6',
    coachName: 'Test Coach', branchName: '報表二館', lessonType: '教練課', contractNo: transferredNo, unitPrice: 333.33, amount: 333.34 });
  expect(body.data.rows.slice(1).map((row: { lessonType: string; unitPrice: number; amount: number }) => [row.lessonType, row.unitPrice, row.amount]).sort())
    .toEqual([['私人教練課', 300, 300], ['私人教練課', 500, 500]]);
  expect(body.pagination).toMatchObject({ page: 1, total: 3, totalPages: 1 });
});

it('filters by day, branch and coach and pages the lessons without changing the totals', async () => {
  expect((await report('&branchId=' + branchId)).body.data).toMatchObject({ total: 800, lessons: 2 });
  expect((await report('&coachId=' + TEST_COACH_JOB_TITLE_ID)).body.data).toMatchObject({ total: 0, lessons: 0, rows: [], byCoach: [], byBranch: [] });
  const oneDay = await (await authRequest(`/api/reports/lesson-revenue?startDate=${day}&endDate=${day}`, { token })).json();
  expect(oneDay.data.total).toBe(800);
  const second = (await report('&limit=2&page=2')).body;
  expect(second.data).toMatchObject({ total: 1133.34, lessons: 3 });
  expect(second.data.rows).toHaveLength(1);
});

it('keeps other branches and other gyms out', async () => {
  expect((await report('', managerToken)).body.data).toMatchObject({ total: 800, byBranch: [{ id: branchId }] });
  expect((await report('&branchId=' + otherBranch, managerToken)).status).toBe(403);
  expect((await report('&branchId=' + TEST_BRANCH_B_ID)).body.data).toMatchObject({ total: 0, lessons: 0, rows: [] });
});

it.each(['&startDate=2026-02-30', '&coachId=x', '&page=0'])('rejects %s', async query => {
  const path = '/api/reports/lesson-revenue?endDate=' + nextDay + query;
  expect((await authRequest(path, { token })).status).toBe(400);
});

it('exports the same lessons and amounts as the screen', async () => {
  const { body } = await report('&branchId=' + branchId);
  const res = await authRequest(`/api/reports/lesson-revenue/export?startDate=${day}&endDate=${nextDay}&branchId=${branchId}&format=csv`, { token });
  expect(res.status).toBe(200);
  const [header, ...lines] = (await res.text()).trim().split(/\r?\n/);
  expect(header).toContain('認列金額');
  expect(lines.map(line => line.split(',').slice(-2).map(Number)))
    .toEqual(body.data.rows.map((row: { unitPrice: number; amount: number }) => [row.unitPrice, row.amount]));
  const excel = await authRequest(`/api/reports/lesson-revenue/export?startDate=${day}&endDate=${nextDay}&format=xlsx`, { token });
  expect(excel.headers.get('content-type')).toContain('spreadsheetml');
});

it('logs who exported what, but not an export that was refused or saw nothing', async () => {
  const logs = () => db.select().from(auditLogs).where(and(eq(auditLogs.tenantId, tenantId), eq(auditLogs.resourceType, 'lesson_revenue'),
    eq(auditLogs.userAgent, marker)));
  const marker = crypto.randomUUID();
  const send = (query: string, as = token) => authRequest(`/api/reports/lesson-revenue/export?startDate=${day}&endDate=${nextDay}${query}`,
    { token: as, headers: { 'User-Agent': marker } });
  expect((await send('&branchId=' + otherBranch, managerToken)).status).toBe(403);
  expect((await send('&branchId=' + TEST_BRANCH_B_ID)).status).toBe(200);
  expect(await logs()).toEqual([]);
  expect((await send('&format=xlsx&branchId=' + branchId, managerToken)).status).toBe(200);
  expect(await logs()).toMatchObject([{ action: 'export', userId: managerId, branchId,
    metadata: { count: 2, filters: { startDate: day, endDate: nextDay, branchId } } }]);
});

it('drops a lesson once its attendance is corrected', async () => {
  const date = addDays(day, 2), now = new Date(date + 'T12:00:00+08:00'); // its own day: the other tests share the first two
  const contract = await sell('3000', 10);
  const [session] = await db.insert(classSessions).values({ classId: TEST_COACH_CLASS_ID, branchId, instructorId: coachId, sessionDate: date,
    startTime: '10:00', endTime: '11:00', maxCapacity: 10, currentCount: 1 }).returning();
  const [booking] = await db.insert(bookings).values({ sessionId: session!.id, memberId: contract.memberId, contractId: contract.id }).returning();
  bookingIds.push(booking!.id);
  const total = async () => (await (await authRequest(`/api/reports/lesson-revenue?startDate=${date}&endDate=${date}`, { token })).json()).data;
  await db.transaction(tx => markBookingAttendance(tx, booking!.id, { attended: true, coachId, now }));
  expect(await total()).toMatchObject({ total: 300, lessons: 1 });
  await db.transaction(tx => markBookingAttendance(tx, booking!.id, { attended: false, reason: '點錯人', coachId, now }));
  expect(await total()).toMatchObject({ total: 0, lessons: 0 });
});
