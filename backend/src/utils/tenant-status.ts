import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { tenants } from '../db/schema.js';
import { validAccount } from '../services/auth-cache.js';

// A suspended or cancelled gym loses access for its staff, coaches and members; trial and active keep it.
const BLOCKED = new Set(['suspended', 'cancelled']);

export const TENANT_BLOCKED_RESPONSE = { success: false, error: '此健身房帳號已停用，請聯絡平台管理員', message: '此健身房帳號已停用，請聯絡平台管理員', code: 'TENANT_SUSPENDED' } as const;

export async function isTenantBlocked(tenantId: string | null | undefined, allowCache = false): Promise<boolean> {
  if (!tenantId) return false;
  const usable = await validAccount(`tenant:${tenantId}`, allowCache, async () => {
    const [row] = await db.select({ status: tenants.tenantStatus }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    return !row || !BLOCKED.has(row.status ?? '');
  });
  return !usable;
}
