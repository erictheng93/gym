import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { db, auditLogs, branches, classSessions, contractLogs, contracts, employeeBranches, employees, jobTitles, leaveRequests, members, payments, promotionRecords, ptSessions, salaryRecords } from '../src/db/index.js';
import { addMonths, localToday } from '../src/utils/report-dates.js';
import { markPtAttendance } from '../src/services/personal-training.js';
import { baseSalaryFor } from '../src/services/payroll-base.js';
import { createCoachTestFixtures, cleanupCoachTestFixtures, createAuthClient, getAuthToken,
  TEST_COUNT_PLAN_ID, TEST_TENANT_ID, TEST_MEMBER_ID, TEST_CONTRACT_ID, TEST_BRANCH_ID, TEST_COACH_SESSION_ID,
  TEST_COACH_EMPLOYEE_ID, TEST_COACH_JOB_TITLE_ID, TEST_EMPLOYEE_ID, TEST_EMPLOYEE_B_ID } from './helpers.js';

const senior = crypto.randomUUID();
const coach = TEST_COACH_EMPLOYEE_ID;
const identity = { tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID };
const month = localToday().slice(0, 7);
const last = addMonths(month + '-01', -1).slice(0, 7);
const first = addMonths(last + '-01', -1).slice(0, 7);
let api: ReturnType<typeof createAuthClient>;
beforeEach(async () => {
  await createCoachTestFixtures();
  api = createAuthClient(await getAuthToken());
  // The fixtures hire everyone today; these tests pay earlier months
  await db.update(employees).set({ hireDate: '2020-01-01' });
});
afterEach(async () => {
  await db.delete(salaryRecords).where(eq(salaryRecords.tenantId, TEST_TENANT_ID));
  await db.delete(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
  await db.delete(ptSessions).where(eq(ptSessions.coachId, coach));
  await db.update(contracts).set({ salesPersonId: null }).where(eq(contracts.id, TEST_CONTRACT_ID));
  await db.delete(promotionRecords).where(eq(promotionRecords.employeeId, coach));
  await db.update(employees).set({ jobTitleId: TEST_COACH_JOB_TITLE_ID }).where(eq(employees.id, coach));
  await db.delete(jobTitles).where(eq(jobTitles.id, senior));
  await cleanupCoachTestFixtures();
});

async function generate(period: string, id = coach) {
  expect((await api.post('/api/payroll/generate', { period, employee_ids: [id] })).status).toBe(200);
  const [row] = await db.select().from(salaryRecords).where(and(eq(salaryRecords.employeeId, id), eq(salaryRecords.period, period)));
  return row;
}

async function bookPair(deductNoShow = false) {
  expect((await api.patch('/api/tenant/settings', { system: {
    payrollSettings: { coachBonus: 300 }, bookingSettings: { deductNoShow },
  } })).status).toBe(200);
  const sessionDate = localToday();
  const partnerId = crypto.randomUUID();
  const contractId = crypto.randomUUID();
  const { branchId, tenantId } = identity;
  await db.insert(members).values({ id: partnerId, branchId, tenantId, fullName: 'Partner',
    memberCode: 'PT-PAIR', phone: '0912123001', joinDate: sessionDate });
  const pack = { planId: TEST_COUNT_PLAN_ID, remainingCounts: 5, soldCounts: 5 };
  await db.update(contracts).set(pack).where(eq(contracts.id, TEST_CONTRACT_ID));
  const endDate = addMonths(sessionDate, 1);
  await db.insert(contracts).values({ ...pack, id: contractId, branchId, tenantId, memberId: partnerId, contractNo: 'PT-PAIR',
    status: 'ACTIVE', startDate: sessionDate, endDate, originalEndDate: endDate, totalAmount: '1000' });
  const pair = { ...identity, coachId: coach, bookedBy: 'COACH' as const, sessionDate,
    startTime: '13:00', endTime: '14:00', groupSize: 2, groupId: crypto.randomUUID() };
  const seats = await db.insert(ptSessions).values([pair, { ...pair, memberId: partnerId, contractId }]).returning();
  return async (index: number, attended: boolean) => {
    const result = await db.transaction(tx => markPtAttendance(tx, seats[index]!.id, {
      coachId: coach, attended, reason: '點名更正', now: new Date(sessionDate + 'T13:00:00+08:00'),
    }));
    expect(result.ok).toBe(true);
  };
}

it('pays one PT bonus for two attendees, plus one for each individual lesson', async () => {
  const mark = await bookPair();
  await mark(0, true);
  await mark(1, true);
  expect((await generate(month)).bonus).toBe('300.00');
  await db.insert(ptSessions).values([14, 15].map(hour => ({ ...identity, coachId: coach, bookedBy: 'COACH' as const,
    sessionDate: localToday(), startTime: hour + ':00', endTime: (hour + 1) + ':00', status: 'COMPLETED' as const, countDeducted: true })));
  expect((await generate(month)).bonus).toBe('900.00');
});

it('pays while either seat is charged and removes the bonus after the only attendee is corrected', async () => {
  const mark = await bookPair();
  await mark(0, false);
  await mark(1, true);
  expect((await generate(month)).bonus).toBe('300.00');
  await mark(1, false);
  expect((await generate(month)).bonus).toBe('0.00');
});

it('pays once for a pair of charged no-shows', async () => {
  const mark = await bookPair(true);
  await mark(0, false);
  await mark(1, false);
  expect((await generate(month)).bonus).toBe('300.00');
});

it('counts a visiting coach’s group and PT once each and debits one PT credit', async () => {
  const other = crypto.randomUUID();
  await db.insert(branches).values({ id: other, tenantId: TEST_TENANT_ID, name: 'Other', code: 'OTHER' });
  await db.insert(employeeBranches).values({ tenantId: TEST_TENANT_ID, employeeId: coach, otherBranchId: other, canTeach: true });
  expect((await api.patch('/api/tenant/settings', {
    system: { payrollSettings: { coachBonus: 300, groupBonus: 600 } },
  })).status).toBe(200);
  await db.update(contracts).set({ planId: TEST_COUNT_PLAN_ID, remainingCounts: 5 }).where(eq(contracts.id, TEST_CONTRACT_ID));
  await db.update(classSessions).set({ branchId: other, sessionStatus: 'COMPLETED', currentCount: 1 })
    .where(eq(classSessions.id, TEST_COACH_SESSION_ID));
  const [pt] = await db.insert(ptSessions).values({ ...identity, branchId: other, coachId: coach, bookedBy: 'MEMBER',
    sessionDate: localToday(), startTime: '13:00', endTime: '14:00' }).returning();
  const mark = await db.transaction(tx => markPtAttendance(tx, pt!.id, {
    coachId: coach, attended: true, now: new Date(pt!.sessionDate + 'T13:00:00+08:00'),
  }));
  expect(mark.ok).toBe(true);
  const [contract] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
  expect(contract!.remainingCounts).toBe(4);
  expect(await db.select().from(contractLogs).where(eq(contractLogs.contractId, TEST_CONTRACT_ID))).toMatchObject([{ branchId: other }]);
  expect((await generate(month)).bonus).toBe('900.00');
});

it('pays only charged PT and completed groups, carries refund debt and keeps manual changes and approvals', async () => {
  const settings = { coachBonus: 300, seniorCoachBonus: 500, groupBonus: 600, commissionPercent: 2.5, commissionStartDate: first + '-01' };
  expect((await api.patch('/api/tenant/settings', { system: { payrollSettings: settings } })).status).toBe(200);
  await db.update(employees).set({ basicSalary: '31000' }).where(eq(employees.id, coach));
  const contractPath = '/api/contracts/' + TEST_CONTRACT_ID;
  expect((await api.patch(contractPath, { salesPersonId: TEST_EMPLOYEE_B_ID })).status).toBe(400);
  expect((await api.patch(contractPath, { salesPersonId: coach })).status).toBe(200);
  await db.update(classSessions).set({ sessionStatus: 'COMPLETED', currentCount: 10 }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
  const statuses = ['COMPLETED', 'NO_SHOW', 'NO_SHOW', 'CANCELLED'] as const;
  await db.insert(ptSessions).values(statuses.map((status, i) => ({ ...identity, status, coachId: coach, bookedBy: 'MEMBER' as const,
    sessionDate: month + (i ? '-20' : '-10'), startTime: (10 + i) + ':00', endTime: (11 + i) + ':00', countDeducted: i < 2 })));
  const payment = { ...identity, paymentMethod: 'CASH' as const };
  await db.insert(payments).values({ ...payment, amount: '800', paymentDate: new Date(first + '-10T10:00:00+08:00') });
  await db.update(salaryRecords).set({ status: 'PAID' }).where(eq(salaryRecords.id, (await generate(first)).id));
  await db.insert(payments).values([
    { ...payment, type: 'REFUND', amount: '800', paymentDate: new Date(last + '-22T10:00:00+08:00') },
    { ...payment, type: 'INCOME', amount: '2000', paymentDate: new Date(month + '-01T00:01:00+08:00') },
    { ...payment, type: 'INCOME', amount: '1000', status: 'VOIDED' },
  ]);
  const previous = await generate(last);
  expect(previous).toMatchObject({ commission: '0.00', commissionCarry: '20.00' });
  await db.update(salaryRecords).set({ status: 'PAID' }).where(eq(salaryRecords.id, previous.id));
  const row = await generate(month);
  expect(row).toMatchObject({ bonus: '1200.00', commission: '30.00', netSalary: '32230.00', commissionCarry: '0.00' });
  await db.insert(jobTitles).values({ id: senior, code: 'SRCOACH', name: 'Senior', tenantId: TEST_TENANT_ID });
  await db.insert(promotionRecords).values({ employeeId: coach, tenantId: TEST_TENANT_ID, type: 'PROMOTION',
    fromJobTitleId: TEST_COACH_JOB_TITLE_ID, toJobTitleId: senior, effectiveDate: month + '-15' });
  await db.update(employees).set({ jobTitleId: senior }).where(eq(employees.id, coach));
  expect((await generate(month)).bonus).toBe('1400.00');
  expect((await api.patch('/api/payroll/salary-records/' + row.id, { bonus: 2000, commission: 45 })).status).toBe(200);
  await db.insert(payments).values({ ...payment, type: 'INCOME', amount: '1000' });
  expect(await generate(month)).toMatchObject({ calculatedCommission: '55.00', bonus: '2000.00', commission: '45.00', netSalary: '33045.00' });
  await api.patch('/api/tenant/settings', { system: { payrollSettings: {
    commissionPercent: 0, groupBonus: 0, coachBonus: 0, seniorCoachBonus: 0,
  } } });
  expect(await generate(month)).toMatchObject({ commission: '45.00', bonus: '2000.00', netSalary: '33045.00' });
  await api.patch('/api/tenant/settings', { system: { payrollSettings: settings } });
  await generate(month);
  await db.update(salaryRecords).set({ status: 'APPROVED' }).where(eq(salaryRecords.id, row.id));
  await db.update(contracts).set({ salesPersonId: TEST_EMPLOYEE_ID }).where(eq(contracts.id, TEST_CONTRACT_ID));
  expect((await generate(month, TEST_EMPLOYEE_ID)).commission).toBe('0.00');
  await db.insert(payments).values([0, 1].map(() => ({ ...payment, amount: '0.20' })));
  expect((await generate(month, TEST_EMPLOYEE_ID)).commission).toBe('0.02');
  expect(await generate(month)).toMatchObject({ status: 'APPROVED', calculatedCommission: '55.00' });
  expect(await generate(last)).toMatchObject({ status: 'PAID', commissionCarry: '20.00' });
});

async function configure(commissionPercent: number, commissionStartDate?: string) {
  const res = await api.patch('/api/tenant/settings', { system: { payrollSettings: {
    commissionPercent, commissionStartDate, groupBonus: commissionPercent ? 500 : 0,
  } } });
  expect(res.status).toBe(200);
  await db.update(contracts).set({ salesPersonId: coach }).where(eq(contracts.id, TEST_CONTRACT_ID));
  return (await res.json()).data.settings.system.payrollSettings.commissionStartDate;
}

const payment = { ...identity, paymentMethod: 'CASH' as const };
const previousDate = new Date(last + '-10T12:00:00+08:00');

it('starts in the first enabled month, ignores old activity and clears only automatic values at zero', async () => {
  expect(await configure(5)).toBe(month + '-01');
  await db.insert(payments).values([
    { ...payment, amount: '800', paymentDate: previousDate },
    { ...payment, amount: '1000', paymentDate: previousDate, type: 'REFUND' },
    { ...payment, amount: '1000' },
  ]);
  await db.update(classSessions).set({ sessionStatus: 'COMPLETED', currentCount: 0 }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
  const row = await generate(month);
  expect(row).toMatchObject({ commission: '50.00', bonus: '500.00' });
  await configure(10);
  expect((await generate(month)).commission).toBe('50.00');
  expect(await configure(0)).toBe(month + '-01');
  expect(await generate(month)).toMatchObject({ commission: '0.00', bonus: '0.00', netSalary: row.baseSalary });
});

it('excludes pre-cutoff receipts, unpaid requests and receipts completed without a seller', async () => {
  await configure(5, month + '-02');
  const before = new Date(month + '-01T23:59:59+08:00');
  const after = new Date(month + '-02T00:00:00+08:00');
  await db.insert(payments).values({ ...payment, paymentDate: before, amount: '500' });
  await db.update(contracts).set({ salesPersonId: null }).where(eq(contracts.id, TEST_CONTRACT_ID));
  await db.insert(payments).values({ ...payment, paymentDate: after, amount: '200' });
  const [request] = await db.insert(payments).values({ ...payment, paymentDate: after, status: 'PENDING', amount: '100' }).returning();
  await db.update(contracts).set({ salesPersonId: coach }).where(eq(contracts.id, TEST_CONTRACT_ID));
  expect((await generate(month)).commission).toBe('0.00');
  await db.update(payments).set({ status: 'COMPLETED' }).where(eq(payments.id, request.id));
  expect((await generate(month)).commission).toBe('5.00');
});

it('posts late income and refunds once to the next open payroll using the original rate, even after resignation', async () => {
  await configure(5, first + '-01');
  const closed = await generate(first);
  await db.update(salaryRecords).set({ status: 'PAID' }).where(eq(salaryRecords.id, closed.id));
  const approved = await generate(last);
  await db.update(salaryRecords).set({ status: 'APPROVED' }).where(eq(salaryRecords.id, approved.id));
  await configure(10);
  await db.update(employees).set({ status: 'RESIGNED', basicSalary: '30000', resignDate: last + '-28' }).where(eq(employees.id, coach));
  await db.insert(payments).values([
    { ...payment, amount: '1000', paymentDate: new Date(first + '-10T12:00:00+08:00') },
    { ...payment, amount: '300', type: 'REFUND', paymentDate: previousDate },
    { ...payment, amount: '50' },
  ]);
  for (let i = 0; i < 2; i++) {
    expect(await generate(month)).toMatchObject({ baseSalary: '0.00', commission: '40.00', netSalary: '40.00' });
  }
  expect(await generate(first)).toMatchObject({ status: 'PAID', commission: '0.00' });
  expect(await generate(last)).toMatchObject({ status: 'APPROVED', commission: '0.00' });
});

it('pays a lesson taught between a mistaken promotion and its undo at the real title', async () => {
  expect((await api.patch('/api/tenant/settings', { system: { payrollSettings: { coachBonus: 300, seniorCoachBonus: 500, groupBonus: 0, commissionPercent: 0 } } })).status).toBe(200);
  await db.insert(jobTitles).values({ id: senior, code: 'SRCOACH', name: 'Senior', tenantId: TEST_TENANT_ID });
  await db.insert(ptSessions).values({ ...identity, status: 'COMPLETED', coachId: coach, bookedBy: 'MEMBER', sessionDate: last + '-10', startTime: '10:00', endTime: '11:00', countDeducted: true });
  const promotion = crypto.randomUUID();
  const change = { tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, resourceType: 'employees', resourceId: coach, action: 'update' as const, actorType: 'staff' };
  await db.insert(auditLogs).values([
    { ...change, operationId: promotion, oldValues: { job_title_id: TEST_COACH_JOB_TITLE_ID }, newValues: { job_title_id: senior }, createdAt: new Date(last + '-05T12:00:00+08:00') },
    { ...change, operationId: crypto.randomUUID(), revertsOperationId: promotion, oldValues: { job_title_id: senior }, newValues: { job_title_id: TEST_COACH_JOB_TITLE_ID }, createdAt: new Date(last + '-15T12:00:00+08:00') },
  ]);
  expect((await generate(last)).bonus).toBe('300.00');
});

const bare = { branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, period: month, baseSalary: '0', netSalary: '0' };

it('pays no base before the hire month, and only refreshes a slip that already exists there', async () => {
  await db.update(employees).set({ basicSalary: '31000', hireDate: month + '-01' }).where(eq(employees.id, coach));
  expect(await generate(last)).toBeUndefined();
  await db.insert(salaryRecords).values({ ...bare, employeeId: coach, period: last, baseSalary: '31000', netSalary: '31000' });
  expect(await generate(last)).toMatchObject({ baseSalary: '0.00', netSalary: '0.00' });
  expect(await generate(month)).toMatchObject({ baseSalary: '31000.00' });
});

it('pays the hire month by calendar days employed, and takes personal leave off at the full daily rate', async () => {
  const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  await db.update(employees).set({ basicSalary: '30000', hireDate: month + '-16' }).where(eq(employees.id, coach));
  const day = new Date(month + '-20T00:00:00+08:00');
  await db.insert(leaveRequests).values({ employeeId: coach, leaveType: 'PERSONAL', startDate: day, endDate: day, leaveStatus: 'APPROVED' });
  try {
    expect(await generate(month)).toMatchObject({ baseSalary: Math.round(30000 * (days - 15) / days).toFixed(2), deductions: '1000.00' });
  } finally {
    await db.delete(leaveRequests).where(eq(leaveRequests.employeeId, coach));
  }
});

it('counts both ends when someone is hired and resigns in the same month', () => {
  const emp = { status: 'RESIGNED', basicSalary: '30000', hireDate: '2026-11-11', resignedOn: '2026-11-20' };
  expect(['2026-10', '2026-11', '2026-12'].map(period => baseSalaryFor(emp, period))).toEqual([0, 10000, 0]);
  expect(baseSalaryFor({ ...emp, status: 'ACTIVE', resignedOn: null }, '2026-11')).toBe(20000);
  // Only a prorated month is rounded to whole dollars
  expect(baseSalaryFor({ ...emp, status: 'ACTIVE', resignedOn: null, basicSalary: '30000.25' }, '2026-12')).toBe(30000.25);
});

it('never turns deductions negative when a leave is cancelled after they were lowered by hand', async () => {
  await db.update(employees).set({ basicSalary: '30000' }).where(eq(employees.id, coach));
  const day = new Date(month + '-01T00:00:00+08:00');
  await db.insert(leaveRequests).values({ employeeId: coach, leaveType: 'PERSONAL', startDate: day, endDate: day, leaveStatus: 'APPROVED' });
  try {
    const row = await generate(month);
    expect(row.deductions).toBe('1000.00');
    expect((await api.patch('/api/payroll/salary-records/' + row.id, { deductions: 0 })).status).toBe(200);
  } finally {
    await db.delete(leaveRequests).where(eq(leaveRequests.employeeId, coach));
  }
  expect(await generate(month)).toMatchObject({ deductions: '0.00', netSalary: '30000.00' });
});

it('refreshes the pending slip of an employee on leave without creating new ones', async () => {
  await db.update(employees).set({ basicSalary: '30000' }).where(eq(employees.id, coach));
  await db.insert(salaryRecords).values({ ...bare, employeeId: coach });
  await db.update(employees).set({ status: 'LEAVE' }).where(eq(employees.id, coach));
  try {
    expect(await generate(month)).toMatchObject({ baseSalary: '30000.00' });
    expect(await generate(last)).toBeUndefined();
  } finally {
    await db.update(employees).set({ status: 'ACTIVE' }).where(eq(employees.id, coach));
  }
});

it('batch approval locks one period in employee order, as generation does, so they cannot deadlock', async () => {
  const other = crypto.randomUUID();
  await db.insert(employees).values({ id: other, fullName: 'Lock Order', employeeCode: 'LOCK-1', branchId: TEST_BRANCH_ID,
    jobTitleId: TEST_COACH_JOB_TITLE_ID, employmentType: 'FULL_TIME', hireDate: first + '-01' });
  try {
    const [low, high] = [coach, other].sort();
    // Stored in the opposite order to the employee ids
    const ids: string[] = [];
    for (const employeeId of [high, low]) ids.push((await db.insert(salaryRecords).values({ ...bare, employeeId }).returning())[0]!.id);
    const lock = (employeeId: string) => sql`select pg_backend_pid() as pid from salary_records where employee_id=${employeeId} for update nowait`;
    let approval!: ReturnType<typeof api.post>;
    await db.transaction(async holder => {
      const [{ pid }] = await holder.execute(lock(low!));
      approval = api.post('/api/payroll/batch-approve', { ids });
      await vi.waitFor(async () => {
        const [waiter] = await db.execute(sql`select 1 from pg_locks where not granted and ${pid}::int = any(pg_blocking_pids(pid))`);
        expect(waiter).toBeDefined();
      }, { timeout: 5000 });
      // Waiting for the first employee, it must not already hold the second
      await db.transaction(async tx => { expect(await tx.execute(lock(high!))).toHaveLength(1); });
    });
    expect((await approval).status).toBe(200);
  } finally {
    await db.delete(salaryRecords).where(eq(salaryRecords.employeeId, other));
    await db.delete(employees).where(eq(employees.id, other));
  }
});

it('approves with only one pool connection free', async () => {
  // Today's fixture class has no result yet: approval would stop before the recalculation this test is about
  await db.update(classSessions).set({ sessionStatus: 'CANCELLED' }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
  const row = await generate(month);
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  let held = 0;
  const holders = Array.from({ length: (Number(process.env.DB_MAX_CONNECTIONS) || 20) - 1 }, () =>
    db.transaction(async tx => { await tx.execute(sql`select 1`); held++; await released; }));
  let approval: ReturnType<typeof api.post> | undefined;
  try {
    await vi.waitFor(() => expect(held).toBe(holders.length), { timeout: 5000 });
    approval = api.post('/api/payroll/batch-approve', { ids: [row.id] });
    const result = await Promise.race([approval, new Promise<null>(resolve => setTimeout(() => resolve(null), 3000))]);
    expect(result?.status).toBe(200);
  } finally {
    release();
    await Promise.all([...holders, approval]);
  }
});
