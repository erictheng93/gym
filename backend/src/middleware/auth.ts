import { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { lucia, validateStaffSession } from '../auth/lucia.js';
import type { User, Session } from 'lucia';
import { db, employees, jobTitles } from '../db/index.js';
import { eq } from 'drizzle-orm';
import { isCoachJobTitle } from '../services/coach-jwt.js';
import { isTenantBlocked, TENANT_BLOCKED_RESPONSE } from '../utils/tenant-status.js';

export type AuthVariables = {
  user: User | null;
  session: Session | null;
};

export async function isCoachStaffAccount(user: Pick<User, 'role' | 'employeeId'>) {
  if (user.role === 'coach') return true;
  if (user.role !== 'staff' || !user.employeeId) return false;
  const [employee] = await db.select({ code: jobTitles.code }).from(employees)
    .innerJoin(jobTitles, eq(jobTitles.id, employees.jobTitleId))
    .where(eq(employees.id, user.employeeId));
  return !!employee && isCoachJobTitle(employee.code);
}

export const authMiddleware: MiddlewareHandler = async (c, next) => {
  // Check for session ID in cookie first, then Authorization header
  let sessionId = getCookie(c, lucia.sessionCookieName) ?? null;

  // Support Bearer token authentication
  if (!sessionId) {
    const authHeader = c.req.header('Authorization');
    if (authHeader?.startsWith('Bearer ')) {
      sessionId = authHeader.slice(7);
    }
  }

  if (!sessionId) {
    c.set('user', null);
    c.set('session', null);
    return next();
  }

  const { session, user } = await validateStaffSession(sessionId);

  // Existing staff sessions also lose access when an employee becomes a coach.
  if (session && user && await isCoachStaffAccount(user)) {
    await lucia.invalidateSession(session.id);
    c.header('Set-Cookie', lucia.createBlankSessionCookie().serialize());
    c.set('user', null);
    c.set('session', null);
    return next();
  }

  if (session && session.fresh) {
    const sessionCookie = lucia.createSessionCookie(session.id);
    c.header('Set-Cookie', sessionCookie.serialize());
  }

  if (!session) {
    const blankSessionCookie = lucia.createBlankSessionCookie();
    c.header('Set-Cookie', blankSessionCookie.serialize());
  }

  c.set('user', user);
  c.set('session', session);
  return next();
};

export const requireAuth: MiddlewareHandler = async (c, next) => {
  const user = c.get('user');
  const session = c.get('session');

  if (!user || !session) {
    return c.json({ success: false, error: '未授權，請先登入' }, 401);
  }

  if (!user.isActive) {
    return c.json({ success: false, error: '帳號已停用', code: 'ACCOUNT_DISABLED' }, 403);
  }

  // Platform admins stay in so they can reactivate a suspended gym
  if (user.role !== 'super_admin' && await isTenantBlocked(user.tenantId, c.req.method === 'GET' || c.req.method === 'HEAD')) {
    return c.json(TENANT_BLOCKED_RESPONSE, 403);
  }

  return next();
};

export const requireRole = (...roles: string[]): MiddlewareHandler => {
  return async (c, next) => {
    const user = c.get('user');

    if (!user) {
      return c.json({ success: false, error: '未授權' }, 401);
    }

    if (!roles.includes(user.role)) {
      return c.json({ success: false, error: '權限不足' }, 403);
    }

    return next();
  };
};
