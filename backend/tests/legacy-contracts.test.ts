import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { auditLogs, branches, contracts, db, employees, legacyContractDocuments as docs, members, users } from '../src/db/index.js';
import { whileUncommitted } from './blocked-by.js';
import * as audit from '../src/services/audit-context.js';
import { clearTenantCache } from '../src/utils/tenant-cache.js';
import {
  authRequest, cleanupTestFixtures, createAuthClient, createTestFixtures, getAuthToken, legacyContractRow,
  TEST_BRANCH_ID as branchId, TEST_TENANT_ID as tenantId, TEST_USER_ID as userId, TEST_EMPLOYEE_ID as employeeId,
  TEST_MEMBER_ID as memberId, TEST_CONTRACT_ID as contractId, TEST_MEMBER_B_ID, TEST_TENANT_B_ID,
} from './helpers.js';

const content = '虛構原文㍿\n  第二行 <b>照原字</b>';
const signature = '[[{"x":-9.5,"y":3,"time":12345678,"color":"black"}],[{"x":0,"y":-200},{"x":30,"y":15}]]';
const list = '/api/members/' + memberId + '/legacy-contracts';
const second = randomUUID(), other = randomUUID(), branch = randomUUID();
const title = '虛構簽約標題';
let token: string, api: ReturnType<typeof createAuthClient>, id: string, path: string;
const role = (role: 'manager' | 'admin' | 'staff' | 'vice_manager') => db.update(users).set({ role }).where(eq(users.id, userId));
const link = (target: string | null, reason = ' 核對文件 ', url = path, expectedVersion?: string) =>
  authRequest(url + '/link', { token, method: 'PUT', body: JSON.stringify({ contractId: target, reason, expectedVersion }) });
const logs = (action: 'read' | 'update') => db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, id), eq(auditLogs.action, action)));
const saved = async () => (await db.select().from(docs).where(eq(docs.id, id)))[0]!;
const history = async (action: string) => (await (await api.get('/api/audit-logs?action=' + action + '&resourceId=' + id)).json()).data;
const revert = (op: string) => api.post('/api/audit-logs/operations/' + op + '/revert', { reason: '測試還原' });
const moveManager = () => db.update(employees).set({ branchId: branch }).where(eq(employees.id, employeeId));

beforeEach(async () => {
  await createTestFixtures();
  await db.insert(branches).values({ id: branch, name: '虛構二店', code: 'TEST-SECOND', tenantId });
  clearTenantCache();
  await db.insert(members).values({ id: other, memberCode: 'ANOTHER', fullName: '另一人', phone: '', branchId, tenantId, joinDate: '2025-01-01' });
  const [first] = await db.select().from(contracts).where(eq(contracts.id, contractId));
  await db.insert(contracts).values({ ...first!, id: second, contractNo: 'C-SECOND' });
  const doc = legacyContractRow({ title, content, signature, coachEmployeeId: employeeId });
  await db.insert(docs).values(doc);
  id = doc.id;
  path = list + '/' + id;
  token = await getAuthToken();
  api = createAuthClient(token);
  await role('manager');
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  clearTenantCache();
  await cleanupTestFixtures();
});

it('limits front desk lists to summaries, newest first, without recording reads', async () => {
  await role('staff');
  expect((await (await api.get(list.replace(memberId, other))).json()).data).toEqual([]);
  const newer = legacyContractRow({ title: '新文件', signedAt: new Date('2023-02-01') });
  await db.insert(docs).values(newer);
  const res = await api.get(list);
  expect(res.status).toBe(200);
  expect((await res.json()).data).toEqual([
    { id: newer.id, title: newer.title, signedAt: newer.signedAt.toISOString(), linked: false },
    { id, title, signedAt: '2020-12-31T17:00:00.000Z', linked: false },
  ]);
  expect(await logs('read')).toHaveLength(0);
});

it.each(['staff', 'vice_manager'] as const)('denies %s direct access and linking', async who => {
  await role(who);
  expect((await api.get(path)).status).toBe(403);
  expect((await link(contractId)).status).toBe(403);
  expect(await logs('read')).toHaveLength(0);
  expect((await saved()).contractId).toBeNull();
});

it('returns exact text and coordinates only, recording each successful read under the home branch', async () => {
  vi.stubEnv('TRUST_PROXY', '1');
  for (const docId of [id.toUpperCase(), id]) {
    const res = await authRequest(list + '/' + docId, { token, headers: { 'X-Forwarded-For': '198.51.100.4' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect((await res.json()).data).toEqual({
      id, title, content, version: expect.any(String), signature: [[{ x: -9.5, y: 3 }], [{ x: 0, y: -200 }, { x: 30, y: 15 }]],
      coachName: 'Test Admin', linked: false, contract: null, linkReason: null,
      createdAt: '2020-12-31T17:00:00.000Z', updatedAt: '2020-12-31T17:00:00.000Z', signedAt: '2020-12-31T17:00:00.000Z',
    });
  }
  const reads = await logs('read');
  expect(reads).toHaveLength(2);
  for (const row of reads) {
    expect(row).toMatchObject({ resourceType: 'legacy_contract_documents', resourceId: id, actorType: 'staff',
      tenantId, userId, employeeId, branchId, ipAddress: '198.51.100.4', metadata: { memberId } });
    for (const secret of [title, '虛構原文', '12345678']) expect(JSON.stringify(row)).not.toContain(secret);
  }
  expect(await history('read')).toMatchObject([{ subject: 'Test Member' }, { subject: 'Test Member' }]);
  const result = await revert(reads[0]!.operationId!);
  expect(result.status).toBe(400);
  expect((await result.json()).error).toContain('查核用');
  await moveManager();
  expect(await history('read')).toEqual([]);
  await role('admin');
  expect(await history('read')).toHaveLength(2);
});

it('withholds the document when the audit write fails', async () => {
  vi.spyOn(audit, 'recordAuditEvent').mockImplementationOnce(() => { throw new Error('audit unavailable'); });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const res = await api.get(path);
  expect(res.status).toBe(500);
  expect(await res.text()).not.toContain('虛構原文');
  expect(await logs('read')).toHaveLength(0);
});

it('checks member scope for all routes even for an admin of another tenant', async () => {
  const foreign = legacyContractRow({ tenantId: TEST_TENANT_B_ID, memberId: TEST_MEMBER_B_ID });
  await db.insert(docs).values(foreign);
  await moveManager();
  for (const [url, docId] of [[list, id], [list.replace(memberId, TEST_MEMBER_B_ID), foreign.id]] as const) {
    if (docId === foreign.id) await role('admin');
    const hidden = await api.get(url);
    expect(hidden.status).toBe(404);
    expect((await hidden.json()).error).toBe('會員不存在');
    expect((await api.get(url + '/' + docId)).status).toBe(404);
    expect((await link(contractId, '測試', url + '/' + docId)).status).toBe(404);
  }
  expect(await logs('read')).toHaveLength(0);
});

it('rejects a document belonging to another member and invalid UUIDs', async () => {
  const wrong = path.replace(memberId, other);
  const result = await api.get(wrong);
  expect(result.status).toBe(404);
  expect((await result.json()).error).toBe('歷史合約不存在');
  expect((await link(contractId, '理由', wrong)).status).toBe(404);
  expect((await api.get(list + '/invalid')).status).toBe(400);
  expect((await saved()).contractId).toBeNull();
  expect(await logs('read')).toHaveLength(0);
});

it.each(['invalid-secret', '[[{"x":1}]]', '[[]]', '[]'])('keeps the text when ink is invalid (#%#)', async ink => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  await db.update(docs).set({ signature: legacyContractRow({ id, signature: ink }).signature }).where(eq(docs.id, id));
  const res = await api.get(path);
  expect(res.status).toBe(200);
  expect((await res.json()).data).toMatchObject({ content, signature: null });
  expect(JSON.stringify(log.mock.calls)).not.toContain('invalid-secret');
});

it('does not log encrypted data or record a read if text cannot be decrypted', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  await db.update(docs).set({ content: 'v1.private-value' }).where(eq(docs.id, id));
  const res = await api.get(path);
  expect(res.status).toBe(500);
  expect((await res.json()).error).toBe('歷史合約無法解密，請聯絡系統管理員');
  expect(JSON.stringify(log.mock.calls)).toContain(id);
  expect(JSON.stringify(log.mock.calls)).not.toContain('private-value');
  expect(await logs('read')).toHaveLength(0);
});

it('links, unlinks and relinks without changing source timestamps or either contract', async () => {
  const currentContracts = () => db.select().from(contracts).where(eq(contracts.memberId, memberId)).orderBy(contracts.id);
  const before = await currentContracts();
  const original = await saved();
  expect((await link(null)).status).toBe(409);
  const res = await link(contractId);
  expect(res.status).toBe(200);
  expect((await res.json()).data).toEqual({ version: expect.any(String), linked: true, linkReason: '核對文件', contract: { id: contractId, contractNo: 'C000001' } });
  expect((await link(second)).status).toBe(409);
  expect((await saved()).contractId).toBe(contractId);
  const [entry] = await logs('update');
  expect(entry).toMatchObject({ branchId, oldValues: { contract_id: null }, newValues: { contract_id: contractId, link_reason: '核對文件' } });
  expect(await history('update')).toMatchObject([{ subject: 'Test Member' }]);
  expect((await revert(entry!.operationId!)).status).toBe(400);
  expect((await link(null, '   ')).status).toBe(400);
  expect((await (await link(null, '解除理由')).json()).data).toEqual({ version: expect.any(String), linked: false, linkReason: '解除理由', contract: null });
  expect((await link(second)).status).toBe(200);
  expect(await saved()).toEqual({ ...original, contractId: second, linkReason: '核對文件' });
  expect(await currentContracts()).toEqual(before);
  expect(await logs('read')).toHaveLength(0);
});

it('serializes two competing link attempts', async () => {
  const results = await Promise.all([link(contractId), link(second)]);
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  expect((await saved()).contractId).toBe(results[0]!.status === 200 ? contractId : second);
});

it('checks link state after waiting for another manager to commit', async () => {
  const res = await whileUncommitted(
    tx => tx.update(docs).set({ contractId, linkReason: '先連結' }).where(eq(docs.id, id)),
    () => link(second),
  );
  expect(res.status).toBe(409);
  expect((await saved()).contractId).toBe(contractId);
});

it('cannot link after the member moves out of scope while the document is locked', async () => {
  const res = await whileUncommitted(async tx => {
    await tx.select().from(docs).where(eq(docs.id, id)).for('update');
    await tx.update(members).set({ branchId: branch }).where(eq(members.id, memberId));
  }, () => link(contractId));
  expect(res.status).toBe(404);
  expect((await saved()).contractId).toBeNull();
});

it('rejects a stale unlink even when the replacement is also linked', async () => {
  await link(contractId);
  const { version } = (await (await api.get(path)).json()).data;
  expect((await link(null, '調整', path, version)).status).toBe(200);
  const replacement = (await (await link(second)).json()).data;
  expect((await link(null, '舊畫面', path, version)).status).toBe(409);
  expect((await saved()).contractId).toBe(second);
  expect((await link(null, '新畫面', path, replacement.version)).status).toBe(200);
});

it('rejects missing, blank and oversized link reasons', async () => {
  for (const reason of [undefined, '  ', '字'.repeat(501)]) {
    expect((await authRequest(path + '/link', { token, method: 'PUT', body: JSON.stringify({ contractId, reason }) })).status).toBe(400);
  }
});

it('does not disclose another member or branch contract and hides a linked out-of-scope number', async () => {
  for (const change of [{ memberId: other }, { memberId, branchId: branch }, null]) {
    if (change) await db.update(contracts).set(change).where(eq(contracts.id, second));
    const res = await link(change ? second : randomUUID());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('請選擇這位會員的合約');
  }
  await db.update(contracts).set({ branchId: branch }).where(eq(contracts.id, contractId));
  await db.update(docs).set({ contractId, linkReason: '管理員連結' }).where(eq(docs.id, id));
  expect((await (await api.get(path)).json()).data).toMatchObject({ linked: true, contract: null });
});
