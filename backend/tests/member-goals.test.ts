import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import app from '../src/app.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import { db, memberGoals } from '../src/db/index.js';
import { eq } from 'drizzle-orm';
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
import { localToday } from '../src/utils/report-dates.js';

// =============================================================================
// Member Goals Route Tests
// Endpoints:
//   GET    /api/member/goals
//   POST   /api/member/goals
//   GET    /api/member/goals/:id
//   PUT    /api/member/goals/:id
//   DELETE /api/member/goals/:id
// =============================================================================

const MEMBER_TOKEN_HEADER = 'X-Member-Token';

async function createIsolatedGoal(notes = 'Isolated test goal'): Promise<string> {
  const res = await memberRequest('/api/member/goals', {
    method: 'POST',
    body: JSON.stringify({
      goalType: 'WEIGHT_LOSS',
      targetValue: { value: 70, unit: 'kg' },
      currentValue: { value: 80, unit: 'kg' },
      startDate: localToday(new Date()),
      notes,
    }),
  });
  expect(res.status).toBe(201);
  return (await res.json()).data.goal.id as string;
}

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

describe('Member Goals Routes', () => {
  beforeAll(async () => {
    await createTestFixtures();
  });

  afterAll(async () => {
    await db.delete(memberGoals).where(eq(memberGoals.memberId, TEST_MEMBER_ID));
    await db.delete(memberGoals).where(eq(memberGoals.memberId, TEST_MEMBER_B_ID));
    await cleanupTestFixtures();
  });

  // ---------------------------------------------------------------------------
  // Authentication
  // ---------------------------------------------------------------------------

  describe('Authentication', () => {
    it('should return 401 without token', async () => {
      const res = await app.request('/api/member/goals');
      expect(res.status).toBe(401);
    });
  });

  // ---------------------------------------------------------------------------
  // POST /api/member/goals
  // ---------------------------------------------------------------------------

  describe('POST /api/member/goals', () => {
    it('should create a goal', async () => {

      const today = localToday(new Date());
      const res = await memberRequest('/api/member/goals', {
        method: 'POST',
        body: JSON.stringify({
          goalType: 'WEIGHT_LOSS',
          targetValue: { value: 70, unit: 'kg' },
          currentValue: { value: 80, unit: 'kg' },
          startDate: today,
          notes: 'Test goal',
        }),
      });

      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.goal).toHaveProperty('id');
      expect(data.data.goal.goalType).toBe('WEIGHT_LOSS');
      expect(data.data.goal.status).toBe('IN_PROGRESS');
    });

    it('should reject missing goalType', async () => {

      const res = await memberRequest('/api/member/goals', {
        method: 'POST',
        body: JSON.stringify({
          targetValue: { value: 70 },
          startDate: '2024-01-15',
        }),
      });

      expect(res.status).toBe(400);
    });

    it('should reject missing startDate', async () => {

      const res = await memberRequest('/api/member/goals', {
        method: 'POST',
        body: JSON.stringify({
          goalType: 'MUSCLE_GAIN',
          targetValue: { value: 50 },
        }),
      });

      expect(res.status).toBe(400);
    });

    it('should reject invalid goalType', async () => {

      const res = await memberRequest('/api/member/goals', {
        method: 'POST',
        body: JSON.stringify({
          goalType: 'INVALID_TYPE',
          targetValue: { value: 70 },
          startDate: '2024-01-15',
        }),
      });

      expect(res.status).toBe(400);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/goals
  // ---------------------------------------------------------------------------

  describe('GET /api/member/goals', () => {
    it('should return paginated goal list', async () => {
      const goalId = await createIsolatedGoal('Paginated list isolated');
      try {
        const res = await memberRequest('/api/member/goals');

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(data.data).toHaveProperty('goals');
        expect(data.data).toHaveProperty('pagination');
        expect(Array.isArray(data.data.goals)).toBe(true);
        expect(data.data.goals.length).toBeGreaterThanOrEqual(1);
      } finally {
        await db.delete(memberGoals).where(eq(memberGoals.id, goalId));
      }
    });

    it('should support pagination parameters', async () => {

      const res = await memberRequest('/api/member/goals?page=1&limit=5');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.pagination.limit).toBe(5);
    });

    it('should support status filter', async () => {
      const goalId = await createIsolatedGoal('Status filter isolated');
      const achievedId = await createIsolatedGoal('Status filter achieved');
      await db.update(memberGoals).set({ status: 'ACHIEVED' }).where(eq(memberGoals.id, achievedId));
      try {
        const res = await memberRequest('/api/member/goals?status=IN_PROGRESS');

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        const ids = data.data.goals.map((g: { id: string }) => g.id);
        expect(ids).toContain(goalId);
        expect(ids).not.toContain(achievedId);
      } finally {
        await db.delete(memberGoals).where(eq(memberGoals.id, goalId));
        await db.delete(memberGoals).where(eq(memberGoals.id, achievedId));
      }
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/goals/:id
  // ---------------------------------------------------------------------------

  describe('GET /api/member/goals/:id', () => {
    it('should return a specific goal', async () => {
      const goalId = await createIsolatedGoal('Get goal isolated');
      try {
        const res = await memberRequest(`/api/member/goals/${goalId}`);

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(data.data.goal.id).toBe(goalId);
      } finally {
        await db.delete(memberGoals).where(eq(memberGoals.id, goalId));
      }
    });

    it('should return 404 for non-existent goal', async () => {

      const res = await memberRequest(
        '/api/member/goals/00000000-0000-4000-8000-000000099999'
      );

      expect(res.status).toBe(404);
    });
  });

  // ---------------------------------------------------------------------------
  // PUT /api/member/goals/:id
  // ---------------------------------------------------------------------------

  describe('PUT /api/member/goals/:id', () => {
    it('should update a goal', async () => {
      const goalId = await createIsolatedGoal('Update goal isolated');
      try {
        const res = await memberRequest(`/api/member/goals/${goalId}`, {
          method: 'PUT',
          body: JSON.stringify({
            currentValue: { value: 75, unit: 'kg' },
            notes: 'Updated goal progress',
          }),
        });

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        const [row] = await db.select().from(memberGoals).where(eq(memberGoals.id, goalId));
        expect(row).toMatchObject({ currentValue: { value: 75, unit: 'kg' }, notes: 'Updated goal progress' });
      } finally {
        await db.delete(memberGoals).where(eq(memberGoals.id, goalId));
      }
    });

    it('should update goal status to ACHIEVED', async () => {
      const goalId = await createIsolatedGoal('Achieve goal isolated');
      try {
        const res = await memberRequest(`/api/member/goals/${goalId}`, {
          method: 'PUT',
          body: JSON.stringify({
            status: 'ACHIEVED',
          }),
        });

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(data.data.goal.status).toBe('ACHIEVED');
      } finally {
        await db.delete(memberGoals).where(eq(memberGoals.id, goalId));
      }
    });

    it('should return 404 for non-existent goal', async () => {

      const res = await memberRequest(
        '/api/member/goals/00000000-0000-4000-8000-000000099999',
        {
          method: 'PUT',
          body: JSON.stringify({ notes: 'test' }),
        }
      );

      expect(res.status).toBe(404);
    });
  });

  // ---------------------------------------------------------------------------
  // DELETE /api/member/goals/:id
  // ---------------------------------------------------------------------------

  describe('DELETE /api/member/goals/:id', () => {
    it('should delete a goal', async () => {
      const goalId = await createIsolatedGoal('Delete goal isolated');
      try {
        const res = await memberRequest(`/api/member/goals/${goalId}`, {
          method: 'DELETE',
        });

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(await db.select().from(memberGoals).where(eq(memberGoals.id, goalId))).toEqual([]);
      } finally {
        await db.delete(memberGoals).where(eq(memberGoals.id, goalId));
      }
    });

    it('should return 404 for already deleted goal', async () => {
      const goalId = await createIsolatedGoal('Double delete goal isolated');
      try {
        const firstDelete = await memberRequest(`/api/member/goals/${goalId}`, {
          method: 'DELETE',
        });
        expect(firstDelete.status).toBe(200);

        const secondDelete = await memberRequest(`/api/member/goals/${goalId}`, {
          method: 'DELETE',
        });
        expect(secondDelete.status).toBe(404);
      } finally {
        await db.delete(memberGoals).where(eq(memberGoals.id, goalId));
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Cross-member isolation
  // ---------------------------------------------------------------------------

  describe('Cross-member isolation', () => {
    let otherGoalId: string;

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
      const res = await otherMemberRequest('/api/member/goals', {
        method: 'POST',
        body: JSON.stringify({
          goalType: 'MUSCLE_GAIN',
          targetValue: { value: 60, unit: 'kg' },
          startDate: localToday(new Date()),
          notes: 'Other member goal',
        }),
      });
      expect(res.status).toBe(201);
      otherGoalId = (await res.json()).data.goal.id;
    });

    it("should not include another member's goals in the list", async () => {
      const data = await (await memberRequest('/api/member/goals')).json();

      expect(data.data.goals.map((g: { id: string }) => g.id)).not.toContain(otherGoalId);

      const theirs = await (await otherMemberRequest('/api/member/goals')).json();
      expect(theirs.data.goals.map((g: { id: string }) => g.id)).toEqual([otherGoalId]);
    });

    it("should return 404 when reading another member's goal", async () => {
      const res = await memberRequest(`/api/member/goals/${otherGoalId}`);

      expect(res.status).toBe(404);
    });

    it("should not update another member's goal", async () => {
      const res = await memberRequest(`/api/member/goals/${otherGoalId}`, {
        method: 'PUT',
        body: JSON.stringify({ notes: 'Hijacked' }),
      });

      expect(res.status).toBe(404);
      const [row] = await db.select().from(memberGoals).where(eq(memberGoals.id, otherGoalId));
      expect(row.notes).toBe('Other member goal');
    });

    it("should not delete another member's goal", async () => {
      const res = await memberRequest(`/api/member/goals/${otherGoalId}`, { method: 'DELETE' });

      expect(res.status).toBe(404);
      const rows = await db.select().from(memberGoals).where(eq(memberGoals.id, otherGoalId));
      expect(rows).toHaveLength(1);
    });
  });
});
