import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, auditLogs, branches, employees, jobTitles, promotionRecords } from '../src/db/index.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { runAsSystem } from '../src/services/audit-context.js';
import { applyDuePromotions } from '../src/services/promotions.js';
import { createTestFixtures, cleanupTestFixtures, createAuthClient, getAuthToken,
  TEST_TENANT_ID, TEST_BRANCH_ID, TEST_JOB_TITLE_ID, TEST_TENANT_B_ID, TEST_EMPLOYEE_B_ID } from './helpers.js';

let target: string;
const branch = '00000000-0000-4000-8000-000000009602';
const title = '00000000-0000-4000-8000-000000009603';
const today = localToday();
const base = () => ({ employeeId: target, tenantId: TEST_TENANT_ID, type: 'PROMOTION' as const });
const apply = (employeeId?: string) => runAsSystem('cron:promotions', () => applyDuePromotions(employeeId));
const read = async (id = target) => (await db.select().from(employees).where(eq(employees.id, id)))[0];
const record = async (id: string) => (await db.select().from(promotionRecords).where(eq(promotionRecords.id, id)))[0];

beforeEach(async () => {
  target = randomUUID();
  await createTestFixtures();
  await db.insert(branches).values({ id: branch, name: '新分店', code: 'PROMO-B', type: 'BRANCH', tenantId: TEST_TENANT_ID, status: 'published' }).onConflictDoNothing();
  await db.insert(jobTitles).values({ id: title, name: '資深教練', code: 'PROMO-T', tenantId: TEST_TENANT_ID }).onConflictDoNothing();
  await db.insert(employees).values({ id: target, fullName: '晉升對象', employeeCode: 'PROMO-' + target.slice(0, 6), hireDate: '2020-01-01',
    branchId: TEST_BRANCH_ID, jobTitleId: TEST_JOB_TITLE_ID, status: 'ACTIVE', employmentType: 'FULL_TIME', basicSalary: '30000', tenantId: TEST_TENANT_ID });
});

afterEach(async () => {
  await db.delete(promotionRecords).where(inArray(promotionRecords.employeeId, [target, TEST_EMPLOYEE_B_ID]));
  await db.delete(employees).where(eq(employees.id, target));
  await db.delete(jobTitles).where(eq(jobTitles.id, title));
  await db.delete(branches).where(eq(branches.id, branch));
  await cleanupTestFixtures();
});

describe('future-dated promotions (decision 96)', () => {
  it('leaves a record effective tomorrow pending, then applies it once its date arrives', async () => {
    const api = createAuthClient(await getAuthToken());
    const res = await api.post('/api/payroll/promotions', { employee_id: target, type: 'PROMOTION', effective_date: addDays(today, 1),
      to_job_title_id: title, to_branch_id: branch, new_base_salary: 42000 });
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(await read()).toMatchObject({ basicSalary: '30000.00', jobTitleId: TEST_JOB_TITLE_ID, branchId: TEST_BRANCH_ID });
    expect((await record(data.id)).appliedAt).toBeNull();
    expect(await apply(target)).toBe(0);
    expect((await record(data.id)).appliedAt).toBeNull();

    // The date arriving: the same record, now due.
    await db.update(promotionRecords).set({ effectiveDate: addDays(today, -1) }).where(eq(promotionRecords.id, data.id));
    expect(await apply(target)).toBe(1);
    expect(await read()).toMatchObject({ basicSalary: '42000.00', jobTitleId: title, branchId: branch });
    expect((await record(data.id)).appliedAt).not.toBeNull();
    expect(await apply(target)).toBe(0);

    const [audit] = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType, 'employees'), eq(auditLogs.resourceId, target),
      eq(auditLogs.actorType, 'system')));
    expect(audit?.newValues).toMatchObject({ basic_salary: 42000 });
  });

  it('applies a record effective today at creation and not again', async () => {
    const api = createAuthClient(await getAuthToken());
    const res = await api.post('/api/payroll/promotions', { employee_id: target, type: 'PROMOTION', effective_date: today, new_base_salary: 35000 });
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect((await read()).basicSalary).toBe('35000.00');
    expect((await record(data.id)).appliedAt).not.toBeNull();
    await db.update(employees).set({ basicSalary: '36000' }).where(eq(employees.id, target));
    expect(await apply(target)).toBe(0);
    expect((await read()).basicSalary).toBe('36000.00');
  });

  it('applies due records in effective-date order', async () => {
    await db.insert(promotionRecords).values([
      { ...base(), effectiveDate: addDays(today, -1), newBaseSalary: '50000' },
      { ...base(), effectiveDate: addDays(today, -5), newBaseSalary: '40000', toJobTitleId: title },
    ]);
    const [first, second] = await Promise.all([apply(target), apply(target)]);
    expect(first + second).toBe(2);
    expect(await read()).toMatchObject({ basicSalary: '50000.00', jobTitleId: title });
  });

  it('marks a resigned employee record applied without changing the employee', async () => {
    await db.update(employees).set({ status: 'RESIGNED' }).where(eq(employees.id, target));
    const [row] = await db.insert(promotionRecords).values({ ...base(), effectiveDate: today, newBaseSalary: '50000' }).returning();
    expect(await apply(target)).toBe(1);
    expect((await read()).basicSalary).toBe('30000.00');
    expect((await record(row.id)).appliedAt).not.toBeNull();
  });

  it('skips a resignation committed while the promotion waits for the employee', async () => {
    const [row] = await db.insert(promotionRecords).values({ ...base(), effectiveDate: today, newBaseSalary: '50000' }).returning();
    let applying!: Promise<number>;
    await db.transaction(async tx => {
      const [holder] = await tx.update(employees).set({ status: 'RESIGNED' }).where(eq(employees.id, target))
        .returning({ pid: sql<number>`pg_backend_pid()` });
      applying = apply(target);
      await vi.waitFor(async () => {
        const [waiter] = await db.execute(sql`select pid from pg_locks
          where not granted and ${holder.pid}::int = any(pg_blocking_pids(pid))`);
        expect(waiter).toBeDefined();
      }, { timeout: 5000 });
    });
    expect(await applying).toBe(1);
    expect((await read()).basicSalary).toBe('30000.00');
    expect((await record(row.id)).appliedAt).not.toBeNull();
  });

  it('never touches another tenant', async () => {
    const before = await read(TEST_EMPLOYEE_B_ID);
    await db.insert(promotionRecords).values([
      { ...base(), employeeId: TEST_EMPLOYEE_B_ID, effectiveDate: today, newBaseSalary: '1' },
      { ...base(), tenantId: TEST_TENANT_B_ID, effectiveDate: today, newBaseSalary: '1' },
      { ...base(), effectiveDate: today, toBranchId: '00000000-0000-4000-8000-0000000000b1' },
    ]);
    await apply();
    expect(await read(TEST_EMPLOYEE_B_ID)).toMatchObject({ basicSalary: before.basicSalary, branchId: before.branchId });
    expect(await read()).toMatchObject({ basicSalary: '30000.00', branchId: TEST_BRANCH_ID });
  });
});
