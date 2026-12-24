import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import app from '../src/app.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import { db, bodyMeasurements } from '../src/db/index.js';
import { localToday, addDays } from '../src/utils/report-dates.js';
import { eq, inArray } from 'drizzle-orm';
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

// =============================================================================
// Member Measurements Route Tests
// Endpoints:
//   GET    /api/member/measurements
//   POST   /api/member/measurements
//   DELETE /api/member/measurements/:id
//   GET    /api/member/measurements/progress
//   GET    /api/member/measurements/latest
// =============================================================================

const MEMBER_TOKEN_HEADER = 'X-Member-Token';

async function createIsolatedMeasurement(): Promise<string> {
  const res = await memberRequest('/api/member/measurements', {
    method: 'POST',
    body: JSON.stringify({
      date: localToday(new Date()),
      weight: 75.5,
      bodyFat: 18.2,
      muscleMass: 35.0,
      bmi: 23.5,
      source: 'MANUAL',
    }),
  });
  expect(res.status).toBe(201);
  return (await res.json()).data.measurement.id as string;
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

describe('Member Measurements Routes', () => {
  beforeAll(async () => {
    await createTestFixtures();
  });

  afterAll(async () => {
    await db.delete(bodyMeasurements).where(eq(bodyMeasurements.memberId, TEST_MEMBER_ID));
    await db.delete(bodyMeasurements).where(eq(bodyMeasurements.memberId, TEST_MEMBER_B_ID));
    await cleanupTestFixtures();
  });

  // ---------------------------------------------------------------------------
  // Authentication
  // ---------------------------------------------------------------------------

  describe('Authentication', () => {
    it('should return 401 without token', async () => {
      const res = await app.request('/api/member/measurements');
      expect(res.status).toBe(401);
    });
  });

  // ---------------------------------------------------------------------------
  // POST /api/member/measurements
  // ---------------------------------------------------------------------------

  describe('POST /api/member/measurements', () => {
    it('should create a measurement', async () => {

      const today = localToday(new Date());
      const res = await memberRequest('/api/member/measurements', {
        method: 'POST',
        body: JSON.stringify({
          date: today,
          weight: 75.5,
          bodyFat: 18.2,
          muscleMass: 35.0,
          bmi: 23.5,
          source: 'MANUAL',
        }),
      });

      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.measurement).toHaveProperty('id');
      expect(data.data.measurement.source).toBe('MANUAL');
    });

    it('returns the same measurement on offline replay', async () => {
      const request = { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ date: '2024-02-01', weight: 76 }) };
      const first = await memberRequest('/api/member/measurements', request);
      const retry = await memberRequest('/api/member/measurements', request);
      expect(first.status).toBe(201);
      expect(retry.status).toBe(201);
      expect((await retry.json()).data.id).toEqual((await first.json()).data.measurement.id);
    });

    it('should reject missing date', async () => {

      const res = await memberRequest('/api/member/measurements', {
        method: 'POST',
        body: JSON.stringify({
          weight: 75,
        }),
      });

      expect(res.status).toBe(400);
    });

    it('rejects a future measurement with a readable validation message', async () => {
      const res = await memberRequest('/api/member/measurements', {
        method: 'POST', body: JSON.stringify({ date: '2999-01-01', weight: 75 }),
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: '測量日期不可晚於今天', code: 'VALIDATION_ERROR' });
    });

    it('should reject invalid weight range', async () => {

      const res = await memberRequest('/api/member/measurements', {
        method: 'POST',
        body: JSON.stringify({
          date: '2024-01-15',
          weight: 10, // min is 20
        }),
      });

      expect(res.status).toBe(400);
    });

    it('should reject invalid bodyFat range', async () => {

      const res = await memberRequest('/api/member/measurements', {
        method: 'POST',
        body: JSON.stringify({
          date: '2024-01-15',
          bodyFat: 90, // max is 80
        }),
      });

      expect(res.status).toBe(400);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/measurements
  // ---------------------------------------------------------------------------

  describe('GET /api/member/measurements', () => {
    it('should return paginated measurement list', async () => {
      const measurementId = await createIsolatedMeasurement();
      try {
        const res = await memberRequest('/api/member/measurements');

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(data.data).toHaveProperty('measurements');
        expect(data.data).toHaveProperty('pagination');
        expect(Array.isArray(data.data.measurements)).toBe(true);
        expect(data.data.measurements.length).toBeGreaterThanOrEqual(1);
      } finally {
        await db.delete(bodyMeasurements).where(eq(bodyMeasurements.id, measurementId));
      }
    });

    it('filters before pagination and counts both calendar boundaries', async () => {
      const today = localToday();
      const inserted = await db.insert(bodyMeasurements).values([0, 6, 7, 29, 30, 89, 90].map(age => ({
        memberId: TEST_MEMBER_ID, date: addDays(today, -age), weight: 75, source: 'MANUAL' as const,
      }))).returning({ id: bodyMeasurements.id });
      try {
        for (const period of [7, 30, 90]) {
          const query = `startDate=${addDays(today, 1 - period)}&endDate=${today}`;
          const { data } = await (await memberRequest('/api/member/measurements?' + query)).json();
          const counted = data.measurements.filter((row: { id: string }) => inserted.some(m => m.id === row.id));
          expect(counted.length).toBe(period === 7 ? 2 : period === 30 ? 4 : 6);
          const limited = await (await memberRequest('/api/member/measurements?limit=1&' + query)).json();
          expect(limited.data.pagination.total).toBe(data.measurements.length);
          const stats = await (await memberRequest('/api/member/measurements/stats?period=' + period)).json();
          expect(stats.data.stats.totalRecords).toBe(data.measurements.length);
        }
      } finally {
        await db.delete(bodyMeasurements).where(inArray(bodyMeasurements.id, inserted.map(r => r.id)));
      }
    });

    it('should support pagination parameters', async () => {

      const res = await memberRequest('/api/member/measurements?page=1&limit=5');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.pagination.limit).toBe(5);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/measurements/latest
  // ---------------------------------------------------------------------------

  describe('GET /api/member/measurements/latest', () => {
    it('should return latest measurement', async () => {
      await db.delete(bodyMeasurements).where(eq(bodyMeasurements.memberId, TEST_MEMBER_ID));
      const measurementId = await createIsolatedMeasurement();
      // Recorded afterwards but measured earlier: not the latest
      const [older] = await db.insert(bodyMeasurements).values({
        memberId: TEST_MEMBER_ID, date: addDays(localToday(), -10), weight: 99, source: 'MANUAL',
      }).returning({ id: bodyMeasurements.id });
      try {
        const res = await memberRequest('/api/member/measurements/latest');

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(data.data).toHaveProperty('measurement');
        expect(data.data.measurement).toMatchObject({ id: measurementId, weight: 75.5 });
      } finally {
        await db.delete(bodyMeasurements).where(inArray(bodyMeasurements.id, [measurementId, older.id]));
      }
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/measurements/progress
  // ---------------------------------------------------------------------------

  describe('GET /api/member/measurements/progress', () => {
    let rows: { id: string }[] = [];
    beforeAll(async () => {
      const at = (age: number, weight: number, bodyFat: number) =>
        ({ memberId: TEST_MEMBER_ID, date: addDays(localToday(), -age), weight, bodyFat, source: 'MANUAL' as const });
      await db.delete(bodyMeasurements).where(eq(bodyMeasurements.memberId, TEST_MEMBER_ID));
      rows = await db.insert(bodyMeasurements).values([at(60, 82, 25), at(20, 80, 24), at(1, 78, 23)])
        .returning({ id: bodyMeasurements.id });
    });
    afterAll(async () => {
      await db.delete(bodyMeasurements).where(inArray(bodyMeasurements.id, rows.map(r => r.id)));
    });

    it('should return progress data for weight', async () => {

      const res = await memberRequest('/api/member/measurements/progress?metric=weight');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data).toMatchObject({ metric: 'weight', trend: 'down', change: -4 });
      expect(data.data.dataPoints.map((p: { value: number }) => p.value)).toEqual([82, 80, 78]);
    });

    it('should support period parameter', async () => {

      const res = await memberRequest('/api/member/measurements/progress?metric=bodyFat&period=30');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.period).toBe(30);
      expect(data.data.dataPoints.map((p: { value: number }) => p.value)).toEqual([24, 23]);
    });

    it('should reject invalid metric', async () => {

      const res = await memberRequest('/api/member/measurements/progress?metric=invalid');

      expect(res.status).toBe(400);
    });
  });

  // ---------------------------------------------------------------------------
  // DELETE /api/member/measurements/:id
  // ---------------------------------------------------------------------------

  describe('DELETE /api/member/measurements/:id', () => {
    it('should delete a measurement', async () => {
      const measurementId = await createIsolatedMeasurement();
      try {
        const res = await memberRequest(`/api/member/measurements/${measurementId}`, {
          method: 'DELETE',
        });

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(await db.select().from(bodyMeasurements).where(eq(bodyMeasurements.id, measurementId))).toEqual([]);
      } finally {
        await db.delete(bodyMeasurements).where(eq(bodyMeasurements.id, measurementId));
      }
    });

    it('should return 404 for already deleted measurement', async () => {
      const measurementId = await createIsolatedMeasurement();
      try {
        const firstDelete = await memberRequest(`/api/member/measurements/${measurementId}`, {
          method: 'DELETE',
        });
        expect(firstDelete.status).toBe(200);

        const secondDelete = await memberRequest(`/api/member/measurements/${measurementId}`, {
          method: 'DELETE',
        });
        expect(secondDelete.status).toBe(404);
      } finally {
        await db.delete(bodyMeasurements).where(eq(bodyMeasurements.id, measurementId));
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Cross-member isolation
  // ---------------------------------------------------------------------------

  describe('Cross-member isolation', () => {
    let otherMeasurementId: string;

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
      const res = await otherMemberRequest('/api/member/measurements', {
        method: 'POST',
        body: JSON.stringify({
          date: localToday(new Date()),
          weight: 123.4,
          source: 'MANUAL',
        }),
      });
      expect(res.status).toBe(201);
      otherMeasurementId = (await res.json()).data.measurement.id;
    });

    it("should not include another member's measurements in the list", async () => {
      const data = await (await memberRequest('/api/member/measurements')).json();

      expect(data.data.measurements.map((m: { id: string }) => m.id)).not.toContain(otherMeasurementId);

      const theirs = await (await otherMemberRequest('/api/member/measurements')).json();
      expect(theirs.data.measurements.map((m: { id: string }) => m.id)).toEqual([otherMeasurementId]);
    });

    it("should not return another member's measurement as latest", async () => {
      const mine = await (await memberRequest('/api/member/measurements/latest')).json();
      const theirs = await (await otherMemberRequest('/api/member/measurements/latest')).json();

      expect(mine.data.measurement?.id).not.toBe(otherMeasurementId);
      expect(theirs.data.measurement.id).toBe(otherMeasurementId);
    });

    it("should not chart another member's measurements", async () => {
      const mine = await (await memberRequest('/api/member/measurements/progress?metric=weight')).json();
      const theirs = await (await otherMemberRequest('/api/member/measurements/progress?metric=weight')).json();

      expect(mine.data.dataPoints.map((p: { value: number }) => p.value)).not.toContain(123.4);
      expect(theirs.data.dataPoints.map((p: { value: number }) => p.value)).toEqual([123.4]);
    });

    it("should not delete another member's measurement", async () => {
      const res = await memberRequest(`/api/member/measurements/${otherMeasurementId}`, { method: 'DELETE' });

      expect(res.status).toBe(404);
      const rows = await db.select().from(bodyMeasurements).where(eq(bodyMeasurements.id, otherMeasurementId));
      expect(rows).toHaveLength(1);
    });
  });
});
