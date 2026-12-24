import { createHash, randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { securitySettings } from '../services/login-policy.js';
import { readSystemSettings } from '../services/system-settings.js';
import { db, users, sessions, tenants } from '../db/index.js';
import type { USER_ROLE } from '../db/schema.js';

// Staff login sessions. The client holds an opaque random token; the DB keeps only its SHA-256 (sessions.id).

export const SESSION_COOKIE = 'gym_session';

export interface User {
  id: string;
  email: string;
  role: typeof USER_ROLE[number];
  employeeId: string | null;
  tenantId: string | null;
  isActive: boolean | null;
  /** Internal: never put it in a response. */
  tokenVersion: number;
}

/** `id` is the stored hash: usable to delete the row, never as a credential. */
export interface Session {
  id: string;
  userId: string;
  expiresAt: Date;
  /** Expiry was just extended, so the cookie must be re-issued. */
  fresh: boolean;
}

const secure = process.env.NODE_ENV === 'production';
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** Same Set-Cookie value Lucia v3 produced: 400-day Max-Age (its `expires: false`), Max-Age=0 for an empty token. */
export function sessionCookie(token: string) {
  return `${SESSION_COOKIE}=${token}; HttpOnly; Max-Age=${token ? 34_560_000 : 0}; Path=/; SameSite=Lax${secure ? '; Secure' : ''}`;
}

/**
 * Null (answer 401) when the account was deactivated or its password changed since the caller
 * authenticated it, or when `replaces` (the session being refreshed) is already gone.
 */
export async function createStaffSession(user: { id: string; tenantId: string | null; tokenVersion: number }, replaces?: string) {
  const { sessionTimeout } = await securitySettings(user.tenantId);
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + sessionTimeout * 60_000);
  const created = await db.transaction(async tx => {
    // The share lock makes a concurrent reset/deactivation wait, or be seen here once committed.
    const [account] = await tx.select({ id: users.id }).from(users)
      .where(and(eq(users.id, user.id), eq(users.isActive, true), eq(users.tokenVersion, user.tokenVersion))).for('share');
    if (!account) return false;
    if (replaces && !(await tx.delete(sessions).where(eq(sessions.id, replaces)).returning({ id: sessions.id })).length) return false;
    await tx.insert(sessions).values({ id: hashToken(token), userId: user.id, expiresAt });
    return true;
  });
  return created ? { token, expiresAt } : null;
}

/**
 * Lucia v3 validateSession semantics, with the lifetime taken from the user's tenant:
 * expired (now >= expiresAt) deletes the row; less than half the lifetime left extends it to a
 * full lifetime and marks it fresh; otherwise an expiry beyond the tenant's (shortened) lifetime is clamped down.
 */
export async function validateStaffSession(token: string): Promise<{ user: User; session: Session } | { user: null; session: null }> {
  const id = hashToken(token);
  const [row] = await db.select({
    user: { id: users.id, email: users.email, role: users.role, employeeId: users.employeeId, tenantId: users.tenantId, isActive: users.isActive, tokenVersion: users.tokenVersion },
    userId: sessions.userId, expiresAt: sessions.expiresAt, settings: tenants.settings,
  }).from(sessions).innerJoin(users, eq(users.id, sessions.userId)).leftJoin(tenants, eq(tenants.id, users.tenantId))
    .where(eq(sessions.id, id)).limit(1);
  if (!row) return { user: null, session: null };

  const now = Date.now();
  if (row.expiresAt.getTime() <= now) {
    await invalidateSession(id);
    return { user: null, session: null };
  }
  const lifetime = readSystemSettings(row.settings).securitySettings.sessionTimeout * 60_000;
  const latest = new Date(now + lifetime);
  const fresh = row.expiresAt.getTime() - lifetime / 2 <= now;
  const expiresAt = fresh || row.expiresAt > latest ? latest : row.expiresAt;
  if (expiresAt !== row.expiresAt) await db.transaction(async tx => tx.update(sessions).set({ expiresAt }).where(eq(sessions.id, id)));
  return { user: row.user, session: { id, userId: row.userId, expiresAt, fresh } };
}

export async function invalidateSession(id: string) {
  await db.transaction(async tx => tx.delete(sessions).where(eq(sessions.id, id)));
}

export async function invalidateUserSessions(userId: string) {
  await db.transaction(async tx => tx.delete(sessions).where(eq(sessions.userId, userId)));
}
