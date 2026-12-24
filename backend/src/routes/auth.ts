import { auditLoginFailure, recordAuthentication, recordAuditEvent, type LoginAuditVariables } from '../services/audit-context.js';
import { loginFeedback, newPasswordSchema, passwordLengthError, verifyLoginPassword } from '../services/login-policy.js';
import { isCoachStaffAccount } from '../middleware/auth.js';
import { accountLoginLimiter, limitMax, rateLimiter } from '../middleware/rate-limiter.js';
import { invalidateAuthChecks } from '../services/auth-cache.js';
import { Hono } from 'hono';
import { isTenantBlocked, TENANT_BLOCKED_RESPONSE } from '../utils/tenant-status.js';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { hash, verify } from '@node-rs/argon2';
import { createStaffSession, invalidateSession, invalidateUserSessions, sessionCookie } from '../auth/staff-session.js';
import { db, users, tenants, employees, branches, jobTitles } from '../db/index.js';
import { eq, and, sql, isNull } from 'drizzle-orm';
import { requireAuth, authRateLimiter, getClientIp } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';

const EMPLOYEE_WITH_RELATIONS_SELECT = {
  id: employees.id,
  fullName: employees.fullName,
  employeeCode: employees.employeeCode,
  phone: employees.phone,
  branchId: employees.branchId,
  branchName: branches.name,
  jobTitleId: employees.jobTitleId,
  jobTitleName: jobTitles.name,
  permissions: sql`coalesce(${employees.customPermissions}, ${jobTitles.permissionsConfig}, '{}'::jsonb)`,
};

const AUTH_USER_SELECT = {
  id: users.id,
  email: users.email,
  role: users.role,
  passwordHash: users.passwordHash,
  employeeId: users.employeeId,
  tenantId: users.tenantId,
  tokenVersion: users.tokenVersion,
};

const PASSWORD_HASH_SELECT = {
  passwordHash: users.passwordHash,
};

const EMPLOYEE_PERMISSIONS_SELECT = {
  id: employees.id,
  status: employees.status,
  customPermissions: employees.customPermissions,
  jobTitleId: employees.jobTitleId,
  jobTitleName: jobTitles.name,
  permissionsConfig: jobTitles.permissionsConfig,
};

// Helper to fetch employee with relations
async function getEmployeeWithRelations(employeeId: string) {
  const [result] = await db
    .select(EMPLOYEE_WITH_RELATIONS_SELECT)
    .from(employees)
    .leftJoin(branches, eq(employees.branchId, branches.id))
    .leftJoin(jobTitles, eq(employees.jobTitleId, jobTitles.id))
    .where(eq(employees.id, employeeId))
    .limit(1);

  return result || null;
}

const app = new Hono<{ Variables: AuthVariables & TenantVariables & LoginAuditVariables }>();

// Keyed by account: a stolen session must not get unlimited guesses at the current password.
const changePasswordLimiter = rateLimiter({
  windowMs: 15 * 60_000,
  max: limitMax(10),
  keyGenerator: c => c.get('user')!.id,
  message: '密碼變更嘗試過於頻繁，請稍後再試',
});

const SESSION_REJECTED = { success: false, error: '登入狀態已失效，請重新登入' } as const;

const loginSchema = z.object({
  tenantSlug: z.string().trim().min(1).max(100).optional(),
  email: z.string().email('請輸入有效的電子郵件'),
  password: z.string().min(1, '請輸入密碼'),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, '請輸入目前密碼'),
  newPassword: newPasswordSchema,
});

app.post('/login', authRateLimiter, zValidator('json', loginSchema),
  accountLoginLimiter(['email'], 15),
  accountLoginLimiter(['email'], 20, { perSource: false, windowMs: 15 * 60_000 }),
  auditLoginFailure('users'), async (c) => {
  const { email, password, tenantSlug } = c.req.valid('json');
  const source = getClientIp(c);
  const feedback = await loginFeedback(c, email, source, tenantSlug);
  if (feedback instanceof Response) return feedback;
  const candidates = await db.select(AUTH_USER_SELECT).from(users)
    .leftJoin(tenants, eq(tenants.id, users.tenantId))
    .where(and(eq(users.email, email.toLowerCase()), eq(users.isActive, true), tenantSlug === '@platform' ? isNull(users.tenantId) : tenantSlug ? eq(tenants.slug, tenantSlug) : undefined))
    .limit(11);
  c.set('auditLoginTarget', candidates.length === 1 ? candidates[0] : undefined);
  if (!candidates.length || candidates.length > 10) {
    await verifyLoginPassword(c, 'user', null, password, null, source);
    return feedback.failed();
  }
  const verified = [];
  // A throttled account is skipped, not checked, so it cannot block another account sharing the email.
  for (const candidate of candidates) {
    if (await verifyLoginPassword(c, 'user', candidate, password, candidate.tenantId, source)) verified.push(candidate);
  }
  if (!verified.length) return feedback.failed();
  await feedback.clear();
  // A throttled account is not a candidate: with one verified match the user signs in to it.
  if (verified.length !== 1) return c.json({ success: false, error: '請從所屬場館登入', code: 'MULTIPLE_ACCOUNTS' }, 409);
  const [user] = verified;

  if (await isCoachStaffAccount(user)) {
    return c.json({ success: false, error: '請使用教練端登入', code: 'COACH_APP_REQUIRED' }, 403);
  }

  if (user.role !== 'super_admin' && await isTenantBlocked(user.tenantId)) {
    return c.json(TENANT_BLOCKED_RESPONSE, 403);
  }

  const [session, , employee] = await Promise.all([
    createStaffSession(user),
    db.transaction(async tx => tx.update(users).set({ lastLoginAt: new Date(), lockedUntil: null, failedAttempts: 0 }).where(eq(users.id, user.id))),
    user.employeeId ? getEmployeeWithRelations(user.employeeId) : Promise.resolve(null),
  ]);
  if (!session) return c.json(SESSION_REJECTED, 401);

  await recordAuthentication('login', 'users', user);
  c.header('Set-Cookie', sessionCookie(session.token));

  return c.json({
    success: true,
    data: {
      token: session.token,
      expiresAt: session.expiresAt,
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        permissions: employee?.permissions ?? {},
        employeeId: user.employeeId,
        tenantId: user.tenantId,
      },
      employee: employee ? {
        id: employee.id,
        fullName: employee.fullName,
        employeeCode: employee.employeeCode,
        branchId: employee.branchId,
        branchName: employee.branchName,
        jobTitleId: employee.jobTitleId,
        jobTitleName: employee.jobTitleName,
      } : null,
    },
  });
});

app.post('/logout', async (c) => {
  const session = c.get('session');

  if (session) {
    await invalidateSession(session.id);
    const user = c.get('user');
    if (user) await recordAuthentication('logout', 'users', user);
  }

  c.header('Set-Cookie', sessionCookie(''));

  return c.json({ success: true, message: '已登出' });
});

app.get('/me', requireAuth, async (c) => {
  const user = c.get('user');

  if (!user) {
    return c.json({ success: false, error: '未授權' }, 401);
  }

  const employee = user.employeeId
    ? await getEmployeeWithRelations(user.employeeId)
    : null;

  return c.json({
    success: true,
    data: {
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        permissions: employee?.permissions ?? {},
        employeeId: user.employeeId,
        tenantId: user.tenantId,
        isActive: user.isActive,
      },
      employee: employee ? {
        id: employee.id,
        fullName: employee.fullName,
        employeeCode: employee.employeeCode,
        phone: employee.phone,
        branchId: employee.branchId,
        branchName: employee.branchName,
        jobTitleId: employee.jobTitleId,
        jobTitleName: employee.jobTitleName,
      } : null,
    },
  });
});

app.post('/change-password', requireAuth, zValidator('json', changePasswordSchema), changePasswordLimiter, async (c) => {
  const user = c.get('user');
  const { currentPassword, newPassword } = c.req.valid('json');

  if (!user) {
    return c.json({ success: false, error: '未授權' }, 401);
  }

  const [dbUser] = await db
    .select(PASSWORD_HASH_SELECT)
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1);

  if (!dbUser?.passwordHash) {
    return c.json({ success: false, error: '無法變更密碼' }, 400);
  }

  const validPassword = await verify(dbUser.passwordHash, currentPassword);
  if (!validPassword) {
    return c.json({ success: false, error: '目前密碼錯誤' }, 401);
  }

  const passwordError = await passwordLengthError(newPassword, user.tenantId);
  if (passwordError) return c.json({ success: false, error: passwordError }, 400);
  const newPasswordHash = await hash(newPassword, {
    memoryCost: 19456,
    timeCost: 2,
    outputLen: 32,
    parallelism: 1,
  });

  const updated = await db.transaction(async tx => {
    // Only over the hash verified above, never over a reset committed meanwhile.
    const [row] = await tx.update(users).set({
      tokenVersion: sql`${users.tokenVersion} + 1`,
      passwordHash: newPasswordHash,
      updatedAt: new Date(),
    }).where(and(eq(users.id, user.id), eq(users.passwordHash, dbUser.passwordHash!))).returning({ tokenVersion: users.tokenVersion });
    if (row) await recordAuditEvent(tx, { action: 'password_change', resourceType: 'users', resourceId: user.id });
    return row;
  });
  if (!updated) return c.json(SESSION_REJECTED, 401);

  await invalidateAuthChecks();
  await invalidateUserSessions(user.id);

  const session = await createStaffSession({ ...user, tokenVersion: updated.tokenVersion });
  // Null only if the account changed again already: the password is saved, the user signs in anew.
  c.header('Set-Cookie', sessionCookie(session?.token ?? ''));

  return c.json({ success: true, message: '密碼已變更' });
});

app.post('/refresh', async (c) => {
  const session = c.get('session');
  const user = c.get('user');

  if (!session || !user) {
    return c.json({ success: false, error: '未授權' }, 401);
  }

  const newSession = await createStaffSession(user, session.id);
  // No cookie change here: a concurrent refresh that won has already set the new one.
  if (!newSession) return c.json(SESSION_REJECTED, 401);
  c.header('Set-Cookie', sessionCookie(newSession.token));

  return c.json({
    success: true,
    data: {
      token: newSession.token,
      expiresAt: newSession.expiresAt,
    },
  });
});

// Get current user's effective permissions
app.get('/me/permissions', requireAuth, async (c) => {
  const user = c.get('user');

  if (!user) {
    return c.json({ success: false, error: '未授權' }, 401);
  }

  if (!user.employeeId) {
    // User has no employee record - return empty permissions
    return c.json({
      success: true,
      data: {
        employeeStatus: 'no_employee',
        permissions: {},
      },
    });
  }

  // Get employee with job title permissions
  const [result] = await db
    .select(EMPLOYEE_PERMISSIONS_SELECT)
    .from(employees)
    .leftJoin(jobTitles, eq(employees.jobTitleId, jobTitles.id))
    .where(eq(employees.id, user.employeeId))
    .limit(1);

  if (!result) {
    return c.json({
      success: true,
      data: {
        employeeStatus: 'no_employee',
        permissions: {},
      },
    });
  }

  // Check employee status
  if (result.status !== 'ACTIVE') {
    return c.json({
      success: true,
      data: {
        employeeStatus: 'inactive',
        permissions: {},
      },
    });
  }

  // Determine effective permissions (custom > job title default)
  let permissions = {};

  if (result.customPermissions && typeof result.customPermissions === 'object') {
    permissions = result.customPermissions;
  } else if (result.permissionsConfig && typeof result.permissionsConfig === 'object') {
    permissions = result.permissionsConfig;
  }

  return c.json({
    success: true,
    data: {
      employeeStatus: 'active',
      jobTitleName: result.jobTitleName,
      permissions,
    },
  });
});

export default app;
