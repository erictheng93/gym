import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import app from '../src/app.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import { db, workoutLogs } from '../src/db/index.js';
import { and, eq, inArray, notInArray } from 'drizzle-orm';
import {
  createTestFixtures,
  cleanupTestFixtures,
  TEST_MEMBER_ID,
  TEST_BRANCH_ID,
  TEST_TENANT_ID,
  TEST_MEMBER_B_ID,
  TEST_BRANCH_B_ID,
  TEST_TENANT_B_ID,
} from './helpers.js';
import { addDays, localToday } from '../src/utils/report-dates.js';

// =============================================================================
// Member Workout Route Tests
// Endpoints:
//   GET    /api/member/workouts
//   POST   /api/member/workouts
//   GET    /api/member/workouts/:id
//   PUT    /api/member/workouts/:id
//   DELETE /api/member/workouts/:id
//   GET    /api/member/workouts/stats/summary
// =============================================================================

const MEMBER_TOKEN_HEADER = 'X-Member-Token';

function getMemberAccessToken() {
  return generateMemberTokens({
    id: TEST_MEMBER_ID,
    memberCode: 'M000001',
    branchId: TEST_BRANCH_ID,
    tenantId: TEST_TENANT_ID,
  }).accessToken;
}

function memberRequest(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  headers.set(MEMBER_TOKEN_HEADER, getMemberAccessToken());
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  return app.request(path, { ...options, headers });
}

describe('Member Workout Routes', () => {
  beforeAll(async () => {
    await createTestFixtures();
  });

  it('returns one persisted workout for concurrent retries with the same key', async () => {
    const options = { method: 'POST', headers: { 'Idempotency-Key': 'offline-test' }, body: JSON.stringify({ date: '2026-01-01' }) };
    const responses = await Promise.all([memberRequest('/api/member/workouts', options), memberRequest('/api/member/workouts', options)]);
    expect(responses.map(r => r.status)).toEqual([201, 201]);
    const [a, b] = await Promise.all(responses.map(r => r.json()));
    expect(a.data.id).toBe(b.data.id);
    expect(a.data.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    await db.delete(workoutLogs).where(eq(workoutLogs.id, a.data.id));
  });

  afterAll(async () => {
    await db.delete(workoutLogs).where(eq(workoutLogs.memberId, TEST_MEMBER_ID));
    await db.delete(workoutLogs).where(eq(workoutLogs.memberId, TEST_MEMBER_B_ID));
    await cleanupTestFixtures();
  });

  // ---------------------------------------------------------------------------
  // Authentication
  // ---------------------------------------------------------------------------

  describe('Authentication', () => {
    it('should return 401 without token', async () => {
      const res = await app.request('/api/member/workouts');
      expect(res.status).toBe(401);
    });
  });

  // ---------------------------------------------------------------------------
  // POST /api/member/workouts
  // ---------------------------------------------------------------------------

  describe('POST /api/member/workouts', () => {
    it('should create a workout log', async () => {

      const today = localToday(new Date());
      const res = await memberRequest('/api/member/workouts', {
        method: 'POST',
        body: JSON.stringify({
          date: today,
          duration: 60,
          calories: 300,
          notes: 'Test workout session',
          exercises: [
            { name: '跑步機', category: 'CARDIO', duration: 30 },
            { name: '臥推', category: 'STRENGTH', sets: 3, reps: 10, weight: 60 },
          ],
        }),
      });

      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data).toHaveProperty('id');
      expect(data.data.duration).toBe(60);
      expect(data.data.calories).toBe(300);
    });

    it('should reject missing date', async () => {

      const res = await memberRequest('/api/member/workouts', {
        method: 'POST',
        body: JSON.stringify({
          duration: 30,
        }),
      });

      expect(res.status).toBe(400);
    });

    it('should reject invalid duration', async () => {

      const res = await memberRequest('/api/member/workouts', {
        method: 'POST',
        body: JSON.stringify({
          date: '2024-01-15',
          duration: -10,
        }),
      });

      expect(res.status).toBe(400);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/workouts
  // ---------------------------------------------------------------------------

  describe('GET /api/member/workouts', () => {
    it('should return paginated workout list', async () => {
      const createdRes = await memberRequest('/api/member/workouts', {
        method: 'POST',
        body: JSON.stringify({
          date: localToday(new Date()),
          duration: 45,
          calories: 220,
          notes: 'Paginated list isolated workout',
        }),
      });
      expect(createdRes.status).toBe(201);
      const workoutId: string = (await createdRes.json()).data.id;

      try {
        const res = await memberRequest('/api/member/workouts');

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(data.data).toHaveProperty('workouts');
        expect(data.data).toHaveProperty('pagination');
        expect(Array.isArray(data.data.workouts)).toBe(true);
        expect(data.data.workouts.length).toBeGreaterThanOrEqual(1);
        expect(data.data.workouts.some((w: { id: string }) => w.id === workoutId)).toBe(true);
      } finally {
        await db.delete(workoutLogs).where(eq(workoutLogs.id, workoutId));
      }
    });

    it('should support pagination parameters', async () => {

      const res = await memberRequest('/api/member/workouts?page=1&limit=5');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.pagination.limit).toBe(5);
    });

    it('should support date filters', async () => {
      const today = localToday(new Date());
      const createdRes = await memberRequest('/api/member/workouts', {
        method: 'POST',
        body: JSON.stringify({
          date: today,
          duration: 45,
          calories: 250,
          notes: 'Date filter isolated workout',
        }),
      });
      expect(createdRes.status).toBe(201);
      const workoutId: string = (await createdRes.json()).data.id;

      try {
        const res = await memberRequest(
          `/api/member/workouts?startDate=${today}&endDate=${today}`
        );

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(Array.isArray(data.data.workouts)).toBe(true);
        expect(data.data.workouts.some((w: { id: string }) => w.id === workoutId)).toBe(true);
        expect(data.data.workouts.every((w: { date: string }) => w.date === today)).toBe(true);

        const empty = await memberRequest('/api/member/workouts?startDate=1999-01-01&endDate=1999-01-01');
        expect(empty.status).toBe(200);
        expect((await empty.json()).data.workouts).toEqual([]);
      } finally {
        await db.delete(workoutLogs).where(eq(workoutLogs.id, workoutId));
      }
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/workouts/:id
  // ---------------------------------------------------------------------------

  describe('GET /api/member/workouts/:id', () => {
    it('should return a specific workout', async () => {
      const createdRes = await memberRequest('/api/member/workouts', {
        method: 'POST',
        body: JSON.stringify({
          date: localToday(new Date()),
          duration: 50,
          calories: 280,
          notes: 'Get workout isolated test',
        }),
      });
      expect(createdRes.status).toBe(201);
      const workoutId: string = (await createdRes.json()).data.id;

      try {
        const res = await memberRequest(`/api/member/workouts/${workoutId}`);

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(data.data.id).toBe(workoutId);
      } finally {
        await db.delete(workoutLogs).where(eq(workoutLogs.id, workoutId));
      }
    });

    it('should return 404 for non-existent workout', async () => {

      const res = await memberRequest(
        '/api/member/workouts/00000000-0000-4000-8000-000000099999'
      );

      expect(res.status).toBe(404);
    });
  });

  // ---------------------------------------------------------------------------
  // PUT /api/member/workouts/:id
  // ---------------------------------------------------------------------------

  describe('PUT /api/member/workouts/:id', () => {
    it('clears a duration and pages same-day records without skips or repeats', async () => {
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) {
        const res = await memberRequest('/api/member/workouts', {
          method: 'POST', body: JSON.stringify({ date: '2021-03-04', duration: 30 }),
        });
        ids.push((await res.json()).data.workout.id);
      }
      try {
        const cleared = await memberRequest(`/api/member/workouts/${ids[0]}`, { method: 'PUT', body: JSON.stringify({ duration: null }) });
        expect(cleared.status).toBe(200);
        expect((await cleared.json()).data.workout.duration).toBeNull();

        const paged: string[] = [];
        for (let page = 1; page <= 5; page++) {
          const res = await memberRequest(`/api/member/workouts?startDate=2021-03-04&endDate=2021-03-04&limit=1&page=${page}`);
          paged.push(...(await res.json()).data.workouts.map((w: { id: string }) => w.id));
        }
        expect(paged).toEqual([...ids].reverse());
      } finally {
        for (const id of ids) await memberRequest(`/api/member/workouts/${id}`, { method: 'DELETE' });
      }
    });

    it('should update a workout', async () => {
      const createdRes = await memberRequest('/api/member/workouts', {
        method: 'POST',
        body: JSON.stringify({
          date: localToday(new Date()),
          duration: 60,
          calories: 300,
          notes: 'Update workout isolated test',
        }),
      });
      expect(createdRes.status).toBe(201);
      const workoutId: string = (await createdRes.json()).data.id;

      try {
        const res = await memberRequest(`/api/member/workouts/${workoutId}`, {
          method: 'PUT',
          body: JSON.stringify({
            duration: 90,
            calories: 450,
            notes: 'Updated workout',
          }),
        });

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(data.data.duration).toBe(90);
        const [row] = await db.select().from(workoutLogs).where(eq(workoutLogs.id, workoutId));
        expect(row).toMatchObject({ duration: 90, calories: 450, notes: 'Updated workout' });
      } finally {
        await db.delete(workoutLogs).where(eq(workoutLogs.id, workoutId));
      }
    });

    it('should return 404 for non-existent workout', async () => {

      const res = await memberRequest(
        '/api/member/workouts/00000000-0000-4000-8000-000000099999',
        {
          method: 'PUT',
          body: JSON.stringify({ duration: 30 }),
        }
      );

      expect(res.status).toBe(404);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/workouts/stats/summary
  // ---------------------------------------------------------------------------

  describe('GET /api/member/workouts/stats/summary', () => {
    it('should return workout statistics', async () => {

      const res = await memberRequest('/api/member/workouts/stats/summary');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data).toHaveProperty('totalWorkouts');
      expect(data.data).toHaveProperty('totalDuration');
      expect(data.data).toHaveProperty('totalCalories');
      expect(typeof data.data.totalWorkouts).toBe('number');
    });

    it('counts distinct days and drops a streak that already ended', async () => {
      const mine = eq(workoutLogs.memberId, TEST_MEMBER_ID);
      const log = (...ago: number[]) => db.insert(workoutLogs)
        .values(ago.map(n => ({ memberId: TEST_MEMBER_ID, date: addDays(localToday(), -n), exercises: [] })));
      const summary = async () => (await (await memberRequest('/api/member/workouts/stats/summary')).json()).data;

      await db.delete(workoutLogs).where(mine);
      await log(0, 0, 1);
      expect(await summary()).toMatchObject({ currentStreak: 2, maxStreak: 2 });

      await db.delete(workoutLogs).where(mine);
      await log(10, 11, 11, 12);
      expect(await summary()).toMatchObject({ currentStreak: 0, maxStreak: 3 });
      await db.delete(workoutLogs).where(mine);
    });

    it('should support period parameter', async () => {
      const today = localToday(new Date());
      const createdRes = await memberRequest('/api/member/workouts', {
        method: 'POST',
        body: JSON.stringify({
          date: today,
          duration: 30,
          calories: 180,
          notes: 'Period stats isolated workout',
        }),
      });
      expect(createdRes.status).toBe(201);
      const workoutId: string = (await createdRes.json()).data.id;
      const [old] = await db.insert(workoutLogs)
        .values({ memberId: TEST_MEMBER_ID, date: addDays(today, -20), duration: 500, calories: 5000, exercises: [] })
        .returning({ id: workoutLogs.id });
      const [recent] = await db.select().from(workoutLogs).where(eq(workoutLogs.id, workoutId));
      await db.delete(workoutLogs).where(and(eq(workoutLogs.memberId, TEST_MEMBER_ID), notInArray(workoutLogs.id, [old.id, recent.id])));

      try {
        const res = await memberRequest('/api/member/workouts/stats/summary?period=7');

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(data.data).toMatchObject({ period: 7, totalWorkouts: 1, totalDuration: 30, totalCalories: 180 });
      } finally {
        await db.delete(workoutLogs).where(inArray(workoutLogs.id, [workoutId, old.id]));
      }
    });
  });

  // ---------------------------------------------------------------------------
  // DELETE /api/member/workouts/:id
  // ---------------------------------------------------------------------------

  describe('DELETE /api/member/workouts/:id', () => {
    it('should delete a workout', async () => {
      const createdRes = await memberRequest('/api/member/workouts', {
        method: 'POST',
        body: JSON.stringify({
          date: localToday(new Date()),
          duration: 40,
          calories: 200,
          notes: 'Delete workout isolated test',
        }),
      });
      expect(createdRes.status).toBe(201);
      const workoutId: string = (await createdRes.json()).data.id;

      try {
        const res = await memberRequest(`/api/member/workouts/${workoutId}`, {
          method: 'DELETE',
        });

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(await db.select().from(workoutLogs).where(eq(workoutLogs.id, workoutId))).toEqual([]);
      } finally {
        await db.delete(workoutLogs).where(eq(workoutLogs.id, workoutId));
      }
    });

    it('should return 404 for already deleted workout', async () => {
      const createdRes = await memberRequest('/api/member/workouts', {
        method: 'POST',
        body: JSON.stringify({
          date: localToday(new Date()),
          duration: 40,
          calories: 200,
          notes: 'Double delete workout isolated test',
        }),
      });
      expect(createdRes.status).toBe(201);
      const workoutId: string = (await createdRes.json()).data.id;

      try {
        const firstDelete = await memberRequest(`/api/member/workouts/${workoutId}`, {
          method: 'DELETE',
        });
        expect(firstDelete.status).toBe(200);

        const secondDelete = await memberRequest(`/api/member/workouts/${workoutId}`, {
          method: 'DELETE',
        });
        expect(secondDelete.status).toBe(404);
      } finally {
        await db.delete(workoutLogs).where(eq(workoutLogs.id, workoutId));
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Cross-member isolation
  // ---------------------------------------------------------------------------

  describe('Cross-member isolation', () => {
    let otherWorkoutId: string;

    function otherMemberRequest(path: string, options: RequestInit = {}) {
      const headers = new Headers(options.headers);
      headers.set(MEMBER_TOKEN_HEADER, generateMemberTokens({
        id: TEST_MEMBER_B_ID,
        memberCode: 'OM0001',
        branchId: TEST_BRANCH_B_ID,
        tenantId: TEST_TENANT_B_ID,
      }).accessToken);
      if (!headers.has('Content-Type') && options.body) {
        headers.set('Content-Type', 'application/json');
      }
      return app.request(path, { ...options, headers });
    }

    beforeAll(async () => {
      const res = await otherMemberRequest('/api/member/workouts', {
        method: 'POST',
        body: JSON.stringify({
          date: localToday(new Date()),
          duration: 45,
          calories: 999,
          notes: 'Other member workout',
        }),
      });
      expect(res.status).toBe(201);
      otherWorkoutId = (await res.json()).data.id;
    });

    it("should not include another member's workouts in the list", async () => {
      const data = await (await memberRequest('/api/member/workouts')).json();

      expect(data.data.workouts.map((w: { id: string }) => w.id)).not.toContain(otherWorkoutId);

      const theirs = await (await otherMemberRequest('/api/member/workouts')).json();
      expect(theirs.data.workouts.map((w: { id: string }) => w.id)).toEqual([otherWorkoutId]);
    });

    it("should not count another member's workouts in the stats summary", async () => {
      const mine = await (await memberRequest('/api/member/workouts/stats/summary')).json();
      const theirs = await (await otherMemberRequest('/api/member/workouts/stats/summary')).json();

      expect(theirs.data.totalWorkouts).toBe(1);
      expect(theirs.data.totalCalories).toBe(999);
      expect(mine.data.totalCalories).not.toBeGreaterThanOrEqual(999);
    });

    it("should return 404 when reading another member's workout", async () => {
      const res = await memberRequest(`/api/member/workouts/${otherWorkoutId}`);

      expect(res.status).toBe(404);
    });

    it("should not update another member's workout", async () => {
      const res = await memberRequest(`/api/member/workouts/${otherWorkoutId}`, {
        method: 'PUT',
        body: JSON.stringify({ notes: 'Hijacked' }),
      });

      expect(res.status).toBe(404);
      const [row] = await db.select().from(workoutLogs).where(eq(workoutLogs.id, otherWorkoutId));
      expect(row.notes).toBe('Other member workout');
    });

    it("should not delete another member's workout", async () => {
      const res = await memberRequest(`/api/member/workouts/${otherWorkoutId}`, { method: 'DELETE' });

      expect(res.status).toBe(404);
      const rows = await db.select().from(workoutLogs).where(eq(workoutLogs.id, otherWorkoutId));
      expect(rows).toHaveLength(1);
    });
  });
});
