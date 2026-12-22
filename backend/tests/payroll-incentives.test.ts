import { afterEach, beforeEach, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db, auditLogs, classSessions, contracts, employees, jobTitles, payments, promotionRecords, ptSessions, salaryRecords } from '../src/db/index.js';
import { addMonths, localToday } from '../src/utils/report-dates.js';
import { createCoachTestFixtures, cleanupCoachTestFixtures, createAuthClient, getAuthToken,
  TEST_TENANT_ID, TEST_MEMBER_ID, TEST_CONTRACT_ID, TEST_BRANCH_ID, TEST_COACH_SESSION_ID,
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
