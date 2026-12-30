import { and, desc, eq, inArray, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { branches, employeeBranches, employees, jobTitles, memberBranches, members } from '../db/index.js';
import { COACH_JOB_TITLES } from './coach-jwt.js';
import type { DbTransaction } from './contract-payment.js';

type Reader = Pick<DbTransaction, 'select'>;

export function canTeachAt(branch: string | SQLWrapper): SQL {
  return sql`(${employees.branchId} = ${branch} OR EXISTS (
    SELECT 1 FROM ${employeeBranches}
    WHERE ${employeeBranches.employeeId} = ${employees.id}
      AND ${employeeBranches.tenantId} = ${employees.tenantId}
      AND ${employeeBranches.otherBranchId} = ${branch}
      AND ${employeeBranches.canTeach}
  ))`;
}

export function instructorsAt(reader: Reader, tenantId: string, branchIds: string[]) {
  return reader.select({ id: employees.id, fullName: employees.fullName, jobTitle: jobTitles.name }).from(employees)
    .innerJoin(jobTitles, eq(jobTitles.id, employees.jobTitleId))
    .where(and(eq(employees.tenantId, tenantId), eq(employees.status, 'ACTIVE'), inArray(jobTitles.code, COACH_JOB_TITLES),
      branchIds.length ? or(...branchIds.map(id => canTeachAt(id))) : sql`false`))
    .orderBy(employees.fullName, employees.id);
}

export function teachableBranches(reader: Reader, tenantId: string, coachId: string) {
  return reader.select({ id: branches.id, name: branches.name }).from(employees)
    .innerJoin(branches, and(eq(branches.tenantId, tenantId), canTeachAt(branches.id)))
    .where(and(eq(employees.tenantId, tenantId), eq(employees.id, coachId)))
    .orderBy(desc(eq(branches.id, employees.branchId)), branches.name, branches.id);
}

export async function memberBranchIds(reader: Reader, tenantId: string, memberId: string) {
  const rows = await reader.select({ id: branches.id }).from(members)
    .leftJoin(memberBranches, and(eq(memberBranches.memberId, members.id), eq(memberBranches.tenantId, tenantId)))
    .innerJoin(branches, and(eq(branches.tenantId, tenantId),
      or(eq(branches.id, members.branchId), eq(branches.id, memberBranches.otherBranchId))))
    .where(and(eq(members.id, memberId), eq(members.tenantId, tenantId))).groupBy(branches.id);
  return rows.map(row => row.id);
}

// The next statement must see changes committed while waiting for a transfer or revocation.
export const lockCoach = (tx: DbTransaction, coachId: string) => tx.select({ id: employees.id })
  .from(employees).where(eq(employees.id, coachId)).for('no key update');

// PUT /:id/branches holds the person while it rewrites their memberships. A revert takes the same lock, also before any branch.
export async function lockMembershipOwners(tx: DbTransaction, changes: { id: string; resourceType: string }[]) {
  for (const [table, owner, column] of [['employee_branches', 'employees', 'employee_id'], ['member_branches', 'members', 'member_id']] as const) {
    const ids = changes.filter(row => row.resourceType === table).map(row => row.id);
    if (!ids.length) continue;
    // An update logs only the changed fields, so its owner comes from the live row.
    await tx.execute(sql`select id from ${sql.identifier(owner)} where id in (
      select coalesce(a.new_values->>${column}, a.old_values->>${column}, m.${sql.identifier(column)}::text)::uuid
      from audit_logs a left join ${sql.identifier(table)} m on m.id=a.resource_id where a.id in ${ids}
    ) order by id for no key update`);
  }
}

// Serialize archiving with membership validation, then check links in a fresh statement.
export async function lockBranchForUpdate(tx: DbTransaction, tenantId: string, id: string) {
  const [branch] = await tx.select({ id: branches.id, type: branches.type, status: branches.status }).from(branches)
    .where(and(eq(branches.id, id), eq(branches.tenantId, tenantId))).for('update');
  return branch;
}

export async function archiveBranchError(tx: DbTransaction, branch: Awaited<ReturnType<typeof lockBranchForUpdate>>) {
  if (!branch) return { status: 404 as const, error: '分店不存在' };
  if (branch.type === 'HEADQUARTER') return { status: 400 as const, error: '無法刪除總店' };
  const [employee] = await tx.select({ id: employees.id }).from(employees).where(eq(employees.branchId, branch.id)).limit(1);
  if (employee) return { status: 400 as const, error: '此分店仍有員工，請先轉移員工' };
  const [link] = await tx.select({ id: employeeBranches.id }).from(employeeBranches)
    .where(eq(employeeBranches.otherBranchId, branch.id)).limit(1);
  if (link) return { status: 400 as const, error: '此分店仍有員工列為其他分店，請先移除' };
  return null;
}

export async function otherBranchError(tx: DbTransaction, input: {
  tenantId: string; mainBranchId: string; wanted: string[]; existing: string[];
}): Promise<string | null> {
  const { tenantId, mainBranchId, wanted, existing } = input;
  if (!wanted.length) return null;
  if (wanted.includes(mainBranchId)) return '主店不需重複加入';
  if (new Set(wanted).size !== wanted.length) return '其他分店不可重複';

  const found = await tx.select({ id: branches.id, status: branches.status }).from(branches)
    .where(and(eq(branches.tenantId, tenantId), inArray(branches.id, wanted))).for('share');
  if (found.length !== wanted.length || found.some(b => b.status === 'archived' && !existing.includes(b.id))) {
    return '無效的分店';
  }
  return null;
}
