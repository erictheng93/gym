import { createHash } from 'node:crypto';
import { verify } from '@node-rs/argon2';
import { z } from 'zod';
import { eq, lt, sql } from 'drizzle-orm';
import { resolvedLoginLimit } from '../middleware/rate-limiter.js';
import type { Context } from 'hono';
import { db, loginFailures, tenants } from '../db/index.js';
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

// Each dummy must use the same argon2 params as that account kind's stored hashes, or an
// unknown account answers in a measurably different time than a wrong password.
export const dummyHashes = {
  user: '$argon2id$v=19$m=19456,t=2,p=1$fIe4UY/d1dYVWxrORzVVaQ$mwfTZ3s0+IlUoUBeEsNLFkZgmfhuBZ18CNbcDAnvXAw',
  member: '$argon2id$v=19$m=65536,t=3,p=4$tGQD13JYbmFXm4CE+LxP6Q$wTfN41M6vpVHDfrspyNsqUEKaT57DkGGujVb0FtJ0Mk',
};

export async function verifyLoginPassword(
  c: Context, kind: 'user' | 'member', credential: { id: string; passwordHash: string | null } | null,
  password: string, tenantId: string | null, source: string,
) {
  // Enforce the shared credential budget without exposing it through a 429 or its headers.
  if (credential && resolvedLoginLimit(c, kind, credential.id)) {
    c.header('Retry-After', undefined);
    credential = null;
  }
  const passwordHash = credential?.passwordHash;
  if (!credential || !passwordHash) {
    await verify(dummyHashes[kind], password);
    return false;
  }

  // A password rotation (including an admin reset) invalidates every old source lock.
  const sourceKey = createHash('sha256').update(JSON.stringify([kind, credential.id, credential.passwordHash, source])).digest('hex');
  const result = await trackFailures(sourceKey, await securitySettings(tenantId), {
    password, passwordHash,
    userId: kind === 'user' ? credential.id : null,
    memberCredentialId: kind === 'member' ? credential.id : null,
  });
  return result === true;
}

// Count the submitted identifier once per response, independently of credential aliases,
// password rotations, and the number of gyms matching an unscoped email.
export async function loginFeedback(c: Context, identifier: string, source: string, tenantSlug?: string) {
  // Resolve the public policy before looking up any account, including unknown identifiers.
  const policies = await db.selectDistinct({
    securitySettings: sql<unknown>`${tenants.settings}->'system'->'securitySettings'`,
  }).from(tenants).where(tenantSlug ? eq(tenants.slug, tenantSlug) : undefined);
  const settings = policies.map(system => readSystemSettings({ system }).securitySettings);
  const policy = settings[0] ?? readSystemSettings(null).securitySettings;
  if (settings.some(p => p.maxLoginAttempts !== policy.maxLoginAttempts || p.lockoutMinutes !== policy.lockoutMinutes)) {
    const message = '各場館登入規則不同，請先輸入場館代號。';
    return c.json({ success: false, code: 'TENANT_REQUIRED', error: message, message }, 400);
  }
  const key = createHash('sha256').update(JSON.stringify(['feedback', c.req.path, tenantSlug,
    identifier.trim().toLowerCase(), source])).digest('hex');
  return {
    clear: () => db.transaction(tx => tx.delete(loginFailures).where(eq(loginFailures.sourceKey, key))),
    async failed() {
      const until = await trackFailures(key, policy);
      const retrySeconds = until instanceof Date ? Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000)) : undefined;
      if (retrySeconds) c.header('Retry-After', String(retrySeconds));
      const message = retrySeconds ? `登入已暫時鎖定，請於 ${retrySeconds} 秒後再試。` : loginFailureMessage;
      return c.json({ success: false, code: 'INVALID_CREDENTIALS', error: message, message, retrySeconds }, 401);
    },
  };
}

async function trackFailures(sourceKey: string, policy: Awaited<ReturnType<typeof securitySettings>>,
  credential?: { password: string; passwordHash: string; userId: string | null; memberCredentialId: string | null }) {
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${sourceKey}, 0))`);
    const [row] = await tx.select().from(loginFailures).where(eq(loginFailures.sourceKey, sourceKey));
    const now = Date.now();
    if (row?.lockedUntil && row.lockedUntil.getTime() > now) {
      if (credential) await verify(dummyHashes[credential.memberCredentialId ? 'member' : 'user'], credential.password);
      return row.lockedUntil;
    }
    if (credential && await verify(credential.passwordHash, credential.password)) {
      if (row) await tx.delete(loginFailures).where(eq(loginFailures.sourceKey, sourceKey));
      return true;
    }
    const attempts = (row && !row.lockedUntil && row.expiresAt.getTime() > now ? row.attempts : 0) + 1;
    const lockedUntil = attempts >= policy.maxLoginAttempts ? new Date(now + policy.lockoutMinutes * 60_000) : null;
    const expiresAt = lockedUntil ?? new Date(now + 24 * 60 * 60_000);
    await tx.delete(loginFailures).where(lt(loginFailures.expiresAt, new Date(now)));
    await tx.insert(loginFailures).values({
      sourceKey, userId: credential?.userId, memberCredentialId: credential?.memberCredentialId,
      attempts, lockedUntil, expiresAt,
    }).onConflictDoUpdate({ target: loginFailures.sourceKey, set: { attempts, lockedUntil, expiresAt } });
    return lockedUntil;
  });
}
