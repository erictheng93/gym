import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hash } from '@node-rs/argon2';
import { eq, inArray } from 'drizzle-orm';
import app from '../src/app.js';
import { db, users, sessions, employees, jobTitles } from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  getAuthToken,
  TEST_TENANT_ID,
  TEST_BRANCH_ID,
  TEST_JOB_TITLE_ID,
  TEST_EMPLOYEE_ID,
  TEST_USER_ID,
} from './helpers.js';

// Managers may manage employees, but must not grant permissions or raise their own pay/title.
const MANAGER_USER_ID = '00000000-0000-4000-8000-0000000000f1';
const MANAGER_EMPLOYEE_ID = '00000000-0000-4000-8000-0000000000f2';
const PASSWORD = 'EscalationPass123!';
const GRANT_ALL = { payroll: { read: true, write: true, approve: true } };

describe('Permission self-escalation', () => {
  let adminToken: string;
  let managerToken: string;
  let subordinateTitleId: string;

  beforeAll(async () => {
    await createTestFixtures();
    adminToken = await getAuthToken();
    await db.update(jobTitles).set({ level: 8 }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID)).returning();
    const [subordinate] = await db.insert(jobTitles).values({
      code: 'FRONT', name: 'Front desk', level: 3, tenantId: TEST_TENANT_ID, permissionsConfig: { employees: { read: true } },
    }).returning();
    subordinateTitleId = subordinate.id;
    await db.insert(employees).values({
      id: MANAGER_EMPLOYEE_ID,
      fullName: 'Escalation Manager',
      branchId: TEST_BRANCH_ID,
      jobTitleId: TEST_JOB_TITLE_ID,
      employeeCode: 'ESC001',
      status: 'ACTIVE',
      employmentType: 'FULL_TIME',
      hireDate: '2026-01-01',
      basicSalary: '40000',
      tenantId: TEST_TENANT_ID,
    });
    await db.insert(users).values({
      id: MANAGER_USER_ID,
      email: 'escalation-manager@gym-nexus.test',
      passwordHash: await hash(PASSWORD),
      role: 'manager',
      tenantId: TEST_TENANT_ID,
      employeeId: MANAGER_EMPLOYEE_ID,
      isActive: true,
      emailVerified: true,
    });
    const res = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'escalation-manager@gym-nexus.test', password: PASSWORD }),
    });
    managerToken = (await res.json()).data.token;
  });

  afterAll(async () => {
    await db.delete(sessions).where(eq(sessions.userId, MANAGER_USER_ID));
    await db.delete(users).where(eq(users.id, MANAGER_USER_ID));
    await db.delete(employees).where(inArray(employees.id, [MANAGER_EMPLOYEE_ID]));
    await cleanupTestFixtures();
  });

  const patch = (path: string, token: string, body: object) =>
    authRequest(path, { method: 'PATCH', token, body: JSON.stringify(body) });

  it("masks a colleague's salary in the deputy manager's directory and detail view", async () => {
    await db.update(users).set({ role: 'vice_manager' }).where(eq(users.id, TEST_USER_ID));
    try {
      const list = await authRequest('/api/employees', { token: adminToken });
      const detail = await authRequest(`/api/employees/${MANAGER_EMPLOYEE_ID}`, { token: adminToken });
      expect(list.status).toBe(200);
      expect(detail.status).toBe(200);
      const masked = { id: MANAGER_EMPLOYEE_ID, basicSalary: null };
      expect((await list.json()).data).toContainEqual(expect.objectContaining(masked));
      expect((await detail.json()).data).toMatchObject(masked);
    } finally {
      await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
    }
  });

  it.each([
    ['customPermissions', { customPermissions: GRANT_ALL }],
    ['basicSalary', { basicSalary: 99999 }],
    ['jobTitleId', { jobTitleId: TEST_JOB_TITLE_ID }],
  ])('a manager cannot change their own %s', async (_field, body) => {
    const res = await patch(`/api/employees/${MANAGER_EMPLOYEE_ID}`, managerToken, body);
    expect(res.status).toBe(403);
    const [row] = await db.select().from(employees).where(eq(employees.id, MANAGER_EMPLOYEE_ID));
    expect(row.customPermissions).toBeNull();
    expect(row.basicSalary).toBe('40000.00');
  });

  it.each([
    ['uppercase', MANAGER_EMPLOYEE_ID.toUpperCase()],
    ['braced', `{${MANAGER_EMPLOYEE_ID}}`],
    ['unhyphenated', MANAGER_EMPLOYEE_ID.replace(/-/g, '')],
  ])('a non-canonical (%s) own id cannot bypass the self-edit lock', async (_form, id) => {
    const res = await patch(`/api/employees/${id}`, managerToken, { basicSalary: 99999 });
    expect(res.status).toBe(404);
    const [row] = await db.select().from(employees).where(eq(employees.id, MANAGER_EMPLOYEE_ID));
    expect(row.basicSalary).toBe('40000.00');
  });

  it('a manager can still edit their own non-sensitive fields', async () => {
    const res = await patch(`/api/employees/${MANAGER_EMPLOYEE_ID}`, managerToken, { phone: '0912000111' });
    expect(res.status).toBe(200);
  });

  it("a manager cannot set another employee's customPermissions", async () => {
    const res = await patch(`/api/employees/${TEST_EMPLOYEE_ID}`, managerToken, { customPermissions: GRANT_ALL });
    expect(res.status).toBe(403);
  });

  it('rejects peer-level titles on creation and protects senior accounts in the same branch', async () => {
    const create = await authRequest('/api/employees', { method: 'POST', token: managerToken, body: JSON.stringify({
      fullName: 'Peer Title', branchId: TEST_BRANCH_ID, jobTitleId: TEST_JOB_TITLE_ID, employmentType: 'FULL_TIME',
    }) });
    expect(create.status).toBe(403);
    // Even a misassigned lower job title cannot make an admin or peer manager editable.
    await db.update(employees).set({ jobTitleId: subordinateTitleId }).where(eq(employees.id, TEST_EMPLOYEE_ID));
    try {
      for (const role of ['admin', 'manager'] as const) {
        await db.update(users).set({ role }).where(eq(users.id, TEST_USER_ID));
        const res = await patch(`/api/employees/${TEST_EMPLOYEE_ID}`, managerToken, { status: 'RESIGNED' });
        expect(res.status).toBe(403);
      }
    } finally {
      await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
      await db.update(employees).set({ jobTitleId: TEST_JOB_TITLE_ID }).where(eq(employees.id, TEST_EMPLOYEE_ID));
    }
  });

  it('customPermissions sent on create are ignored (not in the create schema)', async () => {
    const res = await authRequest('/api/employees', {
      method: 'POST',
      token: managerToken,
      body: JSON.stringify({
        fullName: 'Granted',
        branchId: TEST_BRANCH_ID,
        jobTitleId: subordinateTitleId,
        employmentType: 'FULL_TIME',
        customPermissions: GRANT_ALL,
      }),
    });
    expect(res.status).toBe(201);
    const { data } = await res.json();
    const [row] = await db.select().from(employees).where(eq(employees.id, data.id));
    expect(row.customPermissions).toBeNull();
    expect((await patch(`/api/employees/${data.id}`, managerToken, { phone: '0912000123' })).status).toBe(200);
    await db.delete(employees).where(eq(employees.id, data.id));
  });

  it("an admin can set another employee's customPermissions but not their own", async () => {
    const other = await patch(`/api/employees/${MANAGER_EMPLOYEE_ID}`, adminToken, { customPermissions: GRANT_ALL });
    expect(other.status).toBe(200);
    const own = await patch(`/api/employees/${TEST_EMPLOYEE_ID}`, adminToken, { basicSalary: 99999 });
    expect(own.status).toBe(403);
  });

  it('requires HQ authority for title changes through payroll promotions', async () => {
    await db.update(employees).set({ customPermissions: null }).where(eq(employees.id, MANAGER_EMPLOYEE_ID));
    await db.update(users).set({ role: 'hr' }).where(eq(users.id, MANAGER_USER_ID));
    try {
      const res = await authRequest('/api/payroll/promotions', {
        method: 'POST', token: managerToken,
        body: JSON.stringify({ employee_id: TEST_EMPLOYEE_ID, type: 'PROMOTION', effective_date: '2026-01-01', to_job_title_id: TEST_JOB_TITLE_ID }),
      });
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe('無權限變更此職稱');
    } finally {
      await db.update(users).set({ role: 'manager' }).where(eq(users.id, MANAGER_USER_ID));
    }
  });

  it("a manager cannot change a job title's permissionsConfig", async () => {
    await db.update(employees).set({ customPermissions: null }).where(eq(employees.id, MANAGER_EMPLOYEE_ID));
    const res = await patch(`/api/job-titles/${TEST_JOB_TITLE_ID}`, managerToken, { permissionsConfig: GRANT_ALL });
    expect(res.status).toBe(403);
    const assignment = await patch(`/api/employees/${TEST_EMPLOYEE_ID}`, managerToken, { jobTitleId: TEST_JOB_TITLE_ID });
    expect(assignment.status).toBe(403);
    const [row] = await db.select().from(jobTitles).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
    expect(row.permissionsConfig).not.toEqual(GRANT_ALL);
  });
});
