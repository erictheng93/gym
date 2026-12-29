import { auditLoginFailure, recordAuthentication, recordLoginFailure } from '../services/audit-context.js';
import { mobilePhoneSchema, normalizedPhoneColumn } from '../services/member-phone.js';
import { normalizedPhoneSql } from '../utils/phone.js';
import { updateDeviceSession } from '../services/device-sessions.js';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, otpTokens, otpSendLogs, members, branches, tenants } from '../db/index.js';
import { eq, ne, and, asc, inArray, sql, type SQL } from 'drizzle-orm';
import { rateLimiter, limitMax, getClientIp, isPublicAddress } from '../middleware/index.js';
import { memberJwtService, otpCodeHash, phoneLogIdentifier } from '../services/member-jwt.js';
import { emailService } from '../services/email.js';
import { smsService } from '../services/sms.js';
import {
  generateOtp,
  consumeOtp,
  deliverPhoneOtp,
  otpDevMode,
  otpEmailHtml,
  phoneOtpLogError,
  OTP_TTL_MS,
  SMS_UNAVAILABLE_RESPONSE,
} from '../services/otp.js';

// =============================================================================
// MEMBER OTP ROUTES
// =============================================================================
// OTP-based authentication for member-app
// Endpoints: /send, /verify, /refresh
//
// Tenant scope: one phone/email can belong to members of several gyms
// (tenants). The member-app is deployed per gym and sends that gym's
// `tenantSlug`; the lookup is then limited to that tenant. Without it, a
// login that matches more than one member is refused (MULTIPLE_ACCOUNTS)
// rather than logging into an arbitrary gym. That answer is only given after
// the code is verified, so an unverified caller learns nothing about which
// gyms a number belongs to.

type OtpVariables = {
  otpRateKey: string;
};

const app = new Hono<{ Variables: OtpVariables }>();

const LOGIN_MEMBER_SELECT = {
  id: members.id,
  tokenVersion: members.tokenVersion,
  memberCode: members.memberCode,
  branchId: members.branchId,
  tenantId: members.tenantId,
  fullName: members.fullName,
  email: members.email,
  status: members.status,
};

const BRANCH_OTP_AUTH_SELECT = {
  id: branches.id,
  name: branches.name,
};

/** More rows than this are never needed: any count above 1 is "ambiguous". */
const LOGIN_MEMBER_LOOKUP_LIMIT = 10;

const OTP_REFRESH_MEMBER_JOIN_SELECT = {
  id: members.id,
  tokenVersion: members.tokenVersion,
  memberCode: members.memberCode,
  branchId: members.branchId,
  tenantId: members.tenantId,
  status: members.status,
  branchTenantId: branches.tenantId,
};

// -----------------------------------------------------------------------------
// Rate Limiters
// -----------------------------------------------------------------------------

// 1 request per minute per identifier
const otpSendRateLimiter = rateLimiter({
  windowMs: 60 * 1000, // 1 minute
  max: process.env.NODE_ENV === 'test' ? 100 : 1,
  keyGenerator: (c) => `otp:send:${c.get('otpRateKey')}`,
  message: '發送過於頻繁，請 1 分鐘後再試',
});

// 5 requests per hour per identifier
const otpSendHourlyRateLimiter = rateLimiter({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: process.env.NODE_ENV === 'test' ? 100 : 5,
  keyGenerator: (c) => `otp:send:hourly:${c.get('otpRateKey')}`,
  message: '今日發送次數已達上限，請稍後再試',
});

// 30 sends per hour per client IP. The identifier limits above cap one inbox,
// not one sender rotating through phone numbers (SMS cost). Members on shared
// gym Wi-Fi share this bucket, hence well above one person's need.
const otpSendIpBucket = rateLimiter({
  windowMs: 60 * 60 * 1000,
  max: limitMax(30),
  keyGenerator: (c) => `otp:send:ip:${getClientIp(c)}`,
  message: '發送次數已達上限，請稍後再試',
});

// An internal or unknown address means TRUST_PROXY does not match the proxy
// chain: every member would share one bucket and 30 sends would lock out
// everyone for an hour. Skip the IP cap then; the identifier caps still hold.
let warnedProxyMisconfig = false;
const perPublicIp = (bucket: MiddlewareHandler): MiddlewareHandler => async (c, next) => {
  const ip = getClientIp(c);
  if (isPublicAddress(ip)) return bucket(c, next);
  if (!warnedProxyMisconfig && process.env.NODE_ENV === 'production') {
    warnedProxyMisconfig = true;
    console.warn(`[member-otp] client address "${ip}" is not public; per-IP OTP limits disabled. Check TRUST_PROXY (docs/deployment-runbook.md).`);
  }
  await next();
};
const otpSendIpRateLimiter = perPublicIp(otpSendIpBucket);

// Runs before the identifier key exists, so one client cannot fill the limiter store with new identifiers.
const otpVerifyIpRateLimiter = perPublicIp(rateLimiter({
  windowMs: 15 * 60 * 1000,
  max: limitMax(100),
  keyGenerator: (c) => `otp:verify:ip:${getClientIp(c)}`,
  message: '驗證次數過多，請 15 分鐘後再試',
}));

// 5 verify attempts per 15 minutes per identifier
const otpVerifyRateLimiter = rateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: process.env.NODE_ENV === 'test' ? 100 : 5,
  keyGenerator: (c) => `otp:verify:${c.get('otpRateKey')}`,
  message: '驗證次數過多，請 15 分鐘後再試',
});

// -----------------------------------------------------------------------------
// Validation Schemas
// -----------------------------------------------------------------------------

const otpIdentifierSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('phone'),
    identifier: mobilePhoneSchema,
  }),
  z.object({
    type: z.literal('email'),
    identifier: z.string().trim().min(1, '請輸入手機號碼或 Email').max(254, '請輸入有效的 Email')
      .transform(email => email.toLowerCase()),
  }),
]);

const setOtpRateKey: MiddlewareHandler<
  { Variables: OtpVariables }, string, { out: { json: z.infer<typeof otpIdentifierSchema> } }
> = async (c, next) => {
  const { type, identifier } = c.req.valid('json');
  c.set('otpRateKey', `${type}:${identifier}`);
  await next();
};

/** The gym the member-app is deployed for (tenants.slug); see the header note. */
const loginScopeSchema = z.object({
  tenantSlug: z.string().trim().min(1).max(100).optional(),
});

const sendOtpSchema = otpIdentifierSchema.and(loginScopeSchema);

const verifyOtpSchema = otpIdentifierSchema.and(loginScopeSchema).and(z.object({
  code: z.string().length(6, 'OTP 必須是 6 位數'),
}));

const refreshTokenSchema = z.object({
  refreshToken: z.string().min(1, '請提供 refresh token'),
});

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

/** Client address for the OTP logs (TRUST_PROXY-aware); undefined when unknown. */
function otpClientIp(c: Context): string | undefined {
  const ip = getClientIp(c);
  return ip === 'unknown' ? undefined : ip;
}

function memberIdentifierMatches(type: 'phone' | 'email', identifier: string) {
  return type === 'phone'
    ? eq(normalizedPhoneColumn, identifier)
    : eq(sql`lower(${members.email})`, identifier);
}

function tokenIdentifierMatches(type: 'phone' | 'email', identifier: string) {
  // Pending phone tokens issued before normalization may still contain separators.
  return type === 'phone'
    ? eq(normalizedPhoneSql(otpTokens.identifier), identifier)
    : eq(sql`lower(${otpTokens.identifier})`, identifier);
}

/**
 * Members a login identifier can mean: matching phone/email, within the
 * tenant named by `tenantSlug` when given. Deterministic order. Banned members
 * are excluded in SQL, before the limit, so they cannot crowd usable ones out.
 */
async function findLoginMembers(type: 'phone' | 'email', identifier: string, tenantSlug?: string) {
  return db.select(LOGIN_MEMBER_SELECT)
    .from(members)
    .where(loginMemberWhere(type, identifier, tenantSlug, ne(members.status, 'BANNED')))
    .orderBy(asc(members.createdAt), asc(members.id))
    .limit(LOGIN_MEMBER_LOOKUP_LIMIT);
}

/** Whether a banned member matches (asked once no usable member does). */
async function hasBannedLoginMember(type: 'phone' | 'email', identifier: string, tenantSlug?: string) {
  const [row] = await db.select({ id: members.id })
    .from(members)
    .where(loginMemberWhere(type, identifier, tenantSlug, eq(members.status, 'BANNED')))
    .limit(1);
  return Boolean(row);
}

function loginMemberWhere(type: 'phone' | 'email', identifier: string, tenantSlug: string | undefined, status: SQL) {
  return and(
    memberIdentifierMatches(type, identifier),
    status,
    tenantSlug
      ? inArray(members.tenantId, db.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, tenantSlug)))
      : undefined,
  );
}

const SEND_ACCEPTED_RESPONSE = {
  success: true,
  message: '如果此帳號存在，驗證碼已發送',
} as const;

// -----------------------------------------------------------------------------
// POST /api/member/otp/send - Send OTP
// -----------------------------------------------------------------------------

app.post(
  '/send',
  zValidator('json', sendOtpSchema),
  setOtpRateKey,
  otpSendIpRateLimiter,
  otpSendRateLimiter,
  otpSendHourlyRateLimiter,
  async (c) => {
    const { identifier, type, tenantSlug } = c.req.valid('json');
    const ipAddress = otpClientIp(c);
    const userAgent = c.req.header('user-agent') || '';

    // No SMS account at all: refuse every phone request alike (before the
    // member lookup, so the answer does not reveal whether the number exists)
    if (type === 'phone' && !otpDevMode() && !(await smsService.isAnySmsConfigured())) {
      await db.transaction(async tx => tx.insert(otpSendLogs).values({
        identifier: type === 'phone' ? phoneLogIdentifier(identifier) : identifier,
        identifierType: type,
        ipAddress,
        success: false,
        errorMessage: 'SMS 未設定',
      }));
      return c.json(SMS_UNAVAILABLE_RESPONSE, 503);
    }

    const candidates = await findLoginMembers(type, identifier, tenantSlug);

    // Always return success to prevent enumeration
    // But only send OTP if a usable member exists
    if (candidates.length === 0) {
      await db.transaction(async tx => tx.insert(otpSendLogs).values({
        identifier: type === 'phone' ? phoneLogIdentifier(identifier) : identifier,
        identifierType: type,
        ipAddress,
        success: false,
        errorMessage: '會員不存在或已停權',
      }));

      return c.json(SEND_ACCEPTED_RESPONSE);
    }
    // Several gyms may match; /verify decides. Name/branch only for a single match.
    const member = candidates[0];
    const singleMatch = candidates.length === 1;

    // Generate OTP
    const code = generateOtp();
    const codeHash = otpCodeHash(identifier, code);
    const expiresAt = new Date(Date.now() + OTP_TTL_MS);

    // Delete any existing OTP for this identifier (both raw and normalized)
    await db.transaction(async tx => tx
      .delete(otpTokens)
      .where(and(
        tokenIdentifierMatches(type, identifier),
        eq(otpTokens.identifierType, type),
      )));

    // Create new OTP
    await db.transaction(async tx => tx.insert(otpTokens).values({
      identifier,
      identifierType: type,
      code: codeHash,
      expiresAt,
      ipAddress,
      userAgent,
    }));

    // Send OTP via appropriate channel
    let sendSuccess: boolean;
    let sendError: string | null = '發送失敗';
    let smsUnavailable = false;

    if (type === 'email') {
      sendSuccess = await emailService.send({
        to: identifier,
        subject: '您的登入驗證碼',
        html: otpEmailHtml({ title: '登入驗證碼', name: singleMatch ? member.fullName : '會員', code }),
      });
      if (sendSuccess) sendError = null;
    } else {
      const delivery = await deliverPhoneOtp({
        phone: identifier,
        code,
        memberId: singleMatch ? member.id : undefined,
        branchId: member.branchId,
      });
      sendSuccess = delivery.ok && delivery.delivered;
      sendError = phoneOtpLogError(delivery);
      smsUnavailable = !delivery.ok;
    }

    // Log send attempt
    await db.transaction(async tx => tx.insert(otpSendLogs).values({
      identifier: type === 'phone' ? phoneLogIdentifier(identifier) : identifier,
      identifierType: type,
      ipAddress,
      success: sendSuccess,
      errorMessage: sendError,
    }));

    if (smsUnavailable) {
      // The code never reached the phone: drop it. Answer exactly as for an
      // unknown number, so an outage at this member's branch does not reveal
      // that the number is registered (the failure is in otp_send_logs).
      await db.transaction(async tx => tx.delete(otpTokens).where(and(
        eq(otpTokens.identifier, identifier),
        eq(otpTokens.identifierType, type),
        eq(otpTokens.code, codeHash),
      )));
      return c.json(SEND_ACCEPTED_RESPONSE);
    }

    return c.json({
      ...SEND_ACCEPTED_RESPONSE,
      // In development/test, return code for testing and frontend display
      ...(otpDevMode() && {
        _devCode: code,
        data: {
          otp: code,
          expiresIn: 300,
        },
      }),
    });
  }
);

// -----------------------------------------------------------------------------
// POST /api/member/otp/verify - Verify OTP and get tokens
// -----------------------------------------------------------------------------

app.post(
  '/verify',
  zValidator('json', verifyOtpSchema),
  otpVerifyIpRateLimiter,
  setOtpRateKey,
  otpVerifyRateLimiter,
  auditLoginFailure('members'),
  async (c) => {
    const { identifier, type, code, tenantSlug } = c.req.valid('json');

    const result = await db.transaction(tx => consumeOtp(
      and(tokenIdentifierMatches(type, identifier), eq(otpTokens.identifierType, type)),
      code, tx,
    ));

    if (!result.ok) {
      if (result.failure.code === 'WRONG_CODE' || result.failure.code === 'MAX_ATTEMPTS') {
        const matches = await findLoginMembers(type, identifier, tenantSlug).catch(() => []);
        await recordLoginFailure('members', identifier, matches.length === 1 ? matches[0] : undefined);
      }
      return c.json({ success: false, ...result.failure }, 400);
    }

    // The caller has now proven the phone/email; decide which member it means
    const candidates = await findLoginMembers(type, identifier, tenantSlug);

    if (candidates.length === 0) {
      return await hasBannedLoginMember(type, identifier, tenantSlug)
        ? c.json({ success: false, error: '帳號已停權', code: 'MEMBER_BANNED' }, 403)
        : c.json({ success: false, error: '會員不存在', code: 'MEMBER_NOT_FOUND' }, 404);
    }

    if (candidates.length > 1) {
      return c.json({
        success: false,
        error: type === 'phone'
          ? '此手機號碼在多個場館都有會員資料，請使用您所屬場館的會員 App 登入，或洽櫃台協助'
          : '此 Email 在多個場館都有會員資料，請使用您所屬場館的會員 App 登入，或洽櫃台協助',
        code: 'MULTIPLE_ACCOUNTS',
      }, 409);
    }

    const member = candidates[0];

    // Get branch info
    const [branch] = await db
      .select(BRANCH_OTP_AUTH_SELECT)
      .from(branches)
      .where(eq(branches.id, member.branchId))
      .limit(1);

    // Generate tokens
    const tokens = memberJwtService.generateTokens({
      id: member.id,
      tokenVersion: member.tokenVersion,
      memberCode: member.memberCode,
      branchId: member.branchId,
      tenantId: member.tenantId,
    });

    await recordAuthentication('login', 'members', member);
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
// POST /api/member/otp/refresh - Refresh tokens
// -----------------------------------------------------------------------------

app.post(
  '/refresh',
  rateLimiter({
    windowMs: 60 * 1000,
    max: process.env.NODE_ENV === 'test' ? 100 : 10,
    message: '刷新過於頻繁',
  }),
  zValidator('json', refreshTokenSchema),
  async (c) => {
    const { refreshToken } = c.req.valid('json');

    // Verify refresh token
    const tokenData = memberJwtService.verifyRefreshToken(refreshToken);

    if (!tokenData) {
      return c.json({
        success: false,
        error: 'Refresh token 無效或已過期',
        code: 'INVALID_REFRESH_TOKEN',
      }, 401);
    }

    // Get member with branch in single query
    const [member] = await db
      .select(OTP_REFRESH_MEMBER_JOIN_SELECT)
      .from(members)
      .leftJoin(branches, eq(members.branchId, branches.id))
      .where(eq(members.id, tokenData.memberId))
      .limit(1);

    if (!member) return c.json({ success: false, error: '會員不存在', code: 'MEMBER_NOT_FOUND' }, 404);

    if (member.tokenVersion !== tokenData.tokenVersion) {
      return c.json({ success: false, error: '請重新登入', code: 'INVALID_REFRESH_TOKEN' }, 401);
    }
    if (member.status === 'BANNED') {
      return c.json({
        success: false,
        error: '帳號已停權',
        code: 'MEMBER_BANNED',
      }, 403);
    }

    if (!await updateDeviceSession('member', tokenData.sessionId, tokenData.jti)) {
      return c.json({ success: false, error: '請重新登入', code: 'INVALID_REFRESH_TOKEN' }, 401);
    }
    // Generate new tokens
    const tokens = memberJwtService.generateTokens({
      id: member.id,
      sessionId: tokenData.sessionId,
      tokenVersion: member.tokenVersion,
      memberCode: member.memberCode,
      branchId: member.branchId,
      tenantId: member.tenantId || member.branchTenantId || '',
    });

    return c.json({
      success: true,
      data: {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresIn: tokens.expiresIn,
      },
    });
  }
);

export default app;
