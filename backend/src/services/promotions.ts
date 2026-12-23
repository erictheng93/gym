import { and, asc, eq, isNull, lte, sql } from 'drizzle-orm';
import { db, branches, employees, promotionRecords } from '../db/index.js';
import { localToday } from '../utils/report-dates.js';
import { runAsSystem } from './audit-context.js';
import { invalidateAuthChecks } from './auth-cache.js';

/** Applies due, unapplied promotion records (decision 96), oldest effective date first; returns how many were marked applied. */
export async function applyDuePromotions(employeeId?: string) {
  const due = () => and(isNull(promotionRecords.appliedAt), lte(promotionRecords.effectiveDate, localToday()),
    employeeId ? eq(promotionRecords.employeeId, employeeId) : undefined);
  const ids = await db.select({ id: promotionRecords.id }).from(promotionRecords).where(due())
    .orderBy(asc(promotionRecords.effectiveDate), asc(promotionRecords.createdAt), asc(promotionRecords.id));
  let applied = 0;
  let titleChanged = false;
  for (const { id } of ids) {
    const apply = () => db.transaction(async tx => {
      // The row lock makes a concurrent run wait, then find applied_at set and skip the record.
      const [record] = await tx.select({
        employeeId: promotionRecords.employeeId, toJobTitleId: promotionRecords.toJobTitleId,
        toBranchId: promotionRecords.toBranchId, newBaseSalary: promotionRecords.newBaseSalary, status: employees.status,
        sameTenant: sql<boolean>`${branches.tenantId} = ${promotionRecords.tenantId}
          and (${promotionRecords.toJobTitleId} is null or exists (select 1 from job_titles j
            where j.id = ${promotionRecords.toJobTitleId} and j.tenant_id = ${promotionRecords.tenantId}))
          and (${promotionRecords.toBranchId} is null or exists (select 1 from branches b
            where b.id = ${promotionRecords.toBranchId} and b.tenant_id = ${promotionRecords.tenantId}))`,
      }).from(promotionRecords)
        .innerJoin(employees, eq(employees.id, promotionRecords.employeeId))
        .innerJoin(branches, eq(branches.id, employees.branchId))
        .where(and(eq(promotionRecords.id, id), due()))
        .for('update', { of: [promotionRecords, employees] });
      if (!record) return;
      if (!record.sameTenant) console.warn('[Promotions] Record crosses tenants; marked applied without changes', id);
      else if (record.status !== 'RESIGNED') {
        const updates = {
          ...(record.toJobTitleId && { jobTitleId: record.toJobTitleId }),
          ...(record.toBranchId && { branchId: record.toBranchId }),
          ...(record.newBaseSalary != null && { basicSalary: record.newBaseSalary }),
        };
        if (Object.keys(updates).length) {
          await tx.update(employees).set({ ...updates, updatedAt: new Date() }).where(eq(employees.id, record.employeeId));
          titleChanged ||= !!record.toJobTitleId;
        }
      }
      await tx.update(promotionRecords).set({ appliedAt: new Date() }).where(eq(promotionRecords.id, id));
      applied++;
    });
    // The nightly run logs one operation per record, so each can be undone on its own.
    await (employeeId ? apply() : runAsSystem('cron:promotions', apply));
  }
  if (titleChanged) await invalidateAuthChecks();
  return applied;
}
