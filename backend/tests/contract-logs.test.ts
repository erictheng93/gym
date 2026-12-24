import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  getAuthToken,
  TEST_CONTRACT_ID,
  TEST_MEMBER_ID,
  TEST_MEMBER_B_ID,
  TEST_USER_ID,
} from './helpers.js';
import { eq } from 'drizzle-orm';
import { db, users } from '../src/db/index.js';
import { localToday } from '../src/utils/report-dates.js';

describe('Contract Logs API', () => {
  let authToken: string;
  let fixtureLogId: string;

  beforeAll(async () => {
    await createTestFixtures();
    authToken = await getAuthToken();

    const today = localToday(new Date());
    const endDate = new Date();
    endDate.setDate(endDate.getDate() + 7);
    const seedRes = await authRequest('/api/contract-logs', {
      method: 'POST',
      token: authToken,
      body: JSON.stringify({
        contractId: TEST_CONTRACT_ID,
        logType: 'EXTEND',
        startDate: today,
        endDate: localToday(endDate),
        days: 7,
        reason: 'Seed log',
      }),
    });
    const seedData = await seedRes.json();
    fixtureLogId = seedData.data.id;
  });

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  describe('POST /api/contract-logs', () => {
    it('should create a contract log', async () => {
      const today = localToday(new Date());
      const endDate = new Date();
      endDate.setDate(endDate.getDate() + 7);
      const endDateStr = localToday(endDate);

      const response = await authRequest('/api/contract-logs', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          contractId: TEST_CONTRACT_ID,
          logType: 'EXTEND',
          startDate: today,
          endDate: endDateStr,
          days: 7,
          reason: 'Vacation',
        }),
      });

      expect(response.status).toBe(201);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.contractId).toBe(TEST_CONTRACT_ID);
      expect(data.data.logType).toBe('EXTEND');
      expect(data.data.daysAffected).toBe(7);
      expect(data.data.reason).toBe('Vacation');
    });

    it('refuses lifecycle PAUSE / RESUME logs: resume derives the end date from them', async () => {
      for (const logType of ['PAUSE', 'RESUME']) {
        const response = await authRequest('/api/contract-logs', {
          method: 'POST',
          token: authToken,
          body: JSON.stringify({ contractId: TEST_CONTRACT_ID, logType, startDate: '2026-01-01', endDate: '2026-01-31', days: 30 }),
        });
        expect(response.status).toBe(400);
      }
    });

    it('is manager and above only', async () => {
      await db.update(users).set({ role: 'staff' }).where(eq(users.id, TEST_USER_ID));
      try {
        const response = await authRequest('/api/contract-logs', {
          method: 'POST', token: authToken,
          body: JSON.stringify({ contractId: TEST_CONTRACT_ID, logType: 'CANCEL', startDate: '2026-01-01', endDate: '2026-01-01' }),
        });
        expect(response.status).toBe(403);
      } finally {
        await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
      }
    });

    it("refuses another tenant's member", async () => {
      for (const field of ['originalMemberId', 'targetMemberId']) {
        const response = await authRequest('/api/contract-logs', {
          method: 'POST', token: authToken,
          body: JSON.stringify({ contractId: TEST_CONTRACT_ID, logType: 'TRANSFER', startDate: '2026-01-01', endDate: '2026-01-01', [field]: TEST_MEMBER_B_ID }),
        });
        expect(response.status).toBe(404);
      }
    });

    it('should validate required fields', async () => {
      const response = await authRequest('/api/contract-logs', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          // Missing contractId, logType, startDate, endDate
        }),
      });

      expect(response.status).toBe(400);
    });

    it('should return 404 for invalid contractId', async () => {
      const today = localToday(new Date());

      const response = await authRequest('/api/contract-logs', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          contractId: '00000000-0000-4000-8000-999999999999',
          logType: 'EXTEND',
          startDate: today,
          endDate: today,
          days: 0,
        }),
      });

      expect(response.status).toBe(404);
    });

    it('should create a log with optional fields', async () => {
      const today = localToday(new Date());

      const response = await authRequest('/api/contract-logs', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          contractId: TEST_CONTRACT_ID,
          logType: 'TRANSFER',
          startDate: today,
          endDate: today,
          days: 0,
          reason: 'Transfer to another member',
          originalMemberId: TEST_MEMBER_ID,
        }),
      });

      expect(response.status).toBe(201);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.logType).toBe('TRANSFER');
      expect(data.data.originalMemberId).toBe(TEST_MEMBER_ID);
    });
  });

  describe('GET /api/contract-logs', () => {
    it('should list contract logs with pagination', async () => {
      const response = await authRequest('/api/contract-logs', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(Array.isArray(data.data)).toBe(true);
      expect(data).toHaveProperty('pagination');
      expect(data.data.length).toBeGreaterThanOrEqual(1);
    });

    it('should filter by contractId', async () => {
      const response = await authRequest(`/api/contract-logs?contractId=${TEST_CONTRACT_ID}`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.length).toBeGreaterThan(0);
      data.data.forEach((log: { contractId: string }) => {
        expect(log.contractId).toBe(TEST_CONTRACT_ID);
      });
      // every seeded log is on that contract, so only another id shows the filter is applied
      const other = await authRequest('/api/contract-logs?contractId=00000000-0000-4000-8000-999999999999', { token: authToken });
      expect((await other.json()).data).toEqual([]);
    });

    it('should filter by logType', async () => {
      const response = await authRequest('/api/contract-logs?logType=EXTEND', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.length).toBeGreaterThan(0);
      data.data.forEach((log: { logType: string }) => {
        expect(log.logType).toBe('EXTEND');
      });
    });
  });

  describe('GET /api/contract-logs/contract/:contractId', () => {
    it('should get logs for a specific contract', async () => {
      const response = await authRequest(`/api/contract-logs/contract/${TEST_CONTRACT_ID}`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(Array.isArray(data.data)).toBe(true);
      expect(data.data.length).toBeGreaterThanOrEqual(1);
    });

    it('should return 404 for non-existent contract', async () => {
      const response = await authRequest('/api/contract-logs/contract/00000000-0000-4000-8000-999999999999', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });

  describe('GET /api/contract-logs/:id', () => {
    it('should get a single log with joined data', async () => {
      const response = await authRequest(`/api/contract-logs/${fixtureLogId}`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.id).toBe(fixtureLogId);
      expect(data.data).toHaveProperty('contract');
      expect(data.data).toHaveProperty('member');
      expect(data.data.contract.id).toBe(TEST_CONTRACT_ID);
    });

    it('should return 404 for non-existent log', async () => {
      const response = await authRequest('/api/contract-logs/00000000-0000-4000-8000-999999999999', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });
});
