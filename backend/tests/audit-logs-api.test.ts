import { desc, eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { auditLogs, branches, contracts, db, employees, members, users, payments, tenants } from '../src/db/index.js';
import { recordAuthentication } from '../src/services/audit-context.js';
import { invalidateAuthChecks } from '../src/services/auth-cache.js';
import { createStaffSession } from '../src/auth/staff-session.js';
import {
  authRequest, createTestFixtures, cleanupTestFixtures, getAuthToken, TEST_TENANT_ID as tenantId,
  TEST_CONTRACT_ID, TEST_MEMBER_ID, TEST_EMPLOYEE_ID, TEST_BRANCH_ID as branchId, TEST_TENANT_B_ID, TEST_JOB_TITLE_ID
} from './helpers.js';

const base = '/api/audit-logs';
const marker = randomUUID();
let admin: string, manager: string, staff: string, viceManager: string;
type Row = typeof auditLogs.$inferInsert;
async function operation(rows: Partial<Row>[]) {
  const id = randomUUID();
  await db.insert(auditLogs).values(rows.map(row => ({
    operationId: id, tenantId, branchId, userId: marker,
    actorType: 'staff', action: 'update' as const, resourceType: 'members', resourceId: randomUUID(), ...row
  })));
  return id;
}
const page = (token: string, query = '', userId = marker) => authRequest(base + '?userId=' + userId + query, { token });
const detail = (token: string, id: string) => authRequest(base + '/operations/' + id, { token });
const revert = (token: string, id: string) => authRequest(base + '/operations/' + id + '/revert', {
  token, method: 'POST', body: JSON.stringify({ reason: '訂正' })
});
beforeAll(async () => {
  await createTestFixtures();
  admin = await getAuthToken();
  for (const role of ['manager', 'staff', 'vice_manager'] as const) {
    const [u] = await db.insert(users).values({
      email: randomUUID() + '@test.test', role, tenantId,
      employeeId: role === 'manager' ? TEST_EMPLOYEE_ID : null
    }).returning();
    const session = (await createStaffSession(u))!;
    if (role === 'manager') manager = session.token;
    else if (role === 'staff') staff = session.token;
    else viceManager = session.token;
  }
});
afterAll(cleanupTestFixtures);

it('redacts employee pay in both manager snapshots', async () => {
  const id = await operation([{ userId: randomUUID(), resourceType: 'employees', oldValues: { basic_salary: 90000 }, newValues: { basicSalary: 200000 } }]);
  expect((await (await detail(manager, id)).json()).changes[0]).toMatchObject({ oldValues: {}, newValues: {} });
  expect((await (await detail(admin, id)).json()).changes[0].oldValues.basic_salary).toBe(90000);
});

it('lets a manager revert only what a manager may change directly', async () => {
  const other = randomUUID(); // keeps these rows out of the listings the other tests assert on
  const adminOnly = [{ resourceType: 'revenue_targets' }, { resourceType: 'kpi_templates', action: 'delete' as const },
    { resourceType: 'coupons', action: 'delete' as const }, { resourceType: 'membership_plans', branchId: null }];
  for (const row of adminOnly) {
    const id = await operation([{ ...row, userId: other }]);
    const response = await revert(manager, id);
    expect([row.resourceType, response.status]).toEqual([row.resourceType, 403]);
    expect((await (await detail(manager, id)).json()).revert.revertible).toBe(false);
    // The admin gets past the permission check and stops at the missing snapshot of this synthetic row.
    expect((await revert(admin, id)).status).toBe(409);
  }
  expect((await revert(manager, await operation([{ resourceType: 'leads', userId: other }]))).status).toBe(409);
});

it('scopes summaries, filters and detail to visible rows and denies a partial revert', async () => {
  const scopeUser = randomUUID();
  const scopedOp = (rows: Partial<Row>[]) => operation(rows.map(row => ({ userId: scopeUser, ...row })));
  const mixed = await scopedOp([{}, { branchId: randomUUID() }, { resourceType: 'salary_records' },
  { resourceType: 'promotion_records' }, { resourceType: 'performance_reviews' }]);
  const shared = await scopedOp([{ resourceType: 'job_titles', branchId: null }]);
  const unowned = await scopedOp([{ branchId: null }]);
  const foreign = await scopedOp([{ tenantId: TEST_TENANT_B_ID }]);
  for (const token of [staff, viceManager]) {
    expect((await page(token, '', scopeUser)).status).toBe(403);
    expect((await detail(token, mixed)).status).toBe(403);
    expect((await revert(token, mixed)).status).toBe(403);
  }
  expect((await detail(admin, foreign)).status).toBe(404);
  expect((await detail(manager, unowned)).status).toBe(404);
  expect((await revert(manager, mixed)).status).toBe(400);
  expect((await revert(admin, foreign)).status).toBe(404);
  const list = await (await page(manager, '', scopeUser)).json();
  expect(list.data.map((o: { operationId: string }) => o.operationId).sort()).toEqual([mixed, shared].sort());
  expect((await (await page(manager, '&resourceType=salary_records', scopeUser)).json()).data).toEqual([]);
  const body = await (await detail(manager, mixed)).json();
  expect(body.changes).toHaveLength(1);
  expect(body.operation.resources).toEqual([{ type: 'members', count: 1 }]);
  expect(body.revert).toMatchObject({ revertible: false, mode: null, reason: '含有其他分店或受限資料的變更' });
  expect((await (await detail(admin, mixed)).json()).changes).toHaveLength(5);
});

it('paginates tied operation times without splitting operations or losing rows', async () => {
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push(await operation([{ resourceType: 'leads', createdAt: new Date('2020-01-01') },
  { createdAt: new Date('2020-01-02') }]));
  const seen = [];
  let cursor = '';
  do {
    const res = await page(admin, '&from=2020-01-01&to=2020-01-03&resourceType=leads&limit=3' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    expect(res.status).toBe(200);
    const body = await res.json();
    for (const op of body.data) {
      seen.push(op.operationId);
      expect(op.resources).toHaveLength(2);
    }
    cursor = body.nextCursor;
  } while (cursor && seen.length <= 5);
  expect(seen).toEqual(ids.sort().reverse());
  expect((await page(admin, '&cursor=broken')).status).toBe(400);
});

it('lists an operation by a filter that only a later change matches, at the time of its first change', async () => {
  const first = new Date('2020-02-01'), later = new Date('2020-02-02');
  const id = await operation([{ resourceType: 'leads', createdAt: first }, { createdAt: later }]);
  const body = await (await page(admin, '&from=2020-02-01&to=2020-02-03&resourceType=members')).json();
  expect(body.data).toMatchObject([{ operationId: id, at: first.toISOString().replace('.000Z', '.000000Z'),
    resources: expect.arrayContaining([{ type: 'leads', count: 1 }, { type: 'members', count: 1 }]) }]);
});

it('pages through a filter that matches thousands of changes, newest operation first', async () => {
  const user = randomUUID(), ops: string[] = [], rows: Partial<Row>[] = [];
  for (let i = 0; i < 1700; i++) {
    const operationId = randomUUID();
    ops.push(operationId);
    for (let j = 0; j < 3; j++) rows.push({ operationId, userId: user, createdAt: new Date(Date.UTC(2020, 5, 1) + i * 60000) });
  }
  for (let i = 0; i < rows.length; i += 1000) await db.insert(auditLogs).values(rows.slice(i, i + 1000).map(row => (
    { tenantId, branchId, actorType: 'staff', action: 'update' as const, resourceType: 'members', resourceId: randomUUID(), ...row })));
  const seen: string[] = [];
  let cursor = '';
  do {
    const res = await authRequest(base + '?userId=' + user + '&from=2020-06-01&to=2020-06-03&limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), { token: admin });
    const body = await res.json();
    seen.push(...body.data.map((o: { operationId: string }) => o.operationId));
    cursor = body.nextCursor;
  } while (cursor);
  expect(seen).toEqual(ops.reverse());
}, 60000);

it('explains why an operation cannot be reverted', async () => {
  const generic = await operation([{}]);
  const redacted = await operation([{ metadata: { redacted: ['id_number'] } }]);
  const signIn = await operation([{ action: 'login', resourceType: 'users' }]);
  const signature = await operation([{ resourceType: 'contracts', requestMethod: 'POST', requestPath: `/api/contracts/${randomUUID()}/signature` }]);
  const legacy = randomUUID();
  await operation([{ operationId: null, id: legacy }]);
  for (const [id, reason] of [[generic, '資料已變更'], [redacted, '缺少還原所需'], [signIn, '不需要還原'], [signature, '重新簽署'], [legacy, '舊格式']] as const) {
    const body = await (await detail(admin, id)).json();
    expect(body.operation.legacy).toBe(id === legacy);
    expect(body.revert).toMatchObject({ revertible: false, mode: null, reason: expect.stringContaining(reason) });
    expect(body.revert.conflicts).toHaveLength(id === generic ? 1 : 0);
  }
  const reversal = await operation([{ revertsOperationId: generic }]);
  expect((await (await detail(admin, generic)).json()).operation.reverted).toBe(true);
  expect((await (await detail(admin, reversal)).json()).revert.revertible).toBe(false);
});

it('applies all filters to visible changes, using Taipei calendar days', async () => {
  const resourceId = randomUUID();
  const id = await operation([{ resourceId, action: 'delete', createdAt: new Date('2026-12-09T16:00:00Z') }]);
  const filters = '&from=2026-12-10&to=2026-12-10&actorType=staff&action=delete&branchId=' + branchId + '&resourceId=' + resourceId;
  expect((await (await page(admin, filters)).json()).data).toMatchObject([{ operationId: id }]);
  // Each filter on its own excludes the row.
  for (const [match, miss] of [['to=2026-12-10', 'to=2026-12-09'], ['from=2026-12-10', 'from=2026-12-11'], ['actorType=staff', 'actorType=member'],
    ['action=delete', 'action=create'], [branchId, randomUUID()], [resourceId, randomUUID()]] as const) {
    const res = await page(admin, filters.replace(match, miss));
    expect([miss, (await res.json()).data ?? []]).toEqual([miss, []]);
  }
});

it('redacts historical snapshots and rejects mixed-tenant or gateway operations', async () => {
  const id = await operation([{ newValues: { id_number: 'private', full_name: 'Test' }, oldValues: { id_number: 'former' } }]);
  const body = await (await detail(admin, id)).json();
  expect(body.changes).toMatchObject([{ newValues: { full_name: 'Test' }, oldValues: {}, redacted: ['id_number'] }]);
  expect(body.revert).toMatchObject({ revertible: false, reason: '缺少還原所需的原始值' });
  const mixed = await operation([{}, { tenantId: TEST_TENANT_B_ID }]);
  expect((await (await detail(admin, mixed)).json()).revert).toMatchObject({ revertible: false, reason: '含有其他分店或受限資料的變更' });
  const [receipt] = await db.insert(payments).values({ tenantId, branchId, contractId: TEST_CONTRACT_ID, memberId: TEST_MEMBER_ID,
    paymentMethod: 'CASH', amount: '1', receiptNo: 'gateway-receipt' }).returning({ id: payments.id });
  try {
    const gateway = await operation([{
      resourceType: 'payments', resourceId: receipt.id, action: 'create', requestMethod: 'POST', requestPath: '/api/payments',
      newValues: { type: 'INCOME', contract_id: TEST_CONTRACT_ID, receipt_no: 'gateway-receipt' }
    }]);
    const reason = '已開立收據的收款無法作廢，請改辦退款';
    const response = await revert(admin, gateway);
    expect([response.status, (await response.json()).error]).toEqual([400, reason]);
    expect((await (await detail(admin, gateway)).json()).revert).toMatchObject({ revertible: false, reason });
    expect((await db.select().from(payments).where(eq(payments.id, receipt.id)))[0].status).toBe('COMPLETED');
  } finally {
    await db.delete(payments).where(eq(payments.id, receipt.id));
  }
});

it('requires manual handling when the contract already has a completed refund', async () => {
  const id = await operation([{ resourceType: 'payments', action: 'create', requestMethod: 'POST', requestPath: '/api/payments',
    newValues: { type: 'INCOME', contract_id: TEST_CONTRACT_ID, receipt_no: null } }]);
  const [refund] = await db.insert(payments).values({ tenantId, branchId, contractId: TEST_CONTRACT_ID,
    memberId: TEST_MEMBER_ID, type: 'REFUND', paymentMethod: 'CASH', amount: '-1' }).returning({ id: payments.id });
  try {
    expect((await revert(admin, id)).status).toBe(400);
    expect((await (await detail(admin, id)).json()).revert).toMatchObject({ revertible: false, mode: null, reason: '已有退款紀錄' });
  } finally {
    await db.delete(payments).where(eq(payments.id, refund.id));
  }
});

it('defaults to the last 30 days and caps the date range at 92 days', async () => {
  const id = randomUUID();
  const now = Date.now();
  const recent = await operation([{ resourceId: id, createdAt: new Date(now - 29 * 86400000) }]);
  await operation([{ resourceId: id, createdAt: new Date(now - 31 * 86400000) }]);
  expect((await (await page(admin, '&resourceId=' + id)).json()).data).toMatchObject([{ operationId: recent }]);
  expect((await page(admin, '&from=2026-01-01&to=2026-04-03')).status).toBe(400);
});

it('limits a manager to account changes and sign-ins of their own branch staff', async () => {
  const otherBranch = randomUUID(), otherEmployee = randomUUID();
  await db.insert(branches).values({ id: otherBranch, name: 'Other', code: otherBranch.slice(0, 8), tenantId });
  await db.insert(employees).values({ id: otherEmployee, fullName: 'Other', branchId: otherBranch, jobTitleId: TEST_JOB_TITLE_ID,
    employeeCode: otherBranch.slice(0, 8), employmentType: 'FULL_TIME', hireDate: '2026-01-01', tenantId });
  const accounts = [];
  for (const employeeId of [TEST_EMPLOYEE_ID, otherEmployee, null]) accounts.push(...await db.insert(users)
    .values({ email: randomUUID() + '@test.test', role: 'staff', tenantId, employeeId }).returning({ id: users.id }));
  try {
    const visible = async (token: string, id: string) => {
      const ops = (await (await authRequest(base + '?resourceType=users&resourceId=' + id, { token })).json()).data;
      const details = await Promise.all(ops.map(async (o: { operationId: string }) => (await detail(token, o.operationId)).status));
      return details.length > 0 && details.every(status => status === 200);
    };
    for (const { id } of accounts) {
      await db.update(users).set({ role: 'manager' }).where(eq(users.id, id));
      await recordAuthentication('login', 'users', { id, tenantId });
    }
    const rows = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, accounts[0].id));
    expect(rows.map(r => [r.action, r.branchId]).sort()).toEqual([['create', branchId], ['login', branchId], ['update', branchId]]);
    expect(await Promise.all(accounts.map(({ id }) => visible(manager, id)))).toEqual([true, false, false]);
    expect(await Promise.all(accounts.map(({ id }) => visible(admin, id)))).toEqual([true, true, true]);
    const [signIn] = (await db.select().from(auditLogs).where(eq(auditLogs.resourceId, accounts[1].id))).filter(r => r.action === 'login');
    expect([signIn.branchId, (await detail(manager, signIn.operationId!)).status]).toEqual([otherBranch, 404]);
  } finally {
    await db.delete(users).where(inArray(users.id, accounts.map(a => a.id)));
    await db.delete(employees).where(eq(employees.id, otherEmployee));
    await db.delete(branches).where(eq(branches.id, otherBranch));
  }
});

it('refuses a suspended gym and a deactivated admin', async () => {
  const [u] = await db.insert(users).values({ email: randomUUID() + '@test.test', role: 'admin', tenantId }).returning();
  const { token } = (await createStaffSession(u))!;
  expect((await page(token)).status).toBe(200);
  try {
    await db.update(tenants).set({ tenantStatus: 'suspended' }).where(eq(tenants.id, tenantId));
    await invalidateAuthChecks();
    expect((await page(token)).status).toBe(403);
  } finally {
    await db.update(tenants).set({ tenantStatus: 'trial' }).where(eq(tenants.id, tenantId));
    await invalidateAuthChecks();
  }
  await db.update(users).set({ isActive: false }).where(eq(users.id, u.id));
  await invalidateAuthChecks();
  expect((await page(token)).status).toBe(403);
});

it('names the subject of a change and finds an employee as staff or coach', async () => {
  const employeeId = randomUUID(), other = randomUUID();
  const ops = {
    live: await operation([{ userId: other, employeeId, resourceId: TEST_MEMBER_ID, newValues: { phone: '1' } }]),
    renamed: await operation([{ userId: other, resourceId: TEST_MEMBER_ID, newValues: { full_name: '新名' } }]),
    deleted: await operation([{ userId: other, resourceType: 'leads', action: 'delete', oldValues: { full_name: '已刪名單' } }]),
    several: await operation([{ userId: other, newValues: { full_name: '甲' } }, { userId: other, newValues: { full_name: '甲' } }]),
    contract: await operation([{ userId: other, resourceType: 'contracts', resourceId: TEST_CONTRACT_ID }]),
    logged: await operation([{ userId: other, resourceType: 'contract_logs', resourceId: randomUUID() },
      { userId: other, resourceType: 'contracts', resourceId: TEST_CONTRACT_ID }]),
    viaMember: await operation([{ userId: other, resourceType: 'check_ins', newValues: { member_id: TEST_MEMBER_ID } }]),
    malformed: await operation([{ userId: other, resourceType: 'check_ins', newValues: { member_id: 'x' } }]),
    coach: await operation([{ userId: employeeId, actorType: 'coach' }]),
  };
  const [member] = await db.select().from(members).where(eq(members.id, TEST_MEMBER_ID));
  const [contract] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
  const list = (await (await page(admin, '', other)).json()).data as { operationId: string; subject: string | null }[];
  const subject = (id: string) => list.find(o => o.operationId === id)!.subject;
  expect(subject(ops.live)).toBe(member.fullName);
  expect(subject(ops.renamed)).toBe('新名');
  expect(subject(ops.deleted)).toBe('已刪名單');
  expect(subject(ops.several)).toBe('甲 等');
  expect(subject(ops.contract)).toBe(`${member.fullName}（${contract.contractNo}）`);
  expect(subject(ops.logged)).toBe(subject(ops.contract));
  expect(subject(ops.viaMember)).toBe(member.fullName);
  expect(subject(ops.malformed)).toBeNull();
  const byEmployee = await (await authRequest(base + '?employeeId=' + employeeId, { token: admin })).json();
  expect(byEmployee.data.map((o: { operationId: string }) => o.operationId).sort()).toEqual([ops.live, ops.coach].sort());
});

it('keeps a manager from undoing an admin change of branch type or status', async () => {
  const path = '/api/branches/' + branchId;
  const patch = (body: object, token: string) => authRequest(path, { token, method: 'PATCH', body: JSON.stringify(body) });
  const [before] = await db.select().from(branches).where(eq(branches.id, branchId));
  const lastOperation = async () => (await db.select().from(auditLogs).where(eq(auditLogs.resourceId, branchId))
    .orderBy(desc(auditLogs.createdAt)).limit(1))[0].operationId!;
  try {
    const type = before.type === 'HEADQUARTER' ? 'BRANCH' : 'HEADQUARTER';
    expect((await patch({ type }, admin)).status).toBe(200);
    expect((await patch({ type: before.type }, manager)).status).toBe(403);
    expect((await revert(manager, await lastOperation())).status).toBe(403);
    expect((await db.select().from(branches).where(eq(branches.id, branchId)))[0].type).toBe(type);
    // Fields a manager may edit stay revertible.
    expect((await patch({ phone: '0299999999' }, manager)).status).toBe(200);
    expect((await revert(manager, await lastOperation())).status).toBe(200);
  } finally {
    await db.update(branches).set({ type: before.type, phone: before.phone }).where(eq(branches.id, branchId));
  }
});

it('keeps a gym admin from undoing what the platform set', async () => {
  const [root] = await db.insert(users).values({ email: randomUUID() + '@test.test', role: 'super_admin', tenantId: null }).returning();
  const { token } = (await createStaffSession(root))!;
  const [before] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  try {
    const changed = await authRequest('/api/admin/tenants/' + tenantId, { token, method: 'PATCH', body: JSON.stringify({ billing_cycle: 'yearly' }) });
    expect(changed.status).toBe(200);
    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.userId, root.id)).orderBy(desc(auditLogs.createdAt)).limit(1);
    const reason = '平台管理員的操作無法由場館還原';
    expect((await (await detail(admin, log.operationId!)).json()).revert).toMatchObject({ revertible: false, reason });
    const response = await revert(admin, log.operationId!);
    expect([response.status, (await response.json()).error]).toEqual([400, reason]);
    expect((await db.select().from(tenants).where(eq(tenants.id, tenantId)))[0].billingCycle).toBe('yearly');
    // A change made straight in the database is not the gym's to undo either.
    const direct = await operation([{ resourceType: 'tenants', resourceId: tenantId, branchId: null, oldValues: { billing_cycle: 'monthly' }, newValues: { billing_cycle: 'yearly' } }]);
    expect((await (await revert(admin, direct)).json()).error).toBe(reason);
  } finally {
    await db.update(tenants).set({ billingCycle: before.billingCycle }).where(eq(tenants.id, tenantId));
    await db.delete(users).where(eq(users.id, root.id));
  }
});
