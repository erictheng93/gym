import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

// =============================================================================
// MEMBER JWT SERVICE
// =============================================================================
// Custom JWT implementation for member authentication
// Tokens include: type='member', memberId, memberCode, branchId
// Access token: 1 hour, Refresh token: 7 days

const DEV_FALLBACK_SECRET = 'dev-secret-change-in-production';
const KNOWN_DEFAULT_SECRETS = [DEV_FALLBACK_SECRET, 'change-me-in-production'];
const MIN_PRODUCTION_SECRET_LENGTH = 32;

function resolveJwtSecret(): string {
  const secret = process.env.MEMBER_JWT_SECRET;
  if (process.env.NODE_ENV === 'production') {
    if (!secret) {
      throw new Error('MEMBER_JWT_SECRET must be set in production');
    }
    if (KNOWN_DEFAULT_SECRETS.includes(secret) || secret.length < MIN_PRODUCTION_SECRET_LENGTH) {
      throw new Error(
        `MEMBER_JWT_SECRET must be a non-default secret of at least ${MIN_PRODUCTION_SECRET_LENGTH} characters in production`,
      );
    }
    return secret;
  }
  return secret || process.env.JWT_SECRET || DEV_FALLBACK_SECRET;
}

const JWT_SECRET = resolveJwtSecret();
const ACCESS_TOKEN_EXPIRY = 60 * 60; // 1 hour in seconds
export const REFRESH_TOKEN_EXPIRY = 7 * 24 * 60 * 60; // 7 days in seconds

export interface MemberTokenPayload {
  type: 'member';
  sub: string; // member ID
  memberCode: string;
  branchId: string;
  tenantId: string;
  iat: number;
  exp: number;
}

export interface RefreshTokenPayload {
  type: 'member_refresh';
  sub: string;
  jti: string; // unique token ID for revocation
  iat: number;
  exp: number;
}

// Base64url encoding/decoding
function base64urlEncode(data: string | Buffer): string {
  const base64 = Buffer.from(data).toString('base64');
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64urlDecode(str: string): string {
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) {
    base64 += '=';
  }
  return Buffer.from(base64, 'base64').toString('utf8');
}

const JWT_HEADER_ENCODED = base64urlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));

// Sign JWT
function signJwt(payload: Record<string, unknown>): string {
  const payloadEncoded = base64urlEncode(JSON.stringify(payload));
  const signatureInput = `${JWT_HEADER_ENCODED}.${payloadEncoded}`;
  const signature = createHmac('sha256', JWT_SECRET)
    .update(signatureInput)
    .digest();
  return `${signatureInput}.${base64urlEncode(signature)}`;
}

// Verify JWT signature and decode
function verifyJwt<T extends Record<string, unknown>>(token: string): T | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) {
      return null;
    }

    const [headerEncoded, payloadEncoded, signatureEncoded] = parts;
    const signatureInput = `${headerEncoded}.${payloadEncoded}`;

    // Verify signature
    const expectedSignature = createHmac('sha256', JWT_SECRET)
      .update(signatureInput)
      .digest();
    const actualSignature = Buffer.from(
      signatureEncoded.replace(/-/g, '+').replace(/_/g, '/') + '==',
      'base64'
    );

    if (!timingSafeEqual(expectedSignature, actualSignature)) {
      return null;
    }

    // Decode and return payload
    const payload = JSON.parse(base64urlDecode(payloadEncoded)) as T;

    // Check expiration
    if (payload.exp && typeof payload.exp === 'number' && payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

// =============================================================================
// PUBLIC API
// =============================================================================

export interface MemberInfo {
  tokenVersion?: number;
  sessionId?: string;
  id: string;
  memberCode: string;
  branchId: string;
  tenantId: string;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

/**
 * Generate access and refresh tokens for a member
 */
export function generateMemberTokens(member: MemberInfo): TokenPair {
  const now = Math.floor(Date.now() / 1000);

  const sessionId = member.sessionId ?? randomBytes(16).toString('hex');
  const accessPayload = {
    type: 'member' as const,
    sub: member.id,
    sid: sessionId,
    tokenVersion: member.tokenVersion ?? 0,
    memberCode: member.memberCode,
    branchId: member.branchId,
    tenantId: member.tenantId,
    iat: now,
    exp: now + ACCESS_TOKEN_EXPIRY,
  };

  const refreshPayload = {
    type: 'member_refresh' as const,
    sub: member.id,
    sid: sessionId,
    tokenVersion: member.tokenVersion ?? 0,
    jti: randomBytes(16).toString('hex'),
    iat: now,
    exp: now + REFRESH_TOKEN_EXPIRY,
  };

  return {
    accessToken: signJwt(accessPayload),
    refreshToken: signJwt(refreshPayload),
    expiresIn: ACCESS_TOKEN_EXPIRY,
  };
}

/**
 * Verify an access token and return the member info
 */
export function verifyMemberAccessToken(token: string): MemberInfo | null {
  const payload = verifyJwt<Record<string, unknown>>(token);

  if (!payload || payload.type !== 'member') {
    return null;
  }

  return {
    id: payload.sub as string,
    sessionId: payload.sid as string | undefined,
    tokenVersion: (payload.tokenVersion as number) ?? 0,
    memberCode: payload.memberCode as string,
    branchId: payload.branchId as string,
    tenantId: payload.tenantId as string,
  };
}

/**
 * Verify a refresh token and return member ID
 */
export function verifyMemberRefreshToken(token: string): { memberId: string; jti: string; tokenVersion: number; sessionId: string } | null {
  const payload = verifyJwt<Record<string, unknown>>(token);

  if (!payload || payload.type !== 'member_refresh') {
    return null;
  }

  return {
    memberId: payload.sub as string,
    sessionId: (payload.sid ?? payload.jti) as string,
    tokenVersion: (payload.tokenVersion as number) ?? 0,
    jti: payload.jti as string,
  };
}

/**
 * Generate a secure account recovery token (used for password reset flows)
 */
export function generateRecoveryToken(memberId: string): { token: string; hash: string } {
  const now = Math.floor(Date.now() / 1000);
  const tokenId = randomBytes(32).toString('hex');

  const payload = {
    type: 'recovery_token',
    sub: memberId,
    jti: tokenId,
    iat: now,
    exp: now + 3600, // 1 hour
  };

  const token = signJwt(payload);

  // Create hash for storage
  const hash = createHmac('sha256', JWT_SECRET)
    .update(tokenId)
    .digest('hex');

  return { token, hash };
}

/**
 * Verify an account recovery token
 */
export function verifyRecoveryToken(token: string): { memberId: string; jti: string } | null {
  const payload = verifyJwt<{ type: string; sub: string; jti: string }>(token);

  if (!payload || (payload.type !== 'recovery_token' && payload.type !== 'password_reset')) {
    return null;
  }

  return {
    memberId: payload.sub,
    jti: payload.jti,
  };
}

/**
 * Get recovery token hash for verification against stored hash
 */
export function getRecoveryTokenHash(jti: string): string {
  return createHmac('sha256', JWT_SECRET)
    .update(jti)
    .digest('hex');
}

// Bind the server-only PKCE verifier to this single-use authorization transaction.
export function oauthCodeVerifier(state: string) {
  return createHmac('sha256', JWT_SECRET).update('oauth-pkce:' + state).digest('base64url');
}

export function phoneLogIdentifier(phone: string) {
  return createHmac('sha256', JWT_SECRET).update('otp-log:' + phone).digest('hex');
}

export function otpCodeHash(identifier: string, code: string): string {
  return createHmac('sha256', JWT_SECRET).update(`otp-code:${identifier}:${code}`).digest('hex');
}

// Backwards compatibility aliases
export const generatePasswordResetToken = generateRecoveryToken;
export const verifyPasswordResetToken = verifyRecoveryToken;
export const getTokenHash = getRecoveryTokenHash;

export const memberJwtService = {
  generateTokens: generateMemberTokens,
  verifyAccessToken: verifyMemberAccessToken,
  verifyRefreshToken: verifyMemberRefreshToken,
  generateRecoveryToken,
  verifyRecoveryToken,
  getRecoveryTokenHash,
  generatePasswordResetToken,
  verifyPasswordResetToken,
  getTokenHash,
};
