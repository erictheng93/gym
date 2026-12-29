import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, branches, users } from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  getAuthToken,
  TEST_BRANCH_ID,
  TEST_BRANCH_B_ID,
  TEST_USER_ID,
} from './helpers.js';

describe('Branches API', () => {
  let authToken: string;

  async function createBranch(name = 'Temp Branch') {
    const response = await authRequest('/api/branches', {
      method: 'POST',
      token: authToken,
      body: JSON.stringify({
        name,
        type: 'BRANCH',
      }),
    });
    expect(response.status).toBe(201);
    const data = await response.json();
    return data.data.id as string;
  }

  beforeAll(async () => {
    await createTestFixtures();
    authToken = await getAuthToken();
  });

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  describe('GET /api/branches', () => {
    it('should list branches with stats', async () => {
      const response = await authRequest('/api/branches', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(Array.isArray(data.data)).toBe(true);
      expect(data.data.length).toBeGreaterThanOrEqual(1);

      // Another tenant's branch must never be listed
      expect(data.data.map((b: { id: string }) => b.id)).not.toContain(TEST_BRANCH_B_ID);

      // Each branch should have stats
      const branch = data.data.find((b: { id: string }) => b.id === TEST_BRANCH_ID);
      expect(branch.stats).toEqual({ employeeCount: 1, memberCount: 1 });
    });
  });

  describe('GET /api/branches/:id', () => {
    it('should get branch with employees and stats', async () => {
      const response = await authRequest(`/api/branches/${TEST_BRANCH_ID}`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.id).toBe(TEST_BRANCH_ID);
      expect(data.data.name).toBe('Test Branch');
      expect(data.data.type).toBe('HEADQUARTER');
      expect(data.data).toHaveProperty('employees');
      expect(data.data).toHaveProperty('stats');
      expect(Array.isArray(data.data.employees)).toBe(true);
    });

    it('should return 404 for non-existent branch', async () => {
      const response = await authRequest('/api/branches/00000000-0000-4000-8000-999999999999', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });

  describe('POST /api/branches', () => {
    it('should create a new branch with auto-generated code', async () => {
      const response = await authRequest('/api/branches', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          name: 'New Branch',
          type: 'BRANCH',
          address: '123 Test Street',
          phone: '0911222333',
        }),
      });

      expect(response.status).toBe(201);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.name).toBe('New Branch');
      expect(data.data.type).toBe('BRANCH');
      expect(data.data.code).toBeTruthy(); // Auto-generated
    });

    it('should validate required fields', async () => {
      const response = await authRequest('/api/branches', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          // Missing name, type
        }),
      });

      expect(response.status).toBe(400);
    });
  });

  describe('PATCH /api/branches/:id', () => {
    it('should update branch', async () => {
      const branchId = await createBranch('Branch To Update');
      const response = await authRequest(`/api/branches/${branchId}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({
          name: 'Updated Branch Name',
          phone: '0999888777',
        }),
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.name).toBe('Updated Branch Name');
      expect(data.data.phone).toBe('0999888777');
    });

    it('should save taxId and status (archive / re-publish)', async () => {
      const branchId = await createBranch('Branch To Archive');
      const archive = await authRequest(`/api/branches/${branchId}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ taxId: '12345678', status: 'archived' }),
      });
      expect(archive.status).toBe(200);
      const archived = (await archive.json()).data;
      expect(archived.taxId).toBe('12345678');
      expect(archived.status).toBe('archived');

      const publish = await authRequest(`/api/branches/${branchId}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ status: 'published' }),
      });
      expect((await publish.json()).data.status).toBe('published');
    });

    it('should reject an unknown status', async () => {
      const branchId = await createBranch('Branch For Invalid Status');
      const response = await authRequest(`/api/branches/${branchId}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ status: 'active' }),
      });
      expect(response.status).toBe(400);
    });

    it('should return 404 for non-existent branch', async () => {
      const response = await authRequest('/api/branches/00000000-0000-4000-8000-999999999999', {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ name: 'Ghost' }),
      });

      expect(response.status).toBe(404);
    });
  });

  describe('openingHours', () => {
    it('keeps the other branch settings and refuses unreadable hours', async () => {
      const id = await createBranch('Branch With Hours');
      await db.update(branches).set({ settings: { keep: 1 } }).where(eq(branches.id, id));
      const patch = (openingHours: object) => authRequest(`/api/branches/${id}`, {
        method: 'PATCH', token: authToken, body: JSON.stringify({ openingHours }),
      });
      const openingHours = { weekday: '09:00-24:00', weekend: '公休', holiday: '' };
      expect((await patch(openingHours)).status).toBe(200);
      for (const weekday of ['9-22', '22:00-09:00', '25:00-26:00', '<b>']) {
        expect((await patch({ ...openingHours, weekday })).status, weekday).toBe(400);
      }
      const [stored] = await db.select().from(branches).where(eq(branches.id, id));
      expect(stored.settings).toEqual({ keep: 1, openingHours });
    });
  });

  describe('PATCH status / type', () => {
    it.each([
      ['BRANCH', '此分店仍有員工，請先轉移員工'],
      ['HEADQUARTER', '無法刪除總店'],
    ] as const)('allows editing an archived %s with employees, but blocks re-archiving', async (type, error) => {
      const patch = (body: object) => authRequest(`/api/branches/${TEST_BRANCH_ID}`, {
        method: 'PATCH', token: authToken, body: JSON.stringify(body),
      });
      const target = eq(branches.id, TEST_BRANCH_ID);
      const [original] = await db.select({ type: branches.type, status: branches.status, phone: branches.phone })
        .from(branches).where(target);
      try {
        await db.update(branches).set({ type, status: 'archived' }).where(target);
        const edit = { phone: '0223456781', status: 'archived' };
        const response = await patch(edit);
        expect(response.status).toBe(200);
        expect((await response.json()).data).toMatchObject(edit);

        expect((await patch({ status: 'published' })).status).toBe(200);
        const denied = await patch({ status: 'archived' });
        expect(denied.status).toBe(400);
        expect((await denied.json()).error).toBe(error);
        expect((await db.select().from(branches).where(target))[0]).toMatchObject({ phone: edit.phone, status: 'published' });
      } finally {
        await db.update(branches).set(original!).where(target);
      }
    });

    it('lets only an admin change them, while a manager may resend unchanged values', async () => {
      const patch = (body: object) => authRequest(`/api/branches/${TEST_BRANCH_ID}`, {
        method: 'PATCH', token: authToken, body: JSON.stringify(body),
      });
      await db.update(users).set({ role: 'manager' }).where(eq(users.id, TEST_USER_ID));
      try {
        expect((await patch({ status: 'archived' })).status).toBe(403);
        expect((await patch({ type: 'BRANCH' })).status).toBe(403);
        expect((await patch({ phone: '0223456789', status: 'published', type: 'HEADQUARTER' })).status).toBe(200);
        const [stored] = await db.select().from(branches).where(eq(branches.id, TEST_BRANCH_ID));
        expect(stored).toMatchObject({ status: 'published', type: 'HEADQUARTER' });
      } finally {
        await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
        await db.update(branches).set({ status: 'published', type: 'HEADQUARTER' }).where(eq(branches.id, TEST_BRANCH_ID));
      }
    });
  });

  describe('DELETE /api/branches/:id', () => {
    it('should soft-delete a branch (set status=archived)', async () => {
      const branchId = await createBranch('Branch To Delete');
      const response = await authRequest(`/api/branches/${branchId}`, {
        method: 'DELETE',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect((await db.select().from(branches).where(eq(branches.id, branchId)))[0].status).toBe('archived');
    });

    it('should prevent deleting HEADQUARTER branch', async () => {
      const response = await authRequest(`/api/branches/${TEST_BRANCH_ID}`, {
        method: 'DELETE',
        token: authToken,
      });

      expect(response.status).toBe(400);

      expect((await response.json()).error).toBe('無法刪除總店');
      expect((await db.select().from(branches).where(eq(branches.id, TEST_BRANCH_ID)))[0].status).toBe('published');
    });

    it('should prevent deleting branch with employees', async () => {
      // The TEST_BRANCH_ID has employees, and is HEADQUARTER (already tested above).
      // Create a new branch, add an employee, then try to delete it.
      const createRes = await authRequest('/api/branches', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          name: 'Branch With Staff',
          type: 'BRANCH',
        }),
      });
      const createData = await createRes.json();
      const branchWithStaffId = createData.data.id;

      // Create an employee in the new branch
      const empRes = await authRequest('/api/employees', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          fullName: 'Branch Employee',
          branchId: branchWithStaffId,
          jobTitleId: (await authRequest('/api/job-titles', { method: 'GET', token: authToken }).then(r => r.json())).data[0].id,
          employmentType: 'FULL_TIME',
        }),
      });
      expect(empRes.status).toBe(201);

      // Try to delete
      const deleteRes = await authRequest(`/api/branches/${branchWithStaffId}`, {
        method: 'DELETE',
        token: authToken,
      });

      expect(deleteRes.status).toBe(400);

      expect((await deleteRes.json()).error).toBe('此分店仍有員工，請先轉移員工');
      expect((await db.select().from(branches).where(eq(branches.id, branchWithStaffId)))[0].status).toBe('published');
    });

    it('should return 404 for non-existent branch', async () => {
      const response = await authRequest('/api/branches/00000000-0000-4000-8000-999999999999', {
        method: 'DELETE',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });

  describe('Tenant Isolation', () => {
    it('should return 404 when getting a branch from another tenant', async () => {
      const response = await authRequest(`/api/branches/${TEST_BRANCH_B_ID}`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });

    it('should return 404 when updating a branch from another tenant', async () => {
      const response = await authRequest(`/api/branches/${TEST_BRANCH_B_ID}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ name: 'Hijacked' }),
      });

      expect(response.status).toBe(404);
      const [row] = await db.select().from(branches).where(eq(branches.id, TEST_BRANCH_B_ID));
      expect(row.name).toBe('Other Branch');
    });

    it('should return 404 when deleting a branch from another tenant', async () => {
      const response = await authRequest(`/api/branches/${TEST_BRANCH_B_ID}`, {
        method: 'DELETE',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });
});
