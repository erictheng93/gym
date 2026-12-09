import { createHash } from 'node:crypto';
import { verify } from '@node-rs/argon2';
import { z } from 'zod';
import { eq, lt, sql } from 'drizzle-orm';
import { db, loginFailures } from '../db/index.js';
import { getSystemSettings, readSystemSettings } from './system-settings.js';

export async function securitySettings(tenantId: string | null | undefined) {
  return (tenantId ? await getSystemSettings(tenantId) : readSystemSettings(null)).securitySettings;
}

export async function passwordLengthError(password: string, tenantId: string | null | undefined) {
  const { passwordMinLength } = await securitySettings(tenantId);
  return password.length < passwordMinLength ? `密碼至少需要 ${passwordMinLength} 個字元` : null;
}

export const newPasswordSchema = z.string()
  .min(8, '密碼至少 8 個字元')
  .max(72, '密碼最多 72 個字元')
  .regex(/[A-Z]/, '密碼需包含大寫字母')
  .regex(/[a-z]/, '密碼需包含小寫字母')
  .regex(/[0-9]/, '密碼需包含數字');

export const loginFailureMessage = '帳號或密碼錯誤。若已多次嘗試，請稍後再登入。';

const dummyHash = '$argon2id$v=19$m=19456,t=2,p=1$fIe4UY/d1dYVWxrORzVVaQ$mwfTZ3s0+IlUoUBeEsNLFkZgmfhuBZ18CNbcDAnvXAw';

export async function verifyLoginPassword(
  kind: 'user' | 'member', credential: { id: string; passwordHash: string | null } | null,
  password: string, tenantId: string | null, source: string,
) {
  const passwordHash = credential?.passwordHash;
  if (!credential || !passwordHash) {
    await verify(dummyHash, password);
    return false;
  }

  // A password rotation (including an admin reset) invalidates every old source lock.
  const sourceKey = createHash('sha256').update(JSON.stringify([kind, credential.id, credential.passwordHash, source])).digest('hex');
  const policy = await securitySettings(tenantId);
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${sourceKey}, 0))`);
    const [row] = await tx.select().from(loginFailures).where(eq(loginFailures.sourceKey, sourceKey));
    const now = Date.now();
    if (row?.lockedUntil && row.lockedUntil.getTime() > now) {
      await verify(dummyHash, password);
      return false;
    }
    if (await verify(passwordHash, password)) {
      if (row) await tx.delete(loginFailures).where(eq(loginFailures.sourceKey, sourceKey));
      return true;
    }
    const attempts = (row && !row.lockedUntil && row.expiresAt.getTime() > now ? row.attempts : 0) + 1;
    const lockedUntil = attempts >= policy.maxLoginAttempts ? new Date(now + policy.lockoutMinutes * 60_000) : null;
    const expiresAt = lockedUntil ?? new Date(now + 24 * 60 * 60_000);
    await tx.delete(loginFailures).where(lt(loginFailures.expiresAt, new Date(now)));
    await tx.insert(loginFailures).values({
      sourceKey, userId: kind === 'user' ? credential.id : null,
      memberCredentialId: kind === 'member' ? credential.id : null,
      attempts, lockedUntil, expiresAt,
    }).onConflictDoUpdate({ target: loginFailures.sourceKey, set: { attempts, lockedUntil, expiresAt } });
    return false;
  });
}
