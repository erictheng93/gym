import { and, eq, gt, inArray, notInArray } from 'drizzle-orm';
import { db, employees, jobTitles, salaryRecords } from '../db/index.js';
import type { AuthVariables } from '../middleware/index.js';

type User = NonNullable<AuthVariables['user']>;

/** The caller's job-title level; null when they have no employee record or title level */
export async function actorTitleLevel(user: User) {
  if (!user.employeeId) return null;
  const [row] = await db.select({ level: jobTitles.level }).from(employees)
    .innerJoin(jobTitles, eq(jobTitles.id, employees.jobTitleId))
    .where(eq(employees.id, user.employeeId)).limit(1);
  return row?.level ?? null;
}

/**
 * Decision 67: a manager never sees the pay of someone ranked above them (e.g. the GM placed in their branch).
 * Returns the max visible title level, or null when the caller is not a manager (nothing hidden).
 */
export async function salaryLevelCap(user: User) {
  if (user.role !== 'manager') return null;
  // No own level: hide every ranked employee (fail closed)
  return (await actorTitleLevel(user)) ?? -1;
}

/** Subquery of employee ids ranked above the cap (kept sync: an awaited query builder would run) */
export function employeesAboveLevel(cap: number) {
  return db.select({ id: employees.id }).from(employees)
    .innerJoin(jobTitles, eq(jobTitles.id, employees.jobTitleId))
    .where(gt(jobTitles.level, cap));
}

export const HR_READ_ROLES = ['super_admin', 'admin', 'hr', 'manager'];

/** Salary records the caller may touch: own branches, minus anyone ranked above a manager (decision 67) */
export async function payrollScope(user: User, branchIds: string[]) {
  const cap = await salaryLevelCap(user);
  return and(inArray(salaryRecords.branchId, branchIds), cap === null ? undefined : notInArray(salaryRecords.employeeId, employeesAboveLevel(cap)))!;
}
