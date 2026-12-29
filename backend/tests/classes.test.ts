import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db, branches, classes, classSchedules, classSessions } from '../src/db/index.js';
import { invalidateTenantBranchesCache } from '../src/utils/tenant-cache.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  getAuthToken,
  TEST_BRANCH_ID,
  TEST_BRANCH_B_ID,
  TEST_EMPLOYEE_B_ID,
  TEST_CLASS_ID,
  TEST_SESSION_ID,
  TEST_TENANT_ID,
} from './helpers.js';

describe('Classes API', () => {
  let authToken: string;

  beforeAll(async () => {
    await createTestFixtures();
    authToken = await getAuthToken();
  });

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  // =========================================================================
  // GET /api/classes
  // =========================================================================

  describe('GET /api/classes', () => {
    it('should list classes', async () => {
      const response = await authRequest('/api/classes', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(Array.isArray(data.data)).toBe(true);
      expect(data.data.length).toBeGreaterThanOrEqual(1);

      const testClass = data.data.find((c: { id: string }) => c.id === TEST_CLASS_ID);
      expect(testClass).toBeDefined();
      expect(testClass.name).toBe('Test Yoga');
    });

    it('should filter by branchId', async () => {
      const [other] = await db.insert(branches).values({ tenantId: TEST_TENANT_ID, code: 'CLS-2', name: 'Second' }).returning();
      invalidateTenantBranchesCache(TEST_TENANT_ID);
      const [elsewhere] = await db.insert(classes).values({ branchId: other.id, name: 'Second branch class', maxCapacity: 5 }).returning();
      try {
        const listed = async (query: string) =>
          (await (await authRequest(`/api/classes${query}`, { token: authToken })).json()).data.map((c: { id: string }) => c.id);
        expect(await listed('')).toEqual(expect.arrayContaining([TEST_CLASS_ID, elsewhere.id]));
        expect(await listed(`?branchId=${other.id}`)).toEqual([elsewhere.id]);
        expect(await listed(`?branchId=${TEST_BRANCH_B_ID}`)).toEqual([]);
      } finally {
        await db.delete(classes).where(eq(classes.id, elsewhere.id));
        await db.delete(branches).where(eq(branches.id, other.id));
        invalidateTenantBranchesCache(TEST_TENANT_ID);
      }
    });
  });

  // =========================================================================
  // GET /api/classes/:id
  // =========================================================================

  describe('GET /api/classes/:id', () => {
    it('should get class details with schedules', async () => {
      const response = await authRequest(`/api/classes/${TEST_CLASS_ID}`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.id).toBe(TEST_CLASS_ID);
      expect(data.data.name).toBe('Test Yoga');
      expect(Array.isArray(data.data.schedules)).toBe(true);
    });

    it('should return 404 for non-existent class', async () => {
      const response = await authRequest('/api/classes/00000000-0000-4000-8000-999999999999', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });

  // =========================================================================
  // POST /api/classes
  // =========================================================================

  describe('POST /api/classes', () => {
    it('should create a class', async () => {
      const response = await authRequest('/api/classes', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          name: 'New Cardio Class',
          branchId: TEST_BRANCH_ID,
          category: 'CARDIO',
          difficultyLevel: 'INTERMEDIATE',
          durationMinutes: 45,
          maxCapacity: 15,
        }),
      });

      expect(response.status).toBe(201);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.name).toBe('New Cardio Class');
      expect(data.data.category).toBe('CARDIO');
      expect(data.data.durationMinutes).toBe(45);
    });

    it('should reject invalid branch', async () => {
      const response = await authRequest('/api/classes', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          name: 'Bad Class',
          branchId: TEST_BRANCH_B_ID,
        }),
      });

      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe('無效的分店');
      expect(await db.select().from(classes).where(eq(classes.name, 'Bad Class'))).toHaveLength(0);
    });

    it('rejects an instructor of another tenant', async () => {
      const response = await authRequest('/api/classes', { method: 'POST', token: authToken,
        body: JSON.stringify({ name: 'Foreign coach', branchId: TEST_BRANCH_ID, instructorId: TEST_EMPLOYEE_B_ID }) });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe('請選擇可在本店授課的在職教練');
      expect(await db.select().from(classes).where(eq(classes.name, 'Foreign coach'))).toHaveLength(0);
    });

    it('should validate required fields', async () => {
      const response = await authRequest('/api/classes', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          branchId: TEST_BRANCH_ID,
          // missing name
        }),
      });

      expect(response.status).toBe(400);
    });
  });

  // =========================================================================
  // PATCH /api/classes/:id
  // =========================================================================

  describe('PATCH /api/classes/:id', () => {
    it('rejects a multi-credit cost for new and existing classes', async () => {
      const body = JSON.stringify({ name: 'Multi-credit', branchId: TEST_BRANCH_ID, countDeduction: 2 });
      for (const [path, method] of [['/api/classes', 'POST'], [`/api/classes/${TEST_CLASS_ID}`, 'PATCH']] as const) {
        expect((await authRequest(path, { method, token: authToken, body })).status).toBe(400);
      }
    });

    it('should update class', async () => {
      const response = await authRequest(`/api/classes/${TEST_CLASS_ID}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({
          description: 'Updated description',
        }),
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.description).toBe('Updated description');
    });

    it('clears the category when PATCHed with null (未分類)', async () => {
      const patch = (category: string | null) => authRequest(`/api/classes/${TEST_CLASS_ID}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ category }),
      });

      expect((await patch('YOGA')).status).toBe(200);
      const [before] = await db.select({ category: classes.category }).from(classes).where(eq(classes.id, TEST_CLASS_ID));
      expect(before?.category).toBe('YOGA');

      const response = await patch(null);
      expect(response.status).toBe(200);
      expect((await response.json()).data.category).toBeNull();
      const [after] = await db.select({ category: classes.category }).from(classes).where(eq(classes.id, TEST_CLASS_ID));
      expect(after?.category).toBeNull();
    });

    it('should return 404 for non-existent class', async () => {
      const response = await authRequest('/api/classes/00000000-0000-4000-8000-999999999999', {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({
          description: 'nope',
        }),
      });

      expect(response.status).toBe(404);
    });
  });

  // =========================================================================
  // GET /api/classes/:id/sessions
  // =========================================================================

  describe('GET /api/classes/:id/sessions', () => {
    it('should list sessions for a class', async () => {
      const response = await authRequest(`/api/classes/${TEST_CLASS_ID}/sessions`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.map((s: { id: string }) => s.id)).toContain(TEST_SESSION_ID);
      for (const year of [2000, 2099]) {
        const outside = await authRequest(`/api/classes/${TEST_CLASS_ID}/sessions?startDate=${year}-01-01&endDate=${year}-01-31`, { token: authToken });
        expect((await outside.json()).data).toEqual([]);
      }
    });
  });

  // =========================================================================
  // POST /api/classes/schedules
  // =========================================================================

  describe('POST /api/classes/schedules', () => {
    it('should create a schedule', async () => {
      const response = await authRequest('/api/classes/schedules', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          classId: TEST_CLASS_ID,
          branchId: TEST_BRANCH_ID,
          instructorId: null,
          dayOfWeek: 1,
          startTime: '09:00',
          endTime: '10:00',
        }),
      });

      expect(response.status).toBe(201);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.dayOfWeek).toBe(1);
    });

  });

  describe("another tenant's class", () => {
    let classId: string, scheduleId: string, sessionId: string;
    const slot = { dayOfWeek: 1, startTime: '09:00', endTime: '10:00' };
    const write = (path: string, data: object, method = 'POST') =>
      authRequest(path, { method, token: authToken, body: JSON.stringify(data) });

    beforeAll(async () => {
      const [course] = await db.insert(classes).values({ branchId: TEST_BRANCH_B_ID, name: 'Foreign class', maxCapacity: 5 }).returning();
      classId = course.id;
      const common = { classId, branchId: TEST_BRANCH_B_ID };
      [{ id: scheduleId }] = await db.insert(classSchedules).values({ ...common, ...slot }).returning();
      [{ id: sessionId }] = await db.insert(classSessions).values({ ...common, sessionDate: '2099-01-05',
        startTime: '09:00', endTime: '10:00', maxCapacity: 5 }).returning();
    });
    afterAll(async () => {
      await db.delete(classSessions).where(eq(classSessions.classId, classId));
      await db.delete(classSchedules).where(inArray(classSchedules.classId, [classId]));
      await db.delete(classes).where(eq(classes.id, classId));
    });

    it('cannot be scheduled from this tenant', async () => {
      const response = await write('/api/classes/schedules', { classId, branchId: TEST_BRANCH_ID, ...slot });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe('無效的課程');
      expect(await db.select().from(classSchedules).where(eq(classSchedules.classId, classId))).toHaveLength(1);
    });

    it('cannot have sessions generated, its schedule edited or a session cancelled', async () => {
      expect((await write(`/api/classes/${classId}/sessions`, { weeks: 2 })).status).toBe(404);
      expect((await write(`/api/classes/schedules/${scheduleId}`, { status: 'inactive' }, 'PATCH')).status).toBe(404);
      expect((await write(`/api/classes/${classId}/sessions/${sessionId}`, { reason: '休館' }, 'PATCH')).status).toBe(404);
      expect(await db.select().from(classSessions).where(eq(classSessions.classId, classId)))
        .toEqual([expect.objectContaining({ id: sessionId, sessionStatus: 'SCHEDULED' })]);
      expect((await db.select().from(classSchedules).where(eq(classSchedules.id, scheduleId)))[0].status).toBe('active');
    });
  });
});
