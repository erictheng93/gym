import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hash } from '@node-rs/argon2';
import { inArray, eq, sql } from 'drizzle-orm';
import app from '../src/app.js';
import { db, users, sessions, employees, jobTitles } from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  TEST_TENANT_ID, TEST_USER_ID, TEST_USER_EMAIL, TEST_USER_PASSWORD, getAuthToken,
  TEST_BRANCH_ID,
  TEST_JOB_TITLE_ID,
  TEST_EMPLOYEE_ID,
} from './helpers.js';

// Role gates on branches / employees / job-titles routes (requireRole in the routes).
const STAFF_ID = '00000000-0000-4000-8000-0000000000e1';
const MANAGER_ID = '00000000-0000-4000-8000-0000000000e2';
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
  });

  afterAll(async () => {
    await db.delete(sessions).where(inArray(sessions.userId, ids));
    await db.delete(users).where(inArray(users.id, ids));
    await cleanupTestFixtures();
  });

  const employeeBody = JSON.stringify({
    fullName: 'Role Test',
    branchId: TEST_BRANCH_ID,
    jobTitleId: TEST_JOB_TITLE_ID,
    employmentType: 'FULL_TIME',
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
    ['POST', '/api/job-titles', JSON.stringify({ name: 'X', code: 'X' })],
    ['PATCH', `/api/job-titles/${TEST_JOB_TITLE_ID}`, JSON.stringify({ description: 'by manager' })],
    ['DELETE', `/api/job-titles/${TEST_JOB_TITLE_ID}`, undefined],
  ])('manager is rejected on admin-only route: %s %s', async (method, path, body) => {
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

  it.each(['coach', 'staff'] as const)('refuses admin login and prior sessions for a %s coach', async role => {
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
      await db.update(jobTitles).set({ permissionsConfig: {} }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
      await db.update(employees).set({ customPermissions: null }).where(eq(employees.id, TEST_EMPLOYEE_ID));
      await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
    }
  });


});
