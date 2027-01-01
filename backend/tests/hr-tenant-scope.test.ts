import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, or } from 'drizzle-orm';
import {
  db, users, employees, shiftSchedules, attendances, leaveRequests, salaryRecords, promotionRecords, performanceReviews, kpiTemplates,
} from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  getAuthToken,
  TEST_USER_ID, TEST_JOB_TITLE_ID, TEST_TENANT_ID,
  TEST_BRANCH_ID,
  TEST_EMPLOYEE_ID,
  TEST_TENANT_B_ID,
  TEST_BRANCH_B_ID,
  TEST_EMPLOYEE_B_ID,
  TEST_JOB_TITLE_B_ID,
} from './helpers.js';

// /api/payroll and /api/performance had no tenant filter at all: generate
// created salary rows for every tenant's ACTIVE employees, and every id-based
// route read or wrote any tenant's rows.

const PERIOD = localToday().slice(0, 7);
const ACTOR = randomUUID();
const SALARY_B_ID = '00000000-0000-4000-8000-0000000000d1';
const PROMOTION_B_ID = '00000000-0000-4000-8000-0000000000d2';
const REVIEW_B_ID = '00000000-0000-4000-8000-0000000000d3';
const TEMPLATE_B_ID = '00000000-0000-4000-8000-0000000000d4';

describe('HR routes are scoped to the caller tenant', () => {
  let token: string;
  const send = (path: string, method = 'GET', body?: unknown) => authRequest(path, {
    method,
    token,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const cleanupPayrollState = async () => {
    await db.delete(salaryRecords).where(inArray(salaryRecords.employeeId, [TEST_EMPLOYEE_ID, ACTOR]));
    await db.delete(attendances).where(inArray(attendances.employeeId, [TEST_EMPLOYEE_ID, ACTOR]));
    await db.delete(leaveRequests).where(inArray(leaveRequests.employeeId, [TEST_EMPLOYEE_ID, ACTOR]));
  };

  beforeAll(async () => {
    await createTestFixtures();
    await db.insert(employees).values({ id: ACTOR, fullName: '薪資複核人', employeeCode: 'PAYROLL-TEST', hireDate: localToday(), branchId: TEST_BRANCH_ID, jobTitleId: TEST_JOB_TITLE_ID, status: 'ACTIVE', employmentType: 'FULL_TIME', tenantId: TEST_TENANT_ID });
    await db.update(users).set({ employeeId: ACTOR }).where(eq(users.id, TEST_USER_ID));
    token = await getAuthToken();

    await db.update(employees).set({ basicSalary: '48000', hireDate: '2020-01-01' }).where(eq(employees.id, TEST_EMPLOYEE_ID));
    await db.update(employees).set({ basicSalary: '99999' }).where(eq(employees.id, TEST_EMPLOYEE_B_ID));

    await db.insert(salaryRecords).values({
      id: SALARY_B_ID,
      employeeId: TEST_EMPLOYEE_B_ID,
      branchId: TEST_BRANCH_B_ID,
      period: '2098-12',
      baseSalary: '99999',
      netSalary: '99999',
      status: 'PENDING',
      tenantId: TEST_TENANT_B_ID,
    }).onConflictDoNothing();
    await db.insert(promotionRecords).values({
      id: PROMOTION_B_ID,
      employeeId: TEST_EMPLOYEE_B_ID,
      type: 'PROMOTION',
      effectiveDate: '2098-12-01',
      tenantId: TEST_TENANT_B_ID,
    }).onConflictDoNothing();
    await db.insert(performanceReviews).values({
      id: REVIEW_B_ID,
      employeeId: TEST_EMPLOYEE_B_ID,
      reviewPeriod: '2098-Q4',
      status: 'SUBMITTED',
      overallScore: '95',
      tenantId: TEST_TENANT_B_ID,
    }).onConflictDoNothing();
    await db.insert(kpiTemplates).values({
      id: TEMPLATE_B_ID,
      name: 'B template',
      reviewType: 'QUARTERLY',
      kpis: [{ id: 'k', name: 'secret' }],
      jobTitleId: TEST_JOB_TITLE_B_ID,
      tenantId: TEST_TENANT_B_ID,
    }).onConflictDoNothing();
  });

  afterAll(async () => {
    const ids = [TEST_EMPLOYEE_ID, TEST_EMPLOYEE_B_ID, ACTOR];
    await db.delete(attendances).where(inArray(attendances.employeeId, ids));
    await db.delete(leaveRequests).where(inArray(leaveRequests.employeeId, ids));
    await db.delete(salaryRecords).where(inArray(salaryRecords.employeeId, ids));
    await db.delete(promotionRecords).where(inArray(promotionRecords.employeeId, ids));
    await db.delete(performanceReviews).where(inArray(performanceReviews.employeeId, ids));
    await db.delete(kpiTemplates).where(or(
      inArray(kpiTemplates.tenantId, [TEST_TENANT_ID, TEST_TENANT_B_ID]),
      inArray(kpiTemplates.createdBy, ids),
    ));
    await db.update(users).set({ employeeId: TEST_EMPLOYEE_ID }).where(eq(users.id, TEST_USER_ID));
    await db.delete(employees).where(eq(employees.id, ACTOR));
    await cleanupTestFixtures();
  });

  describe('POST /api/payroll/generate', () => {
    it('rejects a branch_id of another tenant and creates nothing', async () => {
      const res = await send('/api/payroll/generate', 'POST', { period: PERIOD, branch_id: TEST_BRANCH_B_ID });
      expect(res.status).toBe(400);
      const rows = await db.select().from(salaryRecords).where(and(eq(salaryRecords.period, PERIOD), inArray(salaryRecords.tenantId, [TEST_TENANT_ID, TEST_TENANT_B_ID])));
      expect(rows).toHaveLength(0);
    });

    it('rejects employee_ids of another tenant and creates nothing', async () => {
      const res = await send('/api/payroll/generate', 'POST', { period: PERIOD, employee_ids: [TEST_EMPLOYEE_ID, TEST_EMPLOYEE_B_ID] });
      expect(res.status).toBe(400);
      const rows = await db.select().from(salaryRecords).where(and(eq(salaryRecords.period, PERIOD), inArray(salaryRecords.tenantId, [TEST_TENANT_ID, TEST_TENANT_B_ID])));
      expect(rows).toHaveLength(0);
    });

    it('without filters generates only for this tenant employees', async () => {
      try {
        await db.insert(attendances).values({ employeeId: TEST_EMPLOYEE_ID, branchId: TEST_BRANCH_ID,
          checkIn: new Date(`${PERIOD}-02T09:00:00+08:00`), checkOut: new Date(`${PERIOD}-02T17:00:00+08:00`) });
        await db.insert(leaveRequests).values({ employeeId: TEST_EMPLOYEE_ID, leaveType: 'SICK', leaveStatus: 'APPROVED',
          startDate: new Date(`${addDays(PERIOD + '-01', -1)}T00:00:00+08:00`), endDate: new Date(`${PERIOD}-02T00:00:00+08:00`) });
        const res = await send('/api/payroll/generate', 'POST', { period: PERIOD });
        expect(res.status).toBe(200);

        const rows = await db.select().from(salaryRecords).where(and(eq(salaryRecords.period, PERIOD), inArray(salaryRecords.tenantId, [TEST_TENANT_ID, TEST_TENANT_B_ID])));
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.every(r => r.branchId === TEST_BRANCH_ID && r.tenantId === TEST_TENANT_ID)).toBe(true);
        expect(rows.some(r => r.employeeId === TEST_EMPLOYEE_B_ID)).toBe(false);

        const mine = rows.find(r => r.employeeId === TEST_EMPLOYEE_ID)!;
        expect(mine).toMatchObject({ workDays: 1, leaveDays: { sick: 2 } });
        expect(mine).toMatchObject({ overtimePay: '0.00', netSalary: '48000.00' });
      } finally {
        await cleanupPayrollState();
      }
    });

    it('refreshes attendance only, preserving manual amounts', async () => {
      let shiftId: string | undefined;
      try {
        await db.insert(attendances).values({ employeeId: TEST_EMPLOYEE_ID, branchId: TEST_BRANCH_ID,
          checkIn: new Date(`${PERIOD}-02T09:00:00+08:00`), checkOut: new Date(`${PERIOD}-02T17:00:00+08:00`) });
        expect((await send('/api/payroll/generate', 'POST', { period: PERIOD, employee_ids: [TEST_EMPLOYEE_ID] })).status).toBe(200);
        const [shift] = await db.insert(shiftSchedules).values({ name: 'Payroll regular', branchId: TEST_BRANCH_ID,
          tenantId: TEST_TENANT_ID, isDefault: true, startTime: '09:00', endTime: '17:00', overtimeStartAfter: '17:00',
          // The 2nd of the month can be a weekend
          applicableDays: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'] })
          .returning({ id: shiftSchedules.id });
        shiftId = shift.id;
        const [mine] = await db.select().from(salaryRecords).where(eq(salaryRecords.employeeId, TEST_EMPLOYEE_ID));
        const url = `/api/payroll/salary-records/${mine.id}`;
        const refresh = () => send('/api/payroll/generate', 'POST', { period: PERIOD, employee_ids: [TEST_EMPLOYEE_ID] });
        const detail = async () => (await (await send(url)).json()).data;

        expect((await send('/api/payroll/generate', 'POST', { period: PERIOD, employee_ids: [TEST_EMPLOYEE_ID], overtime_rate: 200 })).status).toBe(400);
        expect((await send(url, 'PATCH', { overtime_pay: 275, commission: 300, bonus: 600, deductions: 100 })).status).toBe(200);
        await db.update(attendances).set({ checkOut: new Date(`${PERIOD}-02T18:30:00+08:00`) }).where(eq(attendances.employeeId, TEST_EMPLOYEE_ID));
        expect((await (await refresh()).json()).data).toEqual({ generated: 0, recalculated: 1, skipped: 0 });
        expect(await detail()).toMatchObject({ overtime_hours: 1.5, overtime_pay: 275, net_salary: 49075 });
        const [punch] = await db.select().from(attendances).where(eq(attendances.employeeId, TEST_EMPLOYEE_ID));
        expect((await send('/api/attendances/' + punch.id, 'PATCH', { corrected_check_out: `${PERIOD}-02T19:00:00+08:00` })).status).toBe(200);
        expect((await refresh()).status).toBe(200);
        expect(await detail()).toMatchObject({ overtime_hours: 2, overtime_pay: 275, commission: 300, bonus: 600, deductions: 100, net_salary: 49075 });
        for (const status of ['APPROVED','PAID'] as const) {
          await db.update(salaryRecords).set({ status }).where(eq(salaryRecords.id, mine.id));
          expect((await (await refresh()).json()).data.skipped).toBe(1);
          expect(await detail()).toMatchObject({ overtime_hours: 2, overtime_pay: 275, net_salary: 49075 });
        }
      } finally {
        if (shiftId) await db.delete(shiftSchedules).where(eq(shiftSchedules.id, shiftId));
        await cleanupPayrollState();
      }
    });

    it('preserves externally calculated overtime pay, including on unrelated edits', async () => {
      const [mine] = await db.insert(salaryRecords).values({
        employeeId: TEST_EMPLOYEE_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
        period: PERIOD, baseSalary: '48000', overtimeHours: '2', overtimePay: '275', netSalary: '48275', status: 'PENDING',
      }).returning();
      try {
        const url = `/api/payroll/salary-records/${mine.id}`;
        expect((await send(url, 'PATCH', { overtime_hours: 10 })).status).toBe(400);
        const res = await send(url, 'PATCH', { overtime_pay: 2800 });
        expect(res.status).toBe(200);

        const [after] = await db.select().from(salaryRecords).where(eq(salaryRecords.id, mine.id));
        expect(Number(after.overtimeHours)).toBe(2);
        expect(Number(after.overtimePay)).toBe(2800);
        expect(Number(after.netSalary)).toBe(50800);
        expect((await send(url, 'PATCH', { notes: '覆核' })).status).toBe(200);
        const [saved] = await db.select().from(salaryRecords).where(eq(salaryRecords.id, mine.id));
        expect(Number(saved.overtimePay)).toBe(2800);
      } finally {
        await db.delete(salaryRecords).where(eq(salaryRecords.id, mine.id));
      }
    });
  });

  describe('salary records of another tenant', () => {
    it('are not listed or exported', async () => {
      const [mine] = await db.insert(salaryRecords).values({
        employeeId: TEST_EMPLOYEE_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
        period: PERIOD, baseSalary: '48000', netSalary: '48000', leaveDays: { sick: 2 }, status: 'PENDING',
      }).returning();
      try {
        const list = await (await send('/api/payroll/salary-records?limit=100')).json();
        expect(list.data.map((r: { id: string }) => r.id)).not.toContain(SALARY_B_ID);
        expect(list.data.every((r: { employee_id: string }) => r.employee_id !== TEST_EMPLOYEE_B_ID)).toBe(true);

        const csv = await (await send('/api/payroll/export')).text();
        expect(csv).not.toContain('Other Employee');
        expect(csv).toContain('病假 2 天');
        const excel = await send('/api/payroll/export?format=xlsx');
        expect(excel.status).toBe(200);
        const { default: ExcelJS } = await import('exceljs');
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(await excel.arrayBuffer());
        expect(JSON.stringify(workbook.worksheets[0]?.getSheetValues())).toContain('病假 2 天');
      } finally {
        await db.delete(salaryRecords).where(eq(salaryRecords.id, mine.id));
      }
    });

    it.each([
      ['GET', ''],
      ['PATCH', ''],
      ['POST', '/approve'],
      ['POST', '/pay'],
    ])('%s /salary-records/:id%s returns the same 404 as a random id', async (method, suffix) => {
      const body = method === 'PATCH' ? { bonus: 1 } : undefined;
      const foreign = await send(`/api/payroll/salary-records/${SALARY_B_ID}${suffix}`, method, body);
      const missing = await send(`/api/payroll/salary-records/${randomUUID()}${suffix}`, method, body);
      expect(missing.status).toBe(404);
      expect(foreign.status).toBe(404);
      expect(await foreign.json()).toEqual(await missing.json());
    });

    it('batch-approve ignores them', async () => {
      const res = await send('/api/payroll/batch-approve', 'POST', { ids: [SALARY_B_ID] });
      expect((await res.json()).data.approved_count).toBe(0);

      const [row] = await db.select().from(salaryRecords).where(eq(salaryRecords.id, SALARY_B_ID));
      expect(row.status).toBe('PENDING');
      expect(row.bonus).toBe('0.00');
    });
  });

  describe('promotions', () => {
    it('does not list another tenant promotion', async () => {
      const list = await (await send('/api/payroll/promotions?limit=100')).json();
      expect(list.data.map((r: { id: string }) => r.id)).not.toContain(PROMOTION_B_ID);
    });

    it('cannot promote another tenant employee', async () => {
      const res = await send('/api/payroll/promotions', 'POST', { employee_id: TEST_EMPLOYEE_B_ID, type: 'PROMOTION', effective_date: '2000-01-01', new_base_salary: 1 });
      expect(res.status).toBe(404);
      const [emp] = await db.select().from(employees).where(eq(employees.id, TEST_EMPLOYEE_B_ID));
      expect(emp.basicSalary).toBe('99999.00');
    });

    it('cannot transfer an employee to another tenant branch', async () => {
      const res = await send('/api/payroll/promotions', 'POST', { employee_id: TEST_EMPLOYEE_ID, type: 'TRANSFER', effective_date: '2000-01-01', to_branch_id: TEST_BRANCH_B_ID });
      expect(res.status).toBe(400);
      const [emp] = await db.select().from(employees).where(eq(employees.id, TEST_EMPLOYEE_ID));
      expect(emp.branchId).toBe(TEST_BRANCH_ID);
    });

    it('cannot assign another tenant job title', async () => {
      const res = await send('/api/payroll/promotions', 'POST', { employee_id: TEST_EMPLOYEE_ID, type: 'PROMOTION', effective_date: '2000-01-01', to_job_title_id: TEST_JOB_TITLE_B_ID });
      expect(res.status).toBe(400);
    });
  });

  describe('performance reviews', () => {
    it('does not list or count another tenant review', async () => {
      const list = await (await send('/api/performance/reviews?limit=100')).json();
      expect(list.data.map((r: { id: string }) => r.id)).not.toContain(REVIEW_B_ID);

      const dash = await (await send('/api/performance/team-dashboard')).json();
      expect(dash.data.top_performers.map((t: { id: string }) => t.id)).not.toContain(TEST_EMPLOYEE_B_ID);
      expect(dash.data.total_reviews).toBe(Number(list.meta.total));
    });

    it.each([
      ['GET', ''],
      ['PATCH', ''],
      ['POST', '/submit'],
      ['POST', '/approve'],
      ['POST', '/reject'],
    ])('%s /reviews/:id%s returns the same 404 as a random id', async (method, suffix) => {
      const body = method === 'GET' ? undefined : { comments: 'Hijacked', reason: 'x' };
      const foreign = await send(`/api/performance/reviews/${REVIEW_B_ID}${suffix}`, method, body);
      const missing = await send(`/api/performance/reviews/${randomUUID()}${suffix}`, method, body);
      expect(missing.status).toBe(404);
      expect(foreign.status).toBe(404);
      expect(await foreign.json()).toEqual(await missing.json());
    });

    it('left the other tenant review untouched', async () => {
      const [row] = await db.select().from(performanceReviews).where(eq(performanceReviews.id, REVIEW_B_ID));
      expect(row.status).toBe('SUBMITTED');
      expect(row.reviewerComments).toBeNull();
    });

    it('cannot create a review for another tenant employee', async () => {
      const res = await send('/api/performance/reviews', 'POST', { employee_id: TEST_EMPLOYEE_B_ID, review_period: '2099-Q1', review_type: 'QUARTERLY' });
      expect(res.status).toBe(404);
    });

    it('does not copy KPIs from another tenant template', async () => {
      const res = await send('/api/performance/reviews', 'POST', { employee_id: TEST_EMPLOYEE_ID, review_period: '2099-Q1', review_type: 'QUARTERLY', template_id: TEMPLATE_B_ID });
      expect(res.status).toBe(201);
      expect((await res.json()).data.kpiData).toEqual([]);
    });
  });

  describe('KPI templates', () => {
    it('does not list another tenant template, and lists its own', async () => {
      const created = await send('/api/performance/kpi-templates', 'POST', { name: 'A template', kpis: [] });
      expect(created.status).toBe(201);
      const createdId = (await created.json()).data.id;

      const list = await (await send('/api/performance/kpi-templates')).json();
      const ids = list.data.map((t: { id: string }) => t.id);
      expect(ids).toContain(createdId);
      expect(ids).not.toContain(TEMPLATE_B_ID);
    });

    it('cannot delete another tenant template', async () => {
      const res = await send(`/api/performance/kpi-templates/${TEMPLATE_B_ID}`, 'DELETE');
      expect(res.status).toBe(404);
      const [row] = await db.select().from(kpiTemplates).where(eq(kpiTemplates.id, TEMPLATE_B_ID));
      expect(row.isActive).toBe(true);
    });
  });
});
