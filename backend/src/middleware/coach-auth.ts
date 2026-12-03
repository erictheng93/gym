import { isDeviceActive } from '../services/device-sessions.js';
import { validAccount } from '../services/auth-cache.js';
import { isTenantBlocked } from '../utils/tenant-status.js';
import { db, employees, users, jobTitles } from '../db/index.js';
import { eq } from 'drizzle-orm';
import { MiddlewareHandler } from 'hono';
import { verifyCoachAccessToken, isCoachJobTitle } from '../services/coach-jwt.js';
import type { CoachInfo } from '../services/coach-jwt.js';

// =============================================================================
// COACH AUTH MIDDLEWARE
// =============================================================================
// Authenticates coach requests using JWT tokens from X-Coach-Token header
// Sets coach context: id, employeeCode, branchId, tenantId, jobTitle

export type CoachVariables = {
  coach: CoachInfo | null;
};

/**
 * Extract and validate coach JWT from X-Coach-Token header
 * Sets c.get('coach') with coach info if valid, null otherwise
 */
export const coachAuthMiddleware: MiddlewareHandler = async (c, next) => {
  const token = c.req.header('X-Coach-Token');

  if (!token) {
    c.set('coach', null);
    return next();
  }

  const coach = await getCoachFromToken(token, c.req.method === 'GET' || c.req.method === 'HEAD');
  c.set('coach', coach);
  return next();
};

/**
 * Require authenticated coach - returns 401 if not authenticated
 */
export const requireCoach: MiddlewareHandler = async (c, next) => {
  const coach = c.get('coach') as CoachInfo | null;

  if (!coach) {
    return c.json({
      success: false,
      error: '未授權，請先登入',
      code: 'UNAUTHORIZED',
    }, 401);
  }

  return next();
};

/**
 * Extract coach ID from token without full middleware chain
 * Useful for optional auth endpoints
 */
export async function getCoachFromToken(token: string | undefined, allowCache = false): Promise<CoachInfo | null> {
  if (!token) return null;
  const info = verifyCoachAccessToken(token);
  if (!info || !await isDeviceActive('coach', info.sessionId)) return null;
  const valid = await validAccount(`coach:${info.id}:${info.tokenVersion}`, allowCache, async () => {
    const [row] = await db.select({ version: users.tokenVersion, active: users.isActive, status: employees.status, title: jobTitles.code })
      .from(employees).innerJoin(users, eq(users.id, employees.userId)).innerJoin(jobTitles, eq(jobTitles.id, employees.jobTitleId))
      .where(eq(employees.id, info.id)).limit(1);
    return !!row && row.version === info.tokenVersion && row.active === true && row.status === 'ACTIVE' && isCoachJobTitle(row.title);
  });
  return valid && !await isTenantBlocked(info.tenantId, allowCache) ? info : null;
}
