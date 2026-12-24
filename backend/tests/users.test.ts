import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { hash, verify } from '@node-rs/argon2';
import { and, eq, inArray } from 'drizzle-orm';
import { emailService } from '../src/services/email.js';
import app from '../src/app.js';

// Lets a test mark one account's login budget as spent without 100 real logins
const throttled = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock('../src/middleware/rate-limiter.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/middleware/rate-limiter.js')>();
  return {
    ...actual,
    resolvedLoginLimit: (c: Parameters<typeof actual.resolvedLoginLimit>[0], kind: 'user' | 'member', id: string) =>
      id === throttled.userId
        ? c.json({ success: false, error: '登入嘗試過於頻繁，請稍後再試' }, 429)
        : actual.resolvedLoginLimit(c, kind, id),
  };
});
import { db, users, employees, sessions, branches } from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  getAuthToken,
  authRequest,
  createAuthClient,
  TEST_TENANT_ID,
  TEST_TENANT_B_ID,
  TEST_EMPLOYEE_B_ID,
  TEST_BRANCH_ID,
  TEST_USER_ID,
  TEST_USER_EMAIL,
  TEST_EMPLOYEE_ID,
  TEST_JOB_TITLE_ID,
  TEST_STAFF_USER_ID,
  TEST_STAFF_EMPLOYEE_ID,
  TEST_UNLINKED_EMPLOYEE_ID,
  TEST_STAFF_EMAIL,
  TEST_STAFF_PASSWORD,
} from './helpers.js';
import { localToday } from '../src/utils/report-dates.js';

// Helper to create a non-admin user for permission tests
async function createStaffUser() {
  const passwordHash = await hash(TEST_STAFF_PASSWORD);

  // First clean up any existing data to ensure clean state
  await db.delete(sessions).where(eq(sessions.userId, TEST_STAFF_USER_ID));
  await db.delete(users).where(eq(users.id, TEST_STAFF_USER_ID));
  await db.delete(employees).where(eq(employees.id, TEST_STAFF_EMPLOYEE_ID));
  await db.delete(employees).where(and(eq(employees.tenantId, TEST_TENANT_ID), eq(employees.employeeCode, 'EMP002')));

  // Create staff employee first (without userId link initially)
  await db.insert(employees).values({
    id: TEST_STAFF_EMPLOYEE_ID,
    fullName: 'Test Staff',
    email: TEST_STAFF_EMAIL,
    branchId: TEST_BRANCH_ID,
    jobTitleId: TEST_JOB_TITLE_ID,
    employeeCode: 'EMP002',
    status: 'ACTIVE',
    employmentType: 'FULL_TIME',
    hireDate: localToday(new Date()),
    tenantId: TEST_TENANT_ID,
  });

  // Create staff user with employeeId link
  await db.insert(users).values({
    id: TEST_STAFF_USER_ID,
    email: TEST_STAFF_EMAIL,
    passwordHash,
    role: 'staff',
    tenantId: TEST_TENANT_ID,
    employeeId: TEST_STAFF_EMPLOYEE_ID,
    isActive: true,
    emailVerified: true,
  });

  // Update employee with userId to complete bidirectional link
  await db.update(employees).set({
    userId: TEST_STAFF_USER_ID,
  }).where(eq(employees.id, TEST_STAFF_EMPLOYEE_ID));
}

// Helper to create an unlinked employee
async function createUnlinkedEmployee() {
  // First delete any existing employee with this id or employeeCode to ensure clean state
  await db.delete(employees).where(eq(employees.id, TEST_UNLINKED_EMPLOYEE_ID));
  await db.delete(employees).where(and(eq(employees.tenantId, TEST_TENANT_ID), eq(employees.employeeCode, 'EMP003')));

  await db.insert(employees).values({
    id: TEST_UNLINKED_EMPLOYEE_ID,
    fullName: 'Unlinked Employee',
    email: 'unlinked@gym-nexus.test',
    branchId: TEST_BRANCH_ID,
    jobTitleId: TEST_JOB_TITLE_ID,
    employeeCode: 'EMP003',
    status: 'ACTIVE',
    employmentType: 'FULL_TIME',
    hireDate: localToday(new Date()),
    tenantId: TEST_TENANT_ID,
    userId: null, // Explicitly unlinked
  });
}

// Helper to get staff auth token
async function getStaffAuthToken(): Promise<string> {
  const response = await app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: TEST_STAFF_EMAIL,
      password: TEST_STAFF_PASSWORD,
    }),
  });

  const data = await response.json();
  if (!data.success || !data.data?.token) {
    throw new Error(`Staff login failed: ${JSON.stringify(data)}`);
  }
  return data.data.token;
}

// Cleanup helper for users created during tests
async function cleanupTestUsers() {
  // First unlink all test employees from users to avoid FK constraint issues
  await db.update(employees).set({ userId: null }).where(eq(employees.id, TEST_STAFF_EMPLOYEE_ID));
  await db.update(employees).set({ userId: null }).where(eq(employees.id, TEST_UNLINKED_EMPLOYEE_ID));

  // Clean up any test-created users (excluding the main admin)
  const testEmails = [
    'newuser@test.test',
    'updated@test.test',
    'duplicate@test.test',
    'linkeduser@test.test',
    'linked-delete@test.test',
    'resetpw@test.test',
  ];

  for (const email of testEmails) {
    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (user) {
      // Unlink any employees referencing this user
      await db.update(employees).set({ userId: null }).where(eq(employees.userId, user.id));
      await db.delete(sessions).where(eq(sessions.userId, user.id));
      await db.delete(users).where(eq(users.id, user.id));
    }
  }

  // Clean up staff user
  await db.delete(sessions).where(eq(sessions.userId, TEST_STAFF_USER_ID));
  await db.delete(users).where(eq(users.id, TEST_STAFF_USER_ID));

  // Clean up test employees (excluding the main admin employee)
  await db.delete(employees).where(eq(employees.id, TEST_STAFF_EMPLOYEE_ID));
  await db.delete(employees).where(eq(employees.id, TEST_UNLINKED_EMPLOYEE_ID));
}

describe('Users API', () => {
  let adminToken: string;

  beforeAll(async () => {
    await createTestFixtures();
    await createStaffUser();
    await createUnlinkedEmployee();
    adminToken = await getAuthToken();
  });

  afterAll(async () => {
    await cleanupTestUsers();
    await cleanupTestFixtures();
  });

  describe('account change notifications', () => {
    const patch = (id: string, body: object) => authRequest(`/api/users/${id}`, {
      method: 'PATCH', token: adminToken, body: JSON.stringify(body),
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await db.update(users).set({ email: TEST_STAFF_EMAIL }).where(eq(users.id, TEST_STAFF_USER_ID));
      await db.update(users).set({ email: TEST_USER_EMAIL }).where(eq(users.id, TEST_USER_ID));
    });

    it('sends password reset notices to the account address even when delivery is unavailable', async () => {
      const sent = vi.spyOn(emailService, 'sendAccountChanged').mockResolvedValue(false);
      const res = await authRequest(`/api/users/${TEST_STAFF_USER_ID}/reset-password`, {
        method: 'POST', token: adminToken, body: JSON.stringify({ newPassword: TEST_STAFF_PASSWORD }),
      });
      expect(res.status).toBe(200);
      expect(sent).toHaveBeenCalledExactlyOnceWith(TEST_STAFF_EMAIL, 'password_reset');
    });

    it('notifies the previous address and completes the change if delivery fails', async () => {
      const sent = vi.spyOn(emailService, 'sendAccountChanged').mockRejectedValue(new Error('smtp down'));
      expect((await patch(TEST_STAFF_USER_ID, { email: 'new.address@gym-nexus.test' })).status).toBe(200);
      expect(sent).toHaveBeenCalledExactlyOnceWith(TEST_STAFF_EMAIL, 'email_changed');
    });

    it('skips notifications for unchanged addresses, unrelated changes and self-edits', async () => {
      const sent = vi.spyOn(emailService, 'sendAccountChanged').mockResolvedValue(true);
      expect((await patch(TEST_STAFF_USER_ID, { email: TEST_STAFF_EMAIL.toUpperCase() })).status).toBe(200);
      expect((await patch(TEST_STAFF_USER_ID, { isActive: true })).status).toBe(200);
      expect((await patch(TEST_USER_ID, { email: 'self-change@gym-nexus.test' })).status).toBe(200);
      expect(sent).not.toHaveBeenCalled();
    });
  });

  // ============================================
  // Authorization Tests
  // ============================================
  describe('Authorization', () => {
    it('keeps platform accounts outside tenant account management', async () => {
      const [platform] = await db.insert(users).values({ email: 'platform@accounts.test', role: 'super_admin' }).returning({ id: users.id });
      const id = platform!.id;
      try {
        const request = (path: string, method = 'GET', body?: object) =>
          authRequest(`/api/users${path}`, { token: adminToken, method, body: JSON.stringify(body) });
        expect((await (await request('?role=super_admin')).json()).data).toEqual([]);
        expect((await (await request('/role-counts')).json()).data).not.toHaveProperty('super_admin');
        expect((await request(`/${id}`)).status).toBe(404);
        expect((await request(`/${id}`, 'PATCH', { role: 'staff' })).status).toBe(404);
        expect((await request(`/${id}/reset-password`, 'POST', { newPassword: 'UpdatedPassword123' })).status).toBe(404);
        expect((await request(`/${id}`, 'DELETE')).status).toBe(404);
        expect((await request(`/${TEST_STAFF_USER_ID}`, 'PATCH', { role: 'super_admin' })).status).toBe(400);
        await expect(db.update(users).set({ tenantId: TEST_TENANT_ID }).where(eq(users.id, id))).rejects.toThrow();
      } finally {
        await db.delete(users).where(eq(users.id, id));
      }
    });

    it('allows managing a peer administrator while protecting the acting administrator', async () => {
      const admin = createAuthClient(adminToken);
      const base = '/api/users';
      const res = await admin.post(base, { email: 'peer@admin.test', password: 'PeerPassword123!', role: 'staff' });
      expect(res.status).toBe(201);
      const { data: peer } = await res.json();
      const path = `${base}/${peer.id}`;
      try {
        expect((await admin.patch(path, { role: 'admin' })).status).toBe(200);
        expect((await admin.patch(`${base}/${TEST_USER_ID}`, { role: 'manager' })).status).toBe(400);
        expect((await admin.delete(`${base}/${TEST_USER_ID}`)).status).toBe(400);
        expect((await admin.post(`${path}/reset-password`, { newPassword: 'NewPeerPassword123!' })).status).toBe(200);
        expect((await admin.patch(path, { role: 'manager' })).status).toBe(200);
        expect((await admin.patch(path, { role: 'admin' })).status).toBe(200);
        expect((await admin.delete(path)).status).toBe(200);
      } finally {
        await db.delete(users).where(eq(users.id, peer.id));
      }
    });

    it('keeps the last active administrator and their employee record when archiving staff', async () => {
      const extras = await db.insert(users).values([
        { email: 'inactive@admin.test', role: 'admin', tenantId: TEST_TENANT_ID, isActive: false },
        { email: 'elsewhere@admin.test', role: 'admin', tenantId: TEST_TENANT_B_ID },
        { email: 'platform@admin.test', role: 'super_admin' },
      ]).returning({ id: users.id });
      try {
        const admin = createAuthClient(adminToken);
        const path = `/api/users/${TEST_USER_ID}`;
        expect((await admin.patch(path, { isActive: false })).status).toBe(400);
        expect((await admin.patch(path, { role: 'staff' })).status).toBe(400);
        expect((await admin.delete(path)).status).toBe(400);
        const res = await admin.delete(`/api/employees/${TEST_EMPLOYEE_ID}`);
        expect(res.status).toBe(400);
        expect((await res.json()).error).toContain('最高權限帳號');
        const [user] = await db.select().from(users).where(eq(users.id, TEST_USER_ID));
        const [employee] = await db.select().from(employees).where(eq(employees.id, TEST_EMPLOYEE_ID));
        expect(user.isActive).toBe(true);
        expect(employee.status).toBe('ACTIVE');
      } finally {
        await db.delete(users).where(inArray(users.id, extras.map(row => row.id)));
      }
    });

    it('prevents self-archiving even if another administrator is active', async () => {
      const [peer] = await db.insert(users).values({
        email: 'peer-archive@test.test', role: 'admin', tenantId: TEST_TENANT_ID,
      }).returning({ id: users.id });
      try {
        const response = await createAuthClient(adminToken).delete(`/api/employees/${TEST_EMPLOYEE_ID}`);
        expect(response.status).toBe(403);
      } finally {
        await db.update(users).set({ isActive: true }).where(eq(users.id, TEST_USER_ID));
        await db.update(employees).set({ status: 'ACTIVE' }).where(eq(employees.id, TEST_EMPLOYEE_ID));
        await db.delete(users).where(eq(users.id, peer!.id));
      }
    });

    it('keeps an active manager when the only two managers concurrently demote each other', async () => {
      const ids = [TEST_USER_ID, TEST_STAFF_USER_ID];
      try {
        await db.update(users).set({ role: 'manager' }).where(inArray(users.id, ids));
        const first = createAuthClient(await getAuthToken());
        const second = createAuthClient(await getStaffAuthToken());
        const responses = await Promise.all([
          first.patch(`/api/users/${TEST_STAFF_USER_ID}`, { role: 'staff' }),
          second.patch(`/api/users/${TEST_USER_ID}`, { role: 'staff' }),
        ]);
        expect(responses.filter(res => res.status === 200)).toHaveLength(1);
        expect(responses.every(res => [200, 400, 403].includes(res.status))).toBe(true);
        const rows = await db.select().from(users).where(inArray(users.id, ids));
        expect(rows.filter(row => row.isActive && row.role === 'manager')).toHaveLength(1);
      } finally {
        await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
        await db.update(users).set({ role: 'staff' }).where(eq(users.id, TEST_STAFF_USER_ID));
      }
    });

    it('should reject unauthenticated requests', async () => {
      const response = await app.request('/api/users', {
        method: 'GET',
      });

      expect(response.status).toBe(401);
    });

    it('should use tenant from authenticated user (header not required)', async () => {
      // Tenant ID comes from the authenticated user, not from header
      // A request with valid token should work even without X-Tenant-Id header
      const response = await app.request('/api/users', {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${adminToken}`,
        },
      });

      // Should succeed because tenantId is derived from user's tenantId
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.success).toBe(true);
    });

    it('should reject staff users', async () => {
      const staffToken = await getStaffAuthToken();

      const response = await app.request('/api/users', {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${staffToken}`,
          'X-Tenant-Id': TEST_TENANT_ID,
        },
      });

      expect(response.status).toBe(403);
      const data = await response.json();
      expect(data.error).toBe('權限不足');
    });

    it.each([
      ['POST', '/api/users', JSON.stringify({ email: 'staffmade@test.test', password: 'Password123!', role: 'staff' })],
      ['PATCH', `/api/users/${TEST_USER_ID}`, JSON.stringify({ role: 'staff' })],
      ['DELETE', `/api/users/${TEST_USER_ID}`, undefined],
      ['POST', `/api/users/${TEST_USER_ID}/reset-password`, JSON.stringify({ newPassword: 'Password123!' })],
      ['GET', '/api/users/available-employees', undefined],
    ])('should reject staff users on %s %s', async (method, path, body) => {
      const staffToken = await getStaffAuthToken();
      const response = await authRequest(path, { method, token: staffToken, body });
      expect(response.status).toBe(403);
    });
  });

  it('limits manager account reads and writes to employees in their own branch', async () => {
    const otherBranchId = crypto.randomUUID();
    const otherEmployeeId = crypto.randomUUID();
    const availableOtherId = crypto.randomUUID();
    const unassignedId = crypto.randomUUID();
    const otherUserId = crypto.randomUUID();
    const admin = createAuthClient(adminToken);
    const base = '/api/users';
    const email = 'branch-created@test.test';
    const password = 'BranchManager123!';
    try {
      await db.insert(branches).values({ id: otherBranchId, name: 'Sibling', code: 'USR02', tenantId: TEST_TENANT_ID });
      const employee = { branchId: otherBranchId, jobTitleId: TEST_JOB_TITLE_ID, tenantId: TEST_TENANT_ID,
        employmentType: 'FULL_TIME' as const, hireDate: '2026-01-01' };
      await db.insert(employees).values([
        { ...employee, id: otherEmployeeId, fullName: 'Sibling staff', employeeCode: 'USR02' },
        { ...employee, id: availableOtherId, fullName: 'Sibling unlinked', employeeCode: 'USR03' },
      ]);
      await db.insert(users).values([
        { id: otherUserId, email: 'sibling@test.test', role: 'staff', employeeId: otherEmployeeId, tenantId: TEST_TENANT_ID },
        { id: unassignedId, email: 'unassigned@test.test', role: 'staff', tenantId: TEST_TENANT_ID },
      ]);
      expect((await admin.patch(`${base}/${TEST_STAFF_USER_ID}`, { role: 'manager' })).status).toBe(200);
      const manager = createAuthClient(await getStaffAuthToken());
      const list = await manager.get(base);
      expect(list.status).toBe(200);
      const page = await list.json();
      expect(page.data.map((user: { id: string }) => user.id)).toEqual([TEST_STAFF_USER_ID]);
      expect(page.pagination.total).toBe(1);
      expect((await (await manager.get(`${base}/role-counts`)).json()).data).toEqual({ manager: 1 });
      const available = (await (await manager.get(`${base}/available-employees`)).json()).data;
      expect(available).toContainEqual(expect.objectContaining({ id: TEST_UNLINKED_EMPLOYEE_ID }));
      expect(available).not.toContainEqual(expect.objectContaining({ id: availableOtherId }));

      for (const id of [TEST_USER_ID, otherUserId, unassignedId]) {
        const path = `${base}/${id}`;
        expect((await manager.get(path)).status).toBe(404);
        expect((await manager.patch(path, { isActive: false })).status).toBe(404);
        expect((await manager.post(`${path}/reset-password`, { newPassword: password })).status).toBe(404);
        expect((await manager.delete(path)).status).toBe(404);
      }

      const input = { email, password, role: 'staff' };
      expect((await manager.post(base, input)).status).toBe(403);
      expect((await manager.post(base, { ...input, employeeId: availableOtherId })).status).toBe(400);
      expect((await manager.post(base, { ...input, employeeId: TEST_UNLINKED_EMPLOYEE_ID, role: 'admin' })).status).toBe(403);
      const created = await manager.post(base, { ...input, employeeId: TEST_UNLINKED_EMPLOYEE_ID });
      expect(created.status).toBe(201);
      const path = `${base}/${(await created.json()).data.id}`;
      expect((await manager.get(path)).status).toBe(200);
      expect((await manager.patch(path, { role: 'admin' })).status).toBe(403);
      expect((await manager.patch(path, { employeeId: null })).status).toBe(403);
      expect((await manager.patch(path, { employeeId: availableOtherId })).status).toBe(400);
      expect((await manager.patch(path, { role: 'coach' })).status).toBe(200);
      expect((await manager.post(`${path}/reset-password`, { newPassword: password })).status).toBe(200);
      expect((await manager.delete(path)).status).toBe(200);
    } finally {
      await admin.patch(`${base}/${TEST_STAFF_USER_ID}`, { role: 'staff' });
      await db.update(employees).set({ userId: null }).where(eq(employees.id, TEST_UNLINKED_EMPLOYEE_ID));
      await db.delete(users).where(inArray(users.email, [email, 'sibling@test.test', 'unassigned@test.test']));
      await db.delete(employees).where(inArray(employees.id, [otherEmployeeId, availableOtherId]));
      await db.delete(branches).where(eq(branches.id, otherBranchId));
    }
  });

  // ============================================
  // GET /api/users (List)
  // ============================================
  describe('GET /api/users', () => {
    it('should list users with pagination', async () => {
      const response = await authRequest('/api/users?page=1&limit=10', {
        method: 'GET',
        token: adminToken,
      });

      expect(response.status).toBe(200);
      const data = await response.json();

      expect(data.success).toBe(true);
      expect(Array.isArray(data.data)).toBe(true);
      expect(data.pagination).toBeDefined();
      expect(data.pagination.page).toBe(1);
      expect(data.pagination.limit).toBe(10);
      expect(data.pagination.total).toBe(data.data.length);
      expect(data.pagination.totalPages).toBe(1);

      const read = async (page: number) => (await (await authRequest(`/api/users?page=${page}&limit=1`, { token: adminToken })).json());
      const [first, second] = [await read(1), await read(2)];
      expect(first.data).toHaveLength(1);
      expect(second.data).toHaveLength(1);
      expect(second.data[0].id).not.toBe(first.data[0].id);
      expect(first.pagination).toMatchObject({ total: data.pagination.total, totalPages: data.pagination.total });
    });

    it('should filter by search query', async () => {
      const response = await authRequest(`/api/users?search=${encodeURIComponent(TEST_USER_EMAIL)}`, {
        method: 'GET',
        token: adminToken,
      });

      expect(response.status).toBe(200);
      const data = await response.json();

      expect(data.success).toBe(true);
      expect(data.data.map((u: any) => u.email)).toEqual([TEST_USER_EMAIL]);
      expect(data.pagination.total).toBe(1);
    });

    it('should filter by role', async () => {
      const response = await authRequest('/api/users?role=admin', {
        method: 'GET',
        token: adminToken,
      });

      expect(response.status).toBe(200);
      const data = await response.json();

      expect(data.success).toBe(true);
      expect(data.data.map((u: any) => u.id)).toContain(TEST_USER_ID);
      expect(data.data.every((u: any) => u.role === 'admin')).toBe(true);
    });

    it('should filter by active status', async () => {
      const ids = async (isActive: boolean) => (await (await authRequest(`/api/users?isActive=${isActive}`, { token: adminToken })).json())
        .data.map((u: any) => u.id);
      await db.update(users).set({ isActive: false }).where(eq(users.id, TEST_STAFF_USER_ID));
      try {
        expect(await ids(true)).toContain(TEST_USER_ID);
        expect(await ids(true)).not.toContain(TEST_STAFF_USER_ID);
        expect(await ids(false)).toEqual([TEST_STAFF_USER_ID]);
      } finally {
        await db.update(users).set({ isActive: true }).where(eq(users.id, TEST_STAFF_USER_ID));
      }
    });

    it('should include employee info when linked', async () => {
      const response = await authRequest('/api/users', {
        method: 'GET',
        token: adminToken,
      });

      expect(response.status).toBe(200);
      const data = await response.json();

      const adminUser = data.data.find((u: any) => u.email === TEST_USER_EMAIL);
      expect(adminUser).toBeDefined();
      expect(adminUser.employee).toBeDefined();
      expect(adminUser.employee.fullName).toBe('Test Admin');
    });
  });

  // ============================================
  // GET /api/users/:id
  // ============================================
  describe('GET /api/users/:id', () => {
    it('should get user by ID', async () => {
      const response = await authRequest(`/api/users/${TEST_USER_ID}`, {
        method: 'GET',
        token: adminToken,
      });

      expect(response.status).toBe(200);
      const data = await response.json();

      expect(data.success).toBe(true);
      expect(data.data.id).toBe(TEST_USER_ID);
      expect(data.data.email).toBe(TEST_USER_EMAIL);
      expect(data.data.role).toBe('admin');
      expect(data.data).not.toHaveProperty('passwordHash');
    });

    it('should include employee with branch and job title info', async () => {
      const response = await authRequest(`/api/users/${TEST_USER_ID}`, {
        method: 'GET',
        token: adminToken,
      });

      expect(response.status).toBe(200);
      const data = await response.json();

      expect(data.data.employee).toBeDefined();
      expect(data.data.employee.fullName).toBe('Test Admin');
      expect(data.data.employee.branch).toMatchObject({ id: TEST_BRANCH_ID });
      expect(data.data.employee.jobTitle).toMatchObject({ id: TEST_JOB_TITLE_ID });
    });

    it('should return 404 for non-existent user', async () => {
      const response = await authRequest('/api/users/00000000-0000-4000-8000-000000000000', {
        method: 'GET',
        token: adminToken,
      });

      expect(response.status).toBe(404);
      const data = await response.json();
      expect(data.success).toBe(false);
      expect(data.error).toContain('不存在');
    });

    it('should not expose password hash', async () => {
      const response = await authRequest(`/api/users/${TEST_USER_ID}`, {
        method: 'GET',
        token: adminToken,
      });

      expect(response.status).toBe(200);
      const data = await response.json();

      expect(data.data).not.toHaveProperty('passwordHash');
      expect(JSON.stringify(data)).not.toContain('passwordHash');
    });
  });

  // ============================================
  // POST /api/users (Create)
  // ============================================
  describe('POST /api/users', () => {
    afterEach(async () => {
      // Clean up any users created in tests
      const testEmails = ['newuser@test.test', 'duplicate@test.test', 'linkeduser@test.test'];
      for (const email of testEmails) {
        const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
        if (user) {
          await db.delete(sessions).where(eq(sessions.userId, user.id));
          // Unlink employee first
          if (user.employeeId) {
            await db.update(employees).set({ userId: null }).where(eq(employees.id, user.employeeId));
          }
          await db.delete(users).where(eq(users.id, user.id));
        }
      }
    });

    it('should create user with valid data', async () => {
      const response = await authRequest('/api/users', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          email: 'newuser@test.test',
          password: 'NewUserPass123!',
          role: 'coach',
        }),
      });

      expect(response.status).toBe(201);
      const data = await response.json();

      expect(data.success).toBe(true);
      expect(data.data.email).toBe('newuser@test.test');
      expect(data.data.role).toBe('coach');
      expect(data.data.isActive).toBe(true);
      expect(data.data).not.toHaveProperty('passwordHash');
    });

    it('should hash password correctly', async () => {
      const response = await authRequest('/api/users', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          email: 'newuser@test.test',
          password: 'NewUserPass123!',
          role: 'staff',
        }),
      });

      expect(response.status).toBe(201);
      const data = await response.json();

      // Verify password is hashed correctly in database
      const [createdUser] = await db.select().from(users).where(eq(users.id, data.data.id)).limit(1);
      expect(createdUser.passwordHash).toBeDefined();
      expect(createdUser.passwordHash).not.toBe('NewUserPass123!');

      // Verify hash is valid Argon2
      const isValid = await verify(createdUser.passwordHash!, 'NewUserPass123!');
      expect(isValid).toBe(true);
    });

    it('returns a duplicate-email response for concurrent creates', async () => {
      const create = () => authRequest('/api/users', {
        method: 'POST', token: adminToken,
        body: JSON.stringify({ email: 'duplicate@test.test', password: 'Password123!', role: 'staff' }),
      });
      const results = await Promise.all([create(), create()]);
      expect(results.map(res => res.status).sort()).toEqual([201, 400]);
      expect((await results.find(res => res.status === 400)!.json()).error).toContain('已被使用');
    });

    it('should reject employee with existing account', async () => {
      const response = await authRequest('/api/users', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          email: 'newuser@test.test',
          password: 'Password123!',
          role: 'staff',
          employeeId: TEST_EMPLOYEE_ID, // Already linked to admin user
        }),
      });

      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data.error).toContain('已有帳號');
    });

    it('should link employee correctly', async () => {
      const response = await authRequest('/api/users', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          email: 'linkeduser@test.test',
          password: 'Password123!',
          role: 'staff',
          employeeId: TEST_UNLINKED_EMPLOYEE_ID,
        }),
      });

      expect(response.status).toBe(201);
      const data = await response.json();

      expect(data.data.employeeId).toBe(TEST_UNLINKED_EMPLOYEE_ID);

      // Verify employee is linked
      const [employee] = await db.select().from(employees).where(eq(employees.id, TEST_UNLINKED_EMPLOYEE_ID)).limit(1);
      expect(employee.userId).toBe(data.data.id);
    });

    it('should validate required fields', async () => {
      const response = await authRequest('/api/users', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          email: 'newuser@test.test',
          // Missing password and role
        }),
      });

      expect(response.status).toBe(400);
    });

    it('should validate email format', async () => {
      const response = await authRequest('/api/users', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          email: 'not-an-email',
          password: 'Password123!',
          role: 'staff',
        }),
      });

      expect(response.status).toBe(400);
    });

    it('should validate password length', async () => {
      const response = await authRequest('/api/users', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          email: 'newuser@test.test',
          password: 'short',
          role: 'staff',
        }),
      });

      expect(response.status).toBe(400);
    });

    it('should validate role enum', async () => {
      const response = await authRequest('/api/users', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          email: 'newuser@test.test',
          password: 'Password123!',
          role: 'invalid-role',
        }),
      });

      expect(response.status).toBe(400);
    });

    it('should normalize email to lowercase', async () => {
      const response = await authRequest('/api/users', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          email: 'NewUser@Test.TEST',
          password: 'Password123!',
          role: 'staff',
        }),
      });

      expect(response.status).toBe(201);
      const data = await response.json();
      expect(data.data.email).toBe('newuser@test.test');
    });
  });

  // ============================================
  // PATCH /api/users/:id (Update)
  // ============================================
  describe('PATCH /api/users/:id', () => {
    let testUserId: string;

    beforeEach(async () => {
      // Create a user to update
      const response = await authRequest('/api/users', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          email: 'updateme@test.test',
          password: 'Password123!',
          role: 'staff',
        }),
      });
      const data = await response.json();
      testUserId = data.data.id;
    });

    afterEach(async () => {
      // Clean up
      const [user] = await db.select().from(users).where(eq(users.email, 'updateme@test.test')).limit(1);
      if (user) {
        await db.delete(sessions).where(eq(sessions.userId, user.id));
        await db.delete(users).where(eq(users.id, user.id));
      }
      const [user2] = await db.select().from(users).where(eq(users.email, 'updated@test.test')).limit(1);
      if (user2) {
        await db.delete(sessions).where(eq(sessions.userId, user2.id));
        await db.delete(users).where(eq(users.id, user2.id));
      }
    });

    it('should update user email', async () => {
      const response = await authRequest(`/api/users/${testUserId}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          email: 'updated@test.test',
        }),
      });

      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.data.email).toBe('updated@test.test');
    });

    it('should update user role', async () => {
      const response = await authRequest(`/api/users/${testUserId}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          role: 'manager',
        }),
      });

      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.data.role).toBe('manager');
    });

    it('should update user active status', async () => {
      const response = await authRequest(`/api/users/${testUserId}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          isActive: false,
        }),
      });

      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.data.isActive).toBe(false);
    });

    it('should prevent self-deactivation', async () => {
      const response = await authRequest(`/api/users/${TEST_USER_ID}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          isActive: false,
        }),
      });

      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data.error).toContain('自己');
    });

    it('should invalidate sessions when deactivated', async () => {
      // First, create a session for the test user by logging in
      const loginResponse = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'updateme@test.test',
          password: 'Password123!',
        }),
      });
      const loginData = await loginResponse.json();
      const userToken = loginData.data.token;

      // Verify token works
      const verifyResponse = await app.request('/api/auth/me', {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${userToken}`,
          'X-Tenant-Id': TEST_TENANT_ID,
        },
      });
      expect(verifyResponse.status).toBe(200);

      // Deactivate user
      await authRequest(`/api/users/${testUserId}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          isActive: false,
        }),
      });

      // the session row is removed, not just refused because the account is inactive
      expect(await db.select().from(sessions).where(eq(sessions.userId, testUserId))).toEqual([]);

      // Verify token is now invalid
      const afterDeactivateResponse = await app.request('/api/auth/me', {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${userToken}`,
          'X-Tenant-Id': TEST_TENANT_ID,
        },
      });
      expect(afterDeactivateResponse.status).toBe(401);
    });

    it('should return 404 for non-existent user', async () => {
      const response = await authRequest('/api/users/00000000-0000-4000-8000-000000000000', {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          role: 'manager',
        }),
      });

      expect(response.status).toBe(404);
    });

    it('should reject duplicate email on update', async () => {
      const response = await authRequest(`/api/users/${testUserId}`, {
        method: 'PATCH',
        token: adminToken,
        body: JSON.stringify({
          email: TEST_USER_EMAIL, // Already exists
        }),
      });

      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data.error).toContain('已被使用');
    });
  });

  // ============================================
  // DELETE /api/users/:id
  // ============================================
  describe('DELETE /api/users/:id', () => {
    let testUserId: string;

    beforeEach(async () => {
      // Create a user to delete
      const response = await authRequest('/api/users', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          email: 'deleteme@test.test',
          password: 'Password123!',
          role: 'staff',
        }),
      });
      const data = await response.json();
      testUserId = data.data.id;
    });

    afterEach(async () => {
      // Clean up if test failed
      const [user] = await db.select().from(users).where(eq(users.email, 'deleteme@test.test')).limit(1);
      if (user) {
        await db.delete(sessions).where(eq(sessions.userId, user.id));
        await db.delete(users).where(eq(users.id, user.id));
      }
    });

    it('should delete user', async () => {
      const response = await authRequest(`/api/users/${testUserId}`, {
        method: 'DELETE',
        token: adminToken,
      });

      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.success).toBe(true);

      // Verify user is deleted
      const [deletedUser] = await db.select().from(users).where(eq(users.id, testUserId)).limit(1);
      expect(deletedUser).toBeUndefined();
    });

    it('should prevent self-deletion', async () => {
      const response = await authRequest(`/api/users/${TEST_USER_ID}`, {
        method: 'DELETE',
        token: adminToken,
      });

      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data.error).toContain('自己');
    });

    it('should delete sessions first', async () => {
      // Create a session for the test user
      await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'deleteme@test.test',
          password: 'Password123!',
        }),
      });

      // Verify session exists
      const sessionsBefore = await db.select().from(sessions).where(eq(sessions.userId, testUserId));
      expect(sessionsBefore.length).toBeGreaterThan(0);

      // Delete user
      const response = await authRequest(`/api/users/${testUserId}`, {
        method: 'DELETE',
        token: adminToken,
      });

      expect(response.status).toBe(200);

      // Verify sessions are deleted
      const sessionsAfter = await db.select().from(sessions).where(eq(sessions.userId, testUserId));
      expect(sessionsAfter.length).toBe(0);
    });

    it('should unlink employee on delete', async () => {
      // Create user linked to unlinked employee
      const createResponse = await authRequest('/api/users', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          email: 'linked-delete@test.test',
          password: 'Password123!',
          role: 'staff',
          employeeId: TEST_UNLINKED_EMPLOYEE_ID,
        }),
      });
      const createData = await createResponse.json();
      const linkedUserId = createData.data.id;

      // Verify employee is linked
      let [employee] = await db.select().from(employees).where(eq(employees.id, TEST_UNLINKED_EMPLOYEE_ID)).limit(1);
      expect(employee.userId).toBe(linkedUserId);

      // Delete user
      await authRequest(`/api/users/${linkedUserId}`, {
        method: 'DELETE',
        token: adminToken,
      });

      // Verify employee is unlinked
      [employee] = await db.select().from(employees).where(eq(employees.id, TEST_UNLINKED_EMPLOYEE_ID)).limit(1);
      expect(employee.userId).toBeNull();
    });

    it('should return 404 for non-existent user', async () => {
      const response = await authRequest('/api/users/00000000-0000-4000-8000-000000000000', {
        method: 'DELETE',
        token: adminToken,
      });

      expect(response.status).toBe(404);
    });
  });

  // ============================================
  // POST /api/users/:id/reset-password
  // ============================================
  describe('POST /api/users/:id/reset-password', () => {
    let testUserId: string;

    beforeEach(async () => {
      // Create a user for password reset tests
      const response = await authRequest('/api/users', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          email: 'resetpw@test.test',
          password: 'OldPassword123!',
          role: 'staff',
        }),
      });
      const data = await response.json();
      testUserId = data.data.id;
    });

    afterEach(async () => {
      const [user] = await db.select().from(users).where(eq(users.email, 'resetpw@test.test')).limit(1);
      if (user) {
        await db.delete(sessions).where(eq(sessions.userId, user.id));
        await db.delete(users).where(eq(users.id, user.id));
      }
    });

    it('resets the password and immediately unlocks the source', async () => {
      const login = (password: string) => app.request('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'resetpw@test.test', password }),
      });
      for (let i = 0; i < 5; i++) expect((await login('WrongPassword1')).status).toBe(401);
      expect((await login('OldPassword123!')).status).toBe(401);
      const response = await authRequest(`/api/users/${testUserId}/reset-password`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          newPassword: 'NewPassword456!',
        }),
      });

      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.success).toBe(true);

      expect((await login('NewPassword456!')).status).toBe(200);
    });

    it('should invalidate all sessions after password reset', async () => {
      // Login to create a session
      const loginResponse = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'resetpw@test.test',
          password: 'OldPassword123!',
        }),
      });
      const loginData = await loginResponse.json();
      const userToken = loginData.data.token;

      // Verify token works
      const verifyResponse = await app.request('/api/auth/me', {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${userToken}`,
          'X-Tenant-Id': TEST_TENANT_ID,
        },
      });
      expect(verifyResponse.status).toBe(200);

      // Reset password
      await authRequest(`/api/users/${testUserId}/reset-password`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          newPassword: 'NewPassword456!',
        }),
      });

      expect(await db.select().from(sessions).where(eq(sessions.userId, testUserId))).toEqual([]);

      // Verify old token is invalidated
      const afterResetResponse = await app.request('/api/auth/me', {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${userToken}`,
          'X-Tenant-Id': TEST_TENANT_ID,
        },
      });
      expect(afterResetResponse.status).toBe(401);
    });

    it('should validate password length', async () => {
      const response = await authRequest(`/api/users/${testUserId}/reset-password`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          newPassword: 'short',
        }),
      });

      expect(response.status).toBe(400);
    });

    it('should return 404 for non-existent user', async () => {
      const response = await authRequest('/api/users/00000000-0000-4000-8000-000000000000/reset-password', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          newPassword: 'NewPassword456!',
        }),
      });

      expect(response.status).toBe(404);
    });
  });

  // ============================================
  // GET /api/users/available-employees
  // ============================================
  describe('GET /api/users/available-employees', () => {
    it('should list employees without user accounts', async () => {
      const response = await authRequest('/api/users/available-employees', {
        method: 'GET',
        token: adminToken,
      });

      expect(response.status).toBe(200);
      const data = await response.json();

      expect(data.success).toBe(true);
      expect(Array.isArray(data.data)).toBe(true);

      // Unlinked employee should be in the list
      const unlinkedEmployee = data.data.find((e: any) => e.id === TEST_UNLINKED_EMPLOYEE_ID);
      expect(unlinkedEmployee).toBeDefined();
      expect(unlinkedEmployee.fullName).toBe('Unlinked Employee');
    });

    it('should not include employees with existing accounts', async () => {
      const response = await authRequest('/api/users/available-employees', {
        method: 'GET',
        token: adminToken,
      });

      expect(response.status).toBe(200);
      const data = await response.json();

      // Admin employee (linked) should NOT be in the list
      const linkedEmployee = data.data.find((e: any) => e.id === TEST_EMPLOYEE_ID);
      expect(linkedEmployee).toBeUndefined();
    });

    it('should only include active employees', async () => {
      await db.update(employees).set({ status: 'RESIGNED' }).where(eq(employees.id, TEST_UNLINKED_EMPLOYEE_ID));
      try {
        const response = await authRequest('/api/users/available-employees', { token: adminToken });
        expect(response.status).toBe(200);
        expect((await response.json()).data.map((e: any) => e.id)).not.toContain(TEST_UNLINKED_EMPLOYEE_ID);
      } finally {
        await db.update(employees).set({ status: 'ACTIVE' }).where(eq(employees.id, TEST_UNLINKED_EMPLOYEE_ID));
      }
    });
  });

  // ============================================
  // Tenant isolation
  // ============================================
  describe('Tenant isolation', () => {
    const otherUserId = '00000000-0000-4000-8000-0000000000d1';

    beforeAll(async () => {
      await db.insert(users).values({
        id: otherUserId,
        email: 'other-tenant-user@test.test',
        passwordHash: await hash('OtherPass123!'),
        role: 'staff',
        tenantId: TEST_TENANT_B_ID,
        isActive: true,
        emailVerified: true,
      });
    });

    afterAll(async () => {
      await db.delete(users).where(eq(users.id, otherUserId));
    });

    it('allows another tenant’s email and authenticates within the requested gym', async () => {
      const email = 'other-tenant-user@test.test';
      const res = await authRequest('/api/users', {
        method: 'POST', token: adminToken, body: JSON.stringify({ email, password: 'LocalPass123!', role: 'staff' }),
      });
      expect(res.status).toBe(201);
      const { data } = await res.json();
      try {
        const login = (tenantSlug: string, password: string) => app.request('/api/auth/login', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, tenantSlug }),
        });
        expect((await login('test-gym', 'OtherPass123!')).status).toBe(401);
        expect((await (await login('test-gym', 'LocalPass123!')).json()).data.user.id).toBe(data.id);
        expect((await (await login('other-gym', 'OtherPass123!')).json()).data.user.id).toBe(otherUserId);
      } finally {
        await db.delete(sessions).where(eq(sessions.userId, data.id));
        await db.delete(sessions).where(eq(sessions.userId, otherUserId));
        await db.delete(users).where(eq(users.id, data.id));
      }
    });

    it('skips a throttled account: the other match signs in instead of 429', async () => {
      const email = 'other-tenant-user@test.test';
      const localId = '00000000-0000-4000-8000-0000000000d2';
      await db.insert(users).values({
        id: localId, email, passwordHash: await hash('LocalPass123!'), role: 'staff',
        tenantId: TEST_TENANT_ID, isActive: true, emailVerified: true,
      });
      const login = (password: string, tenantSlug?: string) => app.request('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, tenantSlug }),
      });
      throttled.userId = localId;
      try {
        const res = await login('OtherPass123!');
        expect(res.status).toBe(200);
        expect((await res.json()).data.user.id).toBe(otherUserId);
        // No match: do not disclose per-account throttling.
        expect((await login('NotThePassword1')).status).toBe(401);
        expect((await login('OtherPass123!', 'other-gym')).status).toBe(200);
      } finally {
        throttled.userId = null;
        await db.delete(sessions).where(inArray(sessions.userId, [localId, otherUserId]));
        await db.delete(users).where(eq(users.id, localId));
      }
    });

    it('should not list users from another tenant', async () => {
      const response = await authRequest('/api/users?limit=100', { token: adminToken });
      expect(response.status).toBe(200);
      const data = await response.json();
      const ids = data.data.map((u: { id: string }) => u.id);
      expect(ids).toContain(TEST_USER_ID);
      expect(ids).not.toContain(otherUserId);
    });

    it.each([
      ['GET', undefined],
      ['PATCH', JSON.stringify({ role: 'admin' })],
      ['DELETE', undefined],
    ])('should return 404 for %s on a user of another tenant', async (method, body) => {
      const response = await authRequest(`/api/users/${otherUserId}`, { method, token: adminToken, body });
      expect(response.status).toBe(404);
    });

    it('should return 404 when resetting the password of a user of another tenant', async () => {
      const response = await authRequest(`/api/users/${otherUserId}/reset-password`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ newPassword: 'Hijacked123!' }),
      });
      expect(response.status).toBe(404);
    });

    it('should leave the other tenant user unchanged', async () => {
      const [row] = await db.select().from(users).where(eq(users.id, otherUserId));
      expect(row.role).toBe('staff');
      expect(row.isActive).toBe(true);
      expect(await verify(row.passwordHash!, 'OtherPass123!')).toBe(true);
    });

    it('should not link an employee of another tenant when creating a user', async () => {
      const response = await authRequest('/api/users', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          email: 'crosslink@test.test',
          password: 'Password123!',
          role: 'staff',
          employeeId: TEST_EMPLOYEE_B_ID,
        }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ success: false, error: '員工不存在' });
      const [row] = await db.select().from(users).where(eq(users.email, 'crosslink@test.test'));
      expect(row).toBeUndefined();
    });
  });
});
