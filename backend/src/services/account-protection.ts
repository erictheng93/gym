import { and, eq, inArray, ne } from 'drizzle-orm';
import { tenants, users } from '../db/index.js';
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
