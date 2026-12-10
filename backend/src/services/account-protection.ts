import { and, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import { type Database, branches, employees, jobTitles, tenants, users } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';

type Account = Pick<typeof users.$inferSelect, 'id' | 'role' | 'isActive'>;

// Lock before reading account rows so concurrent changes in one gym see each other's commits.
export async function lockTenantAccounts(tx: DbTransaction, tenantId: string) {
  await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
}

export async function lastManagerError(tx: DbTransaction, tenantId: string, target: Account, change: Partial<Pick<Account, 'role' | 'isActive'>>) {
  if (!target.isActive || (target.role !== 'admin' && target.role !== 'manager')) return;
  const peers: Account['role'][] = target.role === 'admin' ? ['admin'] : ['admin', 'manager'];
  if (change.isActive !== false && peers.includes(change.role ?? target.role)) return;
  const [other] = await tx.select({ id: users.id }).from(users)
    .where(and(eq(users.tenantId, tenantId), eq(users.isActive, true), ne(users.id, target.id), inArray(users.role, peers))).limit(1);
  return other ? undefined : '場館必須保留至少一個啟用的最高權限帳號';
}

function permissions(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export async function outranksActor(tx: DbTransaction | Database, actor: { role: string; employeeId: string | null },
  tenantId: string, target: { employeeId: string } | { jobTitleId: string } | { title: { level?: number | null; permissionsConfig?: unknown } }) {
  if (actor.role === 'admin' || actor.role === 'super_admin') return false;
  if (!actor.employeeId) return true;

  const titleFields = { level: jobTitles.level, defaults: jobTitles.permissionsConfig };
  async function employeeAuthority(employeeId: string) {
    const [row] = await tx.select({ ...titleFields, custom: employees.customPermissions }).from(employees)
      .innerJoin(branches, and(eq(branches.id, employees.branchId), eq(branches.tenantId, tenantId)))
      .innerJoin(jobTitles, and(eq(jobTitles.id, employees.jobTitleId), eq(jobTitles.tenantId, tenantId)))
      .where(and(eq(employees.id, employeeId), or(eq(employees.tenantId, tenantId), isNull(employees.tenantId))));
    return row && { level: row.level, defaults: row.custom ?? row.defaults };
  }
  const own = await employeeAuthority(actor.employeeId);
  if (own?.level == null) return true;
  const assigned = 'employeeId' in target ? await employeeAuthority(target.employeeId)
    : 'title' in target ? { level: target.title.level ?? 0, defaults: target.title.permissionsConfig }
    : (await tx.select(titleFields).from(jobTitles)
      .where(and(eq(jobTitles.id, target.jobTitleId), eq(jobTitles.tenantId, tenantId))))[0];
  if (assigned?.level == null || assigned.level > own.level) return true;
  const ownPolicy = permissions(own.defaults);
  return Object.entries(permissions(assigned.defaults)).some(([module, rules]) => {
    const allowed = permissions(ownPolicy[module]);
    return Object.entries(permissions(rules)).some(([action, granted]) => granted === true && allowed[action] !== true);
  });
}
