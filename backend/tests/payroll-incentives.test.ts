import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db, classSessions, contracts, employees, jobTitles, payments, ptSessions, salaryRecords } from '../src/db/index.js';
import { addMonths, localToday } from '../src/utils/report-dates.js';
import { createCoachTestFixtures, cleanupCoachTestFixtures, createAuthClient, getAuthToken,
  TEST_TENANT_ID, TEST_MEMBER_ID, TEST_CONTRACT_ID, TEST_BRANCH_ID, TEST_COACH_SESSION_ID,
  TEST_COACH_EMPLOYEE_ID, TEST_COACH_JOB_TITLE_ID, TEST_EMPLOYEE_ID, TEST_EMPLOYEE_B_ID } from './helpers.js';

const coach = TEST_COACH_EMPLOYEE_ID;
const identity = { tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID };
const month = localToday().slice(0, 7);
const last = addMonths(month + '-01', -1).slice(0, 7);
let api: ReturnType<typeof createAuthClient>;
beforeAll(async () => {
  await createCoachTestFixtures();
  api = createAuthClient(await getAuthToken());
});
afterAll(async () => {
  await db.delete(salaryRecords).where(eq(salaryRecords.tenantId, TEST_TENANT_ID));
  await db.delete(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
  await db.delete(ptSessions).where(eq(ptSessions.coachId, coach));
  await db.update(contracts).set({ salesPersonId: null }).where(eq(contracts.id, TEST_CONTRACT_ID));
  await cleanupCoachTestFixtures();
});

async function generate(period: string, id = coach) {
  expect((await api.post('/api/payroll/generate', { period, employee_ids: [id] })).status).toBe(200);
  const [row] = await db.select().from(salaryRecords).where(and(eq(salaryRecords.employeeId, id), eq(salaryRecords.period, period)));
  return row;
}

it('pays only charged PT and completed groups, carries refund debt and keeps manual changes and approvals', async () => {
  const settings = { coachBonus: 300, seniorCoachBonus: 500, groupBonus: 600, commissionPercent: 2.5 };
  expect((await api.patch('/api/tenant/settings', { system: { payrollSettings: settings } })).status).toBe(200);
  await db.update(employees).set({ basicSalary: '31000' }).where(eq(employees.id, coach));
  const contractPath = '/api/contracts/' + TEST_CONTRACT_ID;
  expect((await api.patch(contractPath, { salesPersonId: TEST_EMPLOYEE_B_ID })).status).toBe(400);
  expect((await api.patch(contractPath, { salesPersonId: coach })).status).toBe(200);
  await db.update(classSessions).set({ sessionStatus: 'COMPLETED', currentCount: 10 }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
  const statuses = ['COMPLETED', 'NO_SHOW', 'NO_SHOW', 'CANCELLED'] as const;
  await db.insert(ptSessions).values(statuses.map((status, i) => ({ ...identity, status, coachId: coach, bookedBy: 'MEMBER' as const,
    sessionDate: localToday(), startTime: (10 + i) + ':00', endTime: (11 + i) + ':00', countDeducted: i < 2 })));
  const payment = { ...identity, paymentMethod: 'CASH' as const };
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
  await db.update(jobTitles).set({ code: 'SRCOACH' }).where(eq(jobTitles.id, TEST_COACH_JOB_TITLE_ID));
  expect((await generate(month)).bonus).toBe('1600.00');
  expect((await api.patch('/api/payroll/salary-records/' + row.id, { bonus: 2000, commission: 45 })).status).toBe(200);
  await db.insert(payments).values({ ...payment, type: 'INCOME', amount: '1000' });
  expect(await generate(month)).toMatchObject({ calculatedCommission: '55.00', bonus: '2000.00', commission: '45.00', netSalary: '33045.00' });
  await db.update(salaryRecords).set({ status: 'APPROVED' }).where(eq(salaryRecords.id, row.id));
  await db.update(contracts).set({ salesPersonId: TEST_EMPLOYEE_ID }).where(eq(contracts.id, TEST_CONTRACT_ID));
  // This seller has no previous payslip. The previous month's refund still carries forward.
  expect((await generate(month, TEST_EMPLOYEE_ID)).commission).toBe('55.00');
  expect(await generate(month)).toMatchObject({ status: 'APPROVED', calculatedCommission: '55.00' });
  expect(await generate(last)).toMatchObject({ status: 'PAID', commissionCarry: '20.00' });
});
