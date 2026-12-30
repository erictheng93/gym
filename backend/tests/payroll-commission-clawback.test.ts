import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, auditLogs, classSessions, contracts, employees, payments, ptSessions, salaryRecords } from '../src/db/index.js';
import { addMonths, localToday } from '../src/utils/report-dates.js';
import { createCoachTestFixtures, cleanupCoachTestFixtures, createAuthClient, getAuthToken,
  TEST_TENANT_ID, TEST_MEMBER_ID, TEST_CONTRACT_ID, TEST_BRANCH_ID, TEST_COACH_SESSION_ID, TEST_COACH_EMPLOYEE_ID, TEST_EMPLOYEE_ID, TEST_JOB_TITLE_ID } from './helpers.js';

// Audit r12 numbers at 2.5 %: the current month and the two before it (the payroll window).
const coach = TEST_COACH_EMPLOYEE_ID;
const seller = TEST_EMPLOYEE_ID;
const identity = { tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID };
const payment = { ...identity, paymentMethod: 'CASH' as const };
const month = localToday().slice(0, 7);
const last = addMonths(month + '-01', -1).slice(0, 7);
const first = addMonths(last + '-01', -1).slice(0, 7);
const before = addMonths(first + '-01', -1).slice(0, 7);
const at = (day: string) => new Date(day + 'T12:00:00+08:00');
let api: ReturnType<typeof createAuthClient>;

beforeEach(async () => {
  await createCoachTestFixtures();
  // Today's fixture class has no result yet and would hold back this month's slip
  await db.update(classSessions).set({ sessionStatus: 'CANCELLED' }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
  // The fixtures hire everyone today; these tests pay earlier months
  await db.update(employees).set({ hireDate: '2020-01-01' });
  api = createAuthClient(await getAuthToken());
});
afterEach(async () => {
  await db.delete(salaryRecords).where(eq(salaryRecords.tenantId, TEST_TENANT_ID));
  await db.delete(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
  await db.delete(ptSessions).where(eq(ptSessions.coachId, coach));
  await db.update(contracts).set({ salesPersonId: null }).where(eq(contracts.id, TEST_CONTRACT_ID));
  await cleanupCoachTestFixtures();
});

async function configure(commissionStartDate: string, coachBonus = 0) {
  const res = await api.patch('/api/tenant/settings', { system: { payrollSettings: {
    commissionPercent: 2.5, commissionStartDate, coachBonus, seniorCoachBonus: 0, groupBonus: 0,
  } } });
  expect(res.status).toBe(200);
  await db.update(contracts).set({ salesPersonId: coach }).where(eq(contracts.id, TEST_CONTRACT_ID));
}

async function generate(period: string, id = coach) {
  expect((await api.post('/api/payroll/generate', { period, employee_ids: [id] })).status).toBe(200);
  const [row] = await db.select().from(salaryRecords).where(and(eq(salaryRecords.employeeId, id), eq(salaryRecords.period, period)));
  return row;
}

const approve = (id: string) => api.post(`/api/payroll/salary-records/${id}/approve`, {});

it('N1: refuses to approve a slip whose payments changed after generation, until it is recalculated', async () => {
  await configure(first + '-01');
  await db.insert(payments).values({ ...payment, amount: '4000', paymentDate: at(last + '-05') });
  const slip = await generate(last);
  expect(slip.commission).toBe('100.00');
  await db.insert(payments).values({ ...payment, amount: '2000', paymentDate: at(last + '-20') });

  const refused = await approve(slip.id);
  expect(refused.status).toBe(409);
  expect((await refused.json()).error).toContain('重新計算');
  const batch = await (await api.post('/api/payroll/batch-approve', { ids: [slip.id] })).json();
  expect(batch.data).toMatchObject({ approved_count: 0, skipped: [{ id: slip.id, period: last }] });

  expect((await generate(last)).commission).toBe('150.00');
  // A manual adjustment alone does not block approval
  expect((await api.patch('/api/payroll/salary-records/' + slip.id, { bonus: 10 })).status).toBe(200);
  expect((await approve(slip.id)).status).toBe(200);
  expect(await generate(last)).toMatchObject({ status: 'APPROVED', commission: '150.00' });
});

it('N2: claws a refund back from whoever was paid for the receipts it consumes, newest first', async () => {
  await configure(first + '-01');
  await db.insert(payments).values({ ...payment, amount: '3000', paymentDate: at(last + '-10') });
  expect((await approve((await generate(last)).id)).status).toBe(200);
  await db.update(contracts).set({ salesPersonId: seller }).where(eq(contracts.id, TEST_CONTRACT_ID));
  await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '1500', paymentDate: at(month + '-01') });
  await db.insert(payments).values({ ...payment, amount: '1000', paymentDate: at(month + '-02') });
  expect(await generate(month)).toMatchObject({ commission: '0.00', commissionCarry: '37.50' });
  expect(await generate(month, seller)).toMatchObject({ commission: '25.00', commissionCarry: '0.00' });

  // Consumes the seller's 1000 first, then 500 of what is left of the coach's receipt
  await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '1500', paymentDate: at(month + '-03') });
  expect(await generate(month)).toMatchObject({ commission: '0.00', commissionCarry: '50.00' });
  expect(await generate(month, seller)).toMatchObject({ commission: '0.00', commissionCarry: '0.00' });
});

it('N3: never claws back a refund of money received before the start date', async () => {
  await configure(last + '-01');
  await db.insert(payments).values([
    { ...payment, amount: '5000', paymentDate: at(first + '-10') },
    { ...payment, type: 'REFUND', amount: '2000', paymentDate: at(last + '-20') },
    { ...payment, amount: '3000', paymentDate: at(last + '-25') },
  ]);
  expect(await generate(last)).toMatchObject({ commission: '75.00', commissionCarry: '0.00' });
});

it('N5: claws a void back once in the next open month when its month is approved, else it just drops out', async () => {
  await configure(first + '-01');
  const [paid] = await db.insert(payments).values({ ...payment, amount: '4000', paymentDate: at(last + '-05') }).returning();
  expect((await approve((await generate(last)).id)).status).toBe(200);
  await db.update(payments).set({ status: 'VOIDED' }).where(eq(payments.id, paid.id));
  for (let i = 0; i < 2; i++) expect(await generate(month)).toMatchObject({ commission: '0.00', commissionCarry: '100.00' });
  expect(await generate(last)).toMatchObject({ status: 'APPROVED', commission: '100.00' });

  const [open] = await db.insert(payments).values({ ...payment, amount: '2000', paymentDate: at(month + '-02') }).returning();
  expect((await generate(month)).commissionCarry).toBe('50.00');
  await db.update(payments).set({ status: 'VOIDED' }).where(eq(payments.id, open.id));
  expect((await generate(month)).commissionCarry).toBe('100.00');
});

it('N4: completes two payments of one contract concurrently without a deadlock', async () => {
  await configure(first + '-01');
  const pending = await db.insert(payments).values([0, 1].map(() => ({ ...payment, amount: '100', status: 'PENDING' as const }))).returning();
  let started = 0;
  let release!: () => void;
  const bothUpdated = new Promise<void>(resolve => { release = resolve; });
  // As the gateway webhook: complete the payment, then lock the contract to recalculate it
  await Promise.all(pending.map(row => db.transaction(async tx => {
    await tx.update(payments).set({ status: 'COMPLETED' }).where(eq(payments.id, row.id));
    if (++started === 2) release();
    await bothUpdated;
    await tx.select({ id: contracts.id }).from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID)).for('update');
  })));
  const rows = await db.select().from(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
  expect(rows.map(row => [row.status, row.commissionEmployeeId])).toEqual([['COMPLETED', coach], ['COMPLETED', coach]]);
});

it('F8: keeps a manually entered commission even when it equals the calculation', async () => {
  await configure(first + '-01');
  await db.insert(payments).values({ ...payment, amount: '3000', paymentDate: at(month + '-02') });
  const slip = await generate(month);
  expect(slip.commission).toBe('75.00');
  expect((await api.patch('/api/payroll/salary-records/' + slip.id, { commission: 75 })).status).toBe(200);
  await db.insert(payments).values({ ...payment, amount: '1000', paymentDate: at(month + '-03') });
  expect(await generate(month)).toMatchObject({ commission: '75.00', calculatedCommission: '100.00' });
});

const hired: string[] = [];
afterEach(async () => {
  if (!hired.length) return;
  await db.delete(salaryRecords).where(inArray(salaryRecords.employeeId, hired));
  await db.delete(employees).where(inArray(employees.id, hired.splice(0)));
});
const hire = async (basicSalary: string | null) => {
  const [row] = await db.insert(employees).values({ tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, jobTitleId: TEST_JOB_TITLE_ID,
    employeeCode: crypto.randomUUID().slice(0, 10), fullName: 'Payroll', employmentType: 'FULL_TIME', hireDate: first + '-01',
    basicSalary, createdAt: at(before + '-01') }).returning();
  hired.push(row!.id);
  return row!.id;
};

it('decision 85: pro-rates base salary in the resignation month and pays none after it', async () => {
  const days = (period: string) => new Date(Date.UTC(+period.slice(0, 4), +period.slice(5), 0)).getUTCDate();
  const id = await hire('30000');
  await db.update(employees).set({ status: 'RESIGNED', resignDate: last + '-15' }).where(eq(employees.id, id));
  expect((await generate(first, id)).baseSalary).toBe('30000.00');
  expect((await generate(last, id)).baseSalary).toBe(Math.round(30000 * 15 / days(last)).toFixed(2));
  expect(await generate(month, id)).toBeUndefined();
  // Without resign_date, the day the status became RESIGNED (audit trail) counts
  await db.update(employees).set({ resignDate: null }).where(eq(employees.id, id));
  const today = Number(localToday().slice(8));
  expect((await generate(month, id)).baseSalary).toBe(Math.round(30000 * today / days(month)).toFixed(2));
});

const setBase = (id: string, basicSalary: string) => db.update(employees).set({ basicSalary }).where(eq(employees.id, id));

it('decision 95: a raise written after the month ended leaves that month at its old base', async () => {
  const id = await hire('30000');
  const slip = await generate(last, id);
  expect(slip.baseSalary).toBe('30000.00');
  await setBase(id, '35000');
  expect(await generate(last, id)).toMatchObject({ baseSalary: '30000.00', netSalary: slip.netSalary });
  expect((await approve(slip.id)).status).toBe(200);
  expect((await generate(month, id)).baseSalary).toBe('35000.00');
});

it('decision 95: a month whose base was unset stays at zero after the base is set', async () => {
  const id = await hire(null);
  expect((await generate(last, id)).baseSalary).toBe('0.00');
  await setBase(id, '30000');
  expect((await generate(last, id)).baseSalary).toBe('0.00');
  expect((await generate(month, id)).baseSalary).toBe('30000.00');
});

it('decision 95: takes the value at month end across several later changes and a change during the month', async () => {
  const id = await hire('30000');
  // audit_logs is append-only and stamped with clock_timestamp(): back-date the change made during last month by inserting its row
  await db.insert(auditLogs).values({ tenantId: TEST_TENANT_ID, action: 'update', resourceType: 'employees', resourceId: id,
    oldValues: { basic_salary: 25000 }, newValues: { basic_salary: 30000 }, createdAt: at(last + '-10') });
  await setBase(id, '35000');
  await setBase(id, '40000');
  expect((await generate(first, id)).baseSalary).toBe('25000.00');
  expect((await generate(last, id)).baseSalary).toBe('30000.00');
  expect((await generate(month, id)).baseSalary).toBe('40000.00');
});

it('decision 95: pro-rates the resignation month on that month\'s base', async () => {
  const id = await hire('30000');
  await db.update(employees).set({ basicSalary: '60000', status: 'RESIGNED', resignDate: last + '-15' }).where(eq(employees.id, id));
  const days = new Date(Date.UTC(+last.slice(0, 4), +last.slice(5), 0)).getUTCDate();
  expect((await generate(last, id)).baseSalary).toBe(Math.round(30000 * 15 / days).toFixed(2));
});

it('never rewrites an approved or paid slip on recalculation, a later refund, a void or a lesson correction', async () => {
  await configure(first + '-01', 300);
  const [paid] = await db.insert(payments).values([
    { ...payment, amount: '4000', paymentDate: at(last + '-05') },
    { ...payment, amount: '2000', paymentDate: at(last + '-06') },
  ]).returning();
  const lesson = { ...identity, coachId: coach, bookedBy: 'MEMBER' as const, status: 'COMPLETED' as const, countDeducted: true };
  await db.insert(ptSessions).values({ ...lesson, sessionDate: last + '-10', startTime: '10:00', endTime: '11:00' });
  const slip = await generate(last);
  expect(slip).toMatchObject({ commission: '150.00', bonus: '300.00' });
  expect((await approve(slip.id)).status).toBe(200);
  const approved = await generate(last);

  await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '1000', paymentDate: at(last + '-28') });
  await db.update(payments).set({ status: 'VOIDED' }).where(eq(payments.id, paid.id));
  await db.insert(ptSessions).values({ ...lesson, sessionDate: last + '-12', startTime: '10:00', endTime: '11:00' });
  expect(await generate(last)).toEqual(approved);
  await db.update(salaryRecords).set({ status: 'PAID' }).where(eq(salaryRecords.id, slip.id));
  expect(await generate(last)).toEqual({ ...approved, status: 'PAID' });
  // Both corrections land once in the next open month: 25.00 refund + 100.00 void
  expect(await generate(month)).toMatchObject({ commission: '0.00', commissionCarry: '125.00' });
});

it('N6: rejects a start date after next month and keeps the start date a slip was calculated with', async () => {
  const startDate = (commissionStartDate: string) => api.patch('/api/tenant/settings', { system: { payrollSettings: { commissionStartDate } } });
  expect((await startDate('2099-01-01')).status).toBe(400);
  expect((await startDate(addMonths(month + '-01', 2))).status).toBe(400);
  expect((await startDate(addMonths(month + '-01', 1))).status).toBe(200);

  await configure(last + '-01');
  await db.insert(payments).values([
    { ...payment, amount: '5000', paymentDate: at(first + '-10') },
    { ...payment, amount: '4000', paymentDate: at(last + '-05') },
  ]);
  expect(await generate(last)).toMatchObject({ commission: '100.00', commissionStartDate: last + '-01' });
  for (const moved of [first, month]) {
    expect((await startDate(moved + '-01')).status).toBe(200);
    expect(await generate(last)).toMatchObject({ commission: '100.00', commissionStartDate: last + '-01' });
  }
});

const setRate = async (commissionPercent: number) =>
  expect((await api.patch('/api/tenant/settings', { system: { payrollSettings: { commissionPercent } } })).status).toBe(200);
const setStart = async (commissionStartDate: string) =>
  expect((await api.patch('/api/tenant/settings', { system: { payrollSettings: { commissionStartDate } } })).status).toBe(200);

// A receipt paid 50.00 on an approved slip, then the start date moves past it
async function paidThenStartMoved() {
  await configure(first + '-01');
  await setRate(5);
  const [receipt] = await db.insert(payments).values({ ...payment, amount: '1000', paymentDate: at(last + '-05') }).returning();
  const slip = await generate(last);
  expect(slip.commission).toBe('50.00');
  expect((await approve(slip.id)).status).toBe(200);
  await setStart(month + '-01');
  return receipt.id;
}

it('claws back a refund of a paid receipt after the start date moved past it', async () => {
  await paidThenStartMoved();
  await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '1000', paymentDate: at(month + '-02') });
  expect(await generate(month)).toMatchObject({ commission: '0.00', commissionCarry: '50.00' });
});

it('claws back a refund dated before the moved start date of a paid receipt', async () => {
  await paidThenStartMoved();
  await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '400', paymentDate: at(last + '-28') });
  expect(await generate(month)).toMatchObject({ commission: '0.00', commissionCarry: '20.00' });
});

it('claws back a void of a paid receipt after the start date moved past it', async () => {
  const id = await paidThenStartMoved();
  await db.update(payments).set({ status: 'VOIDED' }).where(eq(payments.id, id));
  expect(await generate(month)).toMatchObject({ commission: '0.00', commissionCarry: '50.00' });
});

it('records a resigned seller\'s refund of a paid receipt after the start date moved past it', async () => {
  await paidThenStartMoved();
  await db.update(employees).set({ status: 'RESIGNED', basicSalary: '30000', resignDate: last + '-20' }).where(eq(employees.id, coach));
  await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '1000', paymentDate: at(month + '-02') });
  expect(await generate(month)).toMatchObject({ baseSalary: '0.00', commission: '0.00', commissionCarry: '50.00', netSalary: '0.00' });
});

it('F3: claws a refund back at the rate its receipt was paid at, whichever way the rate moved', async () => {
  for (const [paidAt, nowAt, paid] of [[2.5, 10, '100.00'], [10, 2.5, '400.00']] as const) {
    await configure(first + '-01');
    await setRate(paidAt);
    await db.insert(payments).values({ ...payment, amount: '4000', paymentDate: at(last + '-05') });
    const slip = await generate(last);
    expect(slip.commission).toBe(paid);
    expect((await approve(slip.id)).status).toBe(200);
    await setRate(nowAt);
    await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '4000', paymentDate: at(month + '-02') });
    expect(await generate(month)).toMatchObject({ commission: '0.00', commissionCarry: paid });
    await db.delete(salaryRecords).where(eq(salaryRecords.tenantId, TEST_TENANT_ID));
    await db.delete(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
  }
});

it('F3: a refund spanning two receipts claws each part back at that receipt\'s rate', async () => {
  await configure(first + '-01');
  await db.insert(payments).values({ ...payment, amount: '2000', paymentDate: at(first + '-05') });
  expect((await approve((await generate(first)).id)).status).toBe(200);
  await setRate(10);
  await db.insert(payments).values({ ...payment, amount: '1000', paymentDate: at(last + '-05') });
  const slip = await generate(last);
  expect(slip.commission).toBe('100.00');
  expect((await approve(slip.id)).status).toBe(200);
  await setRate(5);
  // 1000 of the 10 % receipt (100.00) + 500 of the 2.5 % receipt (12.50)
  await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '1500', paymentDate: at(month + '-02') });
  expect(await generate(month)).toMatchObject({ commission: '0.00', commissionCarry: '112.50' });
});

it('F4: records a resigned seller\'s later refund on a slip as carry', async () => {
  await configure(first + '-01');
  await db.insert(payments).values({ ...payment, amount: '4000', paymentDate: at(last + '-05') });
  expect((await approve((await generate(last)).id)).status).toBe(200);
  await db.update(employees).set({ status: 'RESIGNED', basicSalary: '30000', resignDate: last + '-20' }).where(eq(employees.id, coach));
  await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '2000', paymentDate: at(month + '-02') });
  expect(await generate(month)).toMatchObject({ baseSalary: '0.00', commission: '0.00', commissionCarry: '50.00', netSalary: '0.00' });
});

it('decision 93: a pending slip takes the new resign date on recalculation and cannot be approved before it', async () => {
  await db.update(employees).set({ basicSalary: '30000' }).where(eq(employees.id, coach));
  const slip = await generate(month);
  await db.update(employees).set({ status: 'RESIGNED', resignDate: last + '-15' }).where(eq(employees.id, coach));
  const res = await api.post(`/api/payroll/salary-records/${slip.id}/approve`, {});
  expect(res.status).toBe(409);
  expect((await res.json()).error).toBe('底薪、到職日或離職日有變動，請先重新計算再核准');
  expect((await generate(month)).baseSalary).toBe('0.00');
  expect((await api.post(`/api/payroll/salary-records/${slip.id}/approve`, {})).status).toBe(200);
});

it('decision 94: posts a backdated receipt and refund to the first open window month', async () => {
  await configure(before + '-01');
  await setRate(5);
  const [row] = await db.insert(payments).values({ ...payment, amount: '1000', paymentDate: at(before + '-10') }).returning();
  expect(row.commissionPeriod).toBe(first);
  expect((await generate(first)).commission).toBe('50.00');
  const [refund] = await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '400', paymentDate: at(before + '-11') }).returning();
  expect(refund.commissionClawback).toMatchObject([{ period: first }]);
  expect((await generate(first)).commission).toBe('30.00');
});

it('decision 94: a backdated receipt before the commission start still earns nothing', async () => {
  await configure(first + '-01');
  const [row] = await db.insert(payments).values({ ...payment, amount: '1000', paymentDate: at(before + '-10') }).returning();
  expect(row.commissionPeriod).toBe(first);
  expect((await generate(first)).commission).toBe('0.00');
});

const earlier = addMonths(before + '-01', -1).slice(0, 7);
const oldSlip = { tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, employeeId: coach,
  period: earlier, baseSalary: '0', netSalary: '0', commissionPercent: '5' };

async function agedReceipt(period = before) {
  await configure(period + '-01');
  await setRate(5);
  const [row] = await db.insert(payments).values({ ...payment, amount: '1000', paymentDate: at(period + '-10') }).returning();
  // Simulate the payroll window moving forward after the receipt was posted.
  await db.update(payments).set({ commissionPeriod: period }).where(eq(payments.id, row.id));
  return row.id;
}

it('decision 94: pays an aged-out receipt once and records the paying month before closing it', async () => {
  const id = await agedReceipt();
  const slip = await generate(first);
  expect(slip.commission).toBe('50.00');
  expect((await generate(last)).commission).toBe('0.00');
  expect((await approve(slip.id)).status).toBe(200);
  expect(await db.select({ period: payments.commissionPeriod }).from(payments).where(eq(payments.id, id))).toEqual([{ period: first }]);
  expect((await generate(last)).commission).toBe('0.00');
});

it('decision 94: claws back a refund at the rate paid even after a rate increase', async () => {
  await agedReceipt();
  expect((await approve((await generate(first)).id)).status).toBe(200);
  await setRate(10);
  await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '400', paymentDate: at(last + '-02') });
  expect(await generate(last)).toMatchObject({ commission: '0.00', commissionCarry: '20.00' });
});

it('uses the posting slip cutoff for a receipt backdated into a closed month', async () => {
  await configure(before + '-15');
  await db.insert(salaryRecords).values({ ...oldSlip, period: before, status: 'PAID', commissionStartDate: before + '-15' });
  await setStart(before + '-01');
  await db.insert(payments).values({ ...payment, amount: '1000', paymentDate: at(before + '-10') });
  const slip = await generate(first);
  expect(slip.commission).toBe('50.00');
  expect((await approve(slip.id)).status).toBe(200);
  await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '400', paymentDate: at(last + '-02') });
  expect((await generate(last)).commissionCarry).toBe('20.00');
});

it('claws back from the open slip that pays a receipt backdated into a closed month', async () => {
  await configure(before + '-15');
  await db.insert(salaryRecords).values({ ...oldSlip, period: before, status: 'PAID', commissionStartDate: before + '-15' });
  await setStart(before + '-01');
  await db.insert(payments).values({ ...payment, amount: '1000', paymentDate: at(before + '-10') });
  expect((await generate(first)).commission).toBe('50.00');
  await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '400', paymentDate: at(first + '-20') });
  expect((await generate(first)).commission).toBe('30.00');
});

it('decision 94: blocks later approval until the aged-out receipt is settled', async () => {
  await agedReceipt();
  const res = await approve((await generate(last)).id);
  expect(res.status).toBe(409);
  expect((await res.json()).error).toContain(`請先核准 ${first} 的薪資單`);
});

it('decision 94: generates a slip for a resigned seller with only aged-out income', async () => {
  await agedReceipt();
  await db.update(employees).set({ status: 'RESIGNED', resignDate: before + '-15' }).where(eq(employees.id, coach));
  expect(await generate(first)).toMatchObject({ baseSalary: '0.00', commission: '50.00' });
});

it('decision 94: voiding unpaid aged-out income never creates debt', async () => {
  const id = await agedReceipt();
  await db.update(payments).set({ status: 'VOIDED' }).where(eq(payments.id, id));
  expect(await generate(first)).toMatchObject({ commission: '0.00', commissionCarry: '0.00' });
});

it('decision 94: ignores expired pending rates and applies the last closed carry once', async () => {
  await agedReceipt();
  await db.insert(salaryRecords).values([
    { ...oldSlip, status: 'APPROVED', commissionCarry: '30' },
    { ...oldSlip, period: before, status: 'PENDING', commissionPercent: '8', commission: '80', commissionCarry: '0' },
  ]);
  expect((await generate(first)).commission).toBe('20.00');
});

it('decision 94: takes an aged-out refund of a paid receipt in the first month', async () => {
  await agedReceipt(earlier);
  await db.insert(salaryRecords).values({ ...oldSlip, status: 'PAID', commission: '50' });
  const [refund] = await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '400', paymentDate: at(before + '-12') }).returning();
  await db.update(payments).set({ commissionClawback: refund.commissionClawback!.map(part => ({ ...part, period: before })) })
    .where(eq(payments.id, refund.id));
  await db.insert(salaryRecords).values({ ...oldSlip, period: before, status: 'PENDING' });
  const slip = await generate(first);
  expect(slip).toMatchObject({ commission: '0.00', commissionCarry: '20.00' });
  expect((await approve(slip.id)).status).toBe(200);
  expect((await generate(last)).commissionCarry).toBe('20.00');
});

it('decision 94: voiding an already paid aged-out receipt uses the actual paid rate', async () => {
  const id = await agedReceipt();
  const slip = await generate(first);
  expect(slip.commission).toBe('50.00');
  expect((await approve(slip.id)).status).toBe(200);
  await setRate(10);
  await db.update(payments).set({ status: 'VOIDED' }).where(eq(payments.id, id));
  expect((await generate(last)).commissionCarry).toBe('50.00');
});

it('decision 94: approval waits for a concurrent void of an expired receipt before calculating', async () => {
  const id = await agedReceipt();
  const slip = await generate(first);
  let approval!: Promise<Response>;
  await db.transaction(async tx => {
    const [holder] = await tx.update(payments).set({ status: 'VOIDED' }).where(eq(payments.id, id))
      .returning({ pid: sql<number>`pg_backend_pid()` });
    approval = approve(slip.id);
    await vi.waitFor(async () => {
      const [waiter] = await db.execute(sql`select pid from pg_locks
        where not granted and ${holder.pid}::int = any(pg_blocking_pids(pid))`);
      expect(waiter).toBeDefined();
    }, { timeout: 5000 });
  });
  expect((await approval).status).toBe(409);
  expect((await generate(first)).commission).toBe('0.00');
});

it('a pending slip gets its frozen rate back after the rate was turned off and on again (decision 80)', async () => {
  await configure(first + '-01');
  await db.insert(payments).values({ ...payment, amount: '4000', paymentDate: at(last + '-05') });
  expect(await generate(last)).toMatchObject({ commissionPercent: '2.50', commission: '100.00' });
  await setRate(0);
  expect(await generate(last)).toMatchObject({ commissionPercent: '0.00', commission: '0.00' });
  await setRate(10);
  expect(await generate(last)).toMatchObject({ commissionPercent: '2.50', commission: '100.00' });
  // A slip first calculated at rate 0 has nothing frozen and takes the current rate
  await db.insert(payments).values({ ...payment, amount: '4000', paymentDate: at(month + '-01') });
  expect(await generate(month)).toMatchObject({ commissionPercent: '10.00', commission: '400.00' });
});

const voidRefund = (id: string) => db.update(payments).set({ status: 'VOIDED' }).where(eq(payments.id, id));

it('voided refund: drops out while its month is open', async () => {
  await configure(first + '-01');
  await db.insert(payments).values({ ...payment, amount: '4000', paymentDate: at(last + '-05') });
  expect((await approve((await generate(last)).id)).status).toBe(200);
  const [refund] = await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '4000', paymentDate: at(month + '-01') }).returning();
  expect((await generate(month)).commissionCarry).toBe('100.00');
  await voidRefund(refund.id);
  expect(await generate(month)).toMatchObject({ commission: '0.00', commissionCarry: '0.00' });
});

it('voided refund: gives back once what an approved month deducted, and a later refund is still clawed back', async () => {
  await configure(first + '-01');
  await db.insert(payments).values({ ...payment, amount: '4001', paymentDate: at(first + '-05') });
  expect((await approve((await generate(first)).id)).status).toBe(200);
  const [refund] = await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '1333', paymentDate: at(last + '-05') }).returning();
  await db.insert(payments).values({ ...payment, amount: '8000', paymentDate: at(last + '-06') });
  const deducted = await generate(last);
  expect(Number(deducted.commission)).toBeCloseTo(200 - 33.33, 1);
  expect((await approve(deducted.id)).status).toBe(200);

  await voidRefund(refund.id);
  for (let i = 0; i < 2; i++) {
    const back = await generate(month);
    // Same total as if the refund had never happened
    expect(Number(back.commission) + Number(deducted.commission)).toBeCloseTo(200, 2);
  }
  expect(await generate(last)).toMatchObject({ status: 'APPROVED', commission: deducted.commission });

  // A real full refund of both receipts afterwards takes back everything paid: 300.03 in total
  await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '12001', paymentDate: new Date() });
  const slip = await generate(month);
  expect(100.03 + Number(deducted.commission) + Number(slip.commission) - Number(slip.commissionCarry)).toBeCloseTo(0, 2);
});

it('voided refund: returns a debt carried by the approved month', async () => {
  await configure(first + '-01');
  await db.insert(payments).values({ ...payment, amount: '4000', paymentDate: at(first + '-05') });
  expect((await approve((await generate(first)).id)).status).toBe(200);
  const [refund] = await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '4000', paymentDate: at(last + '-05') }).returning();
  const slip = await generate(last);
  expect(slip).toMatchObject({ commission: '0.00', commissionCarry: '100.00' });
  expect((await approve(slip.id)).status).toBe(200);
  await voidRefund(refund.id);
  expect(await generate(month)).toMatchObject({ commission: '0.00', commissionCarry: '0.00' });
  // The receipt voided afterwards is taken back at the rate it was paid, once
  await db.update(payments).set({ status: 'VOIDED' }).where(and(eq(payments.contractId, TEST_CONTRACT_ID), eq(payments.type, 'INCOME')));
  expect(await generate(month)).toMatchObject({ commission: '0.00', commissionCarry: '100.00' });
});

it('voided refund: a real refund entered later but dated before the void is still clawed back', async () => {
  await configure(first + '-01');
  await db.insert(payments).values({ ...payment, amount: '4000', paymentDate: at(first + '-05') });
  const [mistake] = await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '4000', paymentDate: at(first + '-06') }).returning();
  expect((await approve((await generate(first)).id)).status).toBe(200);
  await voidRefund(mistake.id);
  const back = await generate(last);
  expect(back).toMatchObject({ commission: '100.00', commissionCarry: '0.00' });
  expect((await approve(back.id)).status).toBe(200);
  await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '4000', paymentDate: at(first + '-10') });
  expect(await generate(month)).toMatchObject({ commission: '0.00', commissionCarry: '100.00' });
});
