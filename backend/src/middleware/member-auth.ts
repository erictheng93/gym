import { isDeviceActive } from '../services/device-sessions.js';
import { validAccount } from '../services/auth-cache.js';
import { isTenantBlocked } from '../utils/tenant-status.js';
import { db, members } from '../db/index.js';
import { eq } from 'drizzle-orm';
import { MiddlewareHandler } from 'hono';
import { verifyMemberAccessToken } from '../services/member-jwt.js';
import type { MemberInfo } from '../services/member-jwt.js';

// =============================================================================
// MEMBER AUTH MIDDLEWARE
// =============================================================================
// Authenticates member requests using JWT tokens from X-Member-Token header
// Sets member context: id, memberCode, branchId, tenantId

export type MemberVariables = {
  member: MemberInfo | null;
};

/**
 * Extract and validate member JWT from X-Member-Token header
 * Sets c.get('member') with member info if valid, null otherwise
 */
export const memberAuthMiddleware: MiddlewareHandler = async (c, next) => {
  const token = c.req.header('X-Member-Token');

  if (!token) {
    c.set('member', null);
    return next();
  }

  const member = await getMemberFromToken(token, c.req.method === 'GET' || c.req.method === 'HEAD');
  c.set('member', member);
  return next();
};

/**
 * Require authenticated member - returns 401 if not authenticated
 */
export const requireMember: MiddlewareHandler = async (c, next) => {
  const member = c.get('member') as MemberInfo | null;

  if (!member) {
    return c.json({
      success: false,
      error: '未授權，請先登入',
      code: 'UNAUTHORIZED',
    }, 401);
  }

  return next();
};

/**
 * Extract member ID from token without full middleware chain
 * Useful for optional auth endpoints
 */
export async function getMemberFromToken(token: string | undefined, allowCache = false): Promise<MemberInfo | null> {
  if (!token) return null;
  const info = verifyMemberAccessToken(token);
  if (!info || !await isDeviceActive('member', info.sessionId)) return null;
  const valid = await validAccount(`member:${info.id}:${info.tokenVersion}`, allowCache, async () => {
    const [row] = await db.select({ version: members.tokenVersion, status: members.status })
      .from(members).where(eq(members.id, info.id)).limit(1);
    return !!row && row.version === info.tokenVersion && row.status !== 'BANNED';
  });
  return valid && !await isTenantBlocked(info.tenantId, allowCache) ? info : null;
}
