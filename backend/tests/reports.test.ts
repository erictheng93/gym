import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { eq, inArray, or } from 'drizzle-orm';
import { addDays, addMonths, localToday } from '../src/utils/report-dates.js';
import app from '../src/app.js';
import { db, payments, members, checkIns, contracts } from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  getAuthToken,
  authRequest,
  TEST_TENANT_ID,
  TEST_BRANCH_ID,
  TEST_BRANCH_B_ID,
  TEST_MEMBER_ID,
  TEST_MEMBER_B_ID,
  TEST_CONTRACT_ID,
  TEST_CONTRACT_B_ID,
  TEST_TENANT_B_ID,
  TEST_EMPLOYEE_ID,
} from './helpers.js';

// =============================================================================
// REPORTS API INTEGRATION TESTS
// =============================================================================

describe('Reports API', () => {
  let token: string;

  beforeAll(async () => {
    await createTestFixtures();
    token = await getAuthToken();
    // generateExcel lazy-loads exceljs on first use. That cold load (hundreds of
    // modules) takes ~1s on an idle machine but has exceeded the 30s test timeout
    // under heavy load, so pay it here instead of inside the first xlsx test.
    await import('exceljs');
  }, 120_000);

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  // ---------------------------------------------------------------------------
  // Authentication Tests
  // ---------------------------------------------------------------------------
  describe('Authentication', () => {
    it('should reject unauthenticated requests to branch-performance', async () => {
      const response = await app.request('/api/reports/branch-performance', {
        method: 'GET',
      });

      expect(response.status).toBe(401);
    });

    it('should reject unauthenticated requests to coach-performance', async () => {
      const response = await app.request('/api/reports/coach-performance', {
        method: 'GET',
      });

      expect(response.status).toBe(401);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/reports/branch-performance
  // ---------------------------------------------------------------------------
  describe('GET /api/reports/branch-performance', () => {
    it('should return branch performance report with default period', async () => {
      const response = await authRequest('/api/reports/branch-performance', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.period).toBeDefined();
      expect(data.period.current).toHaveProperty('start');
      expect(data.period.current).toHaveProperty('end');
      expect(data.period.previous).toHaveProperty('start');
      expect(data.period.previous).toHaveProperty('end');
      expect(data.summary).toBeDefined();
      expect(data.summary).toHaveProperty('total_revenue');
      expect(data.summary).toHaveProperty('total_revenue_growth');
      expect(data.summary).toHaveProperty('total_new_members');
      expect(data.summary).toHaveProperty('total_check_ins');
      expect(data.summary).toHaveProperty('total_active_contracts');
      expect(data.data).toBeDefined();
      expect(Array.isArray(data.data)).toBe(true);
      expect(data.ranking).toBeDefined();
      expect(data.ranking).toHaveProperty('by_revenue');
      expect(data.ranking).toHaveProperty('by_growth');
      expect(data.ranking).toHaveProperty('by_check_ins');
    });

    it('should support week period parameter', async () => {
      const response = await authRequest('/api/reports/branch-performance?period=week', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.period).toBeDefined();

      // Check period is approximately 7 days
      const start = new Date(data.period.current.start);
      const end = new Date(data.period.current.end);
      const diffDays = Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
      expect(diffDays).toBeLessThanOrEqual(8);
    });

    it('should support month period parameter', async () => {
      const response = await authRequest('/api/reports/branch-performance?period=month', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
    });

    it('should support year period parameter', async () => {
      const response = await authRequest('/api/reports/branch-performance?period=year', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
    });

    it('should support branchId filter', async () => {
      const response = await authRequest(`/api/reports/branch-performance?branchId=${TEST_BRANCH_ID}`, {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      // Should only contain data for the specified branch
      expect(data.data.map((branch: any) => branch.branch_id)).toEqual([TEST_BRANCH_ID]);
    });

    it("sums only this tenant's INCOME payments into branch revenue", async () => {
      const common = { paymentMethod: 'CASH' as const, paymentDate: new Date() };
      await db.insert(payments).values([
        { ...common, contractId: TEST_CONTRACT_ID, memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, amount: '1200.50', type: 'INCOME' },
        { ...common, contractId: TEST_CONTRACT_ID, memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, amount: '-200.00', type: 'REFUND' },
        { ...common, contractId: TEST_CONTRACT_B_ID, memberId: TEST_MEMBER_B_ID, branchId: TEST_BRANCH_B_ID, tenantId: TEST_TENANT_B_ID, amount: '9999.00', type: 'INCOME' },
      ]);

      try {
        const response = await authRequest('/api/reports/branch-performance', { method: 'GET', token });
        expect(response.status).toBe(200);
        const data = await response.json();

        expect(data.data.map((b: any) => b.branch_id)).toEqual([TEST_BRANCH_ID]);
        expect(data.data[0].current_period.revenue).toBe(1200.5);
        expect(data.summary.total_revenue).toBe(1200.5);
      } finally {
        await db.delete(payments).where(or(eq(payments.branchId, TEST_BRANCH_ID), eq(payments.branchId, TEST_BRANCH_B_ID)));
      }
    });

    it('should support branch_id filter (alternative param name)', async () => {
      const response = await authRequest(`/api/reports/branch-performance?branch_id=${TEST_BRANCH_ID}`, {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
    });

    it('should return data with rankings for each branch', async () => {
      const response = await authRequest('/api/reports/branch-performance', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);

      // Check ranking arrays
      expect(Array.isArray(data.ranking.by_revenue)).toBe(true);
      expect(Array.isArray(data.ranking.by_growth)).toBe(true);
      expect(Array.isArray(data.ranking.by_check_ins)).toBe(true);

      // Each ranking item should have required fields
      data.ranking.by_revenue.forEach((item: any) => {
        expect(item).toHaveProperty('branch_id');
        expect(item).toHaveProperty('branch_name');
        expect(item).toHaveProperty('value');
        expect(item).toHaveProperty('rank');
      });
    });

    it('should include growth calculations in response', async () => {
      const response = await authRequest('/api/reports/branch-performance', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);

      // Check that branch data includes growth info
      expect(data.data.length).toBeGreaterThan(0);
      {
        const branch = data.data[0];
        expect(branch).toHaveProperty('current_period');
        expect(branch).toHaveProperty('previous_period');
        expect(branch).toHaveProperty('growth');
        expect(branch.growth).toHaveProperty('revenue_change');
        expect(branch.growth).toHaveProperty('members_change');
        expect(branch.growth).toHaveProperty('check_ins_change');
      }
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/reports/branch-performance/export
  // ---------------------------------------------------------------------------
  describe('GET /api/reports/branch-performance/export', () => {
    it('should export branch performance as CSV by default', async () => {
      const response = await authRequest('/api/reports/branch-performance/export', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/csv');
      expect(response.headers.get('content-disposition')).toContain('attachment');
      expect(response.headers.get('content-disposition')).toContain('.csv');
    });

    it('should export branch performance as Excel when format=xlsx', async () => {
      const response = await authRequest('/api/reports/branch-performance/export?format=xlsx', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('spreadsheetml');
      expect(response.headers.get('content-disposition')).toContain('.xlsx');
      // .xlsx is a zip archive
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect(String.fromCharCode(bytes[0], bytes[1])).toBe('PK');
    });

    it('should export branch performance as Excel when format=excel', async () => {
      const response = await authRequest('/api/reports/branch-performance/export?format=excel', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('spreadsheetml');
    });

    it('should support period parameter in export', async () => {
      const response = await authRequest('/api/reports/branch-performance/export?period=week', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);
    });

    it('should support branchId filter in export', async () => {
      const response = await authRequest(`/api/reports/branch-performance/export?branchId=${TEST_BRANCH_ID}`, {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/reports/coach-performance
  // ---------------------------------------------------------------------------
  describe('GET /api/reports/coach-performance', () => {
    it('should return coach performance report with default period', async () => {
      const response = await authRequest('/api/reports/coach-performance', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.period).toBeDefined();
      expect(data.period).toHaveProperty('start_date');
      expect(data.period).toHaveProperty('end_date');
      expect(data.summary).toBeDefined();
      expect(data.summary).toHaveProperty('total_coaches');
      expect(data.summary).toHaveProperty('total_classes_taught');
      expect(data.summary).toHaveProperty('total_students');
      expect(data.summary).toHaveProperty('average_satisfaction');
      expect(data.data).toBeDefined();
      expect(Array.isArray(data.data)).toBe(true);
    });

    it('should support month period parameter', async () => {
      const response = await authRequest('/api/reports/coach-performance?period=month', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
    });

    it('should support quarter period parameter', async () => {
      const response = await authRequest('/api/reports/coach-performance?period=quarter', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);

      // Check period is approximately 3 months
      const start = new Date(data.period.start_date);
      const end = new Date(data.period.end_date);
      const diffMonths = (end.getFullYear() - start.getFullYear()) * 12 + (end.getMonth() - start.getMonth());
      expect(diffMonths).toBeGreaterThanOrEqual(2);
      expect(diffMonths).toBeLessThanOrEqual(4);
    });

    it('should support year period parameter', async () => {
      const response = await authRequest('/api/reports/coach-performance?period=year', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
    });

    it('should support branchId filter', async () => {
      const response = await authRequest(`/api/reports/coach-performance?branchId=${TEST_BRANCH_ID}`, {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
    });

    it('should support branch_id filter (alternative param name)', async () => {
      const response = await authRequest(`/api/reports/coach-performance?branch_id=${TEST_BRANCH_ID}`, {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
    });

    it('should include coach metrics in response data', async () => {
      // coachId bypasses the no-activity filter; the fixture coach has no classes/students
      const response = await authRequest(`/api/reports/coach-performance?coachId=${TEST_EMPLOYEE_ID}`, {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);

      expect(data.data.length).toBeGreaterThan(0);
      const coach = data.data[0];
      expect(coach).toHaveProperty('coach_id');
      expect(coach).toHaveProperty('coach_name');
      expect(coach).toHaveProperty('coach_code');
      expect(coach).toHaveProperty('branch_id');
      expect(coach).toHaveProperty('branch_name');
      expect(coach).toHaveProperty('job_title');
      expect(coach).toHaveProperty('metrics');
      expect(coach.metrics).toHaveProperty('classes_taught');
      expect(coach.metrics).toHaveProperty('total_students');
      expect(coach.metrics).toHaveProperty('satisfaction_rating');
      expect(coach.metrics).toHaveProperty('review_count');
      expect(coach.metrics).toHaveProperty('attendance_rate');
      expect(coach.metrics).toHaveProperty('notes_created');
      expect(coach.metrics).toHaveProperty('lesson_plans_created');
      expect(coach).toHaveProperty('details');
      expect(coach.details).toHaveProperty('classes_by_category');
    });

    it('should return numeric values for summary fields', async () => {
      const response = await authRequest('/api/reports/coach-performance', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);

      expect(typeof data.summary.total_coaches).toBe('number');
      expect(typeof data.summary.total_classes_taught).toBe('number');
      expect(typeof data.summary.total_students).toBe('number');
      expect(typeof data.summary.average_satisfaction).toBe('number');
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/reports/coach-performance/export
  // ---------------------------------------------------------------------------
  describe('GET /api/reports/coach-performance/export', () => {
    it('should export coach performance as CSV by default', async () => {
      const response = await authRequest('/api/reports/coach-performance/export', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/csv');
      expect(response.headers.get('content-disposition')).toContain('attachment');
      expect(response.headers.get('content-disposition')).toContain('.csv');
    });

    it('should export coach performance as Excel when format=xlsx', async () => {
      const response = await authRequest('/api/reports/coach-performance/export?format=xlsx', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('spreadsheetml');
      expect(response.headers.get('content-disposition')).toContain('.xlsx');
      // .xlsx is a zip archive
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect(String.fromCharCode(bytes[0], bytes[1])).toBe('PK');
    });

    it('should export coach performance as Excel when format=excel', async () => {
      const response = await authRequest('/api/reports/coach-performance/export?format=excel', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('spreadsheetml');
    });

    it('should support period parameter in export', async () => {
      const response = await authRequest('/api/reports/coach-performance/export?period=quarter', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);
    });

    it('should support branchId filter in export', async () => {
      const response = await authRequest(`/api/reports/coach-performance/export?branchId=${TEST_BRANCH_ID}`, {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);
    });
  });

  // ---------------------------------------------------------------------------
  // Existing Report Endpoints (Revenue, Member Growth, etc.)
  // ---------------------------------------------------------------------------
  describe('GET /api/reports/revenue', () => {
    it('should return revenue report', async () => {
      const response = await authRequest('/api/reports/revenue', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data).toBeDefined();
      expect(data.data).toHaveProperty('total');
      expect(data.data).toHaveProperty('byBranch');
      expect(data.data).toHaveProperty('byDay');
    });

    it('should support date range parameters', async () => {
      const startDate = '2024-01-01';
      const endDate = '2024-12-31';
      const response = await authRequest(`/api/reports/revenue?start_date=${startDate}&end_date=${endDate}`, {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
    });

    // Payments stored at Taiwan noon (as payments.ts does for back-dated rows):
    // the whole end day must count, and the day after must not.
    it('includes payments made during the end day and excludes the next day', async () => {
      const common = { paymentMethod: 'CASH' as const, contractId: TEST_CONTRACT_ID, memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, type: 'INCOME' as const };
      await db.insert(payments).values([
        { ...common, amount: '100', paymentDate: new Date('2025-03-01T12:00:00+08:00') },
        { ...common, amount: '250', paymentDate: new Date('2025-03-10T12:00:00+08:00') },
        { ...common, amount: '999', paymentDate: new Date('2025-03-11T12:00:00+08:00') },
      ]);

      try {
        const response = await authRequest('/api/reports/revenue?startDate=2025-03-01&endDate=2025-03-10', { method: 'GET', token });
        expect(response.status).toBe(200);
        const data = await response.json();
        expect(data.data.total).toBe(350);

        // A single-day window (the dashboard "today" card) is not empty
        const oneDay = await authRequest('/api/reports/revenue?startDate=2025-03-10&endDate=2025-03-10', { method: 'GET', token });
        expect((await oneDay.json()).data.total).toBe(250);

        // An impossible calendar day is a 400, not a failed ::date cast
        for (const path of ['/api/reports/revenue', '/api/reports/revenue/export']) {
          expect((await authRequest(`${path}?startDate=2026-02-30&endDate=2026-03-05`, { method: 'GET', token })).status).toBe(400);
        }

        const exportRes = await authRequest('/api/reports/revenue/export?startDate=2025-03-10&endDate=2025-03-10', { method: 'GET', token });
        expect(exportRes.status).toBe(200);
        expect(await exportRes.text()).toContain('250');
      } finally {
        await db.delete(payments).where(eq(payments.branchId, TEST_BRANCH_ID));
      }
    });

    it('rejects a malformed date with 400', async () => {
      const response = await authRequest('/api/reports/revenue?startDate=yesterday&endDate=2025-03-10', { method: 'GET', token });
      expect(response.status).toBe(400);
    });
  });

  describe('GET /api/reports/member-growth', () => {
    it('should return member growth report', async () => {
      const response = await authRequest('/api/reports/member-growth', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data).toBeDefined();
      expect(data.data).toHaveProperty('total');
      expect(data.data).toHaveProperty('byMonth');
    });

    it('counts members created inside a startDate/endDate window as newMembers (end day inclusive)', async () => {
      const base = { branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, status: 'ACTIVE' as const, joinDate: '2025-03-01' };
      const inserted = await db.insert(members).values([
        { ...base, fullName: 'Growth A', phone: '0911000001', memberCode: 'M-GROWTH-A', createdAt: new Date('2025-03-01T09:00:00+08:00') },
        { ...base, fullName: 'Growth B', phone: '0911000002', memberCode: 'M-GROWTH-B', createdAt: new Date('2025-03-10T20:00:00+08:00') },
        { ...base, fullName: 'Growth C', phone: '0911000003', memberCode: 'M-GROWTH-C', createdAt: new Date('2025-03-11T12:00:00+08:00') },
      ]).returning({ id: members.id });

      try {
        const response = await authRequest(`/api/reports/member-growth?branchId=${TEST_BRANCH_ID}&startDate=2025-03-01&endDate=2025-03-10`, { method: 'GET', token });
        expect(response.status).toBe(200);
        expect((await response.json()).data.newMembers).toBe(2);

        // Without a window newMembers is null (not a misleading 0)
        const noWindow = await authRequest('/api/reports/member-growth', { method: 'GET', token });
        expect((await noWindow.json()).data.newMembers).toBeNull();

        const half = await authRequest('/api/reports/member-growth?startDate=2025-03-01', { method: 'GET', token });
        expect(half.status).toBe(400);
      } finally {
        await db.delete(members).where(or(...inserted.map(m => eq(members.id, m.id))));
      }
    });

    it('should support months parameter', async () => {
      const response = await authRequest('/api/reports/member-growth?months=12', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
    });
  });

  describe('GET /api/reports/contract-expiry', () => {
    it('should return contract expiry report', async () => {
      const response = await authRequest('/api/reports/contract-expiry', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data).toBeDefined();
    });

    it('should support days parameter', async () => {
      const response = await authRequest('/api/reports/contract-expiry?days=60', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
    });
  });

  it('counts daysUntilExpiry in whole Taiwan days before 08:00', async () => {
    const today = localToday();
    const own = eq(contracts.id, TEST_CONTRACT_ID);
    const [before] = await db.select().from(contracts).where(own);
    await db.update(contracts).set({ status: 'ACTIVE', endDate: addDays(today, 5) }).where(own);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${today}T07:00:00+08:00`));
    try {
      const list = await (await authRequest('/api/reports/contract-expiry', { token })).json();
      expect(list.data.find((r: { id: string }) => r.id === TEST_CONTRACT_ID).daysUntilExpiry).toBe(5);
      const csv = await (await authRequest('/api/reports/contract-expiry/export', { token })).text();
      expect(csv.split('\r\n').find(line => line.includes(addDays(today, 5)))).toMatch(/,"?5"?,/);
    } finally {
      vi.useRealTimers();
      await db.update(contracts).set({ status: before.status, endDate: before.endDate }).where(own);
    }
  });

  describe('GET /api/reports/member-activity', () => {
    it('should return member activity report', async () => {
      const response = await authRequest('/api/reports/member-activity', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data).toBeDefined();
    });

    it('uses a startDate/endDate window instead of days when given (end day inclusive)', async () => {
      const base = { memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID };
      const inserted = await db.insert(checkIns).values([
        { ...base, checkInTime: new Date('2025-03-01T12:00:00+08:00') },
        { ...base, checkInTime: new Date('2025-03-10T18:00:00+08:00') },
        { ...base, checkInTime: new Date('2025-03-11T12:00:00+08:00') },
      ]).returning({ id: checkIns.id });

      try {
        const response = await authRequest(`/api/reports/member-activity?branchId=${TEST_BRANCH_ID}&startDate=2025-03-01&endDate=2025-03-10`, { method: 'GET', token });
        expect(response.status).toBe(200);
        expect((await response.json()).data.totalCheckIns).toBe(2);

        const bad = await authRequest('/api/reports/member-activity?startDate=2025-03-01&endDate=soon', { method: 'GET', token });
        expect(bad.status).toBe(400);
      } finally {
        await db.delete(checkIns).where(or(...inserted.map(r => eq(checkIns.id, r.id))));
      }
    });

    it('exports the same startDate/endDate window as the on-screen report (whole days, end day inclusive)', async () => {
      const base = { memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID };
      const inserted = await db.insert(checkIns).values([
        { ...base, checkInTime: new Date('2025-02-28T12:00:00+08:00') },
        { ...base, checkInTime: new Date('2025-03-01T12:00:00+08:00') },
        { ...base, checkInTime: new Date('2025-03-10T18:00:00+08:00') },
        { ...base, checkInTime: new Date('2025-03-11T12:00:00+08:00') },
      ]).returning({ id: checkIns.id });

      try {
        const window = `branchId=${TEST_BRANCH_ID}&startDate=2025-03-01&endDate=2025-03-10`;
        const response = await authRequest(`/api/reports/member-activity/export?${window}`, { method: 'GET', token });
        expect(response.status).toBe(200);
        const rows = (await response.text()).split(/\r?\n/).filter(line => /\d{4}-\d{2}-\d{2}/.test(line));
        expect(rows.map(line => line.match(/\d{4}-\d{2}-\d{2}/)![0])).toEqual(['2025-03-01', '2025-03-10']);

        const screen = await authRequest(`/api/reports/member-activity?${window}`, { method: 'GET', token });
        expect((await screen.json()).data.byDay.map((d: { date: string }) => d.date)).toEqual(['2025-03-01', '2025-03-10']);

        const bad = await authRequest('/api/reports/member-activity/export?startDate=2025-03-01&endDate=soon', { method: 'GET', token });
        expect(bad.status).toBe(400);
      } finally {
        await db.delete(checkIns).where(or(...inserted.map(r => eq(checkIns.id, r.id))));
      }
    });

    it('still exports by days when no window is given', async () => {
      const response = await authRequest('/api/reports/member-activity/export?days=7', { method: 'GET', token });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/csv');
    });

    it('should support days parameter', async () => {
      const response = await authRequest('/api/reports/member-activity?days=7', {
        method: 'GET',
        token,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // Taiwan calendar days (07:00+08:00 is still the previous day in UTC)
  // ---------------------------------------------------------------------------
  describe('Taiwan calendar days', () => {
    const today = localToday();
    const at = (day: string, time: string) => new Date(`${day}T${time}:00+08:00`);
    const payment = (paymentDate: Date, amount: string) => ({ paymentDate, amount, contractId: TEST_CONTRACT_ID,
      memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
      paymentMethod: 'CASH' as const, type: 'INCOME' as const, status: 'COMPLETED' as const });
    const get = async (path: string) => {
      const response = await authRequest(path, { method: 'GET', token });
      expect(response.status).toBe(200);
      return response;
    };

    it.each([
      ['month edge', `${today.slice(0, 7)}-01`],
      ['day edge', addDays(today, -40)],
    ])('buckets and filters 07:00 rows on the local day (%s)', async (_, day) => {
      const range = `startDate=${day}&endDate=${day}`;
      const month = day.slice(0, 7);
      const growth = async () => (await (await get(`/api/reports/member-growth?${range}`)).json()).data;
      const inMonth = (data: any) => data.byMonth.find((row: any) => row.month === month)?.count ?? 0;
      const [original] = await db.select({ createdAt: members.createdAt }).from(members).where(eq(members.id, TEST_MEMBER_ID));
      await db.update(members).set({ createdAt: at(addDays(day, -60), '12:00') }).where(eq(members.id, TEST_MEMBER_ID));
      const before = await growth();
      const [paid] = await db.insert(payments).values(payment(at(day, '07:00'), '123.00')).returning({ id: payments.id });
      const [entry] = await db.insert(checkIns).values({ memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, checkInTime: at(day, '07:00') }).returning({ id: checkIns.id });
      try {
        await db.update(members).set({ createdAt: at(day, '07:00') }).where(eq(members.id, TEST_MEMBER_ID));
        expect((await (await get(`/api/reports/revenue?${range}`)).json()).data).toMatchObject({ total: 123, byDay: [{ date: day, total: 123 }] });
        expect((await (await get(`/api/reports/member-activity?${range}`)).json()).data).toMatchObject({ totalCheckIns: 1, byDay: [{ date: day, count: 1 }] });
        expect(await (await get(`/api/reports/revenue/export?${range}`)).text()).toContain(day);
        expect(await (await get(`/api/reports/member-activity/export?${range}`)).text()).toContain(day);
        const after = await growth();
        expect(after.newMembers).toBe(before.newMembers + 1);
        expect(inMonth(after)).toBe(inMonth(before) + 1);
        expect(await (await get('/api/reports/member-growth/export')).text()).toContain(month);
      } finally {
        await db.delete(payments).where(eq(payments.id, paid.id));
        await db.delete(checkIns).where(eq(checkIns.id, entry.id));
        await db.update(members).set({ createdAt: original.createdAt }).where(eq(members.id, TEST_MEMBER_ID));
      }
    });

    it('compares contiguous calendar-day windows in branch performance', async () => {
      const startFor = (end: string, months: number) => addDays(addMonths(end, -months), 1);
      for (const [period, months] of [['month', 1], ['year', 12]] as const) {
        const start = startFor(today, months);
        const previousEnd = addDays(start, -1);
        const previousStart = startFor(previousEnd, months);
        const read = async () => (await get(`/api/reports/branch-performance?period=${period}&branchId=${TEST_BRANCH_ID}`)).json();
        const before = await read();
        const rows = await db.insert(payments).values([
          payment(at(previousStart, '00:30'), '1.00'), payment(at(previousEnd, '23:30'), '2.00'),
          payment(at(start, '00:30'), '4.00'), payment(at(today, '23:59'), '8.00'),
        ]).returning({ id: payments.id });
        try {
          const after = await read();
          expect(after.period).toEqual({ current: { start, end: today }, previous: { start: previousStart, end: previousEnd } });
          expect(after.data[0].current_period.revenue - before.data[0].current_period.revenue).toBe(12);
          expect(after.data[0].previous_period.revenue - before.data[0].previous_period.revenue).toBe(3);
        } finally {
          await db.delete(payments).where(inArray(payments.id, rows.map(row => row.id)));
        }
      }
      expect((await (await get('/api/reports/branch-performance?period=week')).json()).period).toEqual({
        current: { start: addDays(today, -6), end: today }, previous: { start: addDays(today, -13), end: addDays(today, -7) },
      });
    });
  });
});
