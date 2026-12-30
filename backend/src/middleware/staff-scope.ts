import type { Context, MiddlewareHandler } from 'hono';
import { and, eq, inArray, isNull, or, type AnyColumn, type SQL } from 'drizzle-orm';
import { db, employees, branches, jobTitles, members } from '../db/index.js';
import { isCoachJobTitle } from '../services/coach-jwt.js';
import { getTenantBranches, getTenantBranchIds } from '../utils/tenant-cache.js';
import type { AuthVariables } from './auth.js';
import type { TenantVariables } from './tenant-context.js';

type StaffContext = Context<{ Variables: AuthVariables & TenantVariables }>;

const branchRoles = ['manager', 'vice_manager', 'hr', 'staff', 'coach', 'marketing'];

export function invalidStaffBranch(c: StaffContext) {
  return branchRoles.includes(c.get('user')?.role ?? '')
    ? c.json({ success: false, error: '無法存取此分店' }, 403)
    : c.json({ success: false, error: '無效的分店' }, 400);
}

// Derive a manager's branch from their employee record, never a request header.
async function managerBranchId(c: StaffContext) {
  const user = c.get('user');
  if (!user?.employeeId || !user.tenantId) return null;
  const [employee] = await db.select({ branchId: employees.branchId }).from(employees)
    .innerJoin(branches, and(eq(branches.id, employees.branchId), eq(branches.tenantId, user.tenantId)))
    .where(and(eq(employees.id, user.employeeId), or(eq(employees.tenantId, user.tenantId), isNull(employees.tenantId)))).limit(1);
  return employee?.branchId ?? null;
}

export async function getStaffBranchIds(c: StaffContext) {
  const ids = await getTenantBranchIds(c.get('tenantId')!);
  if (!branchRoles.includes(c.get('user')?.role ?? '')) return ids;
  const branchId = await managerBranchId(c);
  return branchId && ids.includes(branchId) ? [branchId] : [];
}

export async function scopedMemberCondition(c: StaffContext, id: string, allowed?: string[]) {
  const branchIds = allowed ?? await getStaffBranchIds(c);
  if (!branchIds.length) return null;
  return and(eq(members.id, id), eq(members.tenantId, c.get('tenantId')!), inArray(members.branchId, branchIds));
}

export async function getStaffBranches(c: StaffContext) {
  const branches = await getTenantBranches(c.get('tenantId')!);
  if (!branchRoles.includes(c.get('user')?.role ?? '')) return branches;
  const branchId = await managerBranchId(c);
  return branches.filter(branch => branch.id === branchId);
}

export async function managerBranchFilter(c: StaffContext, column: AnyColumn | SQL, includeShared = false) {
  if (!branchRoles.includes(c.get('user')?.role ?? '')) return undefined;
  const ids = await getStaffBranchIds(c);
  const scope = inArray(column.getSQL(), ids);
  return ids.length === 1 && includeShared ? or(scope, isNull(column)) : scope;
}

export const requireNonCoachStaff: MiddlewareHandler<{ Variables: AuthVariables & TenantVariables }> = async (c, next) => {
  const user = c.get('user');
  if (user?.role === 'coach') return c.json({ success: false, error: '權限不足' }, 403);
  const requested = c.req.query('branchId') || c.req.query('branch_id');
  if (requested && user && branchRoles.includes(user.role) && !(await getStaffBranchIds(c)).includes(requested.toLowerCase())) {
    return c.json({ success: false, error: '無法存取此分店' }, 403);
  }
  if (user?.role === 'staff' && user.employeeId && user.tenantId) {
    const [title] = await db.select({ code: jobTitles.code }).from(employees)
      .innerJoin(jobTitles, and(eq(jobTitles.id, employees.jobTitleId), eq(jobTitles.tenantId, user.tenantId)))
      .innerJoin(branches, and(eq(branches.id, employees.branchId), eq(branches.tenantId, user.tenantId)))
    .where(and(eq(employees.id, user.employeeId), or(eq(employees.tenantId, user.tenantId), isNull(employees.tenantId)))).limit(1);
    if (title && isCoachJobTitle(title.code)) return c.json({ success: false, error: '權限不足' }, 403);
  }
  return next();
};
