import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, branches, tenants, checkIns, members, users, employees } from '../src/db/index.js';
import { invalidateTenantBranchesCache } from '../src/utils/tenant-cache.js';
import {
  createTestFixtures, cleanupTestFixtures, authRequest, coachAuthRequest, getAuthToken,
  TEST_BRANCH_ID, TEST_TENANT_ID, TEST_USER_ID, TEST_EMPLOYEE_ID, TEST_MEMBER_ID,
} from './helpers.js';

// Decision 64: members may enter at any branch of the tenant
describe('Cross-branch entry', () => {
  let token: string;
  let otherBranchId: string;
  let visitorId: string;
  const baseSettings = { system: { bookingSettings: { groupClassesEnabled: true } } };
  const setCross = (allow: boolean) => db.update(tenants)
    .set({ settings: { system: { ...baseSettings.system, businessSettings: { allowCrossBranchEntry: allow } } } })
    .where(eq(tenants.id, TEST_TENANT_ID));

  beforeAll(async () => {
    await createTestFixtures();
    token = await getAuthToken();
    const [branch] = await db.insert(branches).values({ tenantId: TEST_TENANT_ID, code: 'XB-OTHER', name: '台中店' }).returning();
    otherBranchId = branch.id;
    invalidateTenantBranchesCache(TEST_TENANT_ID);
    // The fixture member (and its ACTIVE contract) becomes the member of the other branch
    visitorId = TEST_MEMBER_ID;
    await db.update(members).set({ branchId: otherBranchId, email: 'secret@example.test', notes: 'private' })
      .where(eq(members.id, visitorId));
  });

  beforeEach(async () => {
    // The caller is front desk of TEST_BRANCH_ID
    await db.update(users).set({ role: 'staff' }).where(eq(users.id, TEST_USER_ID));
    await db.update(employees).set({ customPermissions: { checkin: { read: true, create: true }, members: { read: true } } }).where(eq(employees.id, TEST_EMPLOYEE_ID));
    await setCross(true);
  });

  afterEach(async () => {
    await db.delete(checkIns).where(eq(checkIns.memberId, visitorId));
    await db.update(members).set({ status: 'ACTIVE' }).where(eq(members.id, visitorId));
  });

  afterAll(async () => {
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
    await db.update(employees).set({ customPermissions: null }).where(eq(employees.id, TEST_EMPLOYEE_ID));
    await db.update(tenants).set({ settings: baseSettings }).where(eq(tenants.id, TEST_TENANT_ID));
    await db.update(members).set({ branchId: TEST_BRANCH_ID }).where(eq(members.id, visitorId));
    await db.delete(branches).where(eq(branches.id, otherBranchId));
    invalidateTenantBranchesCache(TEST_TENANT_ID);
    await cleanupTestFixtures();
  });

  const lookup = async (q: string) => authRequest(`/api/check-ins/member-lookup?q=${encodeURIComponent(q)}`, { token });
  const enter = () => authRequest('/api/check-ins', { token, method: 'POST',
    body: JSON.stringify({ memberId: visitorId, branchId: TEST_BRANCH_ID }) });

  async function visitorCode() {
    const [m] = await db.select({ code: members.memberCode }).from(members).where(eq(members.id, visitorId));
    return m.code;
  }

  it('finds a member of another branch with entry fields only', async () => {
    const response = await lookup(await visitorCode());
    expect(response.status).toBe(200);
    const [row] = (await response.json()).data;
    expect(row).toMatchObject({ id: visitorId, branchId: otherBranchId, branchName: '台中店', status: 'ACTIVE' });
    expect(row.contract).toMatchObject({ plan: { planType: expect.any(String) } });
    expect(Object.keys(row).sort()).toEqual(
      ['avatar', 'branchId', 'branchName', 'contract', 'contractRefusal', 'fullName', 'id', 'memberCode', 'status']);
    expect(JSON.stringify(row)).not.toMatch(/secret@example|private|phone/);
  });

  it('only matches a complete normalized phone across branches', async () => {
    expect((await (await lookup('091234567')).json()).data).toEqual([]);
    expect((await (await lookup('0912-345-678')).json()).data[0].id).toBe(visitorId);
  });

  it('keeps the lookup to the own branch when cross-branch entry is off', async () => {
    await setCross(false);
    expect((await (await lookup(await visitorCode())).json()).data).toEqual([]);
  });

  it('never finds a member of another tenant, by code, name or phone', async () => {
    for (const q of ['OM0001', 'Other Member', '0999888777']) {
      expect((await (await lookup(q)).json()).data).toEqual([]);
    }
  });

  it('refuses the lookup to a coach', async () => {
    const response = await coachAuthRequest(`/api/check-ins/member-lookup?q=x`);
    expect(response.status).toBe(401);
  });

  it('keeps /api/members branch-scoped', async () => {
    const response = await authRequest(`/api/members?search=${await visitorCode()}`, { token });
    expect((await response.json()).data).toEqual([]);
  });

  it('records a manual visit at the staff branch and shows the name in that branch list', async () => {
    const response = await enter();
    expect(response.status).toBe(201);
    expect((await response.json()).data.branchId).toBe(TEST_BRANCH_ID);
    const list = await (await authRequest(`/api/check-ins?memberId=${visitorId}`, { token })).json();
    expect(list.data).toHaveLength(1);
    expect(list.data[0]).toMatchObject({ branchId: TEST_BRANCH_ID, member: { id: visitorId } });
    expect(list.data[0].member.fullName).toBeTruthy();
  });

  it('blocks the manual visit when cross-branch entry is off', async () => {
    await setCross(false);
    expect((await enter()).status).toBe(404);
  });

  it('cannot record a visit at a branch the staff does not belong to', async () => {
    const response = await authRequest('/api/check-ins', { token, method: 'POST',
      body: JSON.stringify({ memberId: visitorId, branchId: otherBranchId }) });
    expect(response.status).toBe(400);
  });

  it.each([
    ['EXPIRED', 'MEMBER_EXPIRED'], ['SUSPENDED', 'MEMBER_SUSPENDED'],
    ['BANNED', 'MEMBER_BANNED'], ['INACTIVE', 'MEMBER_NOT_ACTIVATED'],
  ])('gives %s its own refusal', async (status, code) => {
    await db.execute(`update members set status = '${status}' where id = '${visitorId}'` as never);
    const response = await enter();
    expect(response.status).toBe(403);
    const body = await response.json();
    expect(body.code).toBe(code);
    expect(body.error).toBeTruthy();
  });
});
