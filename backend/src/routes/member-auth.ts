import { auditLoginFailure, recordAuthentication, recordAuditEvent, type LoginAuditVariables } from '../services/audit-context.js';
import { loginFeedback, newPasswordSchema, passwordLengthError, verifyLoginPassword, securitySettings } from '../services/login-policy.js';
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

const app = new Hono<{ Variables: MemberVariables & LoginAuditVariables }>();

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

const changePasswordRateLimiter = rateLimiter({
  windowMs: 15 * 60_000,
  max: limitMax(10),
  keyGenerator: (c) => `member:change-password:${c.get('member')!.id}`,
  message: '密碼變更嘗試過於頻繁，請稍後再試',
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
  password: newPasswordSchema,
  confirmPassword: z.string(),
}).refine(data => data.password === data.confirmPassword, {
  message: '密碼確認不一致',
  path: ['confirmPassword'],
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, '請輸入目前密碼'),
  newPassword: newPasswordSchema,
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
  password: newPasswordSchema,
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
  zValidator('json', loginSchema),
  accountLoginLimiter(['account', 'phone', 'email'], 15),
  accountLoginLimiter(['account', 'phone', 'email'], 20, { perSource: false, windowMs: 15 * 60_000 }),
  auditLoginFailure('members'),
  async (c) => {
    const { email, account, phone, password, tenantSlug } = c.req.valid('json');
    const identifier = (account || phone || email || '').trim();

    const source = getClientIp(c);
    const parsedPhone = contactPhoneSchema.safeParse(identifier);
    const feedback = await loginFeedback(c, parsedPhone.success ? parsedPhone.data : identifier, source, tenantSlug);
    if (feedback instanceof Response) return feedback;
    const isEmail = identifier.includes('@');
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

    c.set('auditLoginTarget', rows.length === 1 ? rows[0].member : undefined);
    if (!rows.length) await verifyLoginPassword(c, 'member', null, password, null, source);
    const verified = [];
    // A throttled account is skipped, not checked, so it cannot block another account sharing the identifier.
    for (const row of rows) {
      const result = await verifyLoginPassword(c, 'member', row.credentials, password, row.member.tenantId, source);
      if (result && row.credentials) verified.push({ ...row, credentials: row.credentials });
    }
    if (!verified.length) return feedback.failed();
    await feedback.clear();
    // A throttled account is not a candidate: with one verified match the user signs in to it.
    if (verified.length !== 1) return c.json({ success: false, error: '請從所屬場館登入', code: 'MULTIPLE_ACCOUNTS' }, 409);
    const [{ member, credentials, branch }] = verified;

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

    // Reset failed attempts on successful login
    await db.transaction(async tx => tx
      .update(memberCredentials)
      .set({
        failedAttempts: 0,
        lockedUntil: null,
        updatedAt: new Date(),
      })
      .where(eq(memberCredentials.id, credentials.id)));

    // Generate tokens
    const tokens = memberJwtService.generateTokens({
      id: member.id,
      tokenVersion: member.tokenVersion,
      memberCode: member.memberCode,
      branchId: member.branchId,
      tenantId: member.tenantId || branch?.tenantId || '',
    });

    await recordAuthentication('login', 'members', { ...member, tenantId: member.tenantId || branch?.tenantId || null });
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
      .select(CREDENTIALS_HASH_SELECT)
      .from(memberCredentials)
      .where(eq(memberCredentials.memberId, member.id))
      .limit(1);

    return c.json({
      success: true,
      data: {
        // forgot-password leaves an empty hash on accounts that never set one
        hasPassword: !!credentials?.passwordHash,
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
      .select(CREDENTIALS_HASH_SELECT)
      .from(memberCredentials)
      .where(eq(memberCredentials.memberId, member.id))
      .limit(1);

    if (existingCredentials?.passwordHash) {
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
      await recordAuditEvent(tx, { action: 'password_change', resourceType: 'members', resourceId: member.id, branchId: member.branchId });
      await tx.insert(memberCredentials).values({
        memberId: member.id,
        passwordHash,
        lastPasswordChangeAt: new Date(),
      }).onConflictDoUpdate({
        target: memberCredentials.memberId,
        set: { passwordHash, passwordResetTokenHash: null, passwordResetExpiresAt: null, lastPasswordChangeAt: new Date(), updatedAt: new Date() },
        setWhere: eq(memberCredentials.passwordHash, ''), // never over a password set meanwhile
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
  changePasswordRateLimiter,
  async (c) => {
    const member = c.get('member')!;
    const { currentPassword, newPassword } = c.req.valid('json');

    // Get current credentials
    const [credentials] = await db
      .select(CREDENTIALS_HASH_SELECT)
      .from(memberCredentials)
      .where(eq(memberCredentials.memberId, member.id))
      .limit(1);

    if (!credentials?.passwordHash) {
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

    if (newPassword === currentPassword) {
      return c.json({ success: false, error: '新密碼不可與目前密碼相同' }, 400);
    }

    // Hash and update password
    const passwordError = await passwordLengthError(newPassword, member.tenantId);
    if (passwordError) return c.json({ success: false, error: passwordError }, 400);
    const newPasswordHash = await hash(newPassword, ARGON2_OPTIONS);

    const [updated] = await db.transaction(async (tx) => {
      const changed = await tx
        .update(memberCredentials)
        .set({
          passwordHash: newPasswordHash,
          passwordResetTokenHash: null,
          passwordResetExpiresAt: null,
          lastPasswordChangeAt: new Date(),
          updatedAt: new Date(),
        })
        // Only over the hash verified above, never over a reset committed meanwhile.
        .where(and(eq(memberCredentials.id, credentials.id), eq(memberCredentials.passwordHash, credentials.passwordHash!)))
        .returning({ id: memberCredentials.id });
      if (!changed.length) return [];
      await recordAuditEvent(tx, { action: 'password_change', resourceType: 'members', resourceId: member.id, branchId: member.branchId });
      return tx.update(members).set({ tokenVersion: sql`${members.tokenVersion} + 1` }).where(eq(members.id, member.id)).returning({ tokenVersion: members.tokenVersion });
    });

    if (!updated) return c.json({ success: false, error: '密碼已被變更，請重新登入', code: 'PASSWORD_CHANGED' }, 401);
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
        await db.transaction(async tx => tx
          .update(memberCredentials)
          .set({
            passwordResetTokenHash: tokenHash,
            passwordResetExpiresAt: expiresAt,
            updatedAt: new Date(),
          })
          .where(eq(memberCredentials.id, credentials.id)));
      } else {
        // Create credentials entry for reset token
        await db.transaction(async tx => tx.insert(memberCredentials).values({
          memberId: member.id,
          passwordHash: '', // No password yet
          passwordResetTokenHash: tokenHash,
          passwordResetExpiresAt: expiresAt,
        }));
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
      .select({ ...CREDENTIALS_RESET_SELECT, tenantId: members.tenantId, branchId: members.branchId })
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

    const reset = await db.transaction(async (tx) => {
      const consumed = await tx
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
        // Single use: a concurrent reset, password change or email change has already cleared the hash.
        .where(and(eq(memberCredentials.id, credentials.id), eq(memberCredentials.passwordResetTokenHash, expectedHash)))
        .returning({ id: memberCredentials.id });
      if (!consumed.length) return false;
      await recordAuditEvent(tx, { action: 'password_reset', resourceType: 'members', resourceId: tokenData.memberId,
        tenantId: credentials.tenantId, branchId: credentials.branchId, actor: { actorType: 'member', userId: tokenData.memberId } });
      await tx.update(members).set({ tokenVersion: sql`${members.tokenVersion} + 1` }).where(eq(members.id, tokenData.memberId));
      return true;
    });
    if (!reset) return c.json({ success: false, error: '重設連結無效或已過期', code: 'INVALID_TOKEN' }, 400);

    await invalidateAuthChecks();
    return c.json({
      success: true,
      message: '密碼已重設成功',
    });
  }
);

app.post('/logout', memberAuthMiddleware, async (c) => {
  const member = c.get('member');
  const body = await c.req.json<{ refreshToken?: unknown }>().catch(() => null);
  const refresh = typeof body?.refreshToken === 'string' ? memberJwtService.verifyRefreshToken(body.refreshToken) : null;
  if (member && refresh && (member.id !== refresh.memberId || member.sessionId !== refresh.sessionId)) return c.json({ success: false, error: '登入資訊不符' }, 401);
  const id = member?.sessionId || refresh?.sessionId;
  if (!id) return c.json({ success: false, error: '請重新登入', code: 'UNAUTHORIZED' }, 401);
  await updateDeviceSession('member', id);
  const target = member ?? (await db.select({ id: members.id, tenantId: members.tenantId, branchId: members.branchId })
    .from(members).where(eq(members.id, refresh!.memberId)).limit(1))[0];
  await recordAuthentication('logout', 'members', target ?? { id: refresh!.memberId, tenantId: null });
  return c.json({ success: true });
});

export default app;
