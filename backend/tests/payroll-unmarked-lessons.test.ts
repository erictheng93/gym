import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { bookings, branches, classSessions, contracts, db, employees, payments, ptSessions, salaryRecords, tenants } from '../src/db/index.js';
import { closeOverdueClasses } from '../src/cron/class-attendance.js';
import { closeOverduePtSessions } from '../src/cron/pt-attendance.js';
import { markPtAttendance } from '../src/services/personal-training.js';
import { addDays, addMonths, localToday } from '../src/utils/report-dates.js';
import { cleanupCoachTestFixtures, coachRequest, createAuthClient, createCoachTestFixtures, getAuthToken, TEST_BRANCH_B_ID, TEST_BRANCH_ID, TEST_COACH_CLASS_ID, TEST_COACH_EMPLOYEE_ID as coach,
  TEST_COACH_JOB_TITLE_ID, TEST_COACH_SESSION_ID, TEST_CONTRACT_ID, TEST_COUNT_PLAN_ID, TEST_MEMBER_ID, TEST_TENANT_B_ID, TEST_TENANT_ID as tenantId } from './helpers.js';

const UNMARKED = '尚有課程未完成點名，請完成點名後重新計算再核准';
const STALE = '薪資單產生後收款、退款、作廢或課堂有變動，請先重新計算再核准';
const today = localToday(), month = today.slice(0, 7);
const lastDay = addDays(month + '-01', -1), last = lastDay.slice(0, 7);
const NOW = new Date(today + 'T12:00:00+08:00');
const otherCoach = randomUUID(), otherBranch = randomUUID();
let api: ReturnType<typeof createAuthClient>;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  await createCoachTestFixtures();
  await db.update(classSessions).set({ sessionStatus: 'CANCELLED' }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
  await db.insert(branches).values({ id: otherBranch, tenantId, name: '虛構二店', code: 'PAY2' });
  await db.insert(employees).values({ id: otherCoach, tenantId, branchId: TEST_BRANCH_ID, jobTitleId: TEST_COACH_JOB_TITLE_ID, employeeCode: 'PAY-2', fullName: '虛構乙', employmentType: 'FULL_TIME', hireDate: '2020-01-01' });
  // The fixtures hire everyone today; these tests pay last month
  await db.update(employees).set({ hireDate: '2020-01-01' }).where(eq(employees.id, coach));
  await db.update(contracts).set({ planId: TEST_COUNT_PLAN_ID, soldCounts: 5, remainingCounts: 5, startDate: '2020-01-01' }).where(eq(contracts.id, TEST_CONTRACT_ID));
  api = createAuthClient(await getAuthToken());
  expect((await api.patch('/api/tenant/settings', { system: { payrollSettings: { coachBonus: 300, groupBonus: 500 } } })).status).toBe(200);
});
afterEach(async () => {
  vi.useRealTimers();
  await db.delete(salaryRecords).where(eq(salaryRecords.tenantId, tenantId));
  await db.delete(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
  await db.update(contracts).set({ salesPersonId: null }).where(eq(contracts.id, TEST_CONTRACT_ID));
  await db.delete(ptSessions).where(inArray(ptSessions.coachId, [coach, otherCoach]));
  await db.delete(classSessions).where(inArray(classSessions.instructorId, [coach, otherCoach]));
  await db.delete(employees).where(eq(employees.id, otherCoach));
  await db.delete(branches).where(eq(branches.id, otherBranch));
  await cleanupCoachTestFixtures();
});

const pt = async (values: Partial<typeof ptSessions.$inferInsert> = {}) => (await db.insert(ptSessions).values({ tenantId, branchId: TEST_BRANCH_ID, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID, coachId: coach,
  bookedBy: 'COACH', sessionDate: lastDay, startTime: '22:00', endTime: '23:00', ...values }).returning())[0]!;
const group = async (values: Partial<typeof classSessions.$inferInsert> = {}) => (await db.insert(classSessions).values({ classId: TEST_COACH_CLASS_ID, branchId: TEST_BRANCH_ID, instructorId: coach,
  sessionDate: lastDay, startTime: '20:00', endTime: '21:00', maxCapacity: 5, ...values }).returning())[0]!;
const generate = async (period = last, id = coach) => {
  expect((await api.post('/api/payroll/generate', { period, employee_ids: [id] })).status).toBe(200);
  return (await db.select().from(salaryRecords).where(and(eq(salaryRecords.employeeId, id), eq(salaryRecords.period, period))))[0]!;
};
const approve = async (id: string) => {
  const res = await api.post(`/api/payroll/salary-records/${id}/approve`, {});
  return [res.status, (await res.json()).error];
};
const approved = [200, undefined];

it('waits for a PT lesson of the last evening, then asks for a recalculation that pays it', async () => {
  const lesson = await pt();
  const slip = await generate();
  expect(slip.bonus).toBe('0.00');
  expect(await approve(slip.id)).toEqual([409, UNMARKED]);
  const marked = await db.transaction(tx => markPtAttendance(tx, lesson.id, { coachId: coach, attended: true, now: new Date(lastDay + 'T23:10:00+08:00') }));
  expect(marked.ok).toBe(true);
  expect(await approve(slip.id)).toEqual([409, STALE]);
  expect((await generate()).bonus).toBe('300.00');
  expect(await approve(slip.id)).toEqual(approved);
});

it('waits for a group class without bookings, also one that ends after midnight', async () => {
  const { id } = await group({ startTime: '23:30', endTime: '00:30' });
  const slip = await generate();
  expect(await approve(slip.id)).toEqual([409, UNMARKED]);
  await db.update(classSessions).set({ sessionStatus: 'COMPLETED' }).where(eq(classSessions.id, id));
  expect((await generate()).bonus).toBe('500.00');
  expect(await approve(slip.id)).toEqual(approved);
});

it('says so before asking for a recalculation', async () => {
  const slip = await generate();
  await pt({ status: 'COMPLETED', countDeducted: true, startTime: '10:00', endTime: '11:00' });
  expect(await approve(slip.id)).toEqual([409, STALE]);
  await pt();
  expect(await approve(slip.id)).toEqual([409, UNMARKED]);
});

it('names an earlier month that has to be approved first', async () => {
  const before = addMonths(last + '-01', -1).slice(0, 7);
  expect((await api.patch('/api/tenant/settings', { system: { payrollSettings: { commissionPercent: 2.5, commissionStartDate: before + '-01' } } })).status).toBe(200);
  await db.update(contracts).set({ salesPersonId: coach }).where(eq(contracts.id, TEST_CONTRACT_ID));
  await db.insert(payments).values({ tenantId, branchId: TEST_BRANCH_ID, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID, paymentMethod: 'CASH', amount: '4000', paymentDate: new Date(before + '-10T12:00:00+08:00') });
  await pt();
  expect(await approve((await generate()).id)).toEqual([409, `請先核准 ${before} 的薪資單：該月有佣金異動，佣金需依月份順序核准`]);
});

it('counts lessons in every branch of the gym', async () => {
  for (const add of [pt, group]) {
    const { id } = await add({ branchId: otherBranch });
    const slip = await generate();
    expect(await approve(slip.id)).toEqual([409, UNMARKED]);
    await db.delete(ptSessions).where(eq(ptSessions.id, id));
    await db.delete(classSessions).where(eq(classSessions.id, id));
  }
});

it('ignores other months, coaches and gyms, and cancelled lessons', async () => {
  const twoMonthsAgo = addMonths(month + '-01', -2).slice(0, 7) + '-28';
  for (const sessionDate of [twoMonthsAgo, month + '-01']) { await pt({ sessionDate, startTime: '00:00', endTime: '01:00' }); await group({ sessionDate, startTime: '00:00', endTime: '01:00' }); }
  await pt({ coachId: otherCoach });
  await group({ instructorId: otherCoach });
  await pt({ status: 'CANCELLED' });
  await group({ sessionStatus: 'CANCELLED', startTime: '18:00', endTime: '19:00' });
  await pt({ tenantId: TEST_TENANT_B_ID, startTime: '08:00', endTime: '09:00' });
  await group({ branchId: TEST_BRANCH_B_ID });
  expect(await approve((await generate()).id)).toEqual(approved);
});

it('blocks from the minute a lesson starts', async () => {
  const slip = await generate(month);
  const later = [await pt({ sessionDate: today, startTime: '12:01', endTime: '13:01' }), await group({ sessionDate: today, startTime: '12:01', endTime: '13:01' })];
  await pt({ sessionDate: addDays(today, 1), startTime: '08:00', endTime: '09:00' });
  expect(await approve(slip.id)).toEqual(approved);
  await db.update(salaryRecords).set({ status: 'PENDING' }).where(eq(salaryRecords.id, slip.id));
  vi.setSystemTime(new Date(today + 'T12:01:00+08:00'));
  expect(await approve(slip.id)).toEqual([409, UNMARKED]);
  await db.delete(ptSessions).where(eq(ptSessions.id, later[0]!.id));
  expect(await approve(slip.id)).toEqual([409, UNMARKED]);
  await db.delete(classSessions).where(eq(classSessions.id, later[1]!.id));
  expect(await approve(slip.id)).toEqual(approved);
});

it('approves the rest of a batch', async () => {
  await pt();
  const [blocked, ready] = [await generate(), await generate(last, otherCoach)];
  const res = await api.post('/api/payroll/batch-approve', { ids: [blocked.id, ready.id] });
  expect((await res.json()).data).toMatchObject({ approved_count: 1, skipped: [{ id: blocked.id, period: last, reason: UNMARKED }] });
  const rows = await db.select({ id: salaryRecords.id, status: salaryRecords.status }).from(salaryRecords).where(eq(salaryRecords.tenantId, tenantId));
  expect(Object.fromEntries(rows.map(row => [row.id, row.status]))).toEqual({ [blocked.id]: 'PENDING', [ready.id]: 'APPROVED' });
});

// Months end inside the default 24-hour roll call window. Saving any setting stores all of them, so the window is taken out again.
const useDefaultWindow = () => db.update(tenants).set({ settings: sql`${tenants.settings} #- '{system,bookingSettings,attendanceCloseHours}'` }).where(eq(tenants.id, tenantId));
const at = async (day: string, time: string) => {
  vi.setSystemTime(new Date(`${day}T${time}+08:00`));
  api = createAuthClient(await getAuthToken());
};
const firstDay = month + '-01';
const coachPost = async (path: string, body: object = {}) => {
  const res = await coachRequest(path, { method: 'POST', body: JSON.stringify(body) });
  return [res.status, (await res.json()).error];
};
const closeOverdue = async () => { await closeOverduePtSessions(new Date()); await closeOverdueClasses(new Date()); };
const ptEvening = async () => {
  const { id } = await pt({ startTime: '21:30', endTime: '22:30' });
  return { mark: () => coachPost(`/api/coach/pt/sessions/${id}/attendance`, { attended: true }), finish: async () => {} };
};
const groupEvening = async () => {
  const { id } = await group({ currentCount: 1 });
  const [booking] = await db.insert(bookings).values({ sessionId: id, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID }).returning();
  return { mark: () => coachPost(`/api/coach/classes/${booking!.id}/attendance`, { attended: true }),
    // A class counts as marked once the coach completes it, not when the last booking is.
    finish: async () => {
      expect(await approve((await generate()).id)).toEqual([409, UNMARKED]);
      expect(await coachPost(`/api/coach/classes/${id}/complete`)).toEqual([200, undefined]);
    } };
};

it.each([['PT lesson', ptEvening, '22:29:59', '300.00'], ['group class', groupEvening, '20:59:59', '500.00']])(
  'pays a %s of the last evening that the coach marks on the 1st', async (_, create, lastSecond, bonus) => {
    await useDefaultWindow();
    await at(firstDay, '08:00:00');
    const { mark, finish } = await create();
    const slip = await generate();
    expect(slip.bonus).toBe('0.00');
    expect(await approve(slip.id)).toEqual([409, UNMARKED]);
    await at(firstDay, lastSecond);
    expect(await mark()).toEqual([200, undefined]);
    await finish();
    expect(await approve(slip.id)).toEqual([409, STALE]);
    expect((await generate()).bonus).toBe(bonus);
    expect(await approve(slip.id)).toEqual(approved);
  });

// A PT lesson closed as an uncharged no-show pays nothing; a group class pays per class held, so it needs a recalculation.
it.each([['PT lesson', ptEvening, '22:29:59', '22:30:00', '0.00'], ['group class', groupEvening, '20:59:59', '21:00:00', '500.00']])(
  'stops waiting for a %s nobody marked once the cron has closed it', async (_, create, lastSecond, deadline, bonus) => {
    await useDefaultWindow();
    await at(firstDay, '08:00:00');
    const { mark } = await create();
    const slip = await generate();
    await at(firstDay, lastSecond);
    await closeOverdue();
    expect(await approve(slip.id)).toEqual([409, UNMARKED]);
    await at(firstDay, deadline);
    expect((await mark())[0]).toBe(400);
    expect(await approve(slip.id)).toEqual([409, UNMARKED]);
    await closeOverdue();
    if (bonus !== slip.bonus) {
      expect(await approve(slip.id)).toEqual([409, STALE]);
      expect((await generate()).bonus).toBe(bonus);
    }
    expect(await approve(slip.id)).toEqual(approved);
  });
