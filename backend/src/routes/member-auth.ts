import { passwordLengthError, recordFailedLogin, securitySettings } from '../services/login-policy.js';
import { accountLoginLimiter } from '../middleware/rate-limiter.js';
import { contactPhoneSchema, normalizedPhoneColumn } from '../services/member-phone.js';
import { updateDeviceSession } from '../services/device-sessions.js';
import { invalidateAuthChecks } from '../services/auth-cache.js';
import { Hono } from 'hono';
import { isTenantBlocked, TENANT_BLOCKED_RESPONSE } from '../utils/tenant-status.js';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { hash, verify } from '@node-rs/argon2';
import { db, members, branches, memberCredentials, tenants } from '../db/index.js';
import { eq, and, gt, or, sql, asc } from 'drizzle-orm';
import { rateLimiter, limitMax, memberAuthMiddleware, requireMember, getClientIp } from '../middleware/index.js';
import type { MemberVariables } from '../middleware/index.js';
import crypto from 'crypto';
import { memberJwtService, getRecoveryTokenHash } from '../services/member-jwt.js';
import { emailService } from '../services/email.js';
import { escapeHtml } from '../utils/html.js';

// =============================================================================
// MEMBER PASSWORD AUTH ROUTES
// =============================================================================
// Password-based authentication for member-app
// Endpoints: /login, /set-password, /change-password, /has-password,
//            /forgot-password, /reset-password

// Tenant scope: one email/phone can belong to members of several gyms (tenants).
// The member-app is deployed per gym and sends that gym's `tenantSlug`; login
// and forgot-password then only look at that tenant. Without it, an identifier
// that matches several members is never resolved by guessing:
//   - login answers only after a password check: exactly one matching account
//     whose password verifies logs in, more than one is 409 MULTIPLE_ACCOUNTS,
//     none is the same generic 401 as an unknown account (and no failed-attempt
//     counter moves, so guesses against one gym cannot lock another gym's member);
//   - forgot-password mails a reset link for each match to that mailbox.
// reset-password needs no scope: its token names the member.

/** More rows than this are never needed: any count above 1 is "ambiguous". */
const LOGIN_LOOKUP_LIMIT = 10;

const app = new Hono<{ Variables: MemberVariables }>();

// -----------------------------------------------------------------------------
// Password Hashing Config (Argon2id)
// -----------------------------------------------------------------------------

const ARGON2_OPTIONS = {
  memoryCost: 65536, // 64 MB
  timeCost: 3,       // 3 iterations
  parallelism: 4,
  outputLen: 32,
};

const CREDENTIALS_HASH_SELECT = {
  id: memberCredentials.id,
  passwordHash: memberCredentials.passwordHash,
};

const CREDENTIALS_RESET_SELECT = {
  id: memberCredentials.id,
  passwordResetTokenHash: memberCredentials.passwordResetTokenHash,
};

const MEMBER_LOGIN_SELECT = {
  member: {
    id: members.id,
    tokenVersion: members.tokenVersion,
    memberCode: members.memberCode,
    email: members.email,
    fullName: members.fullName,
    branchId: members.branchId,
    tenantId: members.tenantId,
    status: members.status,
  },
  credentials: memberCredentials,
  branch: {
    id: branches.id,
    name: branches.name,
    tenantId: branches.tenantId,
  },
};

const MEMBER_CREDENTIALS_ID_SELECT = {
  id: memberCredentials.id,
};

const MEMBER_FORGOT_PW_SELECT = {
  id: members.id,
  fullName: members.fullName,
  email: members.email,
  status: members.status,
};

// -----------------------------------------------------------------------------
// Rate Limiters
// -----------------------------------------------------------------------------

const loginRateLimiter = rateLimiter({
  windowMs: 60_000,
  max: limitMax(30),
  keyGenerator: (c) => `member:login:${getClientIp(c)}`,
  message: '登入嘗試過於頻繁，請稍後再試',
});

const passwordResetRateLimiter = rateLimiter({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: limitMax(3),
  keyGenerator: (c) => `member:reset:${getClientIp(c)}`,
  message: '密碼重設請求過多，請稍後再試',
});

// -----------------------------------------------------------------------------
// Validation Schemas
// -----------------------------------------------------------------------------

const loginSchema = z.object({
  email: z.string().optional(),
  account: z.string().optional(),
  phone: z.string().optional(),
  password: z.string().min(8, '密碼至少 8 個字元'),
  tenantSlug: z.string().trim().min(1).max(100).optional(),
}).superRefine((data, ctx) => {
  const identifier = (data.account || data.phone || data.email || '').trim();
  if (!identifier) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '請輸入電子郵件或手機號碼',
      path: ['email'],
    });
    return;
  }
  // If email was provided alone (e.g. from existing API clients or tests),
  // reject if it's neither a valid email nor a valid phone number.
  if (data.email && !data.account && !data.phone) {
    const isPhone = contactPhoneSchema.safeParse(data.email).success;
    const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email);
    if (!isEmail && !isPhone) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '請輸入有效的 Email 或手機號碼',
        path: ['email'],
      });
    }
  }
});

const setPasswordSchema = z.object({
  password: z.string()
    .min(8, '密碼至少 8 個字元')
    .max(72, '密碼最多 72 個字元')
    .regex(/[A-Z]/, '密碼需包含大寫字母')
    .regex(/[a-z]/, '密碼需包含小寫字母')
    .regex(/[0-9]/, '密碼需包含數字'),
  confirmPassword: z.string(),
}).refine(data => data.password === data.confirmPassword, {
  message: '密碼確認不一致',
  path: ['confirmPassword'],
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, '請輸入目前密碼'),
  newPassword: z.string()
    .min(8, '密碼至少 8 個字元')
    .max(72, '密碼最多 72 個字元')
    .regex(/[A-Z]/, '密碼需包含大寫字母')
    .regex(/[a-z]/, '密碼需包含小寫字母')
    .regex(/[0-9]/, '密碼需包含數字'),
  confirmPassword: z.string(),
}).refine(data => data.newPassword === data.confirmPassword, {
  message: '密碼確認不一致',
  path: ['confirmPassword'],
});

const forgotPasswordSchema = z.object({
  email: z.string().email('請輸入有效的 Email'),
  tenantSlug: z.string().trim().min(1).max(100).optional(),
});

const resetPasswordSchema = z.object({
  token: z.string().min(1, '請提供重設 token'),
  password: z.string()
    .min(8, '密碼至少 8 個字元')
    .max(72, '密碼最多 72 個字元')
    .regex(/[A-Z]/, '密碼需包含大寫字母')
    .regex(/[a-z]/, '密碼需包含小寫字母')
    .regex(/[0-9]/, '密碼需包含數字'),
  confirmPassword: z.string(),
}).refine(data => data.password === data.confirmPassword, {
  message: '密碼確認不一致',
  path: ['confirmPassword'],
});

// -----------------------------------------------------------------------------
// POST /api/member/auth/login - Email/Password Login
// -----------------------------------------------------------------------------

app.post(
  '/login',
  loginRateLimiter,
  zValidator('json', loginSchema), accountLoginLimiter(['account', 'phone', 'email'], 15),
  async (c) => {
    const { email, account, phone, password, tenantSlug } = c.req.valid('json');
    const identifier = (account || phone || email || '').trim();

    const isEmail = identifier.includes('@');
    const parsedPhone = contactPhoneSchema.safeParse(identifier);
    const memberCondition = isEmail
      ? eq(sql`lower(${members.email})`, identifier.toLowerCase())
      : parsedPhone.success
        ? or(eq(normalizedPhoneColumn, parsedPhone.data), eq(members.memberCode, identifier))
        : eq(members.memberCode, identifier);

    // Find members, credentials, and branch info in a single joined query,
    // within the gym the app is deployed for when it says which
    const base = db
      .select(MEMBER_LOGIN_SELECT)
      .from(members)
      .leftJoin(memberCredentials, eq(members.id, memberCredentials.memberId))
      .leftJoin(branches, eq(members.branchId, branches.id));
    const rows = await (tenantSlug
      ? base
        .innerJoin(tenants, eq(tenants.id, members.tenantId))
        .where(and(memberCondition, eq(tenants.slug, tenantSlug)))
      : base.where(memberCondition))
      .orderBy(asc(members.createdAt), asc(members.id))
      .limit(LOGIN_LOOKUP_LIMIT);

    const invalidCredentials = () => c.json({
      success: false,
      error: '帳號或密碼錯誤',
      code: 'INVALID_CREDENTIALS',
    }, 401);

    if (rows.length === 0) return invalidCredentials();

    let result: (typeof rows)[number];

    if (rows.length > 1) {
      // Ambiguous identifier: only a correct password may reveal anything
      const verified: typeof rows = [];
      for (const row of rows) {
        const cred = row.credentials;
        if (!cred || !cred.passwordHash || row.member.status === 'BANNED') continue;
        if (cred.lockedUntil && new Date(cred.lockedUntil) > new Date()) continue;
        if (await verify(cred.passwordHash, password, ARGON2_OPTIONS)) verified.push(row);
        // Count every wrong guess so the slug-less path is held to the same lockout;
        // the response stays generic, so it doesn't reveal which gym's account was hit.
        else await recordFailedLogin(memberCredentials, cred.id, row.member.tenantId);
      }
      if (verified.length === 0) return invalidCredentials();
      if (verified.length > 1) {
        return c.json({
          success: false,
          error: '此帳號在多個場館都有會員資料，請使用您所屬場館的會員 App 登入，或洽櫃台協助',
          code: 'MULTIPLE_ACCOUNTS',
        }, 409);
      }
      result = verified[0];
    } else {
      result = rows[0];
    }

    const { member, credentials, branch } = result;

    if (member.status === 'BANNED') {
      return c.json({
        success: false,
        error: '帳號已停權',
        code: 'MEMBER_BANNED',
      }, 403);
    }

    if (await isTenantBlocked(member.tenantId || branch?.tenantId)) {
      return c.json(TENANT_BLOCKED_RESPONSE, 403);
    }

    if (!credentials || !credentials.passwordHash) {
      return c.json({
        success: false,
        error: '尚未設定密碼，請使用 OTP 登入',
        code: 'NO_PASSWORD_SET',
      }, 400);
    }

    if (rows.length === 1) {
      // Check lockout
      if (credentials.lockedUntil && new Date(credentials.lockedUntil) > new Date()) {
        const remainingMs = new Date(credentials.lockedUntil).getTime() - Date.now();
        const remainingMin = Math.ceil(remainingMs / 60000);
        return c.json({
          success: false,
          error: `帳號已鎖定，請 ${remainingMin} 分鐘後再試`,
          code: 'ACCOUNT_LOCKED',
          lockedUntil: credentials.lockedUntil,
        }, 403);
      }

      // Verify password
      const isValid = await verify(credentials.passwordHash, password, ARGON2_OPTIONS);

      if (!isValid) {
        const failure = await recordFailedLogin(memberCredentials, credentials.id, member.tenantId);
        if (failure.lockedUntil) {
          return c.json({
            success: false,
            error: `登入失敗次數過多，帳號已鎖定 ${failure.lockoutMinutes} 分鐘`,
            code: 'ACCOUNT_LOCKED',
          }, 403);
        }

        return c.json({
          success: false,
          error: 'Email 或密碼錯誤',
          code: 'INVALID_CREDENTIALS',
          attemptsRemaining: failure.remaining,
        }, 401);
      }
    }

    // Reset failed attempts on successful login
    await db
      .update(memberCredentials)
      .set({
        failedAttempts: 0,
        lockedUntil: null,
        updatedAt: new Date(),
      })
      .where(eq(memberCredentials.id, credentials.id));

    // Generate tokens
    const tokens = memberJwtService.generateTokens({
      id: member.id,
      tokenVersion: member.tokenVersion,
      memberCode: member.memberCode,
      branchId: member.branchId,
      tenantId: member.tenantId || branch?.tenantId || '',
    });

    return c.json({
      success: true,
      data: {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresIn: tokens.expiresIn,
        member: {
          id: member.id,
          memberCode: member.memberCode,
          fullName: member.fullName,
          status: member.status,
        },
        branch: branch ? {
          id: branch.id,
          name: branch.name,
        } : null,
      },
    });
  }
);

// -----------------------------------------------------------------------------
// GET /api/member/auth/has-password - Check if password is set
// -----------------------------------------------------------------------------

app.post('/password-policy', memberAuthMiddleware,
  zValidator('json', z.object({ token: z.string().max(4096).optional() })), async c => {
    const { token } = c.req.valid('json');
    let tenantId = c.get('member')?.tenantId;
    if (token) {
      const claim = memberJwtService.verifyRecoveryToken(token);
      if (!claim) return c.json({ success: false, error: '重設連結無效或已過期' }, 400);
      const [member] = await db.select({ tenantId: members.tenantId }).from(members).where(eq(members.id, claim.memberId));
      tenantId = member?.tenantId ?? undefined;
    }
    if (!tenantId) return c.json({ success: false, error: '請重新登入或申請重設連結' }, 401);
    const { passwordMinLength } = await securitySettings(tenantId);
    return c.json({ success: true, data: { passwordMinLength } });
  });

app.get(
  '/has-password',
  memberAuthMiddleware,
  requireMember,
  async (c) => {
    const member = c.get('member')!;

    const [credentials] = await db
      .select(MEMBER_CREDENTIALS_ID_SELECT)
      .from(memberCredentials)
      .where(eq(memberCredentials.memberId, member.id))
      .limit(1);

    return c.json({
      success: true,
      data: {
        hasPassword: !!credentials,
      },
    });
  }
);

// -----------------------------------------------------------------------------
// POST /api/member/auth/set-password - Set password (first time)
// -----------------------------------------------------------------------------

app.post(
  '/set-password',
  memberAuthMiddleware,
  requireMember,
  zValidator('json', setPasswordSchema),
  async (c) => {
    const member = c.get('member')!;
    const { password } = c.req.valid('json');

    // Check if password already set
    const [existingCredentials] = await db
      .select(MEMBER_CREDENTIALS_ID_SELECT)
      .from(memberCredentials)
      .where(eq(memberCredentials.memberId, member.id))
      .limit(1);

    if (existingCredentials) {
      return c.json({
        success: false,
        error: '密碼已設定，請使用變更密碼功能',
        code: 'PASSWORD_ALREADY_SET',
      }, 400);
    }

    // Hash and store password
    const passwordError = await passwordLengthError(password, member.tenantId);
    if (passwordError) return c.json({ success: false, error: passwordError }, 400);
    const passwordHash = await hash(password, ARGON2_OPTIONS);

    await db.transaction(async (tx) => {
      await tx.insert(memberCredentials).values({
        memberId: member.id,
        passwordHash,
        lastPasswordChangeAt: new Date(),
      });
      await tx.update(members).set({ tokenVersion: sql`${members.tokenVersion} + 1` }).where(eq(members.id, member.id));
    });

    await invalidateAuthChecks();
    return c.json({
      success: true,
      message: '密碼設定成功',
    });
  }
);

// -----------------------------------------------------------------------------
// POST /api/member/auth/change-password - Change password
// -----------------------------------------------------------------------------

app.post(
  '/change-password',
  memberAuthMiddleware,
  requireMember,
  zValidator('json', changePasswordSchema),
  async (c) => {
    const member = c.get('member')!;
    const { currentPassword, newPassword } = c.req.valid('json');

    // Get current credentials
    const [credentials] = await db
      .select(CREDENTIALS_HASH_SELECT)
      .from(memberCredentials)
      .where(eq(memberCredentials.memberId, member.id))
      .limit(1);

    if (!credentials) {
      return c.json({
        success: false,
        error: '尚未設定密碼',
        code: 'NO_PASSWORD_SET',
      }, 400);
    }

    // Verify current password
    const isValid = await verify(credentials.passwordHash, currentPassword, ARGON2_OPTIONS);

    if (!isValid) {
      return c.json({
        success: false,
        error: '目前密碼錯誤',
        code: 'WRONG_PASSWORD',
      }, 401);
    }

    // Hash and update password
    const passwordError = await passwordLengthError(newPassword, member.tenantId);
    if (passwordError) return c.json({ success: false, error: passwordError }, 400);
    const newPasswordHash = await hash(newPassword, ARGON2_OPTIONS);

    const [updated] = await db.transaction(async (tx) => {
      await tx
        .update(memberCredentials)
        .set({
          passwordHash: newPasswordHash,
          lastPasswordChangeAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(memberCredentials.id, credentials.id));
      return tx.update(members).set({ tokenVersion: sql`${members.tokenVersion} + 1` }).where(eq(members.id, member.id)).returning({ tokenVersion: members.tokenVersion });
    });

    await invalidateAuthChecks();
    return c.json({
      success: true,
      message: '密碼變更成功',
      data: memberJwtService.generateTokens({ ...member, sessionId: undefined, tokenVersion: updated.tokenVersion }),
    });
  }
);

// -----------------------------------------------------------------------------
// POST /api/member/auth/forgot-password - Request password reset
// -----------------------------------------------------------------------------

app.post(
  '/forgot-password',
  passwordResetRateLimiter,
  zValidator('json', forgotPasswordSchema),
  async (c) => {
    const { email, tenantSlug } = c.req.valid('json');

    // Find members (always return success to prevent enumeration). A mailbox
    // shared by several gyms gets one link per account: only the mailbox owner
    // sees them, so nothing is guessed and nothing is revealed.
    const forgotBase = db.select(MEMBER_FORGOT_PW_SELECT).from(members);
    const emailMatch = eq(sql`lower(${members.email})`, email.toLowerCase());
    const matches = await (tenantSlug
      ? forgotBase
        .innerJoin(tenants, eq(tenants.id, members.tenantId))
        .where(and(emailMatch, eq(tenants.slug, tenantSlug)))
      : forgotBase.where(emailMatch))
      .orderBy(asc(members.createdAt), asc(members.id))
      .limit(LOGIN_LOOKUP_LIMIT);

    for (const member of matches) {
      // Only send if the member is not banned
      if (member.status === 'BANNED') continue;

      // Generate recovery token
      const { token, hash: tokenHash } = memberJwtService.generateRecoveryToken(member.id);
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

      // Save token hash to database
      const [credentials] = await db
        .select(MEMBER_CREDENTIALS_ID_SELECT)
        .from(memberCredentials)
        .where(eq(memberCredentials.memberId, member.id))
        .limit(1);

      if (credentials) {
        await db
          .update(memberCredentials)
          .set({
            passwordResetTokenHash: tokenHash,
            passwordResetExpiresAt: expiresAt,
            updatedAt: new Date(),
          })
          .where(eq(memberCredentials.id, credentials.id));
      } else {
        // Create credentials entry for reset token
        await db.insert(memberCredentials).values({
          memberId: member.id,
          passwordHash: '', // No password yet
          passwordResetTokenHash: tokenHash,
          passwordResetExpiresAt: expiresAt,
        });
      }

      // Send reset email
      const resetUrl = `${process.env.MEMBER_APP_URL || 'http://localhost:3002'}/auth/reset-password?token=${token}`;

      await emailService.send({
        to: member.email!,
        subject: '密碼重設請求',
        html: `
          <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
            <h2>密碼重設</h2>
            <p>親愛的 ${escapeHtml(member.fullName)}，</p>
            <p>我們收到了您的密碼重設請求。請點擊下方按鈕重設密碼：</p>
            <div style="text-align: center; margin: 24px 0;">
              <a href="${escapeHtml(resetUrl)}" style="display: inline-block; background: #333; color: #fff; padding: 12px 24px; text-decoration: none; border-radius: 4px;">
                重設密碼
              </a>
            </div>
            <p>此連結將在 1 小時後失效。</p>
            <p>如果您沒有請求重設密碼，請忽略此郵件。</p>
          </div>
        `,
      });
    }

    return c.json({
      success: true,
      message: '如果此 Email 已註冊，您將收到密碼重設郵件',
    });
  }
);

// -----------------------------------------------------------------------------
// POST /api/member/auth/reset-password - Reset password with token
// -----------------------------------------------------------------------------

app.post(
  '/reset-password',
  zValidator('json', resetPasswordSchema),
  async (c) => {
    const { token, password } = c.req.valid('json');

    // Verify token
    const tokenData = memberJwtService.verifyRecoveryToken(token);

    if (!tokenData) {
      return c.json({
        success: false,
        error: '重設連結無效或已過期',
        code: 'INVALID_TOKEN',
      }, 400);
    }

    // Get member credentials
    const [credentials] = await db
      .select({ ...CREDENTIALS_RESET_SELECT, tenantId: members.tenantId })
      .from(memberCredentials)
      .innerJoin(members, eq(memberCredentials.memberId, members.id))
      .where(and(
        eq(memberCredentials.memberId, tokenData.memberId),
        gt(memberCredentials.passwordResetExpiresAt, new Date()),
      ))
      .limit(1);

    if (!credentials) {
      return c.json({
        success: false,
        error: '重設連結無效或已過期',
        code: 'INVALID_TOKEN',
      }, 400);
    }

    // Verify token hash matches using constant-time comparison
    const expectedHash = getRecoveryTokenHash(tokenData.jti);
    const storedHash = credentials.passwordResetTokenHash || '';
    const hashMatches = storedHash.length === expectedHash.length &&
      crypto.timingSafeEqual(Buffer.from(storedHash), Buffer.from(expectedHash));

    if (!hashMatches) {
      return c.json({
        success: false,
        error: '重設連結無效或已過期',
        code: 'INVALID_TOKEN',
      }, 400);
    }

    const passwordError = await passwordLengthError(password, credentials.tenantId);
    if (passwordError) return c.json({ success: false, error: passwordError }, 400);
    const passwordHash = await hash(password, ARGON2_OPTIONS);

    await db.transaction(async (tx) => {
      await tx
        .update(memberCredentials)
        .set({
          passwordHash,
          passwordResetTokenHash: null,
          passwordResetExpiresAt: null,
          failedAttempts: 0,
          lockedUntil: null,
          lastPasswordChangeAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(memberCredentials.id, credentials.id));
      await tx.update(members).set({ tokenVersion: sql`${members.tokenVersion} + 1` }).where(eq(members.id, tokenData.memberId));
    });

    await invalidateAuthChecks();
    return c.json({
      success: true,
      message: '密碼已重設成功',
    });
  }
);

app.post('/logout', memberAuthMiddleware, async (c) => {
  const member = c.get('member');
  const body = await c.req.json().catch(() => ({}));
  const refresh = typeof body?.refreshToken === 'string' ? memberJwtService.verifyRefreshToken(body.refreshToken) : null;
  if (member && refresh && (member.id !== refresh.memberId || member.sessionId !== refresh.sessionId)) return c.json({ success: false, error: '登入資訊不符' }, 401);
  const id = member?.sessionId || refresh?.sessionId;
  if (!id) return c.json({ success: false, error: '請重新登入', code: 'UNAUTHORIZED' }, 401);
  await updateDeviceSession('member', id);
  return c.json({ success: true });
});

export default app;
