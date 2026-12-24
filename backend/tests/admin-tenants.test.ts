import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { and, eq, like } from 'drizzle-orm';
import app from '../src/app.js';
import { db, tenants, branches, auditLogs, users, members, contracts } from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  getAuthToken,
  TEST_TENANT_ID, TEST_EMPLOYEE_ID,
  TEST_USER_ID, TEST_BRANCH_ID, TEST_BRANCH_B_ID, TEST_MEMBER_B_ID,
} from './helpers.js';

const call = (path: string, method: string, token?: string, body?: unknown) =>
  app.request(`/api/admin/tenants${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const newTenant = (slug: string, email = `${slug}@at.test`) => ({
  name: `AT ${slug}`, slug, email, plan_type: 'starter', billing_cycle: 'monthly',
  max_members: 100, max_employees: 10, max_branches: 1, trial_days: 14,
});

describe('Admin Tenants Routes', () => {
  let adminToken: string;
  let superToken: string;
  const missing = '00000000-0000-4000-8000-0000000000ff';

  beforeAll(async () => {
    await createTestFixtures();
    adminToken = await getAuthToken(); // role: admin
    await db.update(users).set({ role: 'super_admin', tenantId: null, employeeId: null }).where(eq(users.id, TEST_USER_ID));
    superToken = await getAuthToken();
  });

  afterAll(async () => {
    await db.delete(tenants).where(like(tenants.slug, 'at-%'));
    await db.update(users).set({ role: 'admin', tenantId: TEST_TENANT_ID }).where(eq(users.id, TEST_USER_ID));
    await cleanupTestFixtures();
  });

  it('rejects unauthenticated requests', async () => {
    for (const [p, m] of [['', 'GET'], ['', 'POST'], [`/${TEST_TENANT_ID}`, 'PATCH'], [`/${TEST_TENANT_ID}/status`, 'PATCH'], [`/${TEST_TENANT_ID}`, 'GET']]) {
      expect((await call(p!, m!)).status).toBe(401);
    }
  });

  it('rejects non-super-admin users', async () => {
    await db.update(users).set({ role: 'admin', tenantId: TEST_TENANT_ID, employeeId: TEST_EMPLOYEE_ID }).where(eq(users.id, TEST_USER_ID));
    try {
      expect((await call('', 'GET', adminToken)).status).toBe(403);
      expect((await call(`/${TEST_TENANT_ID}`, 'GET', adminToken)).status).toBe(403);
      expect((await call('', 'POST', adminToken, newTenant('at-nope'))).status).toBe(403);
      expect((await call(`/${TEST_TENANT_ID}`, 'PATCH', adminToken, { name: 'x' })).status).toBe(403);
      expect((await call(`/${TEST_TENANT_ID}/status`, 'PATCH', adminToken, { status: 'active' })).status).toBe(403);
    } finally {
      await db.update(users).set({ role: 'super_admin', tenantId: null, employeeId: null }).where(eq(users.id, TEST_USER_ID));
    }
  });

  it('creates a tenant with a default headquarter branch', async () => {
    const res = await call('', 'POST', superToken, newTenant('at-create'));
    expect(res.status).toBe(201);
    const body = await res.json() as any;
    expect(body.tenant).toMatchObject({ slug: 'at-create', plan_type: 'starter', tenant_status: 'trial', max_members: 100 });
    expect(body.tenant.trial_ends_at).toBeTruthy();
    const bs = await db.select().from(branches).where(eq(branches.tenantId, body.tenant.id));
    expect(bs).toHaveLength(1);
    expect(bs[0]!.type).toBe('HEADQUARTER');
  });

  it('returns 409 for duplicate slug and email, 400 for invalid body', async () => {
    await call('', 'POST', superToken, newTenant('at-dup'));
    const slugDup = await call('', 'POST', superToken, newTenant('at-dup', 'other@at.test'));
    expect(slugDup.status).toBe(409);
    expect(((await slugDup.json()) as any).message).toContain('網址代稱');
    const emailDup = await call('', 'POST', superToken, newTenant('at-dup2', 'AT-DUP@at.test'));
    expect(emailDup.status).toBe(409);
    expect(((await emailDup.json()) as any).message).toContain('電子郵件');
    expect((await call('', 'POST', superToken, { name: 'x' })).status).toBe(400);
  });

  it('patches editable fields only and 404s on missing tenant', async () => {
    const created = (await (await call('', 'POST', superToken, newTenant('at-patch'))).json()) as any;
    const id = created.tenant.id;
    const res = await call(`/${id}`, 'PATCH', superToken, { name: 'Renamed', max_members: 250, slug: 'hacked' });
    expect(res.status).toBe(200);
    const [row] = await db.select().from(tenants).where(eq(tenants.id, id));
    expect(row).toMatchObject({ name: 'Renamed', maxMembers: 250, slug: 'at-patch' });
    expect((await call(`/${id}`, 'PATCH', superToken, { max_members: 0 })).status).toBe(400);
    expect((await call(`/${missing}`, 'PATCH', superToken, { name: 'x' })).status).toBe(404);
  });

  it('changes status, writes an audit log, rejects bad values and unknown ids', async () => {
    const created = (await (await call('', 'POST', superToken, newTenant('at-status'))).json()) as any;
    const id = created.tenant.id;
    expect((await call(`/${id}/status`, 'PATCH', superToken, { status: 'suspended' })).status).toBe(200);
    const [row] = await db.select().from(tenants).where(eq(tenants.id, id));
    expect(row!.tenantStatus).toBe('suspended');
    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.tenantId, id), eq(auditLogs.resourceType, 'tenants'), eq(auditLogs.action, 'update')));
    expect(logs).toHaveLength(1);
    expect(logs[0]!.newValues).toEqual({ tenant_status: 'suspended' });
    expect((await call(`/${id}/status`, 'PATCH', superToken, { status: 'bogus' })).status).toBe(400);
    expect((await call(`/${missing}/status`, 'PATCH', superToken, { status: 'active' })).status).toBe(404);
  });

  it('GET /:id returns branches, activeContracts and recentActivity', async () => {
    const res = await call(`/${TEST_TENANT_ID}`, 'GET', superToken);
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as any;
    // the other gym's rows exist (fixtures) and must not be counted or listed
    const ids = (rows: { id: string }[]) => rows.map(r => r.id);
    expect(ids(data.branches)).toContain(TEST_BRANCH_ID);
    expect(ids(data.branches)).not.toContain(TEST_BRANCH_B_ID);
    expect(data.usage).toEqual({
      members: await db.$count(members, eq(members.tenantId, TEST_TENANT_ID)),
      employees: 1,
      branches: await db.$count(branches, eq(branches.tenantId, TEST_TENANT_ID)),
    });
    expect(data.activeContracts).toBe(await db.$count(contracts, and(eq(contracts.tenantId, TEST_TENANT_ID), eq(contracts.status, 'ACTIVE'))));
    expect(data.activeContracts).toBeGreaterThan(0);
    expect(ids(data.recentActivity).length).toBeGreaterThan(0);
    expect(ids(data.recentActivity)).not.toContain(TEST_MEMBER_B_ID);
    expect((await call(`/${missing}`, 'GET', superToken)).status).toBe(404);
  });
});
