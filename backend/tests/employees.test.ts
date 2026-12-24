import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { db, users, employees, jobTitles, salaryRecords, branches } from '../src/db/index.js';
import { eq } from 'drizzle-orm';
import { hash } from '@node-rs/argon2';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  getAuthToken,
  TEST_USER_ID,
  TEST_EMPLOYEE_ID,
  TEST_BRANCH_ID,
  TEST_JOB_TITLE_ID,
  TEST_TENANT_ID,
  TEST_EMPLOYEE_B_ID,
  TEST_BRANCH_B_ID,
} from './helpers.js';
import { invalidateTenantBranchesCache } from '../src/utils/tenant-cache.js';
import { addMonths, localToday } from '../src/utils/report-dates.js';

describe('Employees API', () => {
  let authToken: string;

  const createEmployee = async (overrides: Record<string, unknown> = {}) => {
    const response = await authRequest('/api/employees', {
      method: 'POST',
      token: authToken,
      body: JSON.stringify({
        fullName: 'Test Target Employee',
        phone: '0933444555',
        email: `emp-${crypto.randomUUID().slice(0, 8)}@test.test`,
        branchId: TEST_BRANCH_ID,
        jobTitleId: TEST_JOB_TITLE_ID,
        employmentType: 'FULL_TIME',
        ...overrides,
      }),
    });
    expect(response.status).toBe(201);
    return (await response.json()).data.id as string;
  };

  beforeAll(async () => {
    await createTestFixtures();
    authToken = await getAuthToken();
  });

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  describe('GET /api/employees', () => {
    it('should list employees with jobTitle and branch joins', async () => {
      const response = await authRequest('/api/employees', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(Array.isArray(data.data)).toBe(true);
      expect(data.data.length).toBeGreaterThanOrEqual(1);
      // Another tenant's employee must never be listed
      expect(data.data.map((e: { id: string }) => e.id)).not.toContain(TEST_EMPLOYEE_B_ID);

      // Should have joined data
      const employee = data.data[0];
      expect(employee).toHaveProperty('jobTitle');
      expect(employee).toHaveProperty('branch');
    });

    it('should filter by branchId', async () => {
      const [other] = await db.insert(branches).values({ name: 'Filter Branch', code: 'FLT', tenantId: TEST_TENANT_ID }).returning();
      invalidateTenantBranchesCache(TEST_TENANT_ID);
      try {
        const elsewhere = await createEmployee({ branchId: other.id });
        const list = async (branchId: string) => {
          const response = await authRequest(`/api/employees?branchId=${branchId}`, { method: 'GET', token: authToken });
          expect(response.status).toBe(200);
          return (await response.json()).data.map((e: { id: string }) => e.id);
        };
        expect(await list(other.id)).toEqual([elsewhere]);
        const home = await list(TEST_BRANCH_ID);
        expect(home).toContain(TEST_EMPLOYEE_ID);
        expect(home).not.toContain(elsewhere);
        expect(await list(TEST_BRANCH_B_ID)).toEqual([]);
        await db.delete(employees).where(eq(employees.id, elsewhere));
      } finally {
        await db.delete(branches).where(eq(branches.id, other.id));
        invalidateTenantBranchesCache(TEST_TENANT_ID);
      }
    });
  });

  describe('GET /api/employees filters', () => {
    it('should filter by status', async () => {
      const resigned = await createEmployee();
      expect((await authRequest(`/api/employees/${resigned}`, { method: 'DELETE', token: authToken })).status).toBe(200);

      const response = await authRequest('/api/employees?status=RESIGNED', { method: 'GET', token: authToken });
      expect(response.status).toBe(200);
      const data = await response.json();
      data.data.forEach((emp: { status: string }) => expect(emp.status).toBe('RESIGNED'));
      expect(data.data.map((e: { id: string }) => e.id)).toContain(resigned);
      expect(data.data.map((e: { id: string }) => e.id)).not.toContain(TEST_EMPLOYEE_ID);
    });

    it('should reject an unknown status', async () => {
      const response = await authRequest('/api/employees?status=active', { method: 'GET', token: authToken });
      expect(response.status).toBe(400);
    });

    it('should filter by jobTitleId and search', async () => {
      const byTitle = await authRequest(`/api/employees?jobTitleId=${TEST_JOB_TITLE_ID}`, { method: 'GET', token: authToken });
      const titled = (await byTitle.json()).data as { jobTitleId: string }[];
      expect(titled.length).toBeGreaterThanOrEqual(1);
      titled.forEach(e => expect(e.jobTitleId).toBe(TEST_JOB_TITLE_ID));

      const found = await authRequest('/api/employees?search=test%20admin', { method: 'GET', token: authToken });
      expect((await found.json()).data.map((e: { id: string }) => e.id)).toContain(TEST_EMPLOYEE_ID);

      const none = await authRequest('/api/employees?search=zzz-no-such-person', { method: 'GET', token: authToken });
      expect((await none.json()).data).toEqual([]);
    });

    it('should paginate only when page is given and report meta.total', async () => {
      const plain = await authRequest('/api/employees', { method: 'GET', token: authToken });
      expect((await plain.json()).meta).toBeUndefined();

      const paged = await authRequest('/api/employees?page=1&limit=1', { method: 'GET', token: authToken });
      const body = await paged.json();
      expect(body.data).toHaveLength(1);
      expect(body.meta.total).toBeGreaterThanOrEqual(1);
      expect(body.meta.page).toBe(1);
      expect(body.meta.limit).toBe(1);
    });
  });

  describe('GET /api/employees/:id', () => {
    it('should get employee with attendances', async () => {
      const response = await authRequest(`/api/employees/${TEST_EMPLOYEE_ID}`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.id).toBe(TEST_EMPLOYEE_ID);
      expect(data.data.fullName).toBe('Test Admin');
      expect(data.data).toHaveProperty('jobTitle');
      expect(data.data).toHaveProperty('branch');
      expect(data.data).toHaveProperty('recentAttendances');
    });

    it('should return 404 for non-existent employee', async () => {
      const response = await authRequest('/api/employees/00000000-0000-4000-8000-999999999999', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });

  describe('POST /api/employees', () => {
    it('should create an employee with auto-generated code', async () => {
      const response = await authRequest('/api/employees', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          fullName: 'New Employee',
          phone: '0933444555',
          email: 'newemployee@test.test',
          branchId: TEST_BRANCH_ID,
          jobTitleId: TEST_JOB_TITLE_ID,
          employmentType: 'FULL_TIME',
        }),
      });

      expect(response.status).toBe(201);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.fullName).toBe('New Employee');
      expect(data.data.employeeCode).toBeTruthy(); // Auto-generated E00002 pattern
      expect(data.data.employeeCode).toMatch(/^E\d{5}$/);
    });

    it('allocates distinct tenant codes under concurrent creation', async () => {
      const create = (fullName: string) => authRequest('/api/employees', {
        method: 'POST', token: authToken, body: JSON.stringify({
          fullName, branchId: TEST_BRANCH_ID, jobTitleId: TEST_JOB_TITLE_ID, employmentType: 'FULL_TIME',
        }),
      });
      const responses = await Promise.all([create('First New Hire'), create('Second New Hire')]);
      expect(responses.map(response => response.status)).toEqual([201, 201]);
      const rows = await Promise.all(responses.map(response => response.json()));
      expect(new Set(rows.map(row => row.data.employeeCode)).size).toBe(2);
    });

    it('should validate branch belongs to tenant', async () => {
      const response = await authRequest('/api/employees', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          fullName: 'Bad Employee',
          branchId: '00000000-0000-4000-8000-999999999999',
          jobTitleId: TEST_JOB_TITLE_ID,
          employmentType: 'FULL_TIME',
        }),
      });

      expect(response.status).toBe(400);
    });

    it('should validate required fields', async () => {
      const response = await authRequest('/api/employees', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          // Missing fullName, branchId, jobTitleId, employmentType
        }),
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ success: false, code: 'VALIDATION_ERROR', error: expect.any(String) });
    });
  });

  describe('PATCH /api/employees/:id', () => {
    it('should update employee', async () => {
      const employeeId = await createEmployee();
      const response = await authRequest(`/api/employees/${employeeId}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({
          fullName: 'Updated Employee Name',
          phone: '0955666777',
        }),
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.fullName).toBe('Updated Employee Name');
      expect(data.data.phone).toBe('0955666777');
    });

    it('should save customPermissions and return them', async () => {
      const employeeId = await createEmployee();
      const customPermissions = { members: { view: true, edit: false }, contracts: { view: true } };
      const response = await authRequest(`/api/employees/${employeeId}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ customPermissions }),
      });

      expect(response.status).toBe(200);
      expect((await response.json()).data.customPermissions).toEqual(customPermissions);

      const detail = await authRequest(`/api/employees/${employeeId}`, { method: 'GET', token: authToken });
      expect((await detail.json()).data.customPermissions).toEqual(customPermissions);
    });

    it('should clear customPermissions with null', async () => {
      const employeeId = await createEmployee();
      const seed = await authRequest(`/api/employees/${employeeId}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ customPermissions: { members: { view: true } } }),
      });
      expect(seed.status).toBe(200);

      const response = await authRequest(`/api/employees/${employeeId}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ customPermissions: null }),
      });

      expect(response.status).toBe(200);
      expect((await response.json()).data.customPermissions).toBeNull();
    });

    it('should reject malformed customPermissions', async () => {
      const employeeId = await createEmployee();
      const response = await authRequest(`/api/employees/${employeeId}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ customPermissions: { members: 'yes' } }),
      });

      expect(response.status).toBe(400);
    });

    it('should validate new branchId belongs to tenant', async () => {
      const employeeId = await createEmployee();
      const response = await authRequest(`/api/employees/${employeeId}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({
          branchId: '00000000-0000-4000-8000-999999999999',
        }),
      });

      expect(response.status).toBe(400);
    });

    it('should return 404 for non-existent employee', async () => {
      const response = await authRequest('/api/employees/00000000-0000-4000-8000-999999999999', {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ fullName: 'Ghost' }),
      });

      expect(response.status).toBe(404);
    });
  });

  describe('DELETE /api/employees/:id', () => {
    it('should soft-delete employee (set status=RESIGNED)', async () => {
      const employeeId = await createEmployee();
      const response = await authRequest(`/api/employees/${employeeId}`, {
        method: 'DELETE',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);

      // Verify the employee status is RESIGNED
      const getResponse = await authRequest(`/api/employees/${employeeId}`, {
        method: 'GET',
        token: authToken,
      });

      const getData = await getResponse.json();
      expect(getData.data.status).toBe('RESIGNED');
    });

    it('should deactivate linked user when deleting employee', async () => {
      // Create a user+employee pair with linked userId via DB
      const linkedUserId = '00000000-0000-4000-8000-0000000000f1';
      const linkedEmployeeId = '00000000-0000-4000-8000-0000000000f2';
      const passwordHash = await hash('TestPass123!');

      await db.insert(users).values({
        id: linkedUserId,
        email: 'linked-emp@test.test',
        passwordHash,
        role: 'staff',
        tenantId: TEST_TENANT_ID,
        isActive: true,
        emailVerified: true,
      }).onConflictDoNothing();

      await db.insert(employees).values({
        id: linkedEmployeeId,
        fullName: 'Linked Employee',
        employeeCode: 'ELINK1',
        branchId: TEST_BRANCH_ID,
        jobTitleId: TEST_JOB_TITLE_ID,
        employmentType: 'FULL_TIME',
        status: 'ACTIVE',
        userId: linkedUserId,
        tenantId: TEST_TENANT_ID,
        hireDate: localToday(new Date()),
      }).onConflictDoNothing();

      await db.update(users).set({ employeeId: linkedEmployeeId }).where(eq(users.id, linkedUserId));

      // Delete the employee via API
      const response = await authRequest(`/api/employees/${linkedEmployeeId}`, {
        method: 'DELETE',
        token: authToken,
      });

      expect(response.status).toBe(200);
      expect((await response.json()).success).toBe(true);

      // Verify employee is RESIGNED
      const empRes = await authRequest(`/api/employees/${linkedEmployeeId}`, {
        method: 'GET',
        token: authToken,
      });
      expect((await empRes.json()).data.status).toBe('RESIGNED');

      // Verify the linked user is deactivated
      const [user] = await db.select().from(users).where(eq(users.id, linkedUserId)).limit(1);
      expect(user.isActive).toBe(false);
    });

    it('should return 404 for non-existent employee', async () => {
      const response = await authRequest('/api/employees/00000000-0000-4000-8000-999999999999', {
        method: 'DELETE',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });

  describe('decision 93', () => {
    const month = localToday().slice(0, 7);
    const last = addMonths(month + '-01', -1).slice(0, 7);
    const first = addMonths(month + '-01', -2).slice(0, 7);
    const scope = { branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID };
    const employee = async () => {
      const [row] = await db.insert(employees).values({ ...scope, employeeCode: crypto.randomUUID().slice(0, 10),
        fullName: 'Payroll', jobTitleId: TEST_JOB_TITLE_ID, employmentType: 'FULL_TIME', hireDate: '2025-01-01', basicSalary: '30000' }).returning();
      return row.id;
    };
    const resign = (id: string, resignDate = first + '-15') => authRequest(`/api/employees/${id}`, {
      method: 'PATCH', token: authToken, body: JSON.stringify({ status: 'RESIGNED', resignDate }),
    });
    const slip = (employeeId: string, period: string, status: 'PAID' | 'APPROVED' | 'PENDING') =>
      ({ ...scope, employeeId, period, status, baseSalary: '30000', netSalary: '31000' });

    it('reports only overpaid closed months without rewriting any slips', async () => {
      const id = await employee();
      await db.insert(salaryRecords).values([slip(id, last, 'PAID'), slip(id, first, 'APPROVED'), slip(id, month, 'PENDING')]);
      const slips = () => db.select().from(salaryRecords).where(eq(salaryRecords.employeeId, id)).orderBy(salaryRecords.period);
      const before = await slips();
      const days = new Date(Date.UTC(+first.slice(0, 4), +first.slice(5), 0)).getUTCDate();
      expect((await (await resign(id)).json()).data.overpaidSalaries).toEqual([
        { period: first, status: 'APPROVED', baseSalary: 30000, expectedBaseSalary: Math.round(30000 * 15 / days) },
        { period: last, status: 'PAID', baseSalary: 30000, expectedBaseSalary: 0 },
      ]);
      expect(await slips()).toEqual(before);
    });

    it('only repeats the warning when the resignation date actually changes', async () => {
      const id = await employee();
      await db.insert(salaryRecords).values(slip(id, month, 'PAID'));
      expect((await (await resign(id)).json()).data.overpaidSalaries).toHaveLength(1);
      const edit = await authRequest(`/api/employees/${id}`, {
        method: 'PATCH', token: authToken,
        body: JSON.stringify({ status: 'RESIGNED', resignDate: first + '-15', phone: '0911000222' }),
      });
      expect((await edit.json()).data).toMatchObject({ phone: '0911000222', overpaidSalaries: [] });
      expect((await (await resign(id, last + '-15')).json()).data.overpaidSalaries).toHaveLength(1);
    });

    it('does not report a higher salary from before the resignation month', async () => {
      const id = await employee();
      await db.insert(salaryRecords).values({ ...slip(id, first, 'PAID'), baseSalary: '35000' });
      expect((await (await resign(id, last + '-15')).json()).data.overpaidSalaries).toEqual([]);
    });

    it('decision 95: expects the base the resignation month had, not a raise written later', async () => {
      const id = await employee();
      await db.insert(salaryRecords).values(slip(id, first, 'APPROVED'));
      await db.update(employees).set({ basicSalary: '40000' }).where(eq(employees.id, id));
      const days = new Date(Date.UTC(+first.slice(0, 4), +first.slice(5), 0)).getUTCDate();
      expect((await (await resign(id)).json()).data.overpaidSalaries).toEqual([
        { period: first, status: 'APPROVED', baseSalary: 30000, expectedBaseSalary: Math.round(30000 * 15 / days) },
      ]);
    });

    it('returns an empty list without closed slips', async () => {
      expect((await (await resign(await employee(), localToday())).json()).data.overpaidSalaries).toEqual([]);
    });

    const juniorEmployee = async () => {
      const id = await employee();
      const [title] = await db.insert(jobTitles).values({ name: 'Junior', code: crypto.randomUUID().slice(0, 8), level: 1, tenantId: TEST_TENANT_ID }).returning();
      await db.update(jobTitles).set({ level: 2 }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
      await db.update(employees).set({ jobTitleId: title.id }).where(eq(employees.id, id));
      return id;
    };

    it('hides the entire list from a vice manager allowed to resign the employee', async () => {
      const id = await juniorEmployee();
      await db.insert(salaryRecords).values(slip(id, last, 'PAID'));
      await db.update(users).set({ role: 'vice_manager' }).where(eq(users.id, TEST_USER_ID));
      try {
        const res = await resign(id);
        expect(res.status).toBe(200);
        expect((await res.json()).data.overpaidSalaries).toEqual([]);
      } finally {
        await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
      }
    });

    it('only shows a transferred employee’s old branch slip to the tenant admin, not the new manager', async () => {
      const id = await juniorEmployee();
      const [oldBranch] = await db.insert(branches).values({
        name: 'Previous branch', code: 'PREV', tenantId: TEST_TENANT_ID, status: 'published',
      }).returning();
      invalidateTenantBranchesCache(TEST_TENANT_ID);
      await db.update(employees).set({ branchId: oldBranch.id }).where(eq(employees.id, id));
      await db.insert(salaryRecords).values({ ...slip(id, last, 'APPROVED'), branchId: oldBranch.id });
      await db.update(employees).set({ branchId: TEST_BRANCH_ID }).where(eq(employees.id, id));
      await db.update(users).set({ role: 'manager' }).where(eq(users.id, TEST_USER_ID));
      try {
        const res = await resign(id);
        expect(res.status).toBe(200);
        expect((await res.json()).data.overpaidSalaries).toEqual([]);
      } finally {
        await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
      }
      const admin = await resign(id, first + '-16');
      expect((await admin.json()).data.overpaidSalaries).toEqual([
        { period: last, status: 'APPROVED', baseSalary: 30000, expectedBaseSalary: 0 },
      ]);
    });

    it('uses the caller tenant for employees without a tenant id', async () => {
      const id = await employee();
      await db.update(employees).set({ tenantId: null }).where(eq(employees.id, id));
      try {
        await db.insert(salaryRecords).values(slip(id, last, 'PAID'));
        expect((await (await resign(id)).json()).data.overpaidSalaries).toHaveLength(1);
      } finally {
        await db.update(employees).set({ tenantId: TEST_TENANT_ID }).where(eq(employees.id, id));
      }
    });

    it('reports current month overpayment on archive, including on the last day', async () => {
      const id = await employee();
      await db.insert(salaryRecords).values({ ...slip(id, month, 'APPROVED'), baseSalary: '31000' });
      const res = await authRequest(`/api/employees/${id}`, { method: 'DELETE', token: authToken });
      expect((await res.json()).overpaidSalaries).toMatchObject([{ period: month, status: 'APPROVED', baseSalary: 31000 }]);
      const repeat = await authRequest(`/api/employees/${id}`, { method: 'DELETE', token: authToken });
      expect(repeat.status).toBe(200);
      expect((await repeat.json()).overpaidSalaries).toEqual([]);
    });
  });

  describe('resignation date (decision 89)', () => {
    let id: string;
    const patch = (body: object) => authRequest(`/api/employees/${id}`, { method: 'PATCH', token: authToken, body: JSON.stringify(body) });
    const addDays = (days: number) => {
      const d = new Date(`${localToday()}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + days);
      return d.toISOString().slice(0, 10);
    };
    const stored = async () => (await db.select().from(employees).where(eq(employees.id, id)))[0];

    beforeEach(async () => {
      const res = await authRequest('/api/employees', { method: 'POST', token: authToken, body: JSON.stringify({
        fullName: 'Resign Date', branchId: TEST_BRANCH_ID, jobTitleId: TEST_JOB_TITLE_ID, employmentType: 'FULL_TIME', hireDate: '2025-01-10',
      }) });
      id = (await res.json()).data.id;
    });

    it('refuses RESIGNED without a date', async () => {
      const res = await patch({ status: 'RESIGNED' });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain('離職日');
      expect((await stored()).status).toBe('ACTIVE');
    });

    it('refuses a date more than 31 days ahead, a bad date and one before the hire date', async () => {
      expect((await patch({ status: 'RESIGNED', resignDate: addDays(32) })).status).toBe(400);
      expect((await patch({ status: 'RESIGNED', resignDate: '2025-02-30' })).status).toBe(400);
      expect((await patch({ status: 'RESIGNED', resignDate: '2025-01-09' })).status).toBe(400);
      expect((await stored()).status).toBe('ACTIVE');
    });

    it('stores a back-dated or up-to-31-days-ahead date and returns it, then allows correcting it', async () => {
      const res = await patch({ status: 'RESIGNED', resignDate: '2025-06-30' });
      expect(res.status).toBe(200);
      expect((await res.json()).data.resignDate).toBe('2025-06-30');
      const detail = await (await authRequest(`/api/employees/${id}`, { method: 'GET', token: authToken })).json();
      expect(detail.data.resignDate).toBe('2025-06-30');

      expect((await patch({ resignDate: addDays(31) })).status).toBe(200);
      expect((await stored()).resignDate).toBe(addDays(31));
      expect((await patch({ resignDate: '2025-01-01' })).status).toBe(400);
      expect((await patch({ phone: '0911000222' })).status).toBe(200);
      expect((await stored()).resignDate).toBe(addDays(31));
    });

    it('clears the date when the employee is reactivated and refuses a date on an active employee', async () => {
      expect((await patch({ status: 'RESIGNED', resignDate: '2025-06-30' })).status).toBe(200);
      expect((await patch({ status: 'ACTIVE' })).status).toBe(200);
      expect((await stored()).resignDate).toBeNull();
      expect((await patch({ resignDate: '2025-06-30' })).status).toBe(400);
    });

    it('archiving through DELETE records today as the resignation date', async () => {
      expect((await authRequest(`/api/employees/${id}`, { method: 'DELETE', token: authToken })).status).toBe(200);
      expect((await stored()).resignDate).toBe(localToday());
    });
  });

  describe('Tenant Isolation', () => {
    it('should return 404 when getting an employee from another tenant', async () => {
      const response = await authRequest(`/api/employees/${TEST_EMPLOYEE_B_ID}`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });

    it('should return 404 when updating an employee from another tenant', async () => {
      const response = await authRequest(`/api/employees/${TEST_EMPLOYEE_B_ID}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ fullName: 'Hijacked' }),
      });

      expect(response.status).toBe(404);
    });

    it('should return 404 when deleting an employee from another tenant', async () => {
      const response = await authRequest(`/api/employees/${TEST_EMPLOYEE_B_ID}`, {
        method: 'DELETE',
        token: authToken,
      });

      expect(response.status).toBe(404);

      const [row] = await db.select().from(employees).where(eq(employees.id, TEST_EMPLOYEE_B_ID));
      expect(row.status).not.toBe('RESIGNED');
    });

    it('should return 400 when creating an employee in another tenant branch', async () => {
      const response = await authRequest('/api/employees', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          fullName: 'Cross Tenant',
          branchId: TEST_BRANCH_B_ID,
          jobTitleId: TEST_JOB_TITLE_ID,
          employmentType: 'FULL_TIME',
        }),
      });

      expect(response.status).toBe(400);
    });
  });
});
