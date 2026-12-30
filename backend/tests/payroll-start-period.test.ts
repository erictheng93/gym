import { afterEach, beforeEach, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db, contracts, employees, payments, ptSessions, salaryRecords } from '../src/db/index.js';
import { addMonths, localToday } from '../src/utils/report-dates.js';
import { createCoachTestFixtures, cleanupCoachTestFixtures, createAuthClient, getAuthToken,
  TEST_TENANT_ID, TEST_MEMBER_ID, TEST_CONTRACT_ID, TEST_BRANCH_ID, TEST_COACH_EMPLOYEE_ID } from './helpers.js';

const coach = TEST_COACH_EMPLOYEE_ID;
const identity = { tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID };
const payment = { ...identity, paymentMethod: 'CASH' as const };
const month = localToday().slice(0, 7);
const last = addMonths(month + '-01', -1).slice(0, 7);
const next = addMonths(month + '-01', 1).slice(0, 7);
const at = (day: string) => new Date(day + 'T12:00:00+08:00');
let api: ReturnType<typeof createAuthClient>;

beforeEach(async () => {
  await createCoachTestFixtures();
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

const patch = (payrollSettings: Record<string, unknown>) => api.patch('/api/tenant/settings', { system: { payrollSettings } });
const configure = async (payrollSettings: Record<string, unknown>) => {
  expect((await patch(payrollSettings)).status).toBe(200);
  await db.update(contracts).set({ salesPersonId: coach }).where(eq(contracts.id, TEST_CONTRACT_ID));
};
const post = (period: string) => api.post('/api/payroll/generate', { period, employee_ids: [coach] });
const slips = (period: string) => db.select().from(salaryRecords)
  .where(and(eq(salaryRecords.employeeId, coach), eq(salaryRecords.period, period)));
const generate = async (period: string) => {
  expect((await post(period)).status).toBe(200);
  return (await slips(period))[0]!;
};

it('generates the start month and refuses the month before, leaving its slip untouched', async () => {
  const old = await generate(last);
  await configure({ payrollStartPeriod: month });
  await db.update(employees).set({ basicSalary: '31000' }).where(eq(employees.id, coach));
  const refused = await post(last);
  expect(refused.status).toBe(400);
  expect((await refused.json()).error).toBe(`薪資自 ${month} 起由本系統計算`);
  expect(await slips(last)).toEqual([old]);
  expect(await generate(month)).toMatchObject({ baseSalary: '31000.00' });
});

it('pays nothing from before the cutover in the first month, and claws back nothing paid before it', async () => {
  await configure({ payrollStartPeriod: month, commissionStartDate: month + '-01', commissionPercent: 2.5, coachBonus: 300 });
  await db.insert(ptSessions).values([last + '-10', month + '-01'].map(sessionDate => ({ ...identity, coachId: coach,
    bookedBy: 'COACH' as const, sessionDate, startTime: '10:00', endTime: '11:00', status: 'COMPLETED' as const, countDeducted: true })));
  await db.insert(payments).values({ ...payment, amount: '4000', paymentDate: at(last + '-10') });
  await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '1000', paymentDate: at(month + '-01') });
  await db.insert(payments).values({ ...payment, amount: '2000', paymentDate: at(month + '-02') });
  expect(await generate(month)).toMatchObject({ bonus: '300.00', commission: '50.00', commissionCarry: '0.00' });
});

it('does not wait for a month before the start before approving, though it had commission activity', async () => {
  await configure({ commissionStartDate: last + '-01', commissionPercent: 2.5 });
  await db.insert(payments).values({ ...payment, amount: '4000', paymentDate: at(last + '-10') });
  await configure({ payrollStartPeriod: month });
  const slip = await generate(month);
  expect((await api.post(`/api/payroll/salary-records/${slip.id}/approve`, {})).status).toBe(200);
});

it('accepts a start month up to next month, keeps it when omitted and clears it with null', async () => {
  const stored = async (payrollSettings: Record<string, unknown>) => {
    const res = await patch(payrollSettings);
    expect(res.status).toBe(200);
    return (await res.json()).data.settings.system.payrollSettings.payrollStartPeriod;
  };
  expect(await stored({ coachBonus: 0 })).toBeNull();
  for (const bad of ['', month + '-01', month.slice(0, 5) + '13', month.slice(0, 5) + '00', addMonths(next + '-01', 1).slice(0, 7)]) {
    expect((await patch({ payrollStartPeriod: bad })).status, bad).toBe(400);
  }
  expect(await stored({ payrollStartPeriod: next })).toBe(next);
  expect(await stored({ coachBonus: 0 })).toBe(next);
  expect(await stored({ payrollStartPeriod: null })).toBeNull();
});
