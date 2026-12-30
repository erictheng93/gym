import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { auditLogs, branches, contractReceivables, contracts, db, jobTitles, payments, users } from '../src/db/index.js';
import { receivableStates } from '../src/services/contract-receivables.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { clearTenantCache } from '../src/utils/tenant-cache.js';
import { whileUncommitted } from './blocked-by.js';
import {
  authRequest, cleanupTestFixtures, createAuthClient, createTestFixtures, getAuthToken, TEST_BRANCH_ID as branchId, TEST_CONTRACT_B_ID,
  TEST_CONTRACT_ID as contractId, TEST_JOB_TITLE_ID, TEST_MEMBER_ID as memberId, TEST_TENANT_ID as tenantId, TEST_USER_ID as userId,
} from './helpers.js';

const today = localToday();
const yesterday = addDays(today, -1), nextMonth = addDays(today, 30);
const secondBranch = randomUUID();
let api: ReturnType<typeof createAuthClient>, token: string;

const role = (value: 'admin' | 'manager' | 'staff' | 'vice_manager') => db.update(users).set({ role: value }).where(eq(users.id, userId));
const contract = (values: Partial<typeof contracts.$inferInsert>) => db.update(contracts).set(values).where(eq(contracts.id, contractId));
async function pay(amount: number) {
  const response = await api.post('/api/payments', { contractId, memberId, branchId, amount, paymentMethod: 'CASH', paymentType: 'INCOME' });
  expect(response.status, await response.clone().text()).toBe(201);
  return (await response.json()).data.id as string;
}
const put = (items: [string, number][], expectedPaidAmount = 0) =>
  authRequest(`/api/contracts/${contractId}/receivables`, { method: 'PUT', token,
    body: JSON.stringify({ items: items.map(([dueDate, amount]) => ({ dueDate, amount })), expectedPaidAmount }) });
type State = { id: string; dueDate: string | null; amount: string; paid: string; writtenOff: string; outstanding: string; overdue: boolean };
async function states(): Promise<State[]> {
  const response = await api.get(`/api/contracts/${contractId}/receivables`);
  expect(response.status).toBe(200);
  return (await response.json()).data;
}
const brief = async () => (await states()).map(row => [row.dueDate, row.paid, row.writtenOff, row.outstanding, row.overdue]);
async function schedule(items: [string, number][], paid = 0) {
  const response = await put(items, paid);
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()).data as State[];
}
const list = async (query: string) => (await api.get('/api/receivables?' + query)).json();
const writeOff = (id: string, expectedOutstanding: number) => api.post(`/api/receivables/${id}/write-off`, { reason: '虛構協議減免', expectedOutstanding });
const move = (id: string, dueDate: string, reason = '會員要求延後') => api.patch(`/api/receivables/${id}`, { dueDate, reason });
async function lastOperation(resourceType: string) {
  const [log] = await db.select().from(auditLogs).where(and(eq(auditLogs.tenantId, tenantId), eq(auditLogs.resourceType, resourceType)))
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id)).limit(1);
  return log!;
}
const revert = (operationId: string | null) => api.post(`/api/audit-logs/operations/${operationId}/revert`, { reason: '測試還原' });

beforeEach(async () => {
  await createTestFixtures();
  await db.insert(branches).values({ id: secondBranch, name: '虛構二店', code: 'RECV-2', tenantId });
  clearTenantCache();
  token = await getAuthToken();
  api = createAuthClient(token);
  await role('manager');
  await contract({ totalAmount: '10000', paidAmount: '0', paymentStatus: 'UNPAID' });
});
afterEach(async () => {
  await db.delete(payments).where(eq(payments.tenantId, tenantId));
  clearTenantCache();
  await cleanupTestFixtures();
});

it('F02: settles the earliest instalment first and reports what is due and overdue', async () => {
  await schedule([[yesterday, 4000], [nextMonth, 6000]]);
  await pay(1500);
  expect(await brief()).toEqual([[yesterday, '1500.00', '0.00', '2500.00', true], [nextMonth, '0.00', '0.00', '6000.00', false]]);
  expect((await list('state=open')).summary).toEqual({ outstanding: 8500, overdue: 2500 });
  await pay(2500);
  expect(await brief()).toEqual([[yesterday, '4000.00', '0.00', '0.00', false], [nextMonth, '0.00', '0.00', '6000.00', false]]);
  expect((await list('state=open')).summary).toEqual({ outstanding: 6000, overdue: 0 });
});

it('schedules what is left after an earlier receipt, leaving every instalment uncollected', async () => {
  await contract({ totalAmount: '3000' });
  await pay(1000);
  await schedule([[today, 1000], [nextMonth, 1000]], 1000);
  expect(await brief()).toEqual([[today, '0.00', '0.00', '1000.00', false], [nextMonth, '0.00', '0.00', '1000.00', false]]);
});

it('shows the gap as unscheduled when a receipt from before the schedule is voided', async () => {
  await contract({ totalAmount: '3000' });
  const receipt = await pay(1000);
  await schedule([[today, 1000], [nextMonth, 1000]], 1000);
  await role('admin');
  const [log] = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, receipt), eq(auditLogs.action, 'create')));
  expect((await revert(log!.operationId)).status).toBe(200);
  expect(await brief()).toEqual([[null, '0.00', '0.00', '1000.00', false], [today, '0.00', '0.00', '1000.00', false], [nextMonth, '0.00', '0.00', '1000.00', false]]);
  expect((await list('state=open')).summary.outstanding).toBe(3000);
});

it.each([
  ['a total one cent off', [[today, 4000], [nextMonth, 5999.99]]],
  ['equal dates', [[today, 4000], [today, 6000]]],
  ['dates out of order', [[nextMonth, 4000], [today, 6000]]],
  ['no instalment', []],
  ['a zero instalment', [[today, 0], [nextMonth, 10000]]],
  ['more than 24 instalments', Array.from({ length: 25 }, (_, i) => [addDays(today, i), 400])],
] as [string, [string, number][]][])('refuses a schedule with %s', async (_, items) => {
  expect((await put(items)).status).toBe(400);
  expect(await db.select().from(contractReceivables).where(eq(contractReceivables.contractId, contractId))).toEqual([]);
});

it('refuses a schedule based on an outdated paid amount', async () => {
  await pay(1000);
  expect((await put([[today, 10000]], 0)).status).toBe(409);
});

it('schedules active contracts only', async () => {
  for (const status of ['DRAFT', 'PAUSED', 'EXPIRED', 'CANCELLED', 'TRANSFERRED'] as const) {
    await contract({ status });
    expect((await put([[today, 10000]])).status, status).toBe(400);
  }
});

it('replaces a schedule until an instalment is collected or written off', async () => {
  await schedule([[today, 10000]]);
  const [first] = await schedule([[today, 5000], [nextMonth, 5000]]);
  expect(await states()).toHaveLength(2);
  expect((await writeOff(first!.id, 5000)).status).toBe(200);
  expect((await put([[today, 10000]])).status).toBe(409);
});

it('refuses to replace a schedule after a collection', async () => {
  await schedule([[today, 5000], [nextMonth, 5000]]);
  await pay(1);
  expect((await put([[today, 9999]], 1)).status).toBe(409);
});

it('writes off what is left of an instalment and collects the next payment against the following one', async () => {
  const [first] = await schedule([[yesterday, 4000], [nextMonth, 6000]]);
  await pay(1500);
  expect((await writeOff(first!.id, 4000)).status).toBe(409);
  expect((await writeOff(first!.id, 2500)).status).toBe(200);
  await pay(1000);
  expect(await brief()).toEqual([[yesterday, '1500.00', '2500.00', '0.00', false], [nextMonth, '1000.00', '0.00', '5000.00', false]]);
  expect((await writeOff(first!.id, 0)).status).toBe(400);
  // What was written off can no longer be collected.
  const over = await api.post('/api/payments', { contractId, memberId, branchId, amount: 5000.01, paymentMethod: 'CASH', paymentType: 'INCOME' });
  expect(over.status).toBe(400);
  await pay(5000);
});

it('lets only one of a write-off and a payment of the same money through', async () => {
  const [only] = await schedule([[today, 10000]]);
  const send = { payment: () => api.post('/api/payments', { contractId, memberId, branchId, amount: 10000, paymentMethod: 'CASH', paymentType: 'INCOME' }), writeOff: () => writeOff(only!.id, 10000) };
  const results = await whileUncommitted(tx => tx.select().from(contracts).where(eq(contracts.id, contractId)).for('update'),
    () => Promise.all([send.payment(), send.writeOff()]));
  expect(results.map(response => response.ok).filter(Boolean)).toHaveLength(1);
  const [state] = await states();
  expect(Number(state!.paid) + Number(state!.writtenOff) + Number(state!.outstanding)).toBe(10000);
  expect(state!.outstanding).toBe('0.00');
});

it('moves a due date only between its neighbours, with a reason that the audit log keeps', async () => {
  const [first, second, third] = await schedule([[yesterday, 4000], [nextMonth, 3000], [addDays(today, 60), 3000]]);
  expect((await move(second!.id, addDays(today, 60))).status).toBe(400);
  expect((await move(second!.id, addDays(today, 10), ' ')).status).toBe(400);
  expect((await move(second!.id, addDays(today, 10))).status).toBe(200);
  const log = await lastOperation('contract_receivables');
  expect(log).toMatchObject({ branchId, metadata: { reason: '會員要求延後' } });
  const operations = (await (await api.get('/api/audit-logs?resourceType=contract_receivables&limit=1')).json()).data;
  expect(operations[0]).toMatchObject({ operationId: log.operationId, reason: '會員要求延後', subject: expect.stringContaining('（C000001）') });
  expect((await move(third!.id, addDays(today, 90))).status).toBe(200);
  expect((await move(first!.id, addDays(today, 5))).status).toBe(200);
  expect((await states()).map(row => row.dueDate)).toEqual([addDays(today, 5), addDays(today, 10), addDays(today, 90)]);
});

it('keeps every state when the second instalment would move before a settled first one', async () => {
  const [first, second] = await schedule([[yesterday, 4000], [nextMonth, 6000]]);
  await pay(4000);
  const before = await states();
  const refused = await move(second!.id, addDays(today, -5));
  expect(refused.status).toBe(400);
  expect((await refused.json()).error).toContain(yesterday);
  expect((await move(first!.id, today)).status).toBe(400);
  expect(await states()).toEqual(before);
});

it('lists an ended contract apart and never as overdue', async () => {
  await schedule([[yesterday, 4000], [nextMonth, 6000]]);
  expect((await list('state=overdue')).data).toHaveLength(1);
  await contract({ status: 'EXPIRED' });
  expect((await list('state=open')).data).toEqual([]);
  expect((await list('state=overdue')).data).toEqual([]);
  const ended = await list('state=ended');
  expect(ended.data.map((row: State) => [row.dueDate, row.overdue])).toEqual([[yesterday, false], [nextMonth, false]]);
  expect(ended.summary).toEqual({ outstanding: 10000, overdue: 0 });
});

it('lists an unpaid contract without instalments as one unscheduled amount', async () => {
  await pay(4000);
  const { data, meta, summary } = await list('state=open');
  expect(data).toEqual([{
    id: null, contractId, contractNo: 'C000001', contractStatus: 'ACTIVE', memberId, memberName: expect.any(String), branchId, branchName: 'Test Branch',
    dueDate: null, amount: '10000.00', paid: '4000.00', writtenOff: '0.00', outstanding: '6000.00', overdue: false,
  }]);
  expect(meta).toEqual({ total: 1, page: 1, limit: 20, totalPages: 1 });
  expect(summary).toEqual({ outstanding: 6000, overdue: 0 });
  await contract({ status: 'PAUSED' });
  expect((await list('state=open')).data).toHaveLength(1);
  for (const status of ['DRAFT', 'EXPIRED', 'CANCELLED'] as const) {
    await contract({ status });
    for (const state of ['open', 'overdue', 'ended']) expect((await list('state=' + state)).data, status + state).toEqual([]);
    expect(await states()).toEqual([]);
  }
  await contract({ status: 'ACTIVE' });
  await pay(6000);
  expect(await states()).toEqual([]);
});

it('pages by due date, unscheduled last, and totals every page', async () => {
  await schedule([[yesterday, 4000], [nextMonth, 6000]]);
  const other = randomUUID();
  const [base] = await db.select().from(contracts).where(eq(contracts.id, contractId));
  await db.insert(contracts).values({ ...base!, id: other, contractNo: 'C000002', totalAmount: '700', paidAmount: '0' });
  const pages = await Promise.all([1, 2].map(page => list(`state=open&limit=2&page=${page}`)));
  expect(pages.map(page => page.data.map((row: State) => row.dueDate))).toEqual([[yesterday, nextMonth], [null]]);
  expect(pages[1]).toMatchObject({ meta: { total: 3, page: 2, limit: 2, totalPages: 2 }, summary: { outstanding: 10700, overdue: 4000 } });
  await role('admin');
  expect((await list(`state=open&branchId=${branchId}`)).meta.total).toBe(3);
  expect((await list(`state=open&branchId=${secondBranch}`)).data).toEqual([]);
});

it('lets front desk read but not change, and hides other branches and gyms', async () => {
  const [first] = await schedule([[today, 10000]]);
  for (const reader of ['staff', 'vice_manager'] as const) {
    await role(reader);
    expect((await api.get('/api/receivables?state=open')).status).toBe(200);
    expect((await states())).toHaveLength(1);
    expect((await writeOff(first!.id, 10000)).status).toBe(403);
    expect((await move(first!.id, nextMonth)).status).toBe(403);
    expect((await put([[today, 10000]])).status).toBe(403);
  }
  await db.update(jobTitles).set({ permissionsConfig: { contracts: { read: true } } }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
  await role('staff');
  expect((await api.get('/api/receivables?state=open')).status).toBe(403);
  await db.update(jobTitles).set({ permissionsConfig: { contracts: { read: true, update: true }, payments: { read: true, update: true } } }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
  await role('manager');
  await contract({ branchId: secondBranch });
  expect((await api.get(`/api/contracts/${contractId}/receivables`)).status).toBe(404);
  expect((await list('state=open')).data).toEqual([]);
  expect((await put([[today, 10000]])).status).toBe(404);
  expect((await writeOff(first!.id, 10000)).status).toBe(404);
  expect((await move(first!.id, nextMonth)).status).toBe(404);
  await role('admin');
  expect((await api.get(`/api/contracts/${TEST_CONTRACT_B_ID}/receivables`)).status).toBe(404);
});

it('undoes a schedule only while nothing has been collected', async () => {
  await schedule([[today, 10000]]);
  await schedule([[today, 5000], [nextMonth, 5000]]);
  const { operationId } = await lastOperation('contract_receivables');
  const receipt = await pay(100);
  expect((await revert(operationId)).status).toBe(409);
  await db.delete(payments).where(eq(payments.id, receipt));
  await contract({ paidAmount: '0' });
  expect((await revert(operationId)).status).toBe(200);
  expect((await states()).map(row => [row.dueDate, row.amount])).toEqual([[today, '10000.00']]);
});

it('undoes a write-off, and a moved due date unless its neighbours moved past it', async () => {
  const [first, second] = await schedule([[yesterday, 4000], [nextMonth, 6000]]);
  await writeOff(first!.id, 4000);
  expect((await revert((await lastOperation('contract_receivables')).operationId)).status).toBe(200);
  expect((await states())[0]).toMatchObject({ writtenOff: '0.00', outstanding: '4000.00' });

  await move(first!.id, today);
  const moved = (await lastOperation('contract_receivables')).operationId;
  await move(second!.id, addDays(today, 1));
  await move(first!.id, addDays(yesterday, 0));
  expect((await revert(moved)).status).toBe(409); // moved again since

  await move(second!.id, addDays(today, 40));
  const later = (await lastOperation('contract_receivables')).operationId;
  await move(first!.id, addDays(today, 20));
  expect((await revert(later)).status).toBe(409); // back to tomorrow would put it before the first
  expect((await states()).map(row => row.dueDate)).toEqual([addDays(today, 20), addDays(today, 40)]);
});

it('asks to undo the schedule before the activation', async () => {
  await contract({ status: 'DRAFT', digitalSignature: randomUUID(), contractPdf: randomUUID() });
  const activated = await api.post(`/api/contracts/${contractId}/activate`, {});
  expect(activated.status, await activated.clone().text()).toBe(200);
  const { operationId } = await lastOperation('contracts');
  await schedule([[today, 10000]]);
  const refused = await revert(operationId);
  expect(refused.status).toBe(409);
  expect((await refused.json()).error).toContain('請先還原排分期');
  expect((await revert((await lastOperation('contract_receivables')).operationId)).status).toBe(200);
  expect((await revert(operationId)).status).toBe(200);
});

it('keeps cents exact when many instalments are derived', () => {
  const rows = Array.from({ length: 3 }, (_, i) => ({ id: String(i), dueDate: addDays(today, i), amount: '0.10', writtenOffAmount: '0' }));
  expect(receivableStates({ totalAmount: '0.30', paidAmount: '0.20', status: 'ACTIVE' }, rows, today).map(row => row.outstanding)).toEqual(['0.00', '0.00', '0.10']);
});

it('refuses impossible amounts at the database', async () => {
  const base = { tenantId, contractId, dueDate: today, amount: '100' };
  await expect(db.insert(contractReceivables).values({ ...base, amount: '0' })).rejects.toThrow();
  await expect(db.insert(contractReceivables).values({ ...base, writtenOffAmount: '100.01' })).rejects.toThrow();
  await expect(db.insert(contractReceivables).values({ ...base, writtenOffAmount: '-1' })).rejects.toThrow();
});
