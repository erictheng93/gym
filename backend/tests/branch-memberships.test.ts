import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLogs, branches, contracts, db, employeeBranches, employees, memberBranches, members, payments, users } from '../src/db/index.js';
import { invalidateTenantBranchesCache } from '../src/utils/tenant-cache.js';
import { whileUncommitted } from './blocked-by.js';
import {
  authRequest, cleanupTestFixtures, createTestFixtures, getAuthToken, TEST_BRANCH_B_ID, TEST_BRANCH_ID, TEST_CONTRACT_ID, TEST_PLAN_ID,
  TEST_EMPLOYEE_B_ID, TEST_EMPLOYEE_ID, TEST_JOB_TITLE_ID, TEST_MEMBER_B_ID, TEST_MEMBER_ID, TEST_TENANT_ID, TEST_USER_ID,
} from './helpers.js';

const other = crypto.randomUUID();
const second = crypto.randomUUID();
let token: string;

beforeAll(async () => {
  await createTestFixtures();
  token = await getAuthToken();
  await db.insert(branches).values([
    { id: other, tenantId: TEST_TENANT_ID, name: 'Other', code: 'OTHER' },
    { id: second, tenantId: TEST_TENANT_ID, name: 'Another', code: 'ANOTHER' },
  ]);
  invalidateTenantBranchesCache(TEST_TENANT_ID);
});

afterEach(async () => {
  await db.delete(employeeBranches).where(eq(employeeBranches.tenantId, TEST_TENANT_ID));
  await db.delete(memberBranches).where(eq(memberBranches.tenantId, TEST_TENANT_ID));
  await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
  await db.update(employees).set({ branchId: TEST_BRANCH_ID, customPermissions: null }).where(eq(employees.id, TEST_EMPLOYEE_ID));
  await db.update(members).set({ branchId: TEST_BRANCH_ID }).where(eq(members.id, TEST_MEMBER_ID));
  await db.update(branches).set({ status: 'published' }).where(eq(branches.id, other));
});

afterAll(async () => {
  await cleanupTestFixtures();
  invalidateTenantBranchesCache(TEST_TENANT_ID);
});

describe('Membership audit scope', () => {
  it('files employee changes under the main branch and defaults teaching to off', async () => {
    const [row] = await db.insert(employeeBranches)
      .values({ tenantId: TEST_TENANT_ID, employeeId: TEST_EMPLOYEE_ID, otherBranchId: other }).returning();
    expect(row!.canTeach).toBe(false);
    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, row!.id));
    expect(log).toMatchObject({ resourceType: 'employee_branches', tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID });
  });

  it('files member changes under the main branch', async () => {
    const [row] = await db.insert(memberBranches)
      .values({ tenantId: TEST_TENANT_ID, memberId: TEST_MEMBER_ID, otherBranchId: other }).returning();
    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, row!.id));
    expect(log).toMatchObject({ resourceType: 'member_branches', tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID });
  });
});

describe('Employee branches', () => {
  const get = (id = TEST_EMPLOYEE_ID) => authRequest(`/api/employees/${id}/branches`, { token });
  const put = (items: { branchId: string; canTeach: boolean }[], id = TEST_EMPLOYEE_ID) =>
    authRequest(`/api/employees/${id}/branches`, {
      token, method: 'PUT', body: JSON.stringify({ branches: items }),
    });
  const rows = () => db.select().from(employeeBranches).where(eq(employeeBranches.employeeId, TEST_EMPLOYEE_ID));
  const teaching = { branchId: other, canTeach: true };
  const extra = { branchId: second, canTeach: false };

  it('returns the main branch and other branches in name order on save and read', async () => {
    const saved = await put([{ ...teaching, branchId: other.toUpperCase() }, extra]);
    expect(saved.status).toBe(200);
    const expected = {
      mainBranch: { id: TEST_BRANCH_ID, name: 'Test Branch' },
      branches: [{ ...extra, name: 'Another' }, { ...teaching, name: 'Other' }],
    };
    expect((await saved.json()).data).toEqual(expected);
    const read = await get();
    expect(read.status).toBe(200);
    expect((await read.json()).data).toEqual(expected);
  });

  it('removes all other branches on an explicit empty list', async () => {
    expect((await put([teaching])).status).toBe(200);
    expect((await put([])).status).toBe(200);
    expect(await rows()).toHaveLength(0);
  });

  it('updates the same row once when canTeach changes and skips identical writes', async () => {
    expect((await put([extra])).status).toBe(200);
    const [original] = await rows();
    const changed = [{ ...extra, canTeach: true }];
    expect((await put(changed)).status).toBe(200);
    expect((await put(changed)).status).toBe(200);
    expect(await rows()).toEqual([{ ...original, canTeach: true }]);
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, original!.id));
    expect(logs).toHaveLength(2);
    expect(logs.find(log => log.action === 'update')).toMatchObject({
      branchId: TEST_BRANCH_ID, oldValues: { can_teach: false }, newValues: { can_teach: true },
    });
  });

  it('rejects duplicate branch IDs regardless of case without writing any rows', async () => {
    const response = await put([teaching, { ...teaching, branchId: other.toUpperCase() }]);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('其他分店不可重複');
    expect(await rows()).toHaveLength(0);
  });

  it.each([
    ['main', TEST_BRANCH_ID, '主店不需重複加入'],
    ['foreign', TEST_BRANCH_B_ID, '無效的分店'],
    ['archived', other, '無效的分店'],
  ] as const)('rejects a new %s branch without removing existing ones', async (kind, branchId, error) => {
    expect((await put([extra])).status).toBe(200);
    if (kind === 'archived') await db.update(branches).set({ status: 'archived' }).where(eq(branches.id, other));
    const response = await put([{ branchId, canTeach: false }]);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe(error);
    expect(await rows()).toMatchObject([{ otherBranchId: second }]);
  });

  it('keeps an existing archived branch when a different one is added', async () => {
    expect((await put([teaching])).status).toBe(200);
    await db.update(branches).set({ status: 'archived' }).where(eq(branches.id, other));
    const response = await put([teaching, extra]);
    expect(response.status).toBe(200);
    expect((await response.json()).data.branches).toEqual([{ ...extra, name: 'Another' }, { ...teaching, name: 'Other' }]);
    expect(await rows()).toHaveLength(2);
  });

  it('rejects malformed IDs, missing flags and lists over the limit', async () => {
    expect((await get('bad-id')).status).toBe(400);
    expect((await put([{ branchId: 'bad-id', canTeach: false }])).status).toBe(400);
    expect((await authRequest(`/api/employees/${TEST_EMPLOYEE_ID}/branches`, {
      token, method: 'PUT', body: JSON.stringify({ branches: [{ branchId: other }] }),
    })).status).toBe(400);
    const tooMany = Array.from({ length: 101 }, () => ({ branchId: crypto.randomUUID(), canTeach: false }));
    const response = await put(tooMany);
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe('VALIDATION_ERROR');
    expect(await rows()).toHaveLength(0);
  });

  it('hides employees from other tenants for both operations', async () => {
    expect((await get(TEST_EMPLOYEE_B_ID)).status).toBe(404);
    expect((await put([teaching], TEST_EMPLOYEE_B_ID)).status).toBe(404);
  });

  it.each([extra, teaching])('validates $branchId against the main branch after a concurrent transfer', async item => {
    const response = await whileUncommitted(
      tx => tx.update(employees).set({ branchId: other }).where(eq(employees.id, TEST_EMPLOYEE_ID)),
      () => put([item]),
    );
    if (item.branchId === other) {
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe('主店不需重複加入');
      expect(await rows()).toHaveLength(0);
    } else {
      expect(response.status).toBe(200);
      expect((await response.json()).data).toEqual({
        mainBranch: { id: other, name: 'Other' }, branches: [{ ...extra, name: 'Another' }],
      });
    }
  });

  it('serializes two concurrent requests adding the same branch', async () => {
    const responses = await Promise.all([put([teaching]), put([teaching])]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    expect(await rows()).toMatchObject([{ otherBranchId: other, canTeach: true }]);
  });

  it('reads the latest membership after waiting for another writer on the employee', async () => {
    const response = await whileUncommitted(async tx => {
      await tx.select({ id: employees.id }).from(employees).where(eq(employees.id, TEST_EMPLOYEE_ID)).for('update');
      await tx.insert(employeeBranches).values({ tenantId: TEST_TENANT_ID, employeeId: TEST_EMPLOYEE_ID, otherBranchId: other });
    }, () => put([teaching]));
    expect(response.status).toBe(200);
    expect(await rows()).toMatchObject([{ otherBranchId: other, canTeach: true }]);
  });

  it('allows a manager to read only employees based at their own branch and never write', async ({ onTestFinished }) => {
    const [target] = await db.insert(employees).values({
      tenantId: TEST_TENANT_ID, branchId: other, employeeCode: 'OTHER', fullName: 'Other employee',
      jobTitleId: TEST_JOB_TITLE_ID, employmentType: 'FULL_TIME', hireDate: '2026-01-01',
    }).returning();
    onTestFinished(async () => { await db.delete(employees).where(eq(employees.id, target!.id)); });
    expect((await put([{ branchId: TEST_BRANCH_ID, canTeach: false }], target!.id)).status).toBe(200);
    await db.update(users).set({ role: 'manager' }).where(eq(users.id, TEST_USER_ID));
    expect((await get()).status).toBe(200);
    expect((await put([teaching])).status).toBe(403);
    expect((await get(target!.id)).status).toBe(404);
    expect(await rows()).toHaveLength(0);
  });

  it('denies front desk access even to their own employee record', async () => {
    await db.update(users).set({ role: 'staff' }).where(eq(users.id, TEST_USER_ID));
    expect((await get()).status).toBe(403);
    expect((await put([teaching])).status).toBe(403);
  });

  it('hides a promoted main branch through a save and restores it when the transfer is reversed', async () => {
    expect((await put([teaching])).status).toBe(200);
    const [original] = await rows();
    const move = (branchId: string) => db.update(employees).set({ branchId }).where(eq(employees.id, TEST_EMPLOYEE_ID));
    await move(other);
    expect((await (await get()).json()).data).toEqual({ mainBranch: { id: other, name: 'Other' }, branches: [] });
    expect((await put([extra])).status).toBe(200);
    await move(TEST_BRANCH_ID);
    expect((await (await get()).json()).data.branches).toEqual([{ ...extra, name: 'Another' }, { ...teaching, name: 'Other' }]);
    expect(await rows()).toContainEqual(original);
  });
});

describe('Member branches', () => {
  const get = (id = TEST_MEMBER_ID) => authRequest(`/api/members/${id}/branches`, { token });
  const put = (branchIds: string[], id = TEST_MEMBER_ID) => authRequest(`/api/members/${id}/branches`, {
    token, method: 'PUT', body: JSON.stringify({ branchIds }),
  });
  const rows = () => db.select().from(memberBranches).where(eq(memberBranches.memberId, TEST_MEMBER_ID));
  const move = (branchId: string) => db.update(members).set({ branchId }).where(eq(members.id, TEST_MEMBER_ID));

  it('replaces only changed branches, reads them in name order and clears on explicit []', async () => {
    const expected = {
      mainBranch: { id: TEST_BRANCH_ID, name: 'Test Branch' },
      branches: [{ branchId: second, name: 'Another' }, { branchId: other, name: 'Other' }],
    };
    const saved = await put([other.toUpperCase(), second]);
    expect(saved.status).toBe(200);
    expect((await saved.json()).data).toEqual(expected);
    expect((await (await get()).json()).data).toEqual(expected);
    const original = (await rows()).find(r => r.otherBranchId === other)!;
    expect((await put([second, other])).status).toBe(200);
    expect((await put([other])).status).toBe(200);
    expect(await rows()).toEqual([original]);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.resourceId, original.id))).toHaveLength(1);
    expect((await put([])).status).toBe(200);
    expect(await rows()).toHaveLength(0);
  });

  it.each([
    [[other, other.toUpperCase()], '其他分店不可重複'],
    [[TEST_BRANCH_ID], '主店不需重複加入'],
    [[TEST_BRANCH_B_ID], '無效的分店'],
  ] as const)('rejects invalid memberships %j without touching existing rows', async (ids, error) => {
    expect((await put([second])).status).toBe(200);
    const response = await put([...ids]);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe(error);
    expect(await rows()).toMatchObject([{ otherBranchId: second }]);
  });

  it('rejects malformed IDs and lists over 100 before writing', async () => {
    expect((await get('bad-id')).status).toBe(400);
    expect((await put(['bad-id'])).status).toBe(400);
    const response = await put(Array.from({ length: 101 }, () => crypto.randomUUID()));
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe('VALIDATION_ERROR');
  });

  it('retains an archived membership, but cannot add it again once removed', async () => {
    expect((await put([other])).status).toBe(200);
    await db.update(branches).set({ status: 'archived' }).where(eq(branches.id, other));
    expect((await put([other, second])).status).toBe(200);
    expect(await rows()).toHaveLength(2);
    expect((await put([second])).status).toBe(200);
    const response = await put([other]);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('無效的分店');
  });

  it('hides members from other tenants for both operations', async () => {
    expect((await get(TEST_MEMBER_B_ID)).status).toBe(404);
    expect((await put([other], TEST_MEMBER_B_ID)).status).toBe(404);
  });

  it('lets the front desk read local members without changing their branches', async () => {
    await db.update(users).set({ role: 'staff' }).where(eq(users.id, TEST_USER_ID));
    expect((await get()).status).toBe(200);
    expect((await put([other])).status).toBe(403);
    expect(await rows()).toHaveLength(0);
  });

  it('does not grant managers access through the member’s other branches', async () => {
    await move(other);
    expect((await put([TEST_BRANCH_ID])).status).toBe(200);
    await db.update(users).set({ role: 'manager' }).where(eq(users.id, TEST_USER_ID));
    expect((await get()).status).toBe(404);
    expect((await put([])).status).toBe(403);
  });

  it('hides the new main branch without erasing the original membership on save', async () => {
    expect((await put([other])).status).toBe(200);
    const [original] = await rows();
    await move(other);
    expect((await (await get()).json()).data.branches).toEqual([]);
    expect((await put([second])).status).toBe(200);
    await move(TEST_BRANCH_ID);
    expect(await rows()).toContainEqual(original);
    expect((await (await get()).json()).data.branches).toHaveLength(2);
  });

  it('serializes concurrent requests adding the same branch', async () => {
    const responses = await Promise.all([put([other]), put([other])]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    expect(await rows()).toHaveLength(1);
  });

  it.each([other, second])('uses the new main branch after a concurrent transfer to validate %s', async branchId => {
    const response = await whileUncommitted(
      tx => tx.update(members).set({ branchId: other }).where(eq(members.id, TEST_MEMBER_ID)),
      () => put([branchId]),
    );
    if (branchId === other) {
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe('主店不需重複加入');
    } else {
      expect(response.status).toBe(200);
      expect((await response.json()).data.mainBranch.id).toBe(other);
    }
  });
});

describe('Branch archive and membership revert', () => {
  const employeePath = `/api/employees/${TEST_EMPLOYEE_ID}/branches`;
  const memberPath = `/api/members/${TEST_MEMBER_ID}/branches`;
  const put = (path: string, body: object, marker = crypto.randomUUID()) => authRequest(path, {
    token, method: 'PUT', headers: { 'User-Agent': marker }, body: JSON.stringify(body),
  });
  const archive = (method = 'DELETE') => authRequest(`/api/branches/${other}`, {
    token, method, body: method === 'PATCH' ? JSON.stringify({ status: 'archived' }) : undefined,
  });
  const membership = { tenantId: TEST_TENANT_ID, employeeId: TEST_EMPLOYEE_ID, otherBranchId: other };
  const branchError = '此分店仍有員工列為其他分店，請先移除';
  const status = async () => (await db.select().from(branches).where(eq(branches.id, other)))[0]!.status;
  const operation = async (marker: string) =>
    (await db.select().from(auditLogs).where(eq(auditLogs.userAgent, marker)))[0]!.operationId!;
  const revert = (id: string) => authRequest(`/api/audit-logs/operations/${id}/revert`, {
    token, method: 'POST', body: JSON.stringify({ reason: '誤設分店' }),
  });

  it.each(['DELETE', 'PATCH'])('blocks %s archiving until the last employee membership is removed', async method => {
    await db.insert(employeeBranches).values(membership);
    const response = await archive(method);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe(branchError);
    expect(await status()).toBe('published');
    expect((await put(employeePath, { branches: [] })).status).toBe(200);
    expect((await archive(method)).status).toBe(200);
    expect(await status()).toBe('archived');
  });

  it('checks employees only after the competing membership transaction commits', async () => {
    const response = await whileUncommitted(async tx => {
      await tx.select().from(branches).where(eq(branches.id, other)).for('share');
      await tx.insert(employeeBranches).values(membership);
    }, () => archive());
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe(branchError);
    expect(await status()).toBe('published');
  });

  it('rejects a concurrent addition when the archive obtains the lock first', async () => {
    const response = await whileUncommitted(
      tx => tx.update(branches).set({ status: 'archived' }).where(eq(branches.id, other)),
      () => put(employeePath, { branches: [{ branchId: other, canTeach: false }] }),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('無效的分店');
    expect(await db.select().from(employeeBranches).where(eq(employeeBranches.employeeId, TEST_EMPLOYEE_ID))).toHaveLength(0);
  });

  it('rechecks a resent archived status after waiting for a concurrent publish', async () => {
    await db.update(branches).set({ status: 'archived' }).where(eq(branches.id, other));
    await db.insert(employeeBranches).values(membership);
    const response = await whileUncommitted(
      tx => tx.update(branches).set({ status: 'published' }).where(eq(branches.id, other)),
      () => archive('PATCH'),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe(branchError);
    expect(await status()).toBe('published');
  });

  it('can revert a phone edit without re-archiving a branch that still has staff', async () => {
    await db.update(branches).set({ status: 'archived', phone: null }).where(eq(branches.id, other));
    await db.insert(employeeBranches).values(membership);
    const marker = crypto.randomUUID();
    const response = await authRequest(`/api/branches/${other}`, {
      token, method: 'PATCH', headers: { 'User-Agent': marker },
      body: JSON.stringify({ phone: '0223456781', status: 'archived' }),
    });
    expect(response.status).toBe(200);
    expect((await revert(await operation(marker))).status).toBe(200);
    const [stored] = await db.select().from(branches).where(eq(branches.id, other));
    expect(stored).toMatchObject({ status: 'archived', phone: null });
  });

  it('allows only admins to revert a mixed employee membership change as one operation', async () => {
    const [third] = await db.insert(branches).values({ tenantId: TEST_TENANT_ID, name: 'Third', code: 'THIRD' }).returning();
    const read = async () => (await (await authRequest(employeePath, { token })).json()).data;
    await db.insert(employeeBranches).values([membership, { ...membership, otherBranchId: second }]);
    const before = await read();
    const marker = crypto.randomUUID();
    expect((await put(employeePath, { branches: [
      { branchId: second, canTeach: true }, { branchId: third!.id, canTeach: false },
    ] }, marker)).status).toBe(200);
    const after = await read();
    const id = await operation(marker);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.operationId, id))).toHaveLength(3);
    await db.update(users).set({ role: 'manager' }).where(eq(users.id, TEST_USER_ID));
    expect((await revert(id)).status).toBe(403);
    expect(await read()).toEqual(after);
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
    expect((await revert(id)).status).toBe(200);
    expect(await read()).toEqual(before);
  });

  it('reverts member memberships only as admin and hides the audit operation from the other manager', async () => {
    const marker = crypto.randomUUID();
    expect((await put(memberPath, { branchIds: [other] }, marker)).status).toBe(200);
    const id = await operation(marker);
    await db.update(users).set({ role: 'manager' }).where(eq(users.id, TEST_USER_ID));
    expect((await revert(id)).status).toBe(403);
    await db.update(employees).set({ branchId: other }).where(eq(employees.id, TEST_EMPLOYEE_ID));
    expect((await authRequest(`/api/audit-logs/operations/${id}`, { token })).status).toBe(404);
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
    expect((await revert(id)).status).toBe(200);
    expect(await db.select().from(memberBranches).where(eq(memberBranches.memberId, TEST_MEMBER_ID))).toHaveLength(0);
  });

  it('refuses to undo an added membership that is edited while the revert waits', async () => {
    const marker = crypto.randomUUID();
    expect((await put(employeePath, { branches: [{ branchId: other, canTeach: false }] }, marker)).status).toBe(200);
    const id = await operation(marker);
    const response = await whileUncommitted(
      tx => tx.update(employeeBranches).set({ canTeach: true }).where(eq(employeeBranches.employeeId, TEST_EMPLOYEE_ID)),
      () => revert(id),
    );
    expect(response.status).toBe(409);
    expect(await db.select().from(employeeBranches).where(eq(employeeBranches.employeeId, TEST_EMPLOYEE_ID)))
      .toMatchObject([{ otherBranchId: other, canTeach: true }]);
  });

  it.each([
    ['an added employee branch', employees, TEST_EMPLOYEE_ID, employeePath, [{ branches: [{ branchId: other, canTeach: false }] }]],
    ['a canTeach change', employees, TEST_EMPLOYEE_ID, employeePath,
      [{ branches: [{ branchId: other, canTeach: false }] }, { branches: [{ branchId: other, canTeach: true }] }]],
    ['an added member branch', members, TEST_MEMBER_ID, memberPath, [{ branchIds: [other] }]],
  ] as const)('waits for the owner lock that PUT holds before undoing %s', async (_name, owner, ownerId, path, bodies) => {
    let marker!: ReturnType<typeof crypto.randomUUID>;
    for (const body of bodies) {
      marker = crypto.randomUUID();
      expect((await put(path, body, marker)).status).toBe(200);
    }
    const id = await operation(marker);
    const response = await whileUncommitted(
      tx => tx.select({ id: owner.id }).from(owner).where(eq(owner.id, ownerId)).for('update'),
      () => revert(id),
    );
    expect(response.status).toBe(200);
  });

  it('cannot undo a removal by adding an employee back to a now archived branch', async () => {
    await db.insert(employeeBranches).values(membership);
    const marker = crypto.randomUUID();
    expect((await put(employeePath, { branches: [] }, marker)).status).toBe(200);
    expect((await archive()).status).toBe(200);
    expect((await revert(await operation(marker))).status).toBe(409);
  });

  it('cannot revert publishing a branch once an employee has joined', async () => {
    await db.update(branches).set({ status: 'archived' }).where(eq(branches.id, other));
    const marker = crypto.randomUUID();
    const response = await authRequest(`/api/branches/${other}`, {
      token, method: 'PATCH', headers: { 'User-Agent': marker }, body: JSON.stringify({ status: 'published' }),
    });
    expect(response.status).toBe(200);
    await db.insert(employeeBranches).values(membership);
    expect((await revert(await operation(marker))).status).toBe(409);
    expect(await status()).toBe('published');
  });
});

it('keeps the original contract branch when the member moves', async () => {
  const response = await authRequest(`/api/members/${TEST_MEMBER_ID}`, {
    token, method: 'PATCH', body: JSON.stringify({ branchId: other }),
  });
  expect(response.status).toBe(200);
  expect((await response.json()).data.branchId).toBe(other);
  const [contract] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
  expect(contract!.branchId).toBe(TEST_BRANCH_ID);
});

describe('Other branches grant no staff access', () => {
  const tenantId = TEST_TENANT_ID;
  const memberId = crypto.randomUUID(), contractId = crypto.randomUUID();
  const paymentId = crypto.randomUUID(), employeeId = crypto.randomUUID();

  beforeAll(async () => {
    await db.insert(members).values({
      id: memberId, tenantId, branchId: other, fullName: 'Elsewhere', memberCode: 'ELSE', joinDate: '2026-01-01', phone: '',
    });
    await db.insert(contracts).values({
      id: contractId, tenantId, branchId: other, memberId, planId: TEST_PLAN_ID, contractNo: 'ELSE',
      startDate: '2026-01-01', endDate: '2026-12-31', originalEndDate: '2026-12-31', totalAmount: '10', status: 'ACTIVE',
    });
    await db.insert(payments).values({
      id: paymentId, tenantId, branchId: other, memberId, contractId, amount: '10', paymentMethod: 'CASH',
    });
    await db.insert(employees).values({
      id: employeeId, tenantId, branchId: other, employeeCode: 'ELSE', fullName: 'Other staff',
      jobTitleId: TEST_JOB_TITLE_ID, employmentType: 'FULL_TIME', hireDate: '2026-01-01',
    });
  });

  afterAll(async () => { await db.delete(payments).where(eq(payments.id, paymentId)); });

  it.each(['manager', 'staff'] as const)('keeps %s scoped to the main branch even with canTeach', async role => {
    await db.insert(employeeBranches).values({ tenantId, employeeId: TEST_EMPLOYEE_ID, otherBranchId: other, canTeach: true });
    await db.update(users).set({ role }).where(eq(users.id, TEST_USER_ID));
    for (const [resource, id] of Object.entries({ members: memberId, contracts: contractId, payments: paymentId, employees: employeeId })) {
      const path = '/api/' + resource;
      expect([403, 404]).toContain((await authRequest(path + '/' + id, { token })).status);
      const list = await authRequest(path, { token });
      expect(list.status).toBe(200);
      const body = await list.text();
      expect(body).not.toContain(other);
      expect(body).not.toContain(id);
    }
    const create = await authRequest('/api/members', {
      token, method: 'POST', body: JSON.stringify({ fullName: 'Elsewhere', branchId: other }),
    });
    expect(create.status).toBe(403);
    await db.update(employees).set({ customPermissions: { members: { read: false } } }).where(eq(employees.id, TEST_EMPLOYEE_ID));
    expect((await authRequest('/api/members', { token })).status).toBe(403);
  });
});
