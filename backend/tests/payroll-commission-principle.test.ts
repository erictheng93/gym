import { afterEach, beforeEach, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db, classSessions, contracts, employees, payments, salaryRecords } from '../src/db/index.js';
import { addMonths, localToday } from '../src/utils/report-dates.js';
import { createCoachTestFixtures, cleanupCoachTestFixtures, createAuthClient, getAuthToken,
  TEST_TENANT_ID, TEST_MEMBER_ID, TEST_CONTRACT_ID, TEST_BRANCH_ID, TEST_COACH_SESSION_ID, TEST_COACH_EMPLOYEE_ID, TEST_JOB_TITLE_ID } from './helpers.js';

// Principle: per receipt, commission paid - commission clawed back = rate it was paid at x the part not refunded or voided.
const coach = TEST_COACH_EMPLOYEE_ID;
const extra = [crypto.randomUUID(), crypto.randomUUID()];
const sellers = [coach, ...extra];
const identity = { tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID };
const payment = { ...identity, paymentMethod: 'CASH' as const };
const month = localToday().slice(0, 7);
const last = addMonths(month + '-01', -1).slice(0, 7);
const first = addMonths(last + '-01', -1).slice(0, 7);
const before = addMonths(first + '-01', -1).slice(0, 7);
const periods = [first, last, month];
const at = (day: string, hour = 12) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00+08:00`);
let api: ReturnType<typeof createAuthClient>;

beforeEach(async () => {
  await createCoachTestFixtures();
  // Today's fixture class has no result yet and would hold back this month's slip
  await db.update(classSessions).set({ sessionStatus: 'CANCELLED' }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
  // The fixtures hire everyone today; these tests pay earlier months
  await db.update(employees).set({ hireDate: '2020-01-01' });
  api = createAuthClient(await getAuthToken());
  await db.insert(employees).values(extra.map((id, i) => ({ id, tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID,
    jobTitleId: TEST_JOB_TITLE_ID, employeeCode: 'PRC' + i, fullName: 'Seller ' + i, employmentType: 'FULL_TIME' as const,
    hireDate: '2025-01-01', status: 'ACTIVE' as const, basicSalary: '0' })));
});
afterEach(async () => {
  await db.delete(salaryRecords).where(eq(salaryRecords.tenantId, TEST_TENANT_ID));
  await db.delete(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
  await db.update(contracts).set({ salesPersonId: null }).where(eq(contracts.id, TEST_CONTRACT_ID));
  await db.delete(employees).where(inArray(employees.id, extra));
  await cleanupCoachTestFixtures();
});

const setRate = async (commissionPercent: number) =>
  expect((await api.patch('/api/tenant/settings', { system: { payrollSettings: { commissionPercent } } })).status).toBe(200);

async function configure(rate: number) {
  expect((await api.patch('/api/tenant/settings', { system: { payrollSettings: {
    commissionPercent: 2.5, commissionStartDate: first + '-01', coachBonus: 0, seniorCoachBonus: 0, groupBonus: 0,
  } } })).status).toBe(200);
  await setRate(rate);
  await db.update(contracts).set({ salesPersonId: coach }).where(eq(contracts.id, TEST_CONTRACT_ID));
}

async function generate(period: string, id = coach) {
  expect((await api.post('/api/payroll/generate', { period, employee_ids: [id] })).status).toBe(200);
  const [row] = await db.select().from(salaryRecords).where(and(eq(salaryRecords.employeeId, id), eq(salaryRecords.period, period)));
  return row;
}

/** Approve, recalculating first when the slip is stale (decision 84) */
async function approve(period: string, id = coach) {
  let res = await api.post(`/api/payroll/salary-records/${(await generate(period, id)).id}/approve`, {});
  if (res.status === 409) res = await api.post(`/api/payroll/salary-records/${(await generate(period, id)).id}/approve`, {});
  expect(res.status).toBe(200);
}

it('P1: never claws back a receipt paid while the rate was 0', async () => {
  await configure(0);
  const [old] = await db.insert(payments).values({ ...payment, amount: '4000', paymentDate: at(last + '-05') }).returning();
  await db.insert(payments).values({ ...payment, amount: '2000', paymentDate: at(last + '-06') });
  expect(await generate(last)).toMatchObject({ commission: '0.00', commissionPercent: '0.00' });
  await approve(last);
  await setRate(2.5);
  await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '1000', paymentDate: at(month + '-02') });
  await db.update(payments).set({ status: 'VOIDED' }).where(eq(payments.id, old.id));
  await db.insert(payments).values({ ...payment, amount: '1000', paymentDate: at(month + '-03') });
  expect(await generate(month)).toMatchObject({ commission: '25.00', commissionCarry: '0.00' });
});

it('P2: claws back commission paid before the rate went to 0, also once the rate returns', async () => {
  await configure(2.5);
  await db.insert(payments).values({ ...payment, amount: '4000', paymentDate: at(last + '-05') });
  await approve(last);
  await setRate(0);
  await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '4000', paymentDate: at(month + '-02') });
  expect(await generate(month)).toMatchObject({ commission: '0.00', commissionCarry: '100.00' });
  await setRate(2.5);
  expect(await generate(month)).toMatchObject({ commission: '0.00', commissionCarry: '100.00' });
});

it('rounding: repeated partial refunds never claw back more than was paid for the receipt', async () => {
  await configure(2.5);
  await db.insert(payments).values({ ...payment, amount: '1001', paymentDate: at(last + '-05') });
  expect((await generate(last)).commission).toBe('25.03');
  await approve(last);
  await db.insert(payments).values([333, 333, 335].map((amount, i) =>
    ({ ...payment, type: 'REFUND' as const, amount: String(amount), paymentDate: at(month + '-02', 10 + i) })));
  expect(await generate(month)).toMatchObject({ commission: '0.00', commissionCarry: '25.03' });
});

it('P3: refuses to approve a later commission month while an earlier one is not approved', async () => {
  await configure(2.5);
  await db.insert(payments).values({ ...payment, amount: '2000', paymentDate: at(first + '-05') });
  await db.insert(payments).values({ ...payment, type: 'REFUND', amount: '1000', paymentDate: at(month + '-02') });
  const res = await api.post(`/api/payroll/salary-records/${(await generate(month)).id}/approve`, {});
  expect(res.status).toBe(409);
  expect((await res.json()).error).toContain(`請先核准 ${first}`);
  await approve(first);
  await approve(month);
  expect(await generate(month)).toMatchObject({ status: 'APPROVED', commissionCarry: '25.00' });
});

// Deterministic history: receipts, refunds and voids by three sellers over four months (one before the start date)
function history(seed: number) {
  let state = seed;
  const random = (n: number) => { state = (state * 1103515245 + 12345) % 2147483648; return state % n; };
  const amounts = ['1001', '2000', '333', '4000', '999', '1500'];
  return [before, ...periods].map((period, m) => Array.from({ length: 4 }, (_, i) => ({
    period, seller: sellers[random(3)], amount: amounts[random(amounts.length)], day: String(3 + i * 5).padStart(2, '0'),
    refund: m > 0 && random(3) === 0 ? String(100 + random(1500)) : null, voided: random(5) === 0,
  })));
}

async function enter(month: { period: string; seller: string; amount: string; day: string; refund: string | null; voided: boolean }[]) {
  for (const event of month) {
    await db.update(contracts).set({ salesPersonId: event.seller }).where(eq(contracts.id, TEST_CONTRACT_ID));
    const [row] = await db.insert(payments).values({ ...payment, amount: event.amount, paymentDate: at(event.period + '-' + event.day) }).returning();
    // Voids happen before any refund can consume the receipt (the app refuses to void a refunded contract)
    if (event.voided) await db.update(payments).set({ status: 'VOIDED' }).where(eq(payments.id, row.id));
    if (event.refund) await db.insert(payments).values({ ...payment, type: 'REFUND', amount: event.refund, paymentDate: at(event.period + '-' + event.day, 15) });
  }
}

/** Void a receipt of an approved month that no refund consumed: clawed back in the next open month */
async function voidPaid(period: string) {
  const rows = await db.select().from(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
  const consumed = new Set(rows.flatMap(r => r.commissionClawback ?? []).map(part => part.income_id));
  const receipt = rows.find(r => r.type === 'INCOME' && r.status === 'COMPLETED' && r.commissionPeriod === period && !consumed.has(r.id));
  if (receipt) await db.update(payments).set({ status: 'VOIDED' }).where(eq(payments.id, receipt.id));
}

async function assertPrinciple() {
  const slips = await db.select().from(salaryRecords).where(eq(salaryRecords.tenantId, TEST_TENANT_ID));
  const rows = await db.select().from(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
  for (const seller of sellers) {
    const own = slips.filter(s => s.employeeId === seller).sort((a, b) => a.period.localeCompare(b.period));
    const actual = own.reduce((sum, s) => sum + Math.round(Number(s.commission) * 100), 0) - Math.round(Number(own.at(-1)!.commissionCarry) * 100);
    let expected = 0;
    // Voided receipts net to zero, whether they were paid (and clawed back) or not
    for (const receipt of rows.filter(r => r.type === 'INCOME' && r.status === 'COMPLETED' && r.commissionEmployeeId === seller
      && r.paymentDate >= at(first + '-01', 0))) {
      const rate = Number(own.find(s => s.period === receipt.commissionPeriod)!.commissionPercent);
      const refunded = rows.flatMap(r => r.commissionClawback ?? []).filter(part => part.income_id === receipt.id)
        .reduce((sum, part) => sum + Number(part.amount), 0);
      const paid = Math.round(Number(receipt.amount) * rate);
      expected += paid - Math.min(paid, Math.round(refunded * rate));
    }
    expect([seller, actual]).toEqual([seller, expected]);
  }
}

it('keeps paid minus clawed equal to rate x unrefunded per seller under three generation and approval orders', async () => {
  // A constant rate (the earlier totals check) and a rate that drops to 0 and comes back higher
  for (const [seed, rates] of [[7, [2.5, 0, 10]], [42, [2.5, 0, 10]], [42, [2.5, 2.5, 2.5]]] as const) {
    const months = history(seed);
    for (const order of ['in order', 'reverse generation', 'latest first'] as const) {
      await configure(2.5);
      if (order === 'in order') {
        await enter(months[0]);
        for (const [m, period] of periods.entries()) {
          await setRate(rates[m]);
          await enter(months[m + 1]);
          for (const seller of sellers) await approve(period, seller);
          if (period !== month) await voidPaid(period);
        }
      } else {
        for (const events of months) await enter(events);
        if (order === 'latest first') {
          await setRate(4);
          for (const seller of sellers) {
            const res = await api.post(`/api/payroll/salary-records/${(await generate(month, seller)).id}/approve`, {});
            expect(res.status).toBe(409);
            expect((await res.json()).error).toContain('請先核准');
          }
        }
        for (const [m, period] of [...periods.entries()].reverse()) {
          await setRate(rates[m]);
          for (const seller of sellers) await generate(period, seller);
        }
        for (const [m, period] of periods.entries()) {
          await setRate(rates[m]);
          for (const seller of sellers) {
            const [slip] = await db.select().from(salaryRecords).where(and(eq(salaryRecords.employeeId, seller), eq(salaryRecords.period, period)));
            if (slip.status === 'PENDING') await approve(period, seller);
          }
          if (m === 0) await voidPaid(period);
        }
      }
      await assertPrinciple();
      await db.delete(salaryRecords).where(eq(salaryRecords.tenantId, TEST_TENANT_ID));
      await db.delete(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
    }
  }
}, 120_000);
