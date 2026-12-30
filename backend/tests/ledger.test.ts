import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { auditLogs, branches, contracts, db, jobTitles, ledgerEntries, payments, users } from '../src/db/index.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { clearTenantCache } from '../src/utils/tenant-cache.js';
import { whileUncommitted } from './blocked-by.js';
import {
  authRequest, cleanupTestFixtures, createAuthClient, createTestFixtures, getAuthToken,
  TEST_BRANCH_B_ID, TEST_BRANCH_ID as branchId, TEST_CONTRACT_ID as contractId, TEST_MEMBER_ID as memberId,
  TEST_JOB_TITLE_ID, TEST_TENANT_B_ID, TEST_TENANT_ID as tenantId, TEST_USER_ID as userId,
} from './helpers.js';

const today = localToday();
const secondBranch = randomUUID();
let api: ReturnType<typeof createAuthClient>, token: string;

const role = (value: 'admin' | 'manager' | 'staff' | 'coach' | 'vice_manager') =>
  db.update(users).set({ role: value }).where(eq(users.id, userId));
const entry = (values: object = {}) => ({
  branchId, direction: 'INCOME', category: 'VENUE_RENTAL', amount: 1200, description: '虛構場地租借',
  entryDate: today, paymentMethod: 'CASH', ...values,
});
const expense = (values: object = {}) => entry({ direction: 'EXPENSE', category: 'SUPPLIES', amount: 300, description: '虛構耗材', ...values });
async function add(values: object = {}) {
  const response = await api.post('/api/ledger', entry(values));
  expect(response.status, await response.clone().text()).toBe(201);
  return (await response.json()).data as { id: string; status: string };
}
/** Inserted directly: the API never writes to another branch or gym on the caller's behalf. */
async function foreign(values: Partial<typeof ledgerEntries.$inferInsert> = {}) {
  const [row] = await db.insert(ledgerEntries).values({ tenantId, branchId: secondBranch, direction: 'INCOME', category: 'OTHER_INCOME',
    amount: '999', description: '他店收入', entryDate: today, paymentMethod: 'CASH', ...values }).returning();
  return row!.id;
}
/** Confirms what the list showed; `add()` saves 1200 of income unless told otherwise. */
const confirm = (id: string, expected: object = { amount: 1200, direction: 'INCOME' }) =>
  api.patch('/api/ledger/' + id, { status: 'CONFIRMED', expected });
const list = async (query = '') => (await (await api.get('/api/ledger' + query)).json());
const summary = async (query = '') => (await (await api.get('/api/ledger/summary' + query)).json()).data;
const saved = async (id: string) => (await db.select().from(ledgerEntries).where(eq(ledgerEntries.id, id)))[0]!;
const pay = (values: Partial<typeof payments.$inferInsert>) => db.insert(payments).values({
  contractId, memberId, branchId, tenantId, amount: '1000', paymentMethod: 'CASH', type: 'INCOME', status: 'COMPLETED', ...values });
async function operation(resourceId: string, action: 'create' | 'update') {
  const rows = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, resourceId), eq(auditLogs.action, action)));
  return rows.at(-1)!.operationId!;
}
const revert = (op: string) => api.post(`/api/audit-logs/operations/${op}/revert`, { reason: '測試還原' });

beforeEach(async () => {
  await createTestFixtures();
  await db.insert(branches).values({ id: secondBranch, name: '虛構二店', code: 'LEDGER-2', tenantId });
  clearTenantCache();
  token = await getAuthToken();
  api = createAuthClient(token);
  await role('manager');
});
afterEach(async () => {
  await db.delete(payments).where(eq(payments.tenantId, tenantId));
  clearTenantCache();
  await cleanupTestFixtures();
});

it('nets confirmed income against expenses, keeps pending apart, and touches no contract money', async () => {
  const before = await db.select().from(payments).where(eq(payments.tenantId, tenantId));
  await add();
  await add(expense());
  await add({ amount: 500, status: 'PENDING' });
  await add({ ...expense({ amount: 40 }), status: 'PENDING' });
  expect(await summary()).toEqual({ contractIncome: 0, contractRefund: 0, otherIncome: 1200, expense: 300, net: 900, pendingIncome: 500, pendingExpense: 40 });
  expect(await db.select().from(payments).where(eq(payments.tenantId, tenantId))).toEqual(before);
});

it('adds amounts without floating point drift', async () => {
  await add({ amount: 0.1 });
  await add({ amount: 0.2 });
  expect(await summary()).toMatchObject({ otherIncome: 0.3, net: 0.3 });
});

it('reads contract receipts and refunds from payments, leaving out gateway orders', async () => {
  await db.update(contracts).set({ totalAmount: '5000', paidAmount: '0' }).where(eq(contracts.id, contractId));
  for (const [amount, paymentType] of [[1000, 'INCOME'], [200, 'REFUND']] as const) {
    expect((await api.post('/api/payments', { contractId, memberId, branchId, amount, paymentMethod: 'CASH', paymentType })).status).toBe(201);
  }
  // Older gateway refunds store a signed amount.
  await pay({ amount: '-50', type: 'REFUND' });
  await pay({ amount: '70', status: 'PENDING' });
  await pay({ amount: '80', status: 'FAILED' });
  await pay({ amount: '90', status: 'VOIDED' });
  const { data, meta } = await list();
  expect(meta.total).toBe(4);
  expect(data.map((r: Record<string, string>) => [r.source, r.direction, r.category, r.amount, r.status]).sort()).toEqual([
    ['CONTRACT', 'INCOME', 'CONTRACT_PAYMENT', '1000.00', 'CONFIRMED'],
    ['CONTRACT', 'INCOME', 'CONTRACT_PAYMENT', '90.00', 'VOIDED'],
    ['CONTRACT', 'REFUND', 'CONTRACT_REFUND', '200.00', 'CONFIRMED'],
    ['CONTRACT', 'REFUND', 'CONTRACT_REFUND', '50.00', 'CONFIRMED'],
  ]);
  expect(data[0]).toMatchObject({ contractId, contractNo: 'C000001', memberName: 'Test Member' });
  expect(await summary()).toMatchObject({ contractIncome: 1000, contractRefund: 250, net: 750 });
  expect(await db.select().from(ledgerEntries).where(eq(ledgerEntries.tenantId, tenantId))).toEqual([]);
});

it.each([
  ['a category of the other direction', { category: 'MARKETING' }],
  ['a refund category', { direction: 'EXPENSE', category: 'REFUND' }],
  ['a contract category', { category: 'CONTRACT_PAYMENT' }],
  ['zero', { amount: 0 }],
  ['three decimals', { amount: 1.005 }],
  ['a blank description', { description: '   ' }],
  ['an impossible date', { entryDate: '2026-02-30' }],
  ['a void status', { status: 'VOIDED' }],
])('rejects %s', async (_, values) => {
  expect((await api.post('/api/ledger', entry(values))).status).toBe(400);
  expect((await list()).meta.total).toBe(0);
});

// Coach accounts hold no admin session at all, hence 401.
it.each([['staff', 403], ['coach', 401], ['vice_manager', 403]] as const)('refuses %s everywhere', async (who, denied) => {
  const { id } = await add({ status: 'PENDING' });
  await role(who);
  for (const path of ['/api/ledger', '/api/ledger/summary', '/api/ledger/export']) expect((await api.get(path)).status, path).toBe(denied);
  expect((await api.post('/api/ledger', entry())).status).toBe(denied);
  expect((await confirm(id)).status).toBe(denied);
  expect((await api.post(`/api/ledger/${id}/void`, { reason: '誤登', expectedStatus: 'PENDING' })).status).toBe(denied);
  expect((await saved(id)).status).toBe('PENDING');
});

it('hides other branches and gyms from a manager', async () => {
  const other = await foreign();
  const elsewhere = await foreign({ tenantId: TEST_TENANT_B_ID, branchId: TEST_BRANCH_B_ID });
  expect((await list()).meta.total).toBe(0);
  const filtered = await api.get('/api/ledger?branchId=' + secondBranch);
  expect(filtered.status).toBe(200);
  expect(await filtered.json()).toMatchObject({ data: [], meta: { total: 0 } });
  expect(await summary('?branchId=' + secondBranch)).toMatchObject({ otherIncome: 0, net: 0 });
  const file = await (await api.get('/api/ledger/export?branchId=' + secondBranch)).text();
  expect(file.trim().split('\r\n')).toHaveLength(1);
  for (const id of [other, elsewhere, randomUUID(), 'not-a-uuid']) {
    expect((await api.patch('/api/ledger/' + id, { description: '改' })).status, id).toBe(404);
    expect((await api.post(`/api/ledger/${id}/void`, { reason: '誤登', expectedStatus: 'PENDING' })).status, id).toBe(404);
  }
  expect((await api.post('/api/ledger', entry({ branchId: secondBranch }))).status).toBe(403);
  await role('admin');
  expect((await list()).data.map((r: { id: string }) => r.id)).toEqual([other]);
  expect((await list('?branchId=' + branchId)).meta.total).toBe(0);
});

it('edits and confirms only pending entries', async () => {
  const { id } = await add({ status: 'PENDING' });
  const edited = await api.patch('/api/ledger/' + id, { direction: 'EXPENSE', category: 'UTILITIES', amount: 88.5, description: '改過' });
  expect((await edited.json()).data).toMatchObject({ direction: 'EXPENSE', category: 'UTILITIES', amount: '88.50', description: '改過', status: 'PENDING' });
  expect((await api.patch('/api/ledger/' + id, { category: 'SINGLE_ENTRY' })).status).toBe(400);
  expect((await api.patch('/api/ledger/' + id, {})).status).toBe(400);
  expect((await confirm(id, { amount: 88.5, direction: 'EXPENSE' })).status).toBe(200);
  expect((await api.patch('/api/ledger/' + id, { amount: 1 })).status).toBe(409);
  expect(await saved(id)).toMatchObject({ status: 'CONFIRMED', amount: '88.50' });
});

it('confirms only the amount and direction the user saw', async () => {
  const { id } = await add({ status: 'PENDING', amount: 800 });
  const seen = { amount: 800, direction: 'INCOME' };
  const path = '/api/ledger/' + id;
  // Confirming locks the entry, so a caller must say what it is confirming.
  expect((await api.patch(path, { status: 'CONFIRMED' })).status).toBe(400);
  expect((await api.patch(path, { expected: seen })).status).toBe(400);

  const raced = await whileUncommitted(
    tx => tx.update(ledgerEntries).set({ amount: '8000' }).where(eq(ledgerEntries.id, id)), () => confirm(id, seen));
  expect(raced.status).toBe(409);
  expect((await raced.json()).error).toContain('重新整理');
  expect(await saved(id)).toMatchObject({ status: 'PENDING', amount: '8000.00' });

  await api.patch(path, { direction: 'EXPENSE', category: 'UTILITIES', amount: 800 });
  expect((await confirm(id, seen)).status).toBe(409);
  expect((await saved(id)).status).toBe('PENDING');
  expect((await confirm(id, { ...seen, direction: 'EXPENSE' })).status).toBe(200);
  expect(await saved(id)).toMatchObject({ status: 'CONFIRMED', amount: '800.00' });

  const other = await add({ status: 'PENDING' });
  expect((await api.patch('/api/ledger/' + other.id, { status: 'CONFIRMED', amount: 900 })).status).toBe(200);
  expect(await saved(other.id)).toMatchObject({ status: 'CONFIRMED', amount: '900.00' });
});

it('accepts a future date only while the entry is pending', async () => {
  const tomorrow = addDays(today, 1);
  expect((await api.post('/api/ledger', entry({ entryDate: tomorrow }))).status).toBe(400);
  const { id } = await add({ entryDate: tomorrow, status: 'PENDING' });
  const early = await confirm(id);
  expect(early.status).toBe(400);
  expect((await early.json()).error).toContain('不可晚於今天');
  expect((await api.patch('/api/ledger/' + id, { status: 'CONFIRMED', entryDate: tomorrow })).status).toBe(400);
  expect((await saved(id)).status).toBe('PENDING');
  expect((await api.patch('/api/ledger/' + id, { status: 'CONFIRMED', entryDate: today })).status).toBe(200);
});

it('voids once, with a reason and the status the user saw', async () => {
  const { id } = await add();
  expect((await api.post(`/api/ledger/${id}/void`, { reason: '沒有狀態' })).status).toBe(400);
  expect((await api.post(`/api/ledger/${id}/void`, { reason: '狀態不符', expectedStatus: 'PENDING' })).status).toBe(409);
  expect((await api.post(`/api/ledger/${id}/void`, { reason: ' ', expectedStatus: 'CONFIRMED' })).status).toBe(400);
  expect((await api.post(`/api/ledger/${id}/void`, { reason: '重複登錄', expectedStatus: 'CONFIRMED' })).status).toBe(200);
  expect(await saved(id)).toMatchObject({ status: 'VOIDED', voidReason: '重複登錄' });
  expect((await api.post(`/api/ledger/${id}/void`, { reason: '再一次', expectedStatus: 'CONFIRMED' })).status).toBe(409);
  expect(await summary()).toMatchObject({ otherIncome: 0, net: 0 });
  expect((await list()).data).toMatchObject([{ id, status: 'VOIDED', voidReason: '重複登錄' }]);
});

it('lets only one of a confirmation and a void through', async () => {
  const confirmFirst = await add({ status: 'PENDING' });
  const late = await whileUncommitted(
    tx => tx.update(ledgerEntries).set({ status: 'CONFIRMED' }).where(eq(ledgerEntries.id, confirmFirst.id)),
    () => api.post(`/api/ledger/${confirmFirst.id}/void`, { reason: '取消', expectedStatus: 'PENDING' }));
  expect(late.status).toBe(409);
  expect((await saved(confirmFirst.id)).status).toBe('CONFIRMED');

  const { id } = await add({ status: 'PENDING' });
  const both = await Promise.all([
    confirm(id),
    api.post(`/api/ledger/${id}/void`, { reason: '取消', expectedStatus: 'PENDING' }),
  ]);
  expect(both.map(r => r.status).sort()).toEqual([200, 409]);
});

it('replays a repeated submission instead of adding it twice', async () => {
  const send = () => authRequest('/api/ledger', { token, method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(entry()) });
  const key = randomUUID();
  const [first, second] = [await send(), await send()];
  expect([first.status, second.status]).toEqual([201, 201]);
  expect((await second.json()).data.id).toBe((await first.json()).data.id);
  expect((await list()).meta.total).toBe(1);
});

it('puts a contract receipt taken at 00:30 in Taipei on that Taipei day', async () => {
  await pay({ paymentDate: new Date('2026-03-10T00:30:00+08:00') });
  expect((await list('?from=2026-03-10&to=2026-03-10')).data).toMatchObject([{ entryDate: '2026-03-10' }]);
  expect((await list('?from=2026-03-09&to=2026-03-09')).meta.total).toBe(0);
  expect((await api.get('/api/ledger?from=2026-02-30')).status).toBe(400);
});

it('filters, orders and pages the merged list', async () => {
  await pay({ paymentDate: new Date(addDays(today, -1) + 'T12:00:00+08:00'), paymentMethod: 'LINE_PAY' });
  await add({ entryDate: addDays(today, -2) });
  await add(expense({ paymentMethod: 'LINE_PAY' }));
  const categories = async (query: string) => (await list(query)).data.map((r: { category: string }) => r.category);
  expect(await categories('')).toEqual(['SUPPLIES', 'CONTRACT_PAYMENT', 'VENUE_RENTAL']);
  expect(await categories('?limit=1&page=2')).toEqual(['CONTRACT_PAYMENT']);
  expect((await list('?limit=1&page=2')).meta).toEqual({ total: 3, page: 2, limit: 1, totalPages: 3 });
  expect(await categories('?method=LINE_PAY')).toEqual(['SUPPLIES', 'CONTRACT_PAYMENT']);
  expect(await categories('?direction=INCOME')).toEqual(['CONTRACT_PAYMENT', 'VENUE_RENTAL']);
  expect(await categories('?category=VENUE_RENTAL')).toEqual(['VENUE_RENTAL']);
  expect(await categories('?status=PENDING')).toEqual([]);
  expect(await summary('?method=LINE_PAY')).toMatchObject({ contractIncome: 1000, otherIncome: 0, expense: 300, net: 700 });
  expect((await api.get('/api/ledger?direction=NOPE')).status).toBe(400);
});

it('exports the filtered rows exactly as listed, without live formulas', async () => {
  await pay({ amount: '1000' });
  await add({ description: '=1+1' });
  await add(expense({ amount: 300.5 }));
  const rows = (await list('?direction=INCOME')).data as { description: string; amount: string }[];
  const response = await api.get('/api/ledger/export?direction=INCOME');
  const lines = (await response.text()).replace('\ufeff', '').split('\r\n').slice(1).map(line => line.split(','));
  expect(lines).toHaveLength(rows.length);
  const amounts = lines.map(cells => Number(cells.find(cell => /^\d+(\.\d+)?$/.test(cell))));
  expect(amounts).toEqual(rows.map(row => Number(row.amount)));
  expect(lines.flat()).toContain("'=1+1");
  expect(lines.flat()).not.toContain('=1+1');
  const [log] = await db.select().from(auditLogs).where(and(eq(auditLogs.action, 'export'), eq(auditLogs.resourceType, 'ledger_entries')))
    .orderBy(desc(auditLogs.createdAt)).limit(1);
  expect(log).toMatchObject({ branchId, metadata: { count: 2, filters: { direction: 'INCOME' } } });

  const sheet = await api.get('/api/ledger/export?format=xlsx');
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await sheet.arrayBuffer());
  expect(workbook.worksheets[0]!.rowCount).toBe(4);
});

it('undoes a new entry by voiding it, and restores edits and voids', async () => {
  const { id } = await add({ status: 'PENDING' });
  expect((await confirm(id)).status).toBe(200);
  expect((await revert(await operation(id, 'create'))).status).toBe(409);
  expect((await revert(await operation(id, 'update'))).status).toBe(200);
  expect((await saved(id)).status).toBe('PENDING');

  const second = await add();
  const undone = await revert(await operation(second.id, 'create'));
  expect(undone.status, await undone.clone().text()).toBe(200);
  expect(await saved(second.id)).toMatchObject({ status: 'VOIDED', voidReason: '由操作紀錄還原' });

  const third = await add();
  await api.post(`/api/ledger/${third.id}/void`, { reason: '誤作廢', expectedStatus: 'CONFIRMED' });
  expect((await revert(await operation(third.id, 'update'))).status).toBe(200);
  expect(await saved(third.id)).toMatchObject({ status: 'CONFIRMED', voidReason: null });
});

it('never undoes an edit under an entry that has since been confirmed or voided', async () => {
  const { id } = await add({ status: 'PENDING', amount: 500 });
  await api.patch('/api/ledger/' + id, { amount: 600 });
  const edit = await operation(id, 'update');
  await confirm(id, { amount: 600, direction: 'INCOME' });
  const confirmation = await operation(id, 'update');
  expect((await revert(edit)).status).toBe(409);
  expect(await saved(id)).toMatchObject({ status: 'CONFIRMED', amount: '600.00' });
  expect((await revert(confirmation)).status).toBe(200);
  expect((await revert(edit)).status).toBe(200);
  expect(await saved(id)).toMatchObject({ status: 'PENDING', amount: '500.00' });

  const other = await add({ status: 'PENDING', amount: 500 });
  await api.patch('/api/ledger/' + other.id, { amount: 600 });
  const second = await operation(other.id, 'update');
  await api.post(`/api/ledger/${other.id}/void`, { reason: '重複', expectedStatus: 'PENDING' });
  expect((await revert(second)).status).toBe(409);
  expect(await saved(other.id)).toMatchObject({ status: 'VOIDED', amount: '600.00' });
});

it('follows the payments permission of the job title, also for store managers', async () => {
  const { id } = await add({ status: 'PENDING' });
  const grant = (permissionsConfig: object) => db.update(jobTitles).set({ permissionsConfig }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
  const statuses = (requests: Promise<Response>[]) => Promise.all(requests).then(all => all.map(response => response.status));
  const reads = () => statuses(['', '/summary', '/export'].map(path => api.get('/api/ledger' + path)));
  const writes = () => statuses([api.post('/api/ledger', entry()), confirm(id),
    api.post(`/api/ledger/${id}/void`, { reason: '測試', expectedStatus: 'PENDING' })]);

  await grant({ members: { read: true }, contracts: { read: true } });
  expect(await reads()).toEqual([403, 403, 403]);
  expect(await writes()).toEqual([403, 403, 403]);
  await grant({ payments: { read: true } });
  expect(await reads()).toEqual([200, 200, 200]);
  expect(await writes()).toEqual([403, 403, 403]);
  expect(await saved(id)).toMatchObject({ status: 'PENDING' });
});

it('refuses inconsistent rows at the database', async () => {
  await expect(foreign({ amount: '0' })).rejects.toThrow();
  await expect(foreign({ status: 'VOIDED' })).rejects.toThrow();
  await expect(foreign({ voidReason: '沒有作廢' })).rejects.toThrow();
});
