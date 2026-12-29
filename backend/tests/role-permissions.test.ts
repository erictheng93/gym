import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hash } from '@node-rs/argon2';
import { inArray, eq, sql } from 'drizzle-orm';
import app from '../src/app.js';
import { db, tenants, users, sessions, employees, jobTitles, leads, contracts, payments, members } from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  TEST_TENANT_ID, TEST_USER_ID, TEST_USER_EMAIL, TEST_USER_PASSWORD, getAuthToken,
  TEST_MEMBER_ID, TEST_CONTRACT_ID, TEST_BRANCH_ID,
  TEST_JOB_TITLE_ID,
  TEST_EMPLOYEE_ID,
} from './helpers.js';
import { createStaffSession } from '../src/auth/staff-session.js';
import { getSystemSettings } from '../src/services/system-settings.js';

// Role gates on branches / employees / job-titles routes (requireRole in the routes).
const STAFF_ID = '00000000-0000-4000-8000-0000000000e1';
const MANAGER_ID = '00000000-0000-4000-8000-0000000000e2';
const MANAGER_EMPLOYEE_ID = '00000000-0000-4000-8000-0000000000e3';
const PASSWORD = 'RolePass123!';

async function createUser(id: string, email: string, role: 'staff' | 'manager') {
  await db.insert(users).values({
    id,
    email,
    passwordHash: await hash(PASSWORD),
    role,
    tenantId: TEST_TENANT_ID,
    isActive: true,
    emailVerified: true,
  });
  const res = await app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const data = await res.json();
  if (!data.success) throw new Error(`login failed: ${JSON.stringify(data)}`);
  return data.data.token as string;
}

describe('Role permissions', () => {
  let staffToken: string;
  let managerToken: string;
  const ids = [STAFF_ID, MANAGER_ID];

  beforeAll(async () => {
    await createTestFixtures();
    staffToken = await createUser(STAFF_ID, 'role-staff@gym-nexus.test', 'staff');
    managerToken = await createUser(MANAGER_ID, 'role-manager@gym-nexus.test', 'manager');
    // A linked manager whose title grants every module: only the role keeps them off admin routes.
    await db.insert(employees).values({ id: MANAGER_EMPLOYEE_ID, fullName: 'Role Manager', employeeCode: 'ROLEMGR', branchId: TEST_BRANCH_ID,
      jobTitleId: TEST_JOB_TITLE_ID, tenantId: TEST_TENANT_ID, employmentType: 'FULL_TIME', hireDate: '2026-01-01' });
    await db.update(users).set({ employeeId: MANAGER_EMPLOYEE_ID }).where(eq(users.id, MANAGER_ID));
  });

  afterAll(async () => {
    await db.delete(sessions).where(inArray(sessions.userId, ids));
    await db.delete(users).where(inArray(users.id, ids));
    await db.delete(employees).where(eq(employees.id, MANAGER_EMPLOYEE_ID));
    await cleanupTestFixtures();
  });

  const employeeBody = JSON.stringify({
    fullName: 'Role Test',
    branchId: TEST_BRANCH_ID,
    jobTitleId: TEST_JOB_TITLE_ID,
    employmentType: 'FULL_TIME',
  });

  it('lets front desk set only the commission rate and the support contacts, each with its own job title grant', async () => {
    const [before] = await db.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, TEST_TENANT_ID));
    const [title] = await db.insert(jobTitles).values({ code: 'CLERK', name: '行政', level: 30, tenantId: TEST_TENANT_ID, permissionsConfig: {} }).returning();
    const [employee] = await db.insert(employees).values({ fullName: 'Clerk', employeeCode: 'CLERK1', branchId: TEST_BRANCH_ID,
      jobTitleId: title.id, tenantId: TEST_TENANT_ID, employmentType: 'FULL_TIME', hireDate: '2026-01-01' }).returning();
    const [clerk] = await db.insert(users).values({ email: 'role-clerk@gym-nexus.test', role: 'staff', tenantId: TEST_TENANT_ID, employeeId: employee.id }).returning();
    let { token } = (await createStaffSession(clerk))!;
    const patch = (body: object, path = '/api/tenant/commission') => authRequest(path, { token, method: 'PATCH', body: JSON.stringify(body) });
    // Changing what a title grants signs its accounts out.
    const change = async (values: Partial<typeof jobTitles.$inferInsert>) => {
      await db.update(jobTitles).set(values).where(eq(jobTitles.id, title.id));
      const [current] = await db.select().from(users).where(eq(users.id, clerk.id));
      ({ token } = (await createStaffSession(current))!);
    };
    const grant = (settings: object, support: object = {}) => change({ permissionsConfig: { settings, support } });
    try {
      expect((await patch({ commissionPercent: 3 })).status).toBe(403);
      await grant({ read: true });
      expect((await patch({ commissionPercent: 3 })).status).toBe(403);
      expect((await authRequest('/api/tenant/commission', { token })).status).toBe(403);

      expect((await patch({ lineId: '@gym', email: '' }, '/api/tenant/support')).status).toBe(403);
      expect((await authRequest('/api/tenant/support', { token })).status).toBe(403);

      await grant({ update: true });
      const coachBonus = 321;
      expect((await authRequest('/api/tenant/settings', { method: 'PATCH', body: JSON.stringify({ system: { payrollSettings: { coachBonus } } }) })).status).toBe(200);
      expect((await patch({ commissionPercent: 3.25 })).status).toBe(200);
      expect((await (await authRequest('/api/tenant/commission', { token })).json()).data).toEqual({ commissionPercent: 3.25 });
      const { payrollSettings } = await getSystemSettings(TEST_TENANT_ID);
      expect(payrollSettings).toMatchObject({ commissionPercent: 3.25, coachBonus });
      expect(payrollSettings.commissionStartDate).not.toBeNull(); // decision 80: set when the rate first leaves 0
      for (const body of [{}, { commissionPercent: 101 }, { commissionPercent: -1 }, { commissionPercent: 1.234 },
        { commissionPercent: '3' }, { commissionPercent: 3, coachBonus: 1 }]) {
        expect((await patch(body)).status, JSON.stringify(body)).toBe(400);
      }
      expect((await patch({ system: { payrollSettings: { coachBonus: 1 } } }, '/api/tenant/settings')).status).toBe(403);
      const contacts = { lineId: '@gym.tw', email: 'help@gym.test' };
      expect((await patch(contacts, '/api/tenant/support')).status).toBe(403);
      expect((await authRequest('/api/tenant/support', { token })).status).toBe(403);

      await grant({}, { update: true });
      expect((await patch({ commissionPercent: 9 })).status).toBe(403);
      expect((await authRequest('/api/tenant/commission', { token })).status).toBe(403);
      expect((await patch({ system: { supportSettings: contacts } }, '/api/tenant/settings')).status).toBe(403);
      expect((await patch(contacts, '/api/tenant/support')).status).toBe(200);
      expect((await (await authRequest('/api/tenant/support', { token })).json()).data).toEqual({ ...contacts, faq: [] });
      const faq = [{ question: '如何退費？', answer: '請洽櫃檯。\n需攜帶證件。' }];
      expect((await patch({ ...contacts, faq }, '/api/tenant/support')).status).toBe(200);
      // A page opened before this field existed leaves it alone
      expect((await patch(contacts, '/api/tenant/support')).status).toBe(200);
      expect((await getSystemSettings(TEST_TENANT_ID)).supportSettings.faq).toEqual(faq);
      for (const bad of [[{ question: ' ', answer: 'a' }], [{ question: 'q', answer: '' }], [{ question: 'q', answer: 'a'.repeat(501) }],
        [{ ...faq[0], html: 'x' }], Array(21).fill(faq[0])]) {
        expect((await patch({ ...contacts, faq: bad }, '/api/tenant/support')).status).toBe(400);
      }
      for (const body of [{ ...contacts, lineId: 'gym' }, { ...contacts, lineId: '@a/../b' }, { ...contacts, email: 'nope' }, { ...contacts, coachBonus: 1 }]) {
        expect((await patch(body, '/api/tenant/support')).status, JSON.stringify(body)).toBe(400);
      }
      expect((await getSystemSettings(TEST_TENANT_ID)).payrollSettings).toMatchObject({ commissionPercent: 3.25, coachBonus });
      expect((await authRequest('/api/tenant/commission', { token: managerToken })).status).toBe(200);

      // A coach cannot use a staff account at all, whatever the title grants.
      await change({ code: 'COACH' });
      expect((await patch({ commissionPercent: 4 })).status).toBe(401);
      expect((await getSystemSettings(TEST_TENANT_ID)).payrollSettings.commissionPercent).toBe(3.25);
    } finally {
      await db.update(tenants).set({ settings: before.settings }).where(eq(tenants.id, TEST_TENANT_ID));
      await db.delete(users).where(eq(users.id, clerk.id));
      await db.delete(employees).where(eq(employees.id, employee.id));
      await db.delete(jobTitles).where(eq(jobTitles.id, title.id));
    }
  });

  it('staff can read branches, employees and job titles', async () => {
    for (const path of ['/api/branches', '/api/employees', '/api/job-titles']) {
      const res = await authRequest(path, { token: staffToken });
      expect(res.status, path).toBe(200);
    }
  });

  it.each([
    ['POST', '/api/branches', JSON.stringify({ name: 'X', type: 'BRANCH' })],
    ['PATCH', `/api/branches/${TEST_BRANCH_ID}`, JSON.stringify({ name: 'X' })],
    ['DELETE', `/api/branches/${TEST_BRANCH_ID}`, undefined],
    ['POST', '/api/employees', employeeBody],
    ['PATCH', `/api/employees/${TEST_EMPLOYEE_ID}`, JSON.stringify({ fullName: 'X' })],
    ['DELETE', `/api/employees/${TEST_EMPLOYEE_ID}`, undefined],
    ['POST', '/api/job-titles', JSON.stringify({ name: 'X', code: 'X' })],
    ['PATCH', `/api/job-titles/${TEST_JOB_TITLE_ID}`, JSON.stringify({ name: 'X' })],
    ['DELETE', `/api/job-titles/${TEST_JOB_TITLE_ID}`, undefined],
  ])('staff is rejected: %s %s', async (method, path, body) => {
    const res = await authRequest(path, { method, token: staffToken, body });
    expect(res.status).toBe(403);
  });

  it.each([
    ['POST', '/api/branches', JSON.stringify({ name: 'X', type: 'BRANCH' })],
    ['DELETE', `/api/branches/${TEST_BRANCH_ID}`, undefined],
    ['DELETE', `/api/employees/${TEST_EMPLOYEE_ID}`, undefined],
  ])('manager is rejected on admin-only route: %s %s', async (method, path, body) => {
    // The same permissions do let this manager edit the branch.
    expect((await authRequest(`/api/branches/${TEST_BRANCH_ID}`, { method: 'PATCH', token: managerToken, body: '{"phone":"0223456789"}' })).status).toBe(200);
    const res = await authRequest(path, { method, token: managerToken, body });
    expect(res.status).toBe(403);
  });

  it.each([
    ['admin', '/api/payroll/salary-records', '/api/admin/tenants'],
    ['manager', '/api/payroll/salary-records', '/api/admin/tenants'],
    ['vice_manager', '/api/members', '/api/payroll/salary-records'],
    ['staff', '/api/payments', '/api/payroll/salary-records'],
    ['marketing', '/api/members', '/api/payments'],
    ['hr', '/api/payroll/salary-records', '/api/contracts'],
  ] as const)('%s allows %s and refuses %s', async (role, allowed, denied) => {
    const token = await getAuthToken();
    await db.update(users).set({ role }).where(eq(users.id, TEST_USER_ID));
    try {
      expect((await authRequest(allowed, { token })).status).toBe(200);
      expect((await authRequest(denied, { token })).status).toBe(403);
    } finally {
      await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
    }
  });

  it('reserves exports, lead deletion, refunds, suspension and unblocking for store managers', async () => {
    const token = await getAuthToken();
    const setRole = (role: 'admin' | 'manager' | 'staff' | 'vice_manager' | 'marketing') =>
      db.update(users).set({ role }).where(eq(users.id, TEST_USER_ID));
    const request = (path: string, method: string, body?: object) =>
      authRequest(path, { token, method, body: JSON.stringify(body) });
    const member = `/api/members/${TEST_MEMBER_ID}`;
    const [originalMember] = await db.select({ status: members.status, fullName: members.fullName }).from(members).where(eq(members.id, TEST_MEMBER_ID));
    const [lead] = await db.insert(leads).values({ fullName: 'Role test', branchId: TEST_BRANCH_ID }).returning();
    const leadPath = `/api/leads/${lead!.id}`;
    const payment = { branchId: TEST_BRANCH_ID, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID, paymentMethod: 'CASH', amount: 10 };
    const exports = ['members', 'leads', 'contracts', 'payments'].map(resource => `/api/${resource}/export`);
    try {
      for (const role of ['staff', 'vice_manager'] as const) {
        await setRole(role);
        for (const path of exports) expect((await request(path, 'GET')).status, path).toBe(403);
        expect((await request(leadPath, 'DELETE')).status).toBe(403);
        expect((await request('/api/payments', 'POST', { ...payment, paymentType: 'REFUND' })).status).toBe(403);
        expect((await request(`/api/contracts/${TEST_CONTRACT_ID}/cancel`, 'POST', { refund: { amount: 10, paymentMethod: 'CASH' } })).status).toBe(403);
        for (const status of ['SUSPENDED', 'BANNED', 'EXPIRED', 'INACTIVE']) {
          expect((await request(member, 'PATCH', { status })).status).toBe(403);
          expect((await request('/api/members', 'POST', { fullName: 'New member', branchId: TEST_BRANCH_ID, status })).status).toBe(403);
        }
      }
      await setRole('marketing');
      expect((await request(exports[0]!, 'GET')).status).toBe(403);
      expect((await request(leadPath, 'DELETE')).status).toBe(403);

      await setRole('staff');
      await db.update(employees).set({ basicSalary: '31000' }).where(eq(employees.id, TEST_EMPLOYEE_ID));
      const own = await request('/api/employees/' + TEST_EMPLOYEE_ID, 'GET');
      expect(own.status).toBe(200);
      expect((await own.json()).data.basicSalary).toBeNull();
      await db.update(contracts).set({ paidAmount: '0', paymentStatus: 'UNPAID' }).where(eq(contracts.id, TEST_CONTRACT_ID));
      expect((await request('/api/payments', 'POST', payment)).status).toBe(201);
      expect((await request(member, 'PATCH', { fullName: 'Edited' })).status).toBe(200);
      expect((await request(leadPath, 'PATCH', { status: 'LOST' })).status).toBe(200);

      await setRole('manager');
      for (const path of exports) expect((await request(path, 'GET')).status, path).toBe(200);
      expect((await request('/api/payments', 'POST', { ...payment, paymentType: 'REFUND' })).status).toBe(201);
      expect((await request(leadPath, 'DELETE')).status).toBe(200);
      expect((await request(member, 'PATCH', { status: 'BANNED' })).status).toBe(200);
      const lifted = await request(member, 'PATCH', { status: 'ACTIVE' });
      expect((await lifted.json()).data.status).toBe('EXPIRED');
      expect((await request(member, 'PATCH', { status: 'ACTIVE' })).status).toBe(400);
      expect((await request(member, 'PATCH', { status: 'BANNED' })).status).toBe(200);

      await setRole('staff');
      expect((await request(member, 'PATCH', { status: 'ACTIVE' })).status).toBe(403);
      expect((await request(member, 'PATCH', { fullName: 'Still editable' })).status).toBe(200);
    } finally {
      await setRole('admin');
      await db.update(members).set({ status: originalMember!.status, fullName: originalMember!.fullName }).where(eq(members.id, TEST_MEMBER_ID));
      await db.delete(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
      await db.delete(leads).where(eq(leads.id, lead!.id));
    }
  });

  it('lets an admin with a coach title use both apps', async () => {
    const [title] = await db.select({ code: jobTitles.code }).from(jobTitles).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
    await db.update(jobTitles).set({ code: 'COACH' }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
    try {
      const credentials = { email: TEST_USER_EMAIL, password: TEST_USER_PASSWORD };
      const login = (path: string, body: object) => app.request(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const staff = await login('/api/auth/login', credentials);
      expect(staff.status).toBe(200);
      expect((await login('/api/coach/auth/login', { ...credentials, tenantSlug: 'test-gym' })).status).toBe(200);
      expect((await authRequest('/api/auth/me', { token: (await staff.json()).data.token })).status).toBe(200);
    } finally {
      await db.update(jobTitles).set({ code: title!.code }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
    }
  });

  it.each(['coach', 'staff', 'manager', 'vice_manager', 'hr', 'marketing'] as const)('refuses admin login and prior sessions for a %s coach', async role => {
    const token = await getAuthToken();
    const [title] = await db.select({ code: jobTitles.code }).from(jobTitles).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
    await db.update(users).set({ role }).where(eq(users.id, TEST_USER_ID));
    await db.update(jobTitles).set({ code: 'COACH' }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
    try {
      const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: TEST_USER_EMAIL, password: TEST_USER_PASSWORD }) });
      expect(login.status).toBe(403);
      expect(login.headers.get('Set-Cookie')).toBeNull();
      expect(await login.json()).toMatchObject({ code: 'COACH_APP_REQUIRED' });
      expect((await authRequest('/api/auth/me', { token })).status).toBe(401);
      expect((await authRequest('/api/auth/refresh', { token, method: 'POST' })).status).toBe(401);
    } finally {
      await db.update(jobTitles).set({ code: title!.code }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
      await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
    }
  });

  it('denies an unrecognized stored staff role', async () => {
    const token = await getAuthToken();
    await db.execute(sql`UPDATE users SET role='legacy_unknown' WHERE id=${TEST_USER_ID}`);
    try {
      expect((await authRequest('/api/payments', { token })).status).toBe(403);
    } finally {
      await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
    }
  });

  it('enforces job-title payment permissions and employee overrides', async () => {
    const token = await getAuthToken();
    const [title] = await db.select({ permissionsConfig: jobTitles.permissionsConfig }).from(jobTitles).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
    await db.update(users).set({ role: 'vice_manager' }).where(eq(users.id, TEST_USER_ID));
    try {
      await db.update(jobTitles).set({ permissionsConfig: {} }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
      expect((await authRequest('/api/members', { token })).status).toBe(403);
      expect((await authRequest('/api/payments', { token })).status).toBe(403);
      await db.update(jobTitles).set({ permissionsConfig: { payments: { read: true } } }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
      expect((await authRequest('/api/payments', { token })).status).toBe(200);
      await db.update(employees).set({ customPermissions: { payments: { read: false } } }).where(eq(employees.id, TEST_EMPLOYEE_ID));
      expect((await authRequest('/api/payments', { token })).status).toBe(403);
    } finally {
      await db.update(jobTitles).set({ permissionsConfig: title!.permissionsConfig }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
      await db.update(employees).set({ customPermissions: null }).where(eq(employees.id, TEST_EMPLOYEE_ID));
      await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
    }
  });


});
