import { eq, sql } from 'drizzle-orm';
import { db, users, memberCredentials } from '../db/index.js';
import { getSystemSettings, readSystemSettings } from './system-settings.js';

export async function securitySettings(tenantId: string | null | undefined) {
  return (tenantId ? await getSystemSettings(tenantId) : readSystemSettings(null)).securitySettings;
}

export async function passwordLengthError(password: string, tenantId: string | null | undefined) {
  const { passwordMinLength } = await securitySettings(tenantId);
  return password.length < passwordMinLength ? `密碼至少需要 ${passwordMinLength} 個字元` : null;
}

export async function recordFailedLogin(table: typeof users | typeof memberCredentials, id: string, tenantId: string | null) {
  const { maxLoginAttempts, lockoutMinutes } = await securitySettings(tenantId);
  const activeLock = sql`${table.lockedUntil} > now()`;
  const count = sql`case when ${table.lockedUntil} is not null and ${table.lockedUntil} <= now() then 1
    else coalesce(${table.failedAttempts}, 0) + 1 end`;
  const [row] = await db.update(table).set({
    failedAttempts: sql`case when ${activeLock} then ${table.failedAttempts} else ${count} end`,
    lockedUntil: sql`case when ${activeLock} then ${table.lockedUntil}
      when ${count} >= ${maxLoginAttempts} then now() + ${lockoutMinutes} * interval '1 minute' end`,
  }).where(eq(table.id, id)).returning({ count: table.failedAttempts, lockedUntil: table.lockedUntil });
  return { remaining: Math.max(0, maxLoginAttempts - (row?.count ?? 0)), lockedUntil: row?.lockedUntil, lockoutMinutes };
}
