import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hash } from '@node-rs/argon2';
import { eq, inArray } from 'drizzle-orm';
import { invalidateAuthChecks } from '../src/services/auth-cache.js';
import app from '../src/app.js';
import { outranksActor } from '../src/services/account-protection.js';
import { db, branches, users, employees, jobTitles, promotionRecords } from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  getAuthToken,
  TEST_TENANT_ID,
  TEST_BRANCH_ID,
  TEST_BRANCH_B_ID,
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

  afterAll(cleanupTestFixtures);

  const patch = (path: string, token: string, body: object) =>
    authRequest(path, { method: 'PATCH', token, body: JSON.stringify(body) });

  it('keeps own employee status active for managers and admins', async () => {
    for (const [id, token] of [[MANAGER_EMPLOYEE_ID, managerToken], [TEST_EMPLOYEE_ID, adminToken]] as const) {
      try {
        for (const status of ['RESIGNED', 'LEAVE']) {
          expect((await patch(`/api/employees/${id}`, token, { status })).status).toBe(403);
        }
        expect((await patch(`/api/employees/${id}`, token, { phone: '0912000111', status: 'ACTIVE' })).status).toBe(200);
      } finally {
        await db.update(employees).set({ status: 'ACTIVE' }).where(eq(employees.id, id));
        await invalidateAuthChecks();
      }
    }
  });

  it('denies account administration to a resigned manager', async () => {
    await db.update(employees).set({ status: 'RESIGNED' }).where(eq(employees.id, MANAGER_EMPLOYEE_ID));
    await invalidateAuthChecks();
    try {
      expect((await authRequest('/api/users', { token: managerToken })).status).toBe(403);
      expect((await authRequest(`/api/users/${MANAGER_USER_ID}/reset-password`, {
        method: 'POST', token: managerToken, body: JSON.stringify({ newPassword: 'Another123!' }),
      })).status).toBe(403);
    } finally {
      await db.update(employees).set({ status: 'ACTIVE' }).where(eq(employees.id, MANAGER_EMPLOYEE_ID));
      await invalidateAuthChecks();
    }
  });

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
    ['jobTitleId', { jobTitleId: null }],
  ])('a manager cannot change their own %s', async (field, value) => {
    const body = field === 'jobTitleId' ? { jobTitleId: subordinateTitleId } : value;
    const res = await patch(`/api/employees/${MANAGER_EMPLOYEE_ID}`, managerToken, body);
    expect(res.status).toBe(403);
    const [row] = await db.select().from(employees).where(eq(employees.id, MANAGER_EMPLOYEE_ID));
    expect(row).toMatchObject({ customPermissions: null, basicSalary: '40000.00', jobTitleId: TEST_JOB_TITLE_ID });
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
    const res = await patch(`/api/employees/${MANAGER_EMPLOYEE_ID}`, managerToken, { phone: '0912000222' });
    expect(res.status).toBe(200);
    expect((await db.select().from(employees).where(eq(employees.id, MANAGER_EMPLOYEE_ID)))[0].phone).toBe('0912000222');
  });

  it("a manager cannot set another employee's customPermissions", async () => {
    // A subordinate the manager may otherwise edit, so only the field can be the reason.
    const id = await newEmployee('PERM001', subordinateTitleId);
    try {
      const path = `/api/employees/${id}`;
      expect((await patch(path, managerToken, { phone: '0912000333' })).status).toBe(200);
      expect((await patch(path, managerToken, { customPermissions: GRANT_ALL })).status).toBe(403);
      expect((await db.select().from(employees).where(eq(employees.id, id)))[0].customPermissions).toBeNull();
    } finally {
      await db.delete(employees).where(eq(employees.id, id));
    }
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
        const res = await patch(`/api/employees/${TEST_EMPLOYEE_ID}`, managerToken, { status: 'RESIGNED', resignDate: '2025-06-30' });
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
    try {
      const other = await patch(`/api/employees/${MANAGER_EMPLOYEE_ID}`, adminToken, { customPermissions: GRANT_ALL });
      expect(other.status).toBe(200);
      for (const body of [{ customPermissions: GRANT_ALL }, { basicSalary: 99999 }]) {
        expect((await patch(`/api/employees/${TEST_EMPLOYEE_ID}`, adminToken, body)).status).toBe(403);
      }
    } finally {
      await db.update(employees).set({ customPermissions: null }).where(eq(employees.id, MANAGER_EMPLOYEE_ID));
    }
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
      expect((await res.json()).error).toBe('僅管理員可變更職稱、底薪或分店');
    } finally {
      await db.update(users).set({ role: 'manager' }).where(eq(users.id, MANAGER_USER_ID));
    }
  });

  it('lets only an admin change salary or branch through promotions, never their own', async () => {
    const promote = (token: string, body: object) => authRequest('/api/payroll/promotions', {
      method: 'POST', token, body: JSON.stringify({ type: 'PROMOTION', effective_date: '2099-01-01', ...body }),
    });
    await db.update(users).set({ role: 'hr' }).where(eq(users.id, MANAGER_USER_ID));
    try {
      for (const body of [{ new_base_salary: 99999 }, { new_base_salary: 0 }, { to_branch_id: TEST_BRANCH_ID }]) {
        const res = await promote(managerToken, { employee_id: TEST_EMPLOYEE_ID, ...body });
        expect([res.status, (await res.json()).error]).toEqual([403, '僅管理員可變更職稱、底薪或分店']);
      }
      for (const body of [{ new_base_salary: 99999 }, { to_branch_id: TEST_BRANCH_ID }]) {
        const own = await promote(adminToken, { employee_id: TEST_EMPLOYEE_ID.toUpperCase(), ...body });
        expect(own.status).toBe(403);
        expect((await own.json()).error).toContain('自己');
      }
      expect((await promote(adminToken, { employee_id: MANAGER_EMPLOYEE_ID, new_base_salary: 41000 })).status).toBe(200);
    } finally {
      await db.update(users).set({ role: 'manager' }).where(eq(users.id, MANAGER_USER_ID));
      await db.delete(promotionRecords).where(inArray(promotionRecords.employeeId, [TEST_EMPLOYEE_ID, MANAGER_EMPLOYEE_ID]));
    }
  });

  it("a manager cannot change a job title's permissionsConfig", async () => {
    await db.update(employees).set({ customPermissions: null }).where(eq(employees.id, MANAGER_EMPLOYEE_ID));
    const res = await patch(`/api/job-titles/${TEST_JOB_TITLE_ID}`, managerToken, { permissionsConfig: GRANT_ALL });
    expect(res.status).toBe(403);
    // TEST_JOB_TITLE_ID is the manager's own level (8), so assigning it is still refused.
    const assignment = await patch(`/api/employees/${TEST_EMPLOYEE_ID}`, managerToken, { jobTitleId: TEST_JOB_TITLE_ID });
    expect(assignment.status).toBe(403);
    expect((await assignment.json()).error).toBe('只能建立較低職級的員工');
    const [row] = await db.select().from(jobTitles).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
    expect(row.permissionsConfig).not.toEqual(GRANT_ALL);
  });
  it('refuses to delete a title assigned to an employee', async () => {
    await newEmployee('INUSE001', subordinateTitleId);
    const response = await authRequest(`/api/job-titles/${subordinateTitleId}`, { method: 'DELETE', token: managerToken });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ success: false, error: '仍有員工使用此職稱，無法刪除' });
  });

  it('lets managers manage titles within their current authority', async () => {
    const post = (body: object, token = managerToken) => authRequest('/api/job-titles', { method: 'POST', token, body: JSON.stringify(body) });
    const path = (id: string) => `/api/job-titles/${id}`;
    const del = (id: string) => authRequest(path(id), { method: 'DELETE', token: managerToken });
    const allowed = { members: { read: true } };
    const wide = { settings: { update: true } };
    const employee = eq(employees.id, MANAGER_EMPLOYEE_ID);
    await db.update(employees).set({ customPermissions: allowed }).where(employee);
    try {
      const ok = await post({ code: 'MGR-OK', name: 'Assistant', permissionsConfig: allowed });
      expect(ok.status).toBe(201);
      const { id } = (await ok.json()).data;
      expect((await post({ code: 'MGR-HI', name: 'High', level: 100 })).status).toBe(403);
      expect((await post({ code: 'MGR-WIDE', name: 'Wide', permissionsConfig: wide })).status).toBe(403);
      expect((await patch(path(id), managerToken, { permissionsConfig: wide })).status).toBe(403);
      expect((await patch(path(id), managerToken, { name: 'Assistant 2' })).status).toBe(200);
      const [senior] = await db.insert(jobTitles).values({ code: 'MGR-SR', name: 'Senior', level: 100, tenantId: TEST_TENANT_ID }).returning();
      expect((await patch(path(senior.id), managerToken, { level: 0 })).status).toBe(403);
      expect((await del(senior.id)).status).toBe(403);
      expect((await db.select().from(jobTitles).where(eq(jobTitles.id, senior.id)))[0].level).toBe(100);
      await db.update(jobTitles).set({ level: null }).where(eq(jobTitles.id, id));
      expect((await del(id)).status).toBe(200);
      for (const role of ['vice_manager', 'staff'] as const) {
        await db.update(users).set({ role }).where(eq(users.id, TEST_USER_ID));
        expect((await post({ code: 'DENIED', name: 'Denied' }, adminToken)).status).toBe(403);
      }
    } finally {
      await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
      await db.update(employees).set({ customPermissions: null }).where(employee);
    }
  });

  it('accepts job-title levels on the 0–100 scale only', async () => {
    const create = (level: number) => authRequest('/api/job-titles', {
      method: 'POST', token: adminToken, body: JSON.stringify({ name: `Scale ${level}`, code: `S${level}`, level }),
    });
    expect((await create(100)).status).toBe(201);
    expect((await create(101)).status).toBe(400);
    expect((await create(-1)).status).toBe(400);
  });

  it('derives legacy employee authority only from a branch belonging to the tenant', async () => {
    const actor = { role: 'manager', employeeId: MANAGER_EMPLOYEE_ID };
    const target = { jobTitleId: subordinateTitleId };
    const employee = eq(employees.id, MANAGER_EMPLOYEE_ID);
    try {
      await db.update(employees).set({ tenantId: null }).where(employee);
      expect(await outranksActor(db, actor, TEST_TENANT_ID, target)).toBe(false);
      await db.update(employees).set({ branchId: TEST_BRANCH_B_ID }).where(employee);
      expect(await outranksActor(db, actor, TEST_TENANT_ID, target)).toBe(true);
    } finally {
      await db.update(employees).set({ tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID }).where(employee);
    }
  });

  it('rejects a lower title granting a permission the manager lacks', async () => {
    const [wide] = await db.insert(jobTitles).values({
      code: 'WIDE', name: 'Wide', level: 0, tenantId: TEST_TENANT_ID, permissionsConfig: { settings: { update: true } },
    }).returning();
    const res = await authRequest('/api/employees', { method: 'POST', token: managerToken, body: JSON.stringify({
      fullName: 'Wide Title', branchId: TEST_BRANCH_ID, jobTitleId: wide.id, employmentType: 'FULL_TIME',
    }) });
    expect(res.status).toBe(403);
    expect(await db.select().from(employees).where(eq(employees.jobTitleId, wide.id))).toEqual([]);
  });

  it('lets a manager reassign a subordinate only to a lower title within their own permissions', async () => {
    const [lower, wide] = await db.insert(jobTitles).values([
      { code: 'REASSIGN-LO', name: 'Lower', level: 2, tenantId: TEST_TENANT_ID, permissionsConfig: {} },
      { code: 'REASSIGN-WIDE', name: 'Wide', level: 0, tenantId: TEST_TENANT_ID, permissionsConfig: { settings: { update: true } } },
    ]).returning();
    const employeeId = await newEmployee('REASSIGN1', subordinateTitleId);
    const path = `/api/employees/${employeeId}`;
    const titleOf = async () => (await db.select().from(employees).where(eq(employees.id, employeeId)))[0].jobTitleId;
    try {
      const peer = await patch(path, managerToken, { jobTitleId: TEST_JOB_TITLE_ID });
      expect(peer.status).toBe(403);
      expect((await peer.json()).error).toBe('只能建立較低職級的員工');
      const broad = await patch(path, managerToken, { jobTitleId: wide.id });
      expect(broad.status).toBe(403);
      expect((await broad.json()).error).toBe('不可指派權限高於自己的職稱');
      expect(await titleOf()).toBe(subordinateTitleId);

      expect((await patch(path, managerToken, { customPermissions: GRANT_ALL })).status).toBe(403);
      await db.update(users).set({ role: 'vice_manager' }).where(eq(users.id, MANAGER_USER_ID));
      expect((await patch(path, managerToken, { jobTitleId: lower.id })).status).toBe(403);
      await db.update(users).set({ role: 'manager' }).where(eq(users.id, MANAGER_USER_ID));
      expect(await titleOf()).toBe(subordinateTitleId);

      expect((await patch(path, managerToken, { jobTitleId: lower.id })).status).toBe(200);
      expect(await titleOf()).toBe(lower.id);
    } finally {
      await db.update(users).set({ role: 'manager' }).where(eq(users.id, MANAGER_USER_ID));
      await db.delete(employees).where(eq(employees.id, employeeId));
      await db.delete(jobTitles).where(inArray(jobTitles.id, [lower.id, wide.id]));
    }
  });

  async function newEmployee(code: string, jobTitleId: string) {
    const [employee] = await db.insert(employees).values({
      fullName: code, employeeCode: code, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
      jobTitleId, employmentType: 'FULL_TIME', hireDate: '2026-01-01',
    }).returning({ id: employees.id });
    return employee.id;
  }

  it('lets a manager set base salary only for subordinate staff at their branch', async () => {
    const employeeId = await newEmployee('SAL001', subordinateTitleId);
    const salary = { basicSalary: 42000 };
    const path = `/api/employees/${employeeId}`;
    expect((await patch(path, managerToken, salary)).status).toBe(200);
    const [row] = await db.select().from(employees).where(eq(employees.id, employeeId));
    expect(row.basicSalary).toBe('42000.00');
    expect((await patch(`/api/employees/${MANAGER_EMPLOYEE_ID}`, managerToken, salary)).status).toBe(403);

    const created = await authRequest('/api/employees', { method: 'POST', token: managerToken, body: JSON.stringify({
      fullName: 'New employee', branchId: TEST_BRANCH_ID, jobTitleId: subordinateTitleId,
      employmentType: 'FULL_TIME', ...salary,
    }) });
    expect(created.status).toBe(201);
    expect((await created.json()).data.basicSalary).toBe('42000.00');

    const [other] = await db.insert(branches).values({
      name: 'Other branch', code: 'SAL002', type: 'BRANCH', tenantId: TEST_TENANT_ID,
    }).returning();
    try {
      await db.update(users).set({ role: 'vice_manager' }).where(eq(users.id, MANAGER_USER_ID));
      expect((await patch(path, managerToken, salary)).status).toBe(403);
      await db.update(users).set({ role: 'manager' }).where(eq(users.id, MANAGER_USER_ID));
      await db.update(employees).set({ branchId: other.id }).where(eq(employees.id, employeeId));
      expect((await patch(path, managerToken, { basicSalary: 45000 })).status).toBe(404);
    } finally {
      await db.update(users).set({ role: 'manager' }).where(eq(users.id, MANAGER_USER_ID));
      await db.delete(employees).where(eq(employees.id, employeeId));
      await db.delete(branches).where(eq(branches.id, other.id));
    }
  });

  it('checks the employee title on account creation, relinking and role changes', async () => {
    const [senior] = await db.insert(jobTitles).values({
      code: 'SENIOR', name: 'Senior', level: 9, tenantId: TEST_TENANT_ID,
    }).returning();
    const seniorId = await newEmployee('ESC002', senior.id);
    const juniorId = await newEmployee('ESC003', subordinateTitleId);
    const create = (employeeId: string, email: string) => authRequest('/api/users', {
      method: 'POST', token: managerToken, body: JSON.stringify({ employeeId, email, password: PASSWORD, role: 'manager' }),
    });
    expect((await create(seniorId, 'senior@gym-nexus.test')).status).toBe(403);
    const created = await create(juniorId, 'junior@gym-nexus.test');
    expect(created.status).toBe(201);
    const { data } = await created.json();
    const path = `/api/users/${data.id}`;
    expect((await patch(path, managerToken, { employeeId: seniorId })).status).toBe(403);
    await db.update(users).set({ role: 'staff', employeeId: seniorId }).where(eq(users.id, data.id));
    await db.update(employees).set({ userId: null }).where(eq(employees.id, juniorId));
    await db.update(employees).set({ userId: data.id }).where(eq(employees.id, seniorId));
    expect((await patch(path, managerToken, { role: 'manager' })).status).toBe(403);
    await db.update(employees).set({ jobTitleId: subordinateTitleId, customPermissions: GRANT_ALL }).where(eq(employees.id, seniorId));
    expect((await patch(path, managerToken, { role: 'manager' })).status).toBe(403);
  });

  it('allows credential changes for a peer manager and protects a higher-title account', async () => {
    const [senior] = await db.insert(jobTitles).values({
      code: 'CRED-SR', name: 'Senior', level: 9, tenantId: TEST_TENANT_ID,
    }).returning();
    const employeeId = await newEmployee('ESC005', senior.id);
    const [target] = await db.insert(users).values({
      tenantId: TEST_TENANT_ID, employeeId, role: 'manager', email: 'credential-owner@gym-nexus.test',
    }).returning();
    const path = `/api/users/${target.id}`;
    const email = 'credential-update@gym-nexus.test';
    const reset = () => authRequest(`${path}/reset-password`, {
      method: 'POST', token: managerToken, body: JSON.stringify({ newPassword: PASSWORD }),
    });

    expect.soft((await reset()).status).toBe(403);
    expect.soft((await patch(path, managerToken, { email })).status).toBe(403);
    const juniorId = await newEmployee('ESC006', subordinateTitleId);
    expect.soft((await patch(path, managerToken, { email, employeeId: juniorId })).status).toBe(403);
    const [stored] = await db.select().from(users).where(eq(users.id, target.id));
    expect(stored).toMatchObject({
      employeeId, email: target.email, passwordHash: target.passwordHash, tokenVersion: target.tokenVersion,
    });

    await db.update(employees).set({ jobTitleId: TEST_JOB_TITLE_ID }).where(eq(employees.id, employeeId));
    expect((await reset()).status).toBe(200);
    expect((await patch(path, managerToken, { email })).status).toBe(200);
  });

  it('does not let a manager re-link a higher-title account to a junior and then take it over', async () => {
    const [senior] = await db.insert(jobTitles).values({
      code: 'LINK-SR', name: 'Senior', level: 9, tenantId: TEST_TENANT_ID,
    }).returning();
    const employeeId = await newEmployee('ESC009', senior.id);
    const juniorId = await newEmployee('ESC010', subordinateTitleId);
    const [target] = await db.insert(users).values({
      tenantId: TEST_TENANT_ID, employeeId, role: 'manager', email: 'link-owner@gym-nexus.test',
    }).returning();
    expect((await patch(`/api/users/${target.id}`, managerToken, { employeeId: juniorId })).status).toBe(403);
    const [stored] = await db.select().from(users).where(eq(users.id, target.id));
    expect(stored.employeeId).toBe(employeeId);
  });

  it('keeps a manager from disabling, enabling or deleting a higher-title account', async () => {
    const [senior] = await db.insert(jobTitles).values({
      code: 'DEL-SR', name: 'Senior', level: 9, tenantId: TEST_TENANT_ID,
    }).returning();
    const employeeId = await newEmployee('ESC007', senior.id);
    const [target] = await db.insert(users).values({
      tenantId: TEST_TENANT_ID, employeeId, role: 'manager', email: 'senior-active@gym-nexus.test',
    }).returning();
    const path = `/api/users/${target.id}`;
    const remove = () => authRequest(path, { method: 'DELETE', token: managerToken });

    expect.soft((await patch(path, managerToken, { isActive: false })).status).toBe(403);
    expect.soft((await remove()).status).toBe(403);
    expect(await db.select().from(users).where(eq(users.id, target.id))).toMatchObject([{ isActive: true, employeeId }]);

    // A peer stays manageable (decision 51).
    await db.update(employees).set({ jobTitleId: TEST_JOB_TITLE_ID }).where(eq(employees.id, employeeId));
    expect((await patch(path, managerToken, { isActive: false })).status).toBe(200);
    expect((await remove()).status).toBe(200);
  });

  it('protects a manager’s own employee link even when the new title is lower', async () => {
    const employeeId = await newEmployee('ESC004', subordinateTitleId);
    const res = await patch(`/api/users/${MANAGER_USER_ID}`, managerToken, { employeeId });
    expect(res.status).toBe(403);
    expect((await db.select().from(users).where(eq(users.id, MANAGER_USER_ID)))[0].employeeId).toBe(MANAGER_EMPLOYEE_ID);
  });
});
