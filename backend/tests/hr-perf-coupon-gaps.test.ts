import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { addMonths, localToday } from '../src/utils/report-dates.js';
import { and, eq, inArray } from 'drizzle-orm';
import {
  db, branches, employees, users, salaryRecords, performanceReviews, coupons, couponUsages, jobTitles,
} from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  getAuthToken,
  TEST_TENANT_ID, TEST_USER_ID, TEST_BRANCH_ID,
  TEST_EMPLOYEE_ID,
  TEST_JOB_TITLE_ID,
  TEST_BRANCH_B_ID,
} from './helpers.js';

const BRANCH_2_ID = '00000000-0000-4000-8000-0000000000c1';
const EMPLOYEE_2_ID = '00000000-0000-4000-8000-0000000000c2';
const REVIEW_1_ID = '00000000-0000-4000-8000-0000000000c3';
const REVIEW_2_ID = '00000000-0000-4000-8000-0000000000c4';
const SALARY_ID = '00000000-0000-4000-8000-0000000000c5';
const COUPON_USED_ID = '00000000-0000-4000-8000-0000000000c6';
const COUPON_FREE_ID = '00000000-0000-4000-8000-0000000000c7';
const PERIOD = '2097-Q1';

describe('HR performance / payroll / coupon follow-up gaps', () => {
  let token: string;
  const send = (path: string, method = 'GET', body?: unknown) => authRequest(path, {
    method,
    token,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const createdReviewIds: string[] = [];

  beforeAll(async () => {
    await createTestFixtures();
    token = await getAuthToken();
    const today = localToday(new Date());

    await db.insert(branches).values({
      id: BRANCH_2_ID, name: 'Second branch', code: 'PF2', tenantId: TEST_TENANT_ID,
    } as typeof branches.$inferInsert).onConflictDoNothing();
    await db.insert(employees).values({
      id: EMPLOYEE_2_ID,
      fullName: 'Branch Two Employee',
      email: 'pf2@gym-nexus.test',
      branchId: BRANCH_2_ID,
      jobTitleId: TEST_JOB_TITLE_ID,
      employeeCode: 'PF2-001',
      basicSalary: '40000',
      status: 'ACTIVE',
      employmentType: 'FULL_TIME',
      hireDate: '2020-01-01',
      tenantId: TEST_TENANT_ID,
    }).onConflictDoNothing();
    await db.insert(performanceReviews).values([
      { id: REVIEW_1_ID, employeeId: TEST_EMPLOYEE_ID, reviewPeriod: PERIOD, status: 'APPROVED', overallScore: '80', tenantId: TEST_TENANT_ID },
      { id: REVIEW_2_ID, employeeId: EMPLOYEE_2_ID, reviewPeriod: PERIOD, status: 'APPROVED', overallScore: '95', tenantId: TEST_TENANT_ID },
    ]).onConflictDoNothing();
    await db.insert(salaryRecords).values({
      id: SALARY_ID,
      employeeId: EMPLOYEE_2_ID,
      branchId: BRANCH_2_ID,
      period: localToday().slice(0, 7),
      baseSalary: '40000',
      netSalary: '40000',
      status: 'PENDING',
      tenantId: TEST_TENANT_ID,
    }).onConflictDoNothing();
    await db.insert(coupons).values([COUPON_USED_ID, COUPON_FREE_ID].map((id, i) => ({
      id,
      tenantId: TEST_TENANT_ID,
      code: `PFC${i}`,
      name: `pf coupon ${i}`,
      discountType: 'FIXED' as const,
      discountValue: '100',
      validFrom: today,
      validUntil: today,
    }))).onConflictDoNothing();
    await db.insert(couponUsages).values({ couponId: COUPON_USED_ID, discountAmount: '100' });
  });

  afterAll(async () => {
    await db.delete(couponUsages).where(inArray(couponUsages.couponId, [COUPON_USED_ID, COUPON_FREE_ID]));
    await db.delete(coupons).where(inArray(coupons.id, [COUPON_USED_ID, COUPON_FREE_ID]));
    await db.delete(salaryRecords).where(eq(salaryRecords.id, SALARY_ID));
    await db.delete(performanceReviews).where(inArray(performanceReviews.id, [REVIEW_1_ID, REVIEW_2_ID, ...createdReviewIds]));
    await db.delete(employees).where(eq(employees.id, EMPLOYEE_2_ID));
    await db.delete(branches).where(eq(branches.id, BRANCH_2_ID));
    await cleanupTestFixtures();
  });

  describe('performance review creation', () => {
    it('sets the reviewer to the creating user employee', async () => {
      const res = await send('/api/performance/reviews', 'POST', {
        employee_id: EMPLOYEE_2_ID, review_period: '2097-Q2', review_type: 'QUARTERLY',
      });
      expect(res.status).toBe(201);
      const body = await res.json();
      createdReviewIds.push(body.data.id);
      expect(body.data.reviewerId).toBe(TEST_EMPLOYEE_ID);
      const path = '/api/performance/reviews/' + body.data.id;
      expect((await send(path, 'PATCH', { reviewer_id: null })).status).toBe(200);
      expect((await send(path + '/submit', 'POST')).status).toBe(200);
      for (const action of ['approve', 'reject']) expect((await send(path + '/' + action, 'POST', { reason: '修改' })).status).toBe(403);
    });

    it('lets only the assigned manager edit a draft and locks edits on submission', async () => {
      const self = await send('/api/performance/reviews', 'POST', { employee_id: TEST_EMPLOYEE_ID, review_period: PERIOD, review_type: 'QUARTERLY' });
      expect(self.status).toBe(403);
      const created = await send('/api/performance/reviews', 'POST', {
        employee_id: EMPLOYEE_2_ID, review_period: '2097-Q4', review_type: 'QUARTERLY',
      });
      const { data } = await created.json();
      createdReviewIds.push(data.id);
      const path = `/api/performance/reviews/${data.id}`;
      await db.update(users).set({ role: 'manager' }).where(eq(users.id, TEST_USER_ID));
      try {
        await db.update(employees).set({ branchId: TEST_BRANCH_ID }).where(eq(employees.id, EMPLOYEE_2_ID));
        expect((await send(path, 'PATCH', { reviewer_id: EMPLOYEE_2_ID })).status).toBe(404);
        await db.update(performanceReviews).set({ reviewerId: EMPLOYEE_2_ID }).where(eq(performanceReviews.id, data.id));
        expect((await send(path, 'PATCH', { comments: 'unassigned' })).status).toBe(404);
        expect((await send(path + '/submit', 'POST')).status).toBe(404);
        await db.update(performanceReviews).set({ reviewerId: TEST_EMPLOYEE_ID }).where(eq(performanceReviews.id, data.id));
        const edited = await send(path, 'PATCH', { comments: 'reviewed', score: 85 });
        expect(edited.status).toBe(200);
        const { data: review } = await edited.json();
        expect(review.reviewerComments).toBe('reviewed');
        expect(Number(review.overallScore)).toBe(85);
        expect((await send(path + '/submit', 'POST')).status).toBe(200);
        expect((await send(path, 'PATCH', { score: 99 })).status).toBe(404);
      } finally {
        await db.update(employees).set({ branchId: BRANCH_2_ID }).where(eq(employees.id, EMPLOYEE_2_ID));
        await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
      }
    });

    it('stores a score of 100 and rejects out-of-range scores', async () => {
      const ok = await send('/api/performance/reviews', 'POST', {
        employee_id: EMPLOYEE_2_ID, review_period: '2097-Q3', review_type: 'QUARTERLY', score: 100,
      });
      expect(ok.status).toBe(201);
      const okBody = await ok.json();
      createdReviewIds.push(okBody.data.id);
      expect(Number(okBody.data.overallScore)).toBe(100);

      for (const score of [101, -1, 'abc']) {
        const bad = await send('/api/performance/reviews', 'POST', {
          employee_id: EMPLOYEE_2_ID, review_period: '2097-Q4', review_type: 'QUARTERLY', score,
        });
        expect(bad.status).toBe(400);
      }
      const patchBad = await send(`/api/performance/reviews/${REVIEW_1_ID}`, 'PATCH', { score: 100.5 });
      expect(patchBad.status).toBe(400);
      const patchOk = await send(`/api/performance/reviews/${REVIEW_1_ID}`, 'PATCH', { score: 100 });
      expect(patchOk.status).toBe(404);
      await db.update(performanceReviews).set({ overallScore: '80' }).where(eq(performanceReviews.id, REVIEW_1_ID));
    });
  });

  describe('team dashboard branch filter', () => {
    it('limits the dashboard to the requested branch', async () => {
      const res = await send(`/api/performance/team-dashboard?period=${PERIOD}&branch_id=${BRANCH_2_ID}`);
      expect(res.status).toBe(200);
      const { data } = await res.json();
      expect(data.total_reviews).toBe(1);
      expect(data.top_performers.map((t: { id: string }) => t.id)).toEqual([EMPLOYEE_2_ID]);

      const all = await (await send(`/api/performance/team-dashboard?period=${PERIOD}`)).json();
      expect(all.data.total_reviews).toBe(2);
    });

    it('treats a foreign-tenant branch as missing', async () => {
      const res = await send(`/api/performance/team-dashboard?branch_id=${TEST_BRANCH_B_ID}`);
      expect(res.status).toBe(404);
    });
  });

  describe('salary record detail', () => {
    it('rejects invalid periods, negative pay and edits after approval', async () => {
      for (const period of ['2097-13', '2099-12', '1900-01']) {
        expect((await send('/api/payroll/generate', 'POST', { period })).status).toBe(400);
      }
      for (const period of ['2099-12', '1900-01']) {
        const [legacy] = await db.insert(salaryRecords).values({ employeeId: EMPLOYEE_2_ID, branchId: BRANCH_2_ID, period, baseSalary: '1', netSalary: '1' }).returning();
        try {
          const path = `/api/payroll/salary-records/${legacy.id}`;
          expect((await send(path + '/approve', 'POST')).status).toBe(400);
          const batch = await send('/api/payroll/batch-approve', 'POST', { ids: [legacy.id] });
          expect((await batch.json()).data.approved_count).toBe(0);
          await db.update(salaryRecords).set({ status: 'APPROVED' }).where(eq(salaryRecords.id, legacy.id));
          expect((await send(path + '/pay', 'POST')).status).toBe(400);
        } finally {
          await db.delete(salaryRecords).where(eq(salaryRecords.id, legacy.id));
        }
      }
      const url = `/api/payroll/salary-records/${SALARY_ID}`;
      expect((await send(url, 'PATCH', { deductions: 50000 })).status).toBe(400);
      // An unapproved slip cannot be marked paid
      expect((await send(url + '/pay', 'POST')).status).toBe(400);
      expect((await db.select().from(salaryRecords).where(eq(salaryRecords.id, SALARY_ID)))[0]).toMatchObject({ status: 'PENDING', paidAt: null });
      expect((await send(url + '/approve', 'POST')).status).toBe(200);
      expect((await send(url, 'PATCH', { bonus: 1 })).status).toBe(400);
    });

    it('keeps another branch salary hidden from the manager of the same tenant', async () => {
      await db.update(users).set({ role: 'manager' }).where(eq(users.id, TEST_USER_ID));
      try {
        const list = await send(`/api/payroll/salary-records?period=${localToday().slice(0, 7)}`);
        expect(list.status).toBe(200);
        expect((await list.json()).data.map((r: { id: string }) => r.id)).not.toContain(SALARY_ID);
        expect((await send(`/api/payroll/salary-records/${SALARY_ID}`)).status).toBe(404);
      } finally {
        await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
      }
    });

    it('scopes manager preparation, export, approval and payment to the manager’s branch', async () => {
      const period = addMonths(localToday(), -1).slice(0, 7);
      const [colleague] = await db.insert(employees).values({
        fullName: 'Payroll Colleague', employeeCode: 'R3-PAY', tenantId: TEST_TENANT_ID,
        branchId: TEST_BRANCH_ID, jobTitleId: TEST_JOB_TITLE_ID, employmentType: 'FULL_TIME', hireDate: '2020-01-01',
      }).returning();
      // Generation skips people hired after the period; the fixtures hire everyone today
      await db.update(employees).set({ hireDate: '2020-01-01' }).where(eq(employees.id, TEST_EMPLOYEE_ID));
      const [foreign] = await db.insert(salaryRecords).values({
        employeeId: EMPLOYEE_2_ID, branchId: BRANCH_2_ID, tenantId: TEST_TENANT_ID,
        baseSalary: '40000', netSalary: '40000', period,
      }).returning();
      const [managerTitle] = await db.insert(jobTitles).values({
        tenantId: TEST_TENANT_ID, name: '店長', code: 'MGR',
        permissionsConfig: { hr: { create: true, read: true, update: true } },
      }).returning({ id: jobTitles.id });
      await db.update(employees).set({ jobTitleId: managerTitle!.id }).where(eq(employees.id, TEST_EMPLOYEE_ID));
      await db.update(users).set({ role: 'manager' }).where(eq(users.id, TEST_USER_ID));
      try {
        const generate = (body: object) => send('/api/payroll/generate', 'POST', { period, ...body });
        expect((await generate({ branch_id: BRANCH_2_ID })).status).toBe(403);
        expect((await generate({ employee_ids: [colleague.id, EMPLOYEE_2_ID] })).status).toBe(404);
        const scoped = await generate({ employee_ids: [TEST_EMPLOYEE_ID, colleague.id] });
        expect(scoped.status).toBe(200);
        expect((await scoped.json()).data.generated).toBe(2);
        const rows = await (await send('/api/payroll/salary-records?period=' + period)).json();
        expect(rows.data.map((row: { employee_id: string }) => row.employee_id).sort()).toEqual([TEST_EMPLOYEE_ID, colleague.id].sort());
        const own = rows.data.find((row: { employee_id: string }) => row.employee_id === TEST_EMPLOYEE_ID);
        const other = rows.data.find((row: { employee_id: string }) => row.employee_id === colleague.id);
        const path = '/api/payroll/salary-records/';
        expect((await send(path + other.id, 'PATCH', { bonus: 500 })).status).toBe(200);
        expect((await send(path + own.id, 'PATCH', { bonus: 500 })).status).toBe(403);
        expect((await send(path + foreign.id, 'PATCH', { bonus: 500 })).status).toBe(404);
        expect((await send('/api/payroll/export?period=' + period + '&branch_id=' + BRANCH_2_ID)).status).toBe(403);
        const exported = await send('/api/payroll/export?period=' + period);
        expect(exported.status).toBe(200);
        const csv = await exported.text();
        expect(csv).toContain('Payroll Colleague');
        expect(csv).not.toContain('Branch Two Employee');
        const batch = await send('/api/payroll/batch-approve', 'POST', { ids: [own.id, foreign.id] });
        expect((await batch.json()).data.approved_count).toBe(1);
        expect((await send(path + other.id + '/approve', 'POST')).status).toBe(200);
        expect((await send(path + own.id + '/pay', 'POST')).status).toBe(200);
        expect((await send(path + foreign.id + '/approve', 'POST')).status).toBe(404);
        await db.update(salaryRecords).set({ status: 'APPROVED' }).where(eq(salaryRecords.id, foreign.id));
        expect((await send(path + foreign.id + '/pay', 'POST')).status).toBe(404);
        const [unchanged] = await db.select().from(salaryRecords).where(eq(salaryRecords.id, foreign.id));
        expect(unchanged).toMatchObject({ status: 'APPROVED', paidAt: null, paidBy: null, approvedBy: null });
      } finally {
        await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
        await db.update(employees).set({ jobTitleId: TEST_JOB_TITLE_ID }).where(eq(employees.id, TEST_EMPLOYEE_ID));
        await db.delete(jobTitles).where(eq(jobTitles.id, managerTitle!.id));
        await db.delete(salaryRecords).where(and(eq(salaryRecords.period, period),
          inArray(salaryRecords.employeeId, [TEST_EMPLOYEE_ID, colleague.id, EMPLOYEE_2_ID])));
        await db.delete(employees).where(eq(employees.id, colleague.id));
      }
    });

    it('includes job title and branch', async () => {
      const res = await send(`/api/payroll/salary-records/${SALARY_ID}`);
      expect(res.status).toBe(200);
      const { data } = await res.json();
      const [title] = await db.select({ name: jobTitles.name }).from(jobTitles).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
      const [branch] = await db.select({ name: branches.name }).from(branches).where(eq(branches.id, BRANCH_2_ID));
      expect(data.branch_id).toBe(BRANCH_2_ID);
      expect(data.branch_name).toBe(branch.name);
      expect(data.job_title).toBe(title.name);
      expect(data.employee.job_title).toBe(title.name);
    });
  });

  describe('coupon delete', () => {
    it('refuses to delete a used coupon with 409 and keeps it', async () => {
      const res = await send(`/api/coupons/${COUPON_USED_ID}`, 'DELETE');
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe('已使用的優惠券無法刪除，請改為停用');
      const rows = await db.select().from(coupons).where(eq(coupons.id, COUPON_USED_ID));
      expect(rows).toHaveLength(1);
      const usages = await db.select().from(couponUsages).where(eq(couponUsages.couponId, COUPON_USED_ID));
      expect(usages).toHaveLength(1);
    });

    it('still deletes an unused coupon', async () => {
      const res = await send(`/api/coupons/${COUPON_FREE_ID}`, 'DELETE');
      expect(res.status).toBe(200);
    });

    it('returns 404 for a missing coupon', async () => {
      const res = await send('/api/coupons/00000000-0000-4000-8000-0000000000ff', 'DELETE');
      expect(res.status).toBe(404);
    });
  });
});
