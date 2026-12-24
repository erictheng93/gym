import { auditLoginFailure, recordAuthentication, type LoginAuditVariables } from '../services/audit-context.js';
import { createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, members, branches, tenants, memberCredentials, memberOauthStates, memberSocialAccounts } from '../db/index.js';
import { eq, and, gt, isNull, lte, sql } from 'drizzle-orm';
import { memberAuthMiddleware, requireMember, rateLimiter, limitMax } from '../middleware/index.js';
import type { MemberVariables } from '../middleware/index.js';
import { memberJwtService, oauthCodeVerifier } from '../services/member-jwt.js';

// =============================================================================
// MEMBER OAUTH ROUTES
// =============================================================================
// Social login (Google, LINE, Apple) for member-app
// Endpoints: /:provider/init, /:provider/callback, /link, /:provider (DELETE)

const app = new Hono<{ Variables: MemberVariables & LoginAuditVariables }>();

// -----------------------------------------------------------------------------
// Hoisted Query Projections
// -----------------------------------------------------------------------------

const SOCIAL_ACCOUNT_MEMBER_SELECT = {
  id: memberSocialAccounts.id,
  memberId: memberSocialAccounts.memberId,
};

const MEMBER_OAUTH_DETAIL_SELECT = {
  id: members.id,
  tokenVersion: members.tokenVersion,
  memberCode: members.memberCode,
  fullName: members.fullName,
  branchId: members.branchId,
  tenantId: members.tenantId,
  status: members.status,
};

const BRANCH_OAUTH_SELECT = {
  tenantId: branches.tenantId,
  name: branches.name,
};

const SOCIAL_ACCOUNT_ID_SELECT = {
  id: memberSocialAccounts.id,
};

const OTHER_LOGIN_SELECT = {
  phone: members.phone,
  passwordHash: memberCredentials.passwordHash,
};

let cachedProviders: Array<{ provider: string; enabled: boolean; name: string }> | null = null;
function getAvailableProviders() {
  if (cachedProviders && process.env.NODE_ENV !== 'test') {
    return cachedProviders;
  }
  const list = [
    {
      provider: 'google',
      enabled: !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
      name: 'Google',
    },
    {
      provider: 'line',
      enabled: !!(process.env.LINE_CHANNEL_ID && process.env.LINE_CHANNEL_SECRET),
      name: 'LINE',
    },
    {
      provider: 'apple',
      enabled: !!(process.env.APPLE_CLIENT_ID && process.env.APPLE_CLIENT_SECRET),
      name: 'Apple',
    },
  ].filter(p => p.enabled);
  if (process.env.NODE_ENV !== 'test') {
    cachedProviders = list;
  }
  return list;
}

// -----------------------------------------------------------------------------
// OAuth Provider Configuration
// -----------------------------------------------------------------------------

type OAuthProvider = 'google' | 'line' | 'apple';

interface OAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  authUrl: string;
  tokenUrl: string;
  scope: string;
}

function getOAuthConfig(provider: OAuthProvider): OAuthConfig | null {
  const baseRedirectUri = (process.env.MEMBER_APP_URL || 'http://localhost:3002').replace(/\/$/, '');

  switch (provider) {
    case 'google':
      return {
        clientId: process.env.GOOGLE_CLIENT_ID || '',
        clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
        redirectUri: `${baseRedirectUri}/auth/callback/google`,
        authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
        tokenUrl: 'https://oauth2.googleapis.com/token',
        scope: 'openid email profile',
      };

    case 'line':
      return {
        clientId: process.env.LINE_CHANNEL_ID || '',
        clientSecret: process.env.LINE_CHANNEL_SECRET || '',
        redirectUri: `${baseRedirectUri}/auth/callback/line`,
        authUrl: 'https://access.line.me/oauth2/v2.1/authorize',
        tokenUrl: 'https://api.line.me/oauth2/v2.1/token',
        scope: 'profile openid email',
      };

    case 'apple':
      return {
        clientId: process.env.APPLE_CLIENT_ID || '',
        clientSecret: process.env.APPLE_CLIENT_SECRET || '', // Generated from private key
        redirectUri: `${baseRedirectUri}/auth/callback/apple`,
        authUrl: 'https://appleid.apple.com/auth/authorize',
        tokenUrl: 'https://appleid.apple.com/auth/token',
        scope: 'name email',
      };

    default:
      return null;
  }
}

// -----------------------------------------------------------------------------
// Validation Schemas
// -----------------------------------------------------------------------------

const providerParamSchema = z.object({
  provider: z.enum(['google', 'line', 'apple']),
});

const callbackSchema = z.object({
  code: z.string().min(1, '請提供授權碼'),
  state: z.string().optional(),
  browserVerifier: z.string().max(64).optional(),
  // Apple specific
  id_token: z.string().optional(),
  user: z.string().optional(), // Apple returns user info as JSON string on first auth
});

const linkAccountSchema = z.object({
  provider: z.enum(['google', 'line', 'apple']),
  code: z.string().min(1, '請提供授權碼'),
  state: z.string().min(1, '請提供授權狀態'),
});

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

interface OAuthTokens {
  idToken?: string;
}

interface OAuthUserInfo {
  id: string;
  email?: string;
  emailVerified?: boolean;
  name?: string;
  picture?: string;
}

async function exchangeCodeForTokens(provider: OAuthProvider, code: string, verifier: string): Promise<OAuthTokens | null> {
  const config = getOAuthConfig(provider);
  if (!config || !config.clientId) {
    return null;
  }

  try {
    const params = new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      grant_type: 'authorization_code',
    });

    if (provider !== 'apple') params.set('code_verifier', verifier);
    const response = await fetch(config.tokenUrl, {
      signal: AbortSignal.timeout(10_000),
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });

    if (!response.ok) {
      console.error(`[OAuth] Token exchange failed for ${provider}:`, response.status);
      return null;
    }

    const data = await response.json() as {
      id_token?: string;
    };

    return {
      idToken: data.id_token,
    };
  } catch {
    console.error(`[OAuth] Token exchange error for ${provider}`);
    return null;
  }
}

const signingKeys = {
  google: createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs')),
  apple: createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys')),
};

function oauthNonce(verifier: string) {
  return createHash('sha256').update('oauth-nonce:' + verifier).digest('base64url');
}

async function getUserInfo(provider: OAuthProvider, idToken: string | undefined, verifier: string): Promise<OAuthUserInfo | null> {
  const config = getOAuthConfig(provider);
  if (!config || !idToken) return null;
  const issuer = {
    google: ['accounts.google.com', 'https://accounts.google.com'],
    apple: 'https://appleid.apple.com',
    line: 'https://access.line.me',
  }[provider];
  const options = { issuer, audience: config.clientId, requiredClaims: ['exp', 'iat', 'sub', 'nonce'] };
  try {
    if (provider === 'line' && !config.clientSecret) return null;
    const { payload } = provider === 'line'
      ? await jwtVerify(idToken, new TextEncoder().encode(config.clientSecret), { ...options, algorithms: ['HS256'] })
      : await jwtVerify(idToken, signingKeys[provider], { ...options, algorithms: ['RS256'] });
    if (payload.nonce !== oauthNonce(verifier) || !payload.sub) return null;
    return {
      id: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : undefined,
      emailVerified: payload.email_verified === true || payload.email_verified === 'true',
      name: typeof payload.name === 'string' ? payload.name : undefined,
      picture: typeof payload.picture === 'string' ? payload.picture : undefined,
    };
  } catch {
    return null;
  }
}

function generateState(): string {
  const array = new Uint8Array(16);
  crypto.getRandomValues(array);
  return Array.from(array, b => b.toString(16).padStart(2, '0')).join('');
}

const STATE_TTL_MS = 10 * 60 * 1000;

function loginStateKey(state: string, verifier: string) {
  return createHash('sha256').update(`member-oauth-login:${state}:${verifier}`).digest('hex');
}

async function consumeState(
  state: string | undefined,
  expected: { purpose: 'login' | 'link'; provider: OAuthProvider; memberId?: string; browserVerifier?: string },
) {
  if (!state || !/^[a-f0-9]{32}$/.test(state)) return null;
  let key = state;
  if (expected.purpose === 'login') {
    if (!expected.browserVerifier || !/^[a-f0-9]{32}$/.test(expected.browserVerifier)) return null;
    key = loginStateKey(state, expected.browserVerifier);
  }
  const [stored] = await db.transaction(async tx => tx.delete(memberOauthStates).where(and(
    eq(memberOauthStates.state, key), eq(memberOauthStates.purpose, expected.purpose),
    eq(memberOauthStates.provider, expected.provider), gt(memberOauthStates.expiresAt, new Date(Date.now())),
    expected.memberId ? eq(memberOauthStates.memberId, expected.memberId) : isNull(memberOauthStates.memberId),
  )).returning());
  return stored;
}

// -----------------------------------------------------------------------------
// GET /api/member/oauth/:provider/init - Start OAuth flow
// -----------------------------------------------------------------------------

async function buildInitResponse(c: Context, provider: OAuthProvider, purpose: 'login' | 'link', member?: { id: string; tenantId: string }) {
  const config = getOAuthConfig(provider);

  if (!config || !config.clientId) {
    return c.json({
      success: false,
      error: `${provider} 登入尚未設定`,
      code: 'OAUTH_NOT_CONFIGURED',
    }, 400);
  }

  // Generate and store state
  if (c.req.query('redirect') && c.req.query('redirect') !== config.redirectUri) {
    return c.json({ success: false, error: '授權回呼網址與會員 App 不符，請聯絡管理員', code: 'REDIRECT_MISMATCH' }, 400);
  }
  const state = generateState();
  const browserVerifier = purpose === 'login' ? generateState() : undefined;
  let tenantId = member?.tenantId;
  const slug = c.req.query('tenantSlug');
  if (slug && !member) {
    const [tenant] = await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, slug)).limit(1);
    if (!tenant) return c.json({ success: false, error: '找不到此健身房', code: 'TENANT_NOT_FOUND' }, 404);
    tenantId = tenant.id;
  }
  await db.transaction(async tx => tx.delete(memberOauthStates).where(lte(memberOauthStates.expiresAt, new Date())));
  await db.transaction(async tx => tx.insert(memberOauthStates).values({
    state: browserVerifier ? loginStateKey(state, browserVerifier) : state, purpose, provider, memberId: member?.id, tenantId, expiresAt: new Date(Date.now() + STATE_TTL_MS),
  }));

  // Build authorization URL
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: config.scope,
    state,
  });

  const verifier = oauthCodeVerifier(state);
  params.set('nonce', oauthNonce(verifier));
  // Apple's discovery document does not advertise PKCE.
  if (provider !== 'apple') {
    params.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
    params.set('code_challenge_method', 'S256');
  }

  // Provider-specific params
  if (provider === 'line') {
    params.set('bot_prompt', 'normal');
  } else if (provider === 'apple') {
    params.set('response_mode', 'form_post');
  }

  c.header('Cache-Control', 'no-store');
  return c.json({
    success: true,
    data: {
      browserVerifier,
      authUrl: `${config.authUrl}?${params.toString()}`,
      state,
    },
  });
}

app.get(
  '/:provider/init',
  rateLimiter({ windowMs: 60_000, max: limitMax(20) }),
  zValidator('param', providerParamSchema),
  (c) => buildInitResponse(c, c.req.valid('param').provider, 'login'),
);

// -----------------------------------------------------------------------------
// GET /api/member/oauth/:provider/link-init - Start OAuth flow to link an account
// The state is bound to the authenticated member; /link only accepts that state.
// -----------------------------------------------------------------------------

app.get(
  '/:provider/link-init',
  rateLimiter({ windowMs: 60_000, max: limitMax(20) }),
  memberAuthMiddleware,
  requireMember,
  zValidator('param', providerParamSchema),
  (c) => buildInitResponse(c, c.req.valid('param').provider, 'link', c.get('member')!),
);

// -----------------------------------------------------------------------------
// POST /api/member/oauth/:provider/callback - Handle OAuth callback
// -----------------------------------------------------------------------------

app.post(
  '/:provider/callback',
  rateLimiter({
    windowMs: 60 * 1000,
    max: limitMax(10),
  }),
  zValidator('param', providerParamSchema),
  zValidator('json', callbackSchema),
  auditLoginFailure('members'),
  async (c) => {
    const { provider } = c.req.valid('param');
    const { code, state, browserVerifier, user: appleUser } = c.req.valid('json');

    // Verify state (required, single-use, issued by /init for this provider)
    const loginState = await consumeState(state, { purpose: 'login', provider, browserVerifier });
    if (!loginState) {
      return c.json({
        success: false,
        error: '授權狀態無效或已過期',
        code: 'INVALID_STATE',
      }, 400);
    }

    // Exchange code for tokens
    const verifier = oauthCodeVerifier(state!);
    const tokens = await exchangeCodeForTokens(provider, code, verifier);

    if (!tokens) {
      return c.json({
        success: false,
        error: '授權失敗，請重試',
        code: 'TOKEN_EXCHANGE_FAILED',
      }, 400);
    }

    // Get user info
    let userInfo = await getUserInfo(provider, tokens.idToken, verifier);

    // For Apple first-time auth, user info may come from form post
    if (provider === 'apple' && appleUser) {
      try {
        const appleUserData = JSON.parse(appleUser);
        if (!userInfo) userInfo = { id: '' };
        userInfo.name = appleUserData.name
          ? `${appleUserData.name.firstName || ''} ${appleUserData.name.lastName || ''}`.trim()
          : undefined;

      } catch {
        // Ignore parse errors
      }
    }

    if (!userInfo || !userInfo.id) {
      return c.json({
        success: false,
        error: '無法取得用戶資訊',
        code: 'USER_INFO_FAILED',
      }, 400);
    }

    // Find existing social account
    const [existingSocial] = await db
      .select(SOCIAL_ACCOUNT_MEMBER_SELECT)
      .from(memberSocialAccounts)
      .where(and(
        eq(memberSocialAccounts.provider, provider),
        eq(memberSocialAccounts.providerUserId, userInfo.id),
      ))
      .limit(1);

    if (existingSocial) {
      // Get member
      const [member] = await db
        .select(MEMBER_OAUTH_DETAIL_SELECT)
        .from(members)
        .where(eq(members.id, existingSocial.memberId))
        .limit(1);

      if (!member) {
        return c.json({
          success: false,
          error: '會員不存在',
          code: 'MEMBER_NOT_FOUND',
        }, 404);
      }

      c.set('auditLoginTarget', member);
      if (loginState.tenantId && loginState.tenantId !== member.tenantId) {
        return c.json({ success: false, error: '此社群帳號未連結這間健身房的會員', code: 'WRONG_TENANT' }, 403);
      }
      if (member.status === 'BANNED') {
        return c.json({
          success: false,
          error: '帳號已停權',
          code: 'MEMBER_BANNED',
        }, 403);
      }

      // Get branch for tenantId
      const [branch] = await db
        .select(BRANCH_OAUTH_SELECT)
        .from(branches)
        .where(eq(branches.id, member.branchId))
        .limit(1);

      // Generate tokens
      const memberTokens = memberJwtService.generateTokens({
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
          isNewMember: false,
          accessToken: memberTokens.accessToken,
          refreshToken: memberTokens.refreshToken,
          expiresIn: memberTokens.expiresIn,
          member: {
            id: member.id,
            memberCode: member.memberCode,
            fullName: member.fullName,
            status: member.status,
          },
          branch: branch ? { name: branch.name } : null,
        },
      });
    }

    // Member email is staff-entered and has no ownership verification. A matching
    // provider email can direct the user to explicit linking, never authenticate them.
    if (userInfo.email) {
      const [existing] = await db.select({ id: members.id }).from(members)
        .where(and(
          eq(sql`lower(${members.email})`, userInfo.email.trim().toLowerCase()),
          loginState.tenantId ? eq(members.tenantId, loginState.tenantId) : undefined,
        )).limit(1);
      if (existing) return c.json({ success: false, error: '請先登入會員帳號再連結社群帳號', code: 'LOGIN_TO_LINK' }, 409);
    }

    // No existing member found - return social info for registration
    return c.json({
      success: true,
      data: {
        isNewMember: true,
        needsRegistration: true,
        socialInfo: {
          provider,
          providerUserId: userInfo.id,
          email: userInfo.email,
          displayName: userInfo.name,
          avatarUrl: userInfo.picture,
        },
      },
    });
  }
);

// -----------------------------------------------------------------------------
// POST /api/member/oauth/link - Link social account (authenticated)
// -----------------------------------------------------------------------------

app.post(
  '/link',
  memberAuthMiddleware,
  requireMember,
  rateLimiter({
    windowMs: 60 * 1000,
    max: limitMax(5),
  }),
  zValidator('json', linkAccountSchema),
  async (c) => {
    const memberInfo = c.get('member')!;
    const { provider, code, state } = c.req.valid('json');

    // The state must have been issued to this member by /link-init for this provider
    if (!await consumeState(state, { purpose: 'link', provider, memberId: memberInfo.id })) {
      return c.json({
        success: false,
        error: '授權狀態無效或已過期',
        code: 'INVALID_STATE',
      }, 400);
    }

    // Exchange code for tokens
    const verifier = oauthCodeVerifier(state!);
    const tokens = await exchangeCodeForTokens(provider, code, verifier);

    if (!tokens) {
      return c.json({
        success: false,
        error: '授權失敗，請重試',
        code: 'TOKEN_EXCHANGE_FAILED',
      }, 400);
    }

    // Get user info
    const userInfo = await getUserInfo(provider, tokens.idToken, verifier);

    if (!userInfo || !userInfo.id) {
      return c.json({
        success: false,
        error: '無法取得用戶資訊',
        code: 'USER_INFO_FAILED',
      }, 400);
    }

    // Check if this social account is already linked to another member
    const [existingSocial] = await db
      .select(SOCIAL_ACCOUNT_MEMBER_SELECT)
      .from(memberSocialAccounts)
      .where(and(
        eq(memberSocialAccounts.provider, provider),
        eq(memberSocialAccounts.providerUserId, userInfo.id),
      ))
      .limit(1);

    if (existingSocial) {
      if (existingSocial.memberId === memberInfo.id) {
        // Already linked to this member
        return c.json({
          success: false,
          error: '此帳號已連結',
          code: 'ALREADY_LINKED',
        }, 400);
      } else {
        // Linked to different member
        return c.json({
          success: false,
          error: '此社交帳號已連結至其他會員',
          code: 'LINKED_TO_OTHER',
        }, 400);
      }
    }

    // Check if member already has this provider linked
    const [existingForMember] = await db
      .select(SOCIAL_ACCOUNT_ID_SELECT)
      .from(memberSocialAccounts)
      .where(and(
        eq(memberSocialAccounts.memberId, memberInfo.id),
        eq(memberSocialAccounts.provider, provider),
      ))
      .limit(1);

    if (existingForMember) {
      return c.json({
        success: false,
        error: `您已經連結了一個 ${provider} 帳號`,
        code: 'PROVIDER_ALREADY_LINKED',
      }, 400);
    }

    // Link social account
    const linked = await db.transaction(async tx => tx.insert(memberSocialAccounts).values({
      memberId: memberInfo.id,
      provider,
      providerUserId: userInfo.id,
      email: userInfo.email,
      displayName: userInfo.name,
      avatarUrl: userInfo.picture,
      rawProfile: userInfo as unknown as Record<string, unknown>,
    }).onConflictDoNothing().returning({ id: memberSocialAccounts.id }));
    if (!linked.length) return c.json({ success: false, error: '社群帳號連結已變更，請重試', code: 'LINK_CONFLICT' }, 409);

    return c.json({
      success: true,
      message: `已成功連結 ${provider} 帳號`,
      data: {
        provider,
        email: userInfo.email,
        displayName: userInfo.name,
      },
    });
  }
);

// -----------------------------------------------------------------------------
// DELETE /api/member/oauth/:provider - Unlink social account
// -----------------------------------------------------------------------------

app.delete(
  '/:provider',
  memberAuthMiddleware,
  requireMember,
  zValidator('param', providerParamSchema),
  async (c) => {
    const memberInfo = c.get('member')!;
    const { provider } = c.req.valid('param');

    // Find the social account
    const [socialAccount] = await db
      .select(SOCIAL_ACCOUNT_ID_SELECT)
      .from(memberSocialAccounts)
      .where(and(
        eq(memberSocialAccounts.memberId, memberInfo.id),
        eq(memberSocialAccounts.provider, provider),
      ))
      .limit(1);

    if (!socialAccount) {
      return c.json({
        success: false,
        error: '未找到此社交帳號連結',
        code: 'NOT_FOUND',
      }, 404);
    }

    // Check if member has other login methods
    // (at least one: password, OTP via phone, or another social account)
    const socialAccounts = await db
      .select(SOCIAL_ACCOUNT_ID_SELECT)
      .from(memberSocialAccounts)
      .where(eq(memberSocialAccounts.memberId, memberInfo.id));

    if (socialAccounts.length <= 1) {
      // Phone for OTP, or a password (which also works with the member code); an unfinished reset leaves an empty hash
      const [member] = await db
        .select(OTHER_LOGIN_SELECT)
        .from(members)
        .leftJoin(memberCredentials, eq(memberCredentials.memberId, members.id))
        .where(eq(members.id, memberInfo.id))
        .limit(1);

      if (!member?.phone && !member?.passwordHash) {
        return c.json({
          success: false,
          error: '無法取消連結，請先設定其他登入方式',
          code: 'NO_OTHER_LOGIN_METHOD',
        }, 400);
      }
    }

    // Delete social account
    await db.transaction(async tx => tx
      .delete(memberSocialAccounts)
      .where(eq(memberSocialAccounts.id, socialAccount.id)));

    return c.json({
      success: true,
      message: `已取消連結 ${provider} 帳號`,
    });
  }
);

// -----------------------------------------------------------------------------
// GET /api/member/oauth/providers - Get available providers
// -----------------------------------------------------------------------------

app.get('/providers', async (c) => {
  return c.json({
    success: true,
    data: {
      providers: getAvailableProviders(),
    },
  });
});

export default app;
