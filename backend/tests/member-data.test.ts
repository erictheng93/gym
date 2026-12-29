import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createStaffSession } from '../src/auth/staff-session.js';
import { auditLogs, branches, db, employees, members, users } from '../src/db/index.js';
import { decryptField } from '../src/services/personal-data.js';
import { invalidateTenantBranchesCache } from '../src/utils/tenant-cache.js';
import { localToday } from '../src/utils/report-dates.js';
import { cleanupTestFixtures, createAuthClient, createTestFixtures, getAuthToken, TEST_BRANCH_ID as branchId, TEST_TENANT_B_ID,
  TEST_JOB_TITLE_ID, TEST_MEMBER_B_ID, TEST_TENANT_ID as tenantId } from './helpers.js';

const path = '/api/members';
const number = 'A123456789';
const masked = '****6789';
const input = { fullName: 'Test Member', branchId, idNumber: '  a123456789 ' };
const other = randomUUID();
const otherMember = randomUUID();
type Client = ReturnType<typeof createAuthClient>;
let admin: Client, manager: Client, desk: Client, vice: Client, marketing: Client;

async function staff(role: 'manager' | 'staff' | 'vice_manager' | 'marketing') {
  const id = randomUUID();
  await db.insert(employees).values({ id, fullName: role, employeeCode: id.slice(0, 10), branchId, tenantId,
    jobTitleId: TEST_JOB_TITLE_ID, employmentType: 'FULL_TIME', hireDate: localToday() });
  const [user] = await db.insert(users).values({ tenantId, role, employeeId: id, email: id + '@gym.test' }).returning();
  return createAuthClient((await createStaffSession(user!))!.token);
}

beforeAll(async () => {
  await createTestFixtures();
  await db.insert(branches).values({ id: other, name: 'Other', code: 'OTHER', tenantId });
  invalidateTenantBranchesCache(tenantId);
  await db.insert(members).values({ id: otherMember, tenantId, branchId: other, fullName: 'Other', phone: '', memberCode: 'OTHER', joinDate: localToday() });
  admin = createAuthClient(await getAuthToken());
  manager = await staff('manager');
  desk = await staff('staff');
  vice = await staff('vice_manager');
  marketing = await staff('marketing');
});
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => {
  await cleanupTestFixtures();
  invalidateTenantBranchesCache(tenantId);
});

async function stored(id: string) {
  const [row] = await db.select({ idNumber: members.idNumber }).from(members).where(eq(members.id, id));
  return row!.idNumber;
}

async function read(response: Response, status: number, expected: string | null) {
  expect(response.status).toBe(status);
  const body = await response.text();
  if (expected !== number) expect(body).not.toContain(number);
  expect(body).not.toContain('v1.');
  const { data } = JSON.parse(body);
  expect(data.idNumber).toBe(expected);
  return data.id as string;
}

it.each(['admin', 'manager', 'staff', 'vice_manager'] as const)('restricts ID numbers on create, edit, detail and list for %s', async role => {
  const client = { admin, manager, staff: desk, vice_manager: vice }[role];
  const expected = role === 'admin' || role === 'manager' ? number : masked;
  const id = await read(await client.post(path, input), 201, expected);
  const encrypted = await stored(id);
  expect(encrypted).toMatch(/^v1\./);
  expect(encrypted).not.toContain(number);
  expect(decryptField('members.id_number:' + id, encrypted!)).toBe(number);
  await read(await client.patch(path + '/' + id, { idNumber: number }), 200, expected);
  await read(await client.get(path + '/' + id), 200, expected);
  const list = await client.get(path + '?limit=100');
  expect(list.status).toBe(200);
  const text = await list.text();
  expect(text).not.toContain(number);
  expect(text).not.toContain('v1.');
  expect(JSON.parse(text).data).toContainEqual(expect.objectContaining({ id, idNumber: masked }));
});

it('keeps the five marketing list fields and excludes IDs from the export', async () => {
  const id = await read(await admin.post(path, input), 201, number);
  const { data } = await (await marketing.get(path + '?limit=100')).json();
  const row = data.find((m: { id: string }) => m.id === id);
  expect(Object.keys(row).sort()).toEqual(['branchId', 'id', 'joinDate', 'memberCode', 'status']);
  const csv = await admin.get(path + '/export?format=csv');
  expect(csv.status).toBe(200);
  const text = await csv.text();
  expect(text).toContain(row.memberCode);
  for (const secret of [number, masked, (await stored(id))!]) expect(text).not.toContain(secret);
});

it('binds a front desk correction to the canonical UUID and redacts both values from the audit row', async () => {
  const id = await read(await desk.post(path, input), 201, masked);
  const before = await stored(id);
  const response = await desk.patch(path + '/' + id.toUpperCase(), { idNumber: 'b223456789' });
  expect(await response.clone().text()).not.toMatch(/b223456789/i);
  await read(response, 200, masked);
  const after = await stored(id);
  expect(after).toMatch(/^v1\./);
  expect(after).not.toContain('B223456789');
  expect(decryptField('members.id_number:' + id, after!)).toBe('B223456789');
  const rows = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, id), eq(auditLogs.action, 'update')));
  expect(rows).toHaveLength(1);
  expect(rows[0]!.metadata).toMatchObject({ redacted: expect.arrayContaining(['id_number']) });
  for (const secret of [number, 'b223456789', 'B223456789', before!, after!]) expect(JSON.stringify(rows)).not.toContain(secret);
});

it('isolates a copied ciphertext on detail and list, logging only the affected member ID', async () => {
  const id = await read(await admin.post(path, input), 201, number);
  const target = await read(await admin.post(path, { ...input, idNumber: null }), 201, null);
  await db.update(members).set({ idNumber: await stored(id) }).where(eq(members.id, target));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await read(await manager.get(path + '/' + target), 200, '****');
  const list = await admin.get(path + '?limit=100');
  expect(list.status).toBe(200);
  expect((await list.json()).data).toEqual(expect.arrayContaining([
    expect.objectContaining({ id, idNumber: masked }), expect.objectContaining({ id: target, idNumber: '****' }),
  ]));
  expect(warn.mock.calls).toEqual(Array(2).fill(['[Members] Cannot decrypt ID number', target]));
});

it('rejects masks, non-ASCII and oversized numbers, and preserves omitted fields', async () => {
  const id = await read(await admin.post(path, { ...input, address: 'Test address', notes: 'Test notes' }), 201, number);
  const original = await stored(id);
  for (const idNumber of [masked, 'A 123', 'Ａ123', 'a'.repeat(21)]) {
    const res = await desk.patch(path + '/' + id, { idNumber });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(idNumber.length > 20 ? '身分證號最多 20 個字元' : '身分證號只能包含英文字母和數字');
  }
  await read(await desk.patch(path + '/' + id, { fullName: 'Renamed' }), 200, masked);
  const [row] = await db.select().from(members).where(eq(members.id, id));
  expect(row).toMatchObject({ idNumber: original, address: 'Test address', notes: 'Test notes' });
});

it.each(['', '   ', null])('masks a four-character ID completely and clears it on %j', async idNumber => {
  const id = await read(await desk.post(path, { ...input, idNumber: '1234' }), 201, '****');
  await read(await admin.patch(path + '/' + id, { idNumber }), 200, null);
  expect(await stored(id)).toBeNull();
});

it('cannot read or update IDs outside the branch or tenant', async () => {
  for (const id of [otherMember, TEST_MEMBER_B_ID]) {
    expect((await manager.get(path + '/' + id)).status).toBe(404);
    expect((await manager.patch(path + '/' + id, { idNumber: number })).status).toBe(404);
    expect(await stored(id)).toBeNull();
  }
});

it('requires the member tenant to match even if the branch reference is inconsistent', async () => {
  const id = randomUUID();
  await db.insert(members).values({ id, tenantId: TEST_TENANT_B_ID, branchId, fullName: 'Foreign member',
    phone: '', memberCode: 'FOREIGN-MEMBER', joinDate: localToday() });
  try {
    expect((await manager.get(path + '/' + id)).status).toBe(404);
    const list = await manager.get(path + '?search=FOREIGN-MEMBER');
    expect((await list.json()).data).toEqual([]);
    const csv = await manager.get(path + '/export?format=csv');
    expect(csv.status).toBe(200);
    expect(await csv.text()).not.toContain('FOREIGN-MEMBER');
  } finally {
    await db.delete(members).where(eq(members.id, id));
  }
});

it('filters missing normalized phones in the list, count and audited export within branch scope', async () => {
  const prefix = 'Phone-' + randomUUID().slice(0, 6);
  const base = { branchId, tenantId, joinDate: localToday() };
  const [empty] = await db.insert(members).values([
    { ...base, fullName: prefix + ' Empty', memberCode: prefix + 'A', phone: '' },
    { ...base, fullName: prefix + ' Dash', memberCode: prefix + 'B', phone: ' - ', status: 'INACTIVE' },
    { ...base, fullName: prefix + ' Filled', memberCode: prefix + 'C', phone: '0912345601' },
    { ...base, fullName: prefix + ' Symbols', memberCode: prefix + 'E', phone: '+./', status: 'INACTIVE' },
    { ...base, fullName: prefix + ' Away', memberCode: prefix + 'D', phone: '', branchId: other },
  ]).returning();
  const filter = '?missingPhone=1&search=' + prefix;
  const list = async (query = filter) => (await manager.get(path + query)).json();
  expect((await list('?search=' + prefix)).pagination.total).toBe(4);
  const result = await list();
  expect(result.pagination.total).toBe(3);
  expect(result.data.map((m: { fullName: string }) => m.fullName).sort()).toEqual([prefix + ' Dash', prefix + ' Empty', prefix + ' Symbols']);
  expect((await list(filter + '&status=ACTIVE')).data).toMatchObject([{ id: empty!.id }]);
  expect((await list(filter + '%20Filled')).pagination.total).toBe(0);
  const csv = await manager.get(path + '/export' + filter);
  expect(csv.status).toBe(200);
  const text = await csv.text();
  expect(text).toContain(prefix + ' Empty');
  expect(text).toContain(prefix + ' Dash');
  expect(text).toContain(prefix + ' Symbols');
  expect(text).not.toContain(prefix + ' Filled');
  expect(text).not.toContain(prefix + ' Away');
  const events = await db.select({ metadata: auditLogs.metadata }).from(auditLogs)
    .where(and(eq(auditLogs.action, 'export'), eq(auditLogs.tenantId, tenantId), eq(auditLogs.resourceType, 'members')));
  expect(events.map(e => e.metadata)).toContainEqual(expect.objectContaining({
    filters: expect.objectContaining({ missingPhone: '1', search: prefix }), count: 3,
  }));
  expect((await manager.patch(path + '/' + empty!.id, { phone: '0912345602' })).status).toBe(200);
  expect((await list()).data.map((m: { fullName: string }) => m.fullName).sort()).toEqual([prefix + ' Dash', prefix + ' Symbols']);
});

it.each(['', '/export'])('rejects invalid missingPhone on members%s', async suffix => {
  expect((await admin.get(path + suffix + '?missingPhone=abc')).status).toBe(400);
});
