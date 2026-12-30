import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { eq, inArray, or } from 'drizzle-orm';
import { addDays, addMonths, localToday } from '../src/utils/report-dates.js';
import { createStaffSession } from '../src/auth/staff-session.js';
import app from '../src/app.js';
import { db, employeeBranches, employees, users, lessonPlans, payments, members, checkIns, contracts, branches, classes, classSessions, bookings, classReviews, coachMemberAssignments } from '../src/db/index.js';
import { invalidateTenantBranchesCache } from '../src/utils/tenant-cache.js';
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
  TEST_EMPLOYEE_B_ID,
  TEST_JOB_TITLE_ID,
  TEST_CLASS_ID,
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

  async function withSecondBranch(run: (id: string) => Promise<void>) {
    const [second] = await db.insert(branches).values({ name: 'Second Branch', code: 'REP2', tenantId: TEST_TENANT_ID }).returning({ id: branches.id });
    invalidateTenantBranchesCache(TEST_TENANT_ID);
    try {
      await run(second.id);
    } finally {
      await db.delete(branches).where(eq(branches.id, second.id));
      invalidateTenantBranchesCache(TEST_TENANT_ID);
    }
  }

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
    it('reports month totals, growth and rankings from known rows by default', async () => {
      const own = { paymentMethod: 'CASH' as const, contractId: TEST_CONTRACT_ID, memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID };
      await db.insert(payments).values([
        { ...own, amount: '300', paymentDate: new Date() },
        { ...own, amount: '100', paymentDate: new Date(`${addDays(localToday(), -40)}T12:00:00+08:00`) },
        { ...own, contractId: TEST_CONTRACT_B_ID, memberId: TEST_MEMBER_B_ID, branchId: TEST_BRANCH_B_ID, tenantId: TEST_TENANT_B_ID, amount: '9999', paymentDate: new Date() },
      ]);
      await db.insert(checkIns).values([
        { memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, checkInTime: new Date() },
        { memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, checkInTime: new Date() },
        { memberId: TEST_MEMBER_B_ID, branchId: TEST_BRANCH_B_ID, checkInTime: new Date() },
      ]);

      try {
        const response = await authRequest('/api/reports/branch-performance', { method: 'GET', token });
        expect(response.status).toBe(200);
        const data = await response.json();

        expect(data.summary).toEqual({ total_revenue: 300, total_revenue_growth: 200, total_new_members: 1, total_check_ins: 2, total_active_contracts: 1 });
        expect(data.data).toEqual([expect.objectContaining({
          branch_id: TEST_BRANCH_ID, rank: 1,
          current_period: { revenue: 300, new_members: 1, check_ins: 2, active_contracts: 1 },
          previous_period: { revenue: 100, new_members: 0, check_ins: 0 },
          growth: { revenue_change: 200, members_change: 100, check_ins_change: 100 },
        })]);
        const top = { branch_id: TEST_BRANCH_ID, branch_name: 'Test Branch', rank: 1 };
        expect(data.ranking).toEqual({ by_revenue: [{ ...top, value: 300 }], by_growth: [{ ...top, value: 200 }], by_check_ins: [{ ...top, value: 2 }] });
      } finally {
        await db.delete(payments).where(or(eq(payments.branchId, TEST_BRANCH_ID), eq(payments.branchId, TEST_BRANCH_B_ID)));
        await db.delete(checkIns).where(or(eq(checkIns.branchId, TEST_BRANCH_ID), eq(checkIns.branchId, TEST_BRANCH_B_ID)));
      }
    });

    it('narrows to one of the tenant branches with branchId or branch_id, never another tenant', async () => {
      await withSecondBranch(async (second) => {
        const ids = async (query: string) => {
          const response = await authRequest(`/api/reports/branch-performance${query}`, { method: 'GET', token });
          expect(response.status).toBe(200);
          return (await response.json()).data.map((b: any) => b.branch_id).sort();
        };
        expect(await ids('')).toEqual([TEST_BRANCH_ID, second].sort());
        expect(await ids(`?branchId=${TEST_BRANCH_ID}`)).toEqual([TEST_BRANCH_ID]);
        expect(await ids(`?branch_id=${second}`)).toEqual([second]);
        expect(await ids(`?branchId=${TEST_BRANCH_B_ID}`)).toEqual([]);
      });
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
      const csv = await response.text();
      expect(csv).toContain('Test Branch');
      expect(csv).not.toContain('Other Branch');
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

    it('applies the period and branchId to the exported rows', async () => {
      const [paid] = await db.insert(payments).values({ paymentMethod: 'CASH', contractId: TEST_CONTRACT_ID, memberId: TEST_MEMBER_ID,
        branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, amount: '4321', paymentDate: new Date(`${addDays(localToday(), -20)}T12:00:00+08:00`) })
        .returning({ id: payments.id });
      try {
        await withSecondBranch(async (second) => {
          const csv = async (query: string) => (await authRequest(`/api/reports/branch-performance/export?${query}`, { method: 'GET', token })).text();
          const month = await csv(`period=month&branchId=${TEST_BRANCH_ID}`);
          expect(month).toContain('4321');
          expect(month).not.toContain('Second Branch');
          expect(await csv(`period=week&branchId=${TEST_BRANCH_ID}`)).not.toContain('4321');
          const other = await csv(`branchId=${second}`);
          expect(other).toContain('Second Branch');
          expect(other).not.toContain('Test Branch');
        });
      } finally {
        await db.delete(payments).where(eq(payments.id, paid.id));
      }
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/reports/coach-performance (+ /export)
  // ---------------------------------------------------------------------------
  describe('GET /api/reports/coach-performance', () => {
    const classB = '00000000-0000-4000-8000-0000000000e1';
    const sessionIds: string[] = [];

    beforeAll(async () => {
      await db.insert(classes).values({ id: classB, name: 'Other Class', category: 'YOGA', durationMinutes: 60, maxCapacity: 20,
        instructorId: TEST_EMPLOYEE_B_ID, branchId: TEST_BRANCH_B_ID });
      const session = (classId: string, instructorId: string, branchId: string, monthsAgo: number) => ({
        classId, instructorId, branchId, sessionDate: addMonths(localToday(), -monthsAgo), startTime: '07:00', endTime: '08:00',
        maxCapacity: 20, sessionStatus: 'COMPLETED' as const,
      });
      const rows = await db.insert(classSessions).values([
        session(TEST_CLASS_ID, TEST_EMPLOYEE_ID, TEST_BRANCH_ID, 0),
        session(TEST_CLASS_ID, TEST_EMPLOYEE_ID, TEST_BRANCH_ID, 2),
        session(TEST_CLASS_ID, TEST_EMPLOYEE_ID, TEST_BRANCH_ID, 6),
        session(classB, TEST_EMPLOYEE_B_ID, TEST_BRANCH_B_ID, 0),
        { ...session(TEST_CLASS_ID, TEST_EMPLOYEE_ID, TEST_BRANCH_ID, 0), startTime: '09:00', endTime: '10:00', sessionStatus: 'CANCELLED' as const },
      ]).returning({ id: classSessions.id });
      sessionIds.push(...rows.map(row => row.id));
      await db.insert(bookings).values([
        { sessionId: sessionIds[0]!, memberId: TEST_MEMBER_ID, bookingStatus: 'ATTENDED' },
        { sessionId: sessionIds[1]!, memberId: TEST_MEMBER_ID, bookingStatus: 'NO_SHOW' },
      ]);
      await db.insert(classReviews).values({ memberId: TEST_MEMBER_ID, coachId: TEST_EMPLOYEE_ID, rating: 4, tenantId: TEST_TENANT_ID });
      await db.insert(coachMemberAssignments).values({ coachId: TEST_EMPLOYEE_ID, memberId: TEST_MEMBER_ID, tenantId: TEST_TENANT_ID });
    });

    afterAll(async () => {
      await db.delete(coachMemberAssignments).where(eq(coachMemberAssignments.coachId, TEST_EMPLOYEE_ID));
      await db.delete(classReviews).where(eq(classReviews.coachId, TEST_EMPLOYEE_ID));
      await db.delete(classSessions).where(inArray(classSessions.id, sessionIds));
      await db.delete(classes).where(eq(classes.id, classB));
    });

    const report = async (query = '') => {
      const response = await authRequest(`/api/reports/coach-performance${query}`, { method: 'GET', token });
      expect(response.status).toBe(200);
      return response.json();
    };

    it("computes each coach's metrics from this tenant's activity, for the last month by default", async () => {
      const data = await report();
      expect(data.summary).toEqual({ total_coaches: 1, total_classes_taught: 1, total_students: 1, average_satisfaction: 4 });
      expect(data.data).toEqual([expect.objectContaining({
        coach_id: TEST_EMPLOYEE_ID, coach_name: 'Test Admin', coach_code: 'EMP001', branch_id: TEST_BRANCH_ID,
        branch_name: 'Test Branch', job_title: 'Admin',
        metrics: { classes_taught: 1, total_students: 1, satisfaction_rating: 4, review_count: 1, renewal_rate: null,
          attendance_rate: 100, notes_created: 0, lesson_plans_created: 0 },
        details: { classes_by_category: [{ category: 'YOGA', count: 1 }] },
      })]);
    });

    it.each([['month', 1, 100], ['quarter', 2, 50], ['year', 3, 50]])('counts the %s window', async (period, classesTaught, attendance) => {
      const data = await report(`?period=${period}`);
      expect(data.summary.total_classes_taught).toBe(classesTaught);
      expect(data.data[0].metrics.attendance_rate).toBe(attendance);
    });

    it('filters by branchId or branch_id and never shows another tenant', async () => {
      await withSecondBranch(async (second) => {
        for (const query of [`?branchId=${second}`, `?branch_id=${second}`, `?branchId=${TEST_BRANCH_B_ID}`, `?coachId=${TEST_EMPLOYEE_B_ID}`]) {
          expect((await report(query)).data, query).toEqual([]);
        }
        expect((await report(`?branch_id=${TEST_BRANCH_ID}`)).data).toHaveLength(1);
      });
    });

    it.each(['', '/export'])('counts only completed visits for a branch manager in coach-performance%s', async suffix => {
      await withSecondBranch(async second => {
        const tenantId = TEST_TENANT_ID;
        const [manager] = await db.insert(employees).values({ tenantId, branchId: second, jobTitleId: TEST_JOB_TITLE_ID,
          employeeCode: 'REP2', fullName: 'Manager', employmentType: 'FULL_TIME', hireDate: localToday() }).returning();
        const [user] = await db.insert(users).values({ tenantId, employeeId: manager.id, role: 'manager', email: 'reports@gym.test' }).returning();
        const [course] = await db.insert(classes).values({ branchId: second, name: 'Visit', maxCapacity: 4 }).returning();
        const visit = { branchId: second, classId: course.id, instructorId: TEST_EMPLOYEE_ID, maxCapacity: 4,
          startTime: '12:00', endTime: '13:00', sessionDate: localToday(), sessionStatus: 'COMPLETED' as const };
        const [plan] = await db.insert(lessonPlans).values({ tenantId, coachId: TEST_EMPLOYEE_ID, title: 'Home' }).returning();
        const [link] = await db.insert(employeeBranches).values({ employeeId: TEST_EMPLOYEE_ID, tenantId, otherBranchId: second, canTeach: true }).returning();
        const get = async () => {
          const response = await authRequest('/api/reports/coach-performance' + suffix, { token: (await createStaffSession(user))!.token });
          expect(response.status).toBe(200);
          return suffix ? (await response.text()).replaceAll('"', '') : (await response.json()).data;
        };
        try {
          await db.insert(classSessions).values([{ ...visit, sessionDate: addMonths(localToday(), -3) },
            { ...visit, startTime: '14:00', endTime: '15:00', sessionStatus: 'CANCELLED' }]);
          if (suffix) expect(await get()).not.toContain('Test Admin');
          else expect(await get()).toEqual([]);
          await db.insert(classSessions).values(visit);
          await db.delete(employeeBranches).where(eq(employeeBranches.id, link.id));
          if (suffix) expect(await get()).toContain('Test Admin,EMP001,Test Branch,1,0');
          else expect(await get()).toMatchObject([{ coach_id: TEST_EMPLOYEE_ID, metrics: { classes_taught: 1, lesson_plans_created: 0 } }]);
          await db.update(employees).set({ branchId: TEST_BRANCH_ID }).where(eq(employees.id, manager.id));
          if (suffix) expect(await get()).toContain('Test Admin,EMP001,Test Branch,1,1');
          else expect(await get()).toMatchObject([{ coach_id: TEST_EMPLOYEE_ID, metrics: { classes_taught: 1, lesson_plans_created: 1 } }]);
        } finally {
          await db.delete(employeeBranches).where(eq(employeeBranches.id, link.id));
          await db.delete(lessonPlans).where(eq(lessonPlans.id, plan.id));
          await db.delete(classes).where(eq(classes.id, course.id));
          await db.delete(users).where(eq(users.id, user.id));
          await db.delete(employees).where(eq(employees.id, manager.id));
        }
      });
    });

    it('exports the same coaches and window as CSV', async () => {
      const response = await authRequest('/api/reports/coach-performance/export?period=quarter', { method: 'GET', token });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/csv');
      expect(response.headers.get('content-disposition')).toMatch(/attachment.*\.csv/);
      const lines = (await response.text()).trim().split(/\r?\n/);
      expect(lines).toHaveLength(2);
      expect(lines[1]!.replaceAll('"', '')).toBe('Test Admin,EMP001,Test Branch,2,1,4,1,50.0%');

      await withSecondBranch(async (second) => {
        const empty = await authRequest(`/api/reports/coach-performance/export?branchId=${second}`, { method: 'GET', token });
        expect(await empty.text()).not.toContain('Test Admin');
      });
    });

    it.each(['xlsx', 'excel'])('exports coach performance as Excel when format=%s', async (format) => {
      const response = await authRequest(`/api/reports/coach-performance/export?format=${format}`, { method: 'GET', token });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('spreadsheetml');
      expect(response.headers.get('content-disposition')).toContain('.xlsx');
      // .xlsx is a zip archive
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect(String.fromCharCode(bytes[0], bytes[1])).toBe('PK');
    });
  });

  // ---------------------------------------------------------------------------
  // Existing Report Endpoints (Revenue, Member Growth, etc.)
  // ---------------------------------------------------------------------------
  describe('GET /api/reports/revenue', () => {
    it("reports only this tenant's completed income by branch and day, with snake_case dates too", async () => {
      const own = { paymentMethod: 'CASH' as const, contractId: TEST_CONTRACT_ID, memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID };
      const at = new Date('2024-06-15T12:00:00+08:00');
      await db.insert(payments).values([
        { ...own, amount: '500', paymentDate: at },
        { ...own, amount: '70', paymentDate: at, status: 'PENDING' },
        { ...own, amount: '80', paymentDate: at, type: 'REFUND' },
        { ...own, contractId: TEST_CONTRACT_B_ID, memberId: TEST_MEMBER_B_ID, branchId: TEST_BRANCH_B_ID, tenantId: TEST_TENANT_B_ID, amount: '9999', paymentDate: at },
      ]);

      try {
        const response = await authRequest('/api/reports/revenue?start_date=2024-01-01&end_date=2024-12-31', { method: 'GET', token });
        expect(response.status).toBe(200);
        expect((await response.json()).data).toEqual({
          total: 500,
          byBranch: [{ branchId: TEST_BRANCH_ID, branchName: 'Test Branch', total: 500 }],
          byDay: [{ date: '2024-06-15', total: 500 }],
        });
      } finally {
        await db.delete(payments).where(or(eq(payments.branchId, TEST_BRANCH_ID), eq(payments.branchId, TEST_BRANCH_B_ID)));
      }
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
    it('counts active members and new ones by month, for this tenant only', async () => {
      const response = await authRequest('/api/reports/member-growth', { method: 'GET', token });
      expect(response.status).toBe(200);
      expect((await response.json()).data).toEqual({ total: 1, newMembers: null, byMonth: [{ month: localToday().slice(0, 7), count: 1 }] });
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

    it('widens byMonth with the months parameter (6 by default)', async () => {
      const day = addMonths(localToday(), -8);
      const [old] = await db.insert(members).values({ branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, status: 'ACTIVE', joinDate: day,
        fullName: 'Old Member', phone: '0911000004', memberCode: 'M-GROWTH-OLD', createdAt: new Date(`${day}T12:00:00+08:00`) })
        .returning({ id: members.id });
      try {
        const months = async (query: string) => (await (await authRequest(`/api/reports/member-growth${query}`, { method: 'GET', token })).json())
          .data.byMonth.map((row: { month: string }) => row.month);
        expect(await months('')).not.toContain(day.slice(0, 7));
        expect(await months('?months=12')).toContain(day.slice(0, 7));
      } finally {
        await db.delete(members).where(eq(members.id, old.id));
      }
    });
  });

  it("lists this tenant's contracts ending within `days` (30 by default)", async () => {
    const own = or(eq(contracts.id, TEST_CONTRACT_ID), eq(contracts.id, TEST_CONTRACT_B_ID))!;
    const rows = await db.select().from(contracts).where(own);
    await db.update(contracts).set({ endDate: addDays(localToday(), 45) }).where(own);
    try {
      const ids = async (query: string) => (await (await authRequest(`/api/reports/contract-expiry${query}`, { method: 'GET', token })).json())
        .data.map((r: { id: string }) => r.id);
      expect(await ids('')).toEqual([]);
      expect(await ids('?days=60')).toEqual([TEST_CONTRACT_ID]);
    } finally {
      for (const row of rows) await db.update(contracts).set({ endDate: row.endDate }).where(eq(contracts.id, row.id));
    }
  });

  it('counts daysUntilExpiry in whole Taiwan days before 08:00', async () => {
    const today = localToday();
    const own = eq(contracts.id, TEST_CONTRACT_ID);
    const [before] = await db.select().from(contracts).where(own);
    await db.update(contracts).set({ status: 'ACTIVE', endDate: addDays(today, 5) }).where(own);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${today}T07:00:00+08:00`));
    try {
      // Its own session: this clock would cut the shared one to end at 15:00, failing every later test in the afternoon
      const token = await getAuthToken();
      const list = await (await authRequest('/api/reports/contract-expiry', { token })).json();
      expect(list.data.find((r: { id: string }) => r.id === TEST_CONTRACT_ID)).toMatchObject({ daysUntilExpiry: 5, planType: 'TIME_BASED' });
      const csv = await (await authRequest('/api/reports/contract-expiry/export', { token })).text();
      expect(csv.split('\r\n').find(line => line.includes(addDays(today, 5)))).toMatch(/,"?5"?,/);
    } finally {
      vi.useRealTimers();
      await db.update(contracts).set({ status: before.status, endDate: before.endDate }).where(own);
    }
  });

  describe('GET /api/reports/member-activity', () => {
    it("counts this tenant's check-ins of the last `days` (30 by default), on screen and in the export", async () => {
      const midnight = (daysAgo: number) => new Date(`${addDays(localToday(), -daysAgo)}T00:00:00+08:00`);
      const inserted = await db.insert(checkIns).values([
        { memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, checkInTime: midnight(0) },
        { memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, checkInTime: midnight(10) },
        { memberId: TEST_MEMBER_B_ID, branchId: TEST_BRANCH_B_ID, checkInTime: midnight(0) },
      ]).returning({ id: checkIns.id });
      try {
        const read = async (query: string) => (await (await authRequest(`/api/reports/member-activity${query}`, { method: 'GET', token })).json()).data;
        expect(await read('')).toMatchObject({ totalCheckIns: 2,
          byBranch: [{ branchId: TEST_BRANCH_ID, branchName: 'Test Branch', checkInCount: 2, uniqueMembers: 1 }] });
        expect((await read('?days=7')).totalCheckIns).toBe(1);

        const exported = await authRequest('/api/reports/member-activity/export?days=7', { method: 'GET', token });
        expect(exported.headers.get('content-type')).toContain('text/csv');
        expect((await exported.text()).match(/\d{4}-\d{2}-\d{2}/g)).toEqual([localToday()]);
      } finally {
        await db.delete(checkIns).where(or(...inserted.map(r => eq(checkIns.id, r.id))));
      }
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
