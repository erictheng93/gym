import { auditLoginFailure, recordAuthentication, recordAuditEvent, type LoginAuditVariables } from '../services/audit-context.js';
import { loginFeedback, newPasswordSchema, passwordLengthError, verifyLoginPassword } from '../services/login-policy.js';
import { accountLoginLimiter } from '../middleware/rate-limiter.js';
import { updateDeviceSession } from '../services/device-sessions.js';
import { invalidateAuthChecks } from '../services/auth-cache.js';
import { Hono } from 'hono';
import { isTenantBlocked, TENANT_BLOCKED_RESPONSE } from '../utils/tenant-status.js';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { verify, hash } from '@node-rs/argon2';
import { db, employees, branches, users, tenants, jobTitles } from '../db/index.js';
import { and, eq, sql } from 'drizzle-orm';
import { rateLimiter, limitMax, coachAuthMiddleware, requireCoach, getClientIp } from '../middleware/index.js';
import type { CoachVariables } from '../middleware/index.js';
import { coachJwtService, isCoachJobTitle } from '../services/coach-jwt.js';

// =============================================================================
// COACH AUTH ROUTES
// =============================================================================
// Authentication endpoints for coach-app
// Uses X-Coach-Token header for auth (separate from Admin auth)

const app = new Hono<{ Variables: CoachVariables & LoginAuditVariables }>();

// -----------------------------------------------------------------------------
// Password Hashing Config (Argon2id)
// -----------------------------------------------------------------------------

const ARGON2_OPTIONS = {
  memoryCost: 65536, // 64 MB
  timeCost: 3,       // 3 iterations
  parallelism: 4,
  outputLen: 32,
};

// -----------------------------------------------------------------------------
// Rate Limiters
// -----------------------------------------------------------------------------

const loginRateLimiter = rateLimiter({
  windowMs: 60_000,
  max: limitMax(30),
  keyGenerator: (c) => `coach:login:${getClientIp(c)}`,
  message: '登入嘗試過於頻繁，請稍後再試',
});

const changePasswordRateLimiter = rateLimiter({
  windowMs: 15 * 60_000,
  max: limitMax(10),
  keyGenerator: (c) => `coach:change-password:${c.get('coach')!.id}`,
  message: '密碼變更嘗試過於頻繁，請稍後再試',
});

// -----------------------------------------------------------------------------
// Validation Schemas
// -----------------------------------------------------------------------------

const loginSchema = z.object({
  tenantSlug: z.string().trim().min(1).max(100).optional(),
  email: z.string().email().optional(),
  employee_code: z.string().optional(),
  password: z.string().min(1, '請輸入密碼'),
}).refine(data => Boolean(data.email) !== Boolean(data.employee_code), {
  message: '請擇一提供 Email 或員工編號',
});

const refreshSchema = z.object({
  refresh_token: z.string().min(1, '請提供 refresh token'),
});

const changePasswordSchema = z.object({
  current_password: z.string().min(1, '請輸入目前密碼'),
  new_password: newPasswordSchema,
});

const COACH_LOGIN_EMPLOYEE_SELECT = {
  id: employees.id,
  userId: employees.userId,
  employeeCode: employees.employeeCode,
  fullName: employees.fullName,
  email: employees.email,
  branchId: employees.branchId,
  jobTitleId: employees.jobTitleId,
  status: employees.status,
  tenantId: employees.tenantId,
};

const COACH_USER_AUTH_SELECT = {
  tokenVersion: users.tokenVersion,
  id: users.id,
  passwordHash: users.passwordHash,
  isActive: users.isActive,
};

const COACH_JOB_TITLE_SELECT = {
  id: jobTitles.id,
  name: jobTitles.name,
  code: jobTitles.code,
};

const COACH_JOB_TITLE_CODE_SELECT = {
  code: jobTitles.code,
};

const COACH_BRANCH_SELECT = {
  id: branches.id,
  name: branches.name,
  tenantId: branches.tenantId,
};

const COACH_REFRESH_EMPLOYEE_SELECT = {
  tokenVersion: users.tokenVersion,
  activeUser: users.isActive,
  id: employees.id,
  employeeCode: employees.employeeCode,
  fullName: employees.fullName,
  email: employees.email,
  branchId: employees.branchId,
  jobTitleId: employees.jobTitleId,
  status: employees.status,
  tenantId: employees.tenantId,
};

const COACH_CHANGE_PW_EMPLOYEE_SELECT = {
  id: employees.id,
  userId: employees.userId,
};

const COACH_CHANGE_PW_USER_SELECT = {
  id: users.id,
  passwordHash: users.passwordHash,
};

const COACH_ME_EMPLOYEE_SELECT = {
  id: employees.id,
  employeeCode: employees.employeeCode,
  fullName: employees.fullName,
  email: employees.email,
  phone: employees.phone,
  branchId: employees.branchId,
  jobTitleId: employees.jobTitleId,
  status: employees.status,
  tenantId: employees.tenantId,
};

const COACH_ME_BRANCH_SELECT = {
  id: branches.id,
  name: branches.name,
};

// -----------------------------------------------------------------------------
// POST /api/coach/auth/login - Coach Login
// -----------------------------------------------------------------------------

app.post(
  '/login',
  loginRateLimiter,
  zValidator('json', loginSchema),
  accountLoginLimiter(['email', 'employee_code'], 15),
  accountLoginLimiter(['email', 'employee_code'], 20, { perSource: false, windowMs: 15 * 60_000 }),
  auditLoginFailure('employees'),
  async (c) => {
    const { email, employee_code, password, tenantSlug } = c.req.valid('json');
    const slug = tenantSlug ?? (process.env.TENANT_SLUG || 'gym-nexus');
    const source = getClientIp(c);
    const feedback = await loginFeedback(c, email ?? employee_code!, source, tenantSlug);
    if (feedback instanceof Response) return feedback;
    const rows = await db.select({ employee: COACH_LOGIN_EMPLOYEE_SELECT, user: COACH_USER_AUTH_SELECT }).from(employees)
      .innerJoin(users, and(eq(users.id, employees.userId), eq(users.tenantId, employees.tenantId)))
      .innerJoin(tenants, eq(tenants.id, employees.tenantId))
      .where(and(eq(tenants.slug, slug),
        email ? eq(sql`lower(${employees.email})`, email.toLowerCase()) : eq(employees.employeeCode, employee_code!)))
      .limit(2);
    // Ambiguous email within one gym can still be resolved with its unique employee code.
    const match = rows.length === 1 ? rows[0] : undefined;
    c.set('auditLoginTarget', match?.employee);
    const result = await verifyLoginPassword(c, 'user', match?.user ?? null, password, match?.employee.tenantId ?? null, source);
    if (!result || !match) return feedback.failed();
    await feedback.clear();
    const { employee, user } = match;
    if (!user.isActive || employee.status !== 'ACTIVE') return c.json({ success: false, message: '帳號已停用', code: 'ACCOUNT_INACTIVE' }, 403);
    if (await isTenantBlocked(employee.tenantId)) return c.json(TENANT_BLOCKED_RESPONSE, 403);

    // Concurrently get job title and branch info
    const [[jobTitle], [branch]] = await Promise.all([
      db
        .select(COACH_JOB_TITLE_SELECT)
        .from(jobTitles)
        .where(eq(jobTitles.id, employee.jobTitleId))
        .limit(1),
      db
        .select(COACH_BRANCH_SELECT)
        .from(branches)
        .where(eq(branches.id, employee.branchId))
        .limit(1),
    ]);

    // Generate tokens
    if (!jobTitle || !isCoachJobTitle(jobTitle.code)) {
      return c.json({ success: false, message: '此帳號沒有教練權限', code: 'COACH_REQUIRED' }, 403);
    }
    const tokens = coachJwtService.generateTokens({
      tokenVersion: user.tokenVersion,
      id: employee.id,
      employeeCode: employee.employeeCode,
      branchId: employee.branchId,
      tenantId: employee.tenantId || branch?.tenantId || '',
      jobTitle: jobTitle.code,
    });

    // Update last login
    await db.transaction(async tx => tx
      .update(users)
      .set({ lastLoginAt: new Date(), lockedUntil: null, failedAttempts: 0 })
      .where(eq(users.id, user.id)));

    await recordAuthentication('login', 'employees', employee);
    return c.json({
      success: true,
      message: '登入成功',
      coach: {
        id: employee.id,
        employee_code: employee.employeeCode,
        full_name: employee.fullName,
        email: employee.email,
        branch_id: employee.branchId,
        job_title: jobTitle?.name || 'Coach',
      },
      branch: branch ? {
        id: branch.id,
        name: branch.name,
      } : null,
      access_token: tokens.accessToken,
      refresh_token: tokens.refreshToken,
      expires_in: tokens.expiresIn,
    });
  }
);

// -----------------------------------------------------------------------------
// POST /api/coach/auth/refresh - Refresh Access Token
// -----------------------------------------------------------------------------

app.post(
  '/refresh',
  zValidator('json', refreshSchema),
  async (c) => {
    const { refresh_token } = c.req.valid('json');

    // Verify refresh token
    const tokenData = coachJwtService.verifyRefreshToken(refresh_token);

    if (!tokenData) {
      return c.json({
        success: false,
        message: 'Token 已過期，請重新登入',
        code: 'INVALID_TOKEN',
      }, 401);
    }

    // Get employee info
    const [employee] = await db
      .select(COACH_REFRESH_EMPLOYEE_SELECT)
      .from(employees)
      .innerJoin(users, eq(users.id, employees.userId))
      .where(eq(employees.id, tokenData.employeeId))
      .limit(1);

    if (!employee || !employee.activeUser || employee.status !== 'ACTIVE') {
      return c.json({
        success: false,
        message: '帳號已停用',
        code: 'ACCOUNT_INACTIVE',
      }, 403);
    }

    if (tokenData.tokenVersion !== employee.tokenVersion) {
      return c.json({ success: false, message: '請重新登入', code: 'INVALID_TOKEN' }, 401);
    }
    // Get job title
    const [jobTitle] = await db
      .select(COACH_JOB_TITLE_CODE_SELECT)
      .from(jobTitles)
      .where(eq(jobTitles.id, employee.jobTitleId))
      .limit(1);

    // Generate new tokens
    if (!jobTitle || !isCoachJobTitle(jobTitle.code)) {
      return c.json({ success: false, message: '此帳號沒有教練權限', code: 'COACH_REQUIRED' }, 403);
    }
    if (!await updateDeviceSession('coach', tokenData.sessionId, tokenData.jti)) {
      return c.json({ success: false, message: '請重新登入', code: 'INVALID_TOKEN' }, 401);
    }
    const tokens = coachJwtService.generateTokens({
      sessionId: tokenData.sessionId,
      tokenVersion: employee.tokenVersion,
      id: employee.id,
      employeeCode: employee.employeeCode,
      branchId: employee.branchId,
      tenantId: employee.tenantId || '',
      jobTitle: jobTitle.code,
    });

    return c.json({
      success: true,
      access_token: tokens.accessToken,
      refresh_token: tokens.refreshToken,
      expires_in: tokens.expiresIn,
    });
  }
);

// -----------------------------------------------------------------------------
// POST /api/coach/auth/change-password - Change Password
// -----------------------------------------------------------------------------

app.post(
  '/change-password',
  coachAuthMiddleware,
  requireCoach,
  zValidator('json', changePasswordSchema),
  changePasswordRateLimiter,
  async (c) => {
    const coach = c.get('coach')!;
    const { current_password, new_password } = c.req.valid('json');

    // Get employee and user
    const [employee] = await db
      .select(COACH_CHANGE_PW_EMPLOYEE_SELECT)
      .from(employees)
      .where(eq(employees.id, coach.id))
      .limit(1);

    if (!employee?.userId) {
      return c.json({
        success: false,
        message: '帳號設定錯誤',
        code: 'ACCOUNT_ERROR',
      }, 400);
    }

    const [user] = await db
      .select(COACH_CHANGE_PW_USER_SELECT)
      .from(users)
      .where(eq(users.id, employee.userId))
      .limit(1);

    if (!user?.passwordHash) {
      return c.json({
        success: false,
        message: '帳號未設定密碼',
        code: 'NO_PASSWORD_SET',
      }, 400);
    }

    // Verify current password
    const isValid = await verify(user.passwordHash, current_password, ARGON2_OPTIONS);

    if (!isValid) {
      return c.json({
        success: false,
        message: '目前密碼錯誤',
        code: 'WRONG_PASSWORD',
      }, 401);
    }

    if (new_password === current_password) {
      return c.json({ success: false, message: '新密碼不可與目前密碼相同' }, 400);
    }

    // Hash and update new password
    const passwordError = await passwordLengthError(new_password, coach.tenantId);
    if (passwordError) return c.json({ success: false, message: passwordError }, 400);
    const newPasswordHash = await hash(new_password, ARGON2_OPTIONS);

    const updated = await db.transaction(async tx => {
      // Only over the hash verified above, never over a reset committed meanwhile.
      const [row] = await tx
        .update(users)
        .set({
          tokenVersion: sql`${users.tokenVersion} + 1`,
          passwordHash: newPasswordHash,
          updatedAt: new Date(),
        })
        .where(and(eq(users.id, user.id), eq(users.passwordHash, user.passwordHash!))).returning({ tokenVersion: users.tokenVersion });
      if (row) await recordAuditEvent(tx, { action: 'password_change', resourceType: 'users', resourceId: user.id, branchId: coach.branchId });
      return row;
    });
    if (!updated) return c.json({ success: false, message: '密碼已被變更，請重新登入', code: 'PASSWORD_CHANGED' }, 401);
    await invalidateAuthChecks();
    const pair = coachJwtService.generateTokens({ ...coach, sessionId: undefined, tokenVersion: updated.tokenVersion });

    return c.json({
      success: true,
      message: '密碼變更成功',
      access_token: pair.accessToken, refresh_token: pair.refreshToken,
    });
  }
);

// -----------------------------------------------------------------------------
// GET /api/coach/me - Get Current Coach Info
// -----------------------------------------------------------------------------

app.get(
  '/me',
  coachAuthMiddleware,
  requireCoach,
  async (c) => {
    const coach = c.get('coach')!;

    // Get full employee info
    const [employee] = await db
      .select(COACH_ME_EMPLOYEE_SELECT)
      .from(employees)
      .where(eq(employees.id, coach.id))
      .limit(1);

    if (!employee) {
      return c.json({
        success: false,
        error: '找不到教練資料',
        code: 'NOT_FOUND',
      }, 404);
    }

    // Concurrently get job title and branch info
    const [[jobTitle], [branch]] = await Promise.all([
      db
        .select(COACH_JOB_TITLE_SELECT)
        .from(jobTitles)
        .where(eq(jobTitles.id, employee.jobTitleId))
        .limit(1),
      db
        .select(COACH_ME_BRANCH_SELECT)
        .from(branches)
        .where(eq(branches.id, employee.branchId))
        .limit(1),
    ]);

    return c.json({
      success: true,
      data: {
        id: employee.id,
        employee_code: employee.employeeCode,
        full_name: employee.fullName,
        email: employee.email,
        phone: employee.phone,
        branch_id: employee.branchId,
        branch_name: branch?.name,
        job_title: jobTitle?.name,
        job_title_code: jobTitle?.code,
        status: employee.status,
      },
    });
  }
);

app.post('/logout', coachAuthMiddleware, async (c) => {
  const coach = c.get('coach');
  const body = await c.req.json<{ refresh_token?: unknown }>().catch(() => null);
  const refresh = typeof body?.refresh_token === 'string' ? coachJwtService.verifyRefreshToken(body.refresh_token) : null;
  if (coach && refresh && (coach.id !== refresh.employeeId || coach.sessionId !== refresh.sessionId)) {
    return c.json({ success: false, message: '登入資訊不符' }, 401);
  }
  const sid = coach?.sessionId ?? refresh?.sessionId;
  if (!sid) return c.json({ success: false, message: '請重新登入', code: 'UNAUTHORIZED' }, 401);
  await updateDeviceSession('coach', sid);
  const target = coach ?? (await db.select({ id: employees.id, tenantId: employees.tenantId, branchId: employees.branchId })
    .from(employees).where(eq(employees.id, refresh!.employeeId)).limit(1))[0];
  await recordAuthentication('logout', 'employees', target ?? { id: refresh!.employeeId, tenantId: null });
  return c.json({ success: true });
});

export default app;
