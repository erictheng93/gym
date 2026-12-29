import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import app from '../src/app.js';
import { otpCodeHash } from '../src/services/member-jwt.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  TEST_MEMBER_ID,
  TEST_BRANCH_ID,
  TEST_TENANT_ID,
} from './helpers.js';

// =============================================================================
// Member OTP Route Tests
// Endpoints:
//   POST /api/member/otp/send
//   POST /api/member/otp/verify
//   POST /api/member/otp/refresh
// =============================================================================

describe('Member OTP Routes', () => {
  // ---------------------------------------------------------------------------
  // Validation Tests (no DB needed)
  // ---------------------------------------------------------------------------

  it.each(['send', 'verify'])('rejects malformed phones before the %s limiter', async endpoint => {
    const res = await app.request(`/api/member/otp/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '0912345678x', type: 'phone', code: '000000' }),
    });
    expect(res.status).toBe(400);
    expect(res.headers.has('X-RateLimit-Remaining')).toBe(false);
  });

  // The identifier becomes a rate-limiter key, so its size must be bounded (RFC 5321: 254)
  it.each(['send', 'verify'])('rejects an over-long email before the %s limiter', async endpoint => {
    const res = await app.request(`/api/member/otp/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: `${'a'.repeat(250)}@x.io`, type: 'email', code: '000000' }),
    });
    expect(res.status).toBe(400);
    expect(res.headers.has('X-RateLimit-Remaining')).toBe(false);
  });

  describe('POST /api/member/otp/send - validation', () => {
    it('should reject empty body', async () => {
      const res = await app.request('/api/member/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
    });

    it('should reject missing type', async () => {
      const res = await app.request('/api/member/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '0912345678' }),
      });
      expect(res.status).toBe(400);
    });

    it('should reject invalid type value', async () => {
      const res = await app.request('/api/member/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '0912345678', type: 'sms' }),
      });
      expect(res.status).toBe(400);
    });
  });

  describe('POST /api/member/otp/verify - validation', () => {
    it('should reject empty body', async () => {
      const res = await app.request('/api/member/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
    });

    it('should reject code with wrong length', async () => {
      const res = await app.request('/api/member/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: 'test@test.com',
          type: 'email',
          code: '12345', // 5 digits instead of 6
        }),
      });
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe('VALIDATION_ERROR');
    });

    it('should reject missing identifier', async () => {
      const res = await app.request('/api/member/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'email',
          code: '123456',
        }),
      });
      expect(res.status).toBe(400);
    });
  });

  describe('POST /api/member/otp/refresh - validation', () => {
    it('should reject empty body', async () => {
      const res = await app.request('/api/member/otp/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
    });

    it('should reject invalid refresh token', async () => {
      const res = await app.request('/api/member/otp/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: 'invalid.token.here' }),
      });

      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.code).toBe('INVALID_REFRESH_TOKEN');
    });

    it('should reject an access token used as refresh token', async () => {
      // An access token has a different "type" claim, so verifyRefreshToken rejects it
      const tokens = generateMemberTokens({
        id: TEST_MEMBER_ID,
        memberCode: 'M000001',
        branchId: TEST_BRANCH_ID,
        tenantId: TEST_TENANT_ID,
      });

      const res = await app.request('/api/member/otp/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: tokens.accessToken }),
      });

      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data.code).toBe('INVALID_REFRESH_TOKEN');
    });
  });

  // ---------------------------------------------------------------------------
  // Integration Tests (DB needed)
  // ---------------------------------------------------------------------------

  describe('integration', () => {
    beforeAll(async () => {
      await createTestFixtures();
    });

    afterAll(async () => {
      // Clean up OTP tokens
      const { db, otpTokens } = await import('../src/db/index.js');
      const { eq } = await import('drizzle-orm');
      await db.delete(otpTokens).where(eq(otpTokens.identifier, '0912345678'));
      await db.delete(otpTokens).where(eq(otpTokens.identifier, 'member@test.test'));
      await cleanupTestFixtures();
    });

    it('POST /send should accept valid phone OTP request', async () => {

      const res = await app.request('/api/member/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: '0912345678',
          type: 'phone',
        }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data._devCode).toMatch(/^\d{6}$/); // unknown numbers also answer success, without a code
    });

    it('uses one quota and token identity for dashed and plain phone numbers', async () => {
      const request = (endpoint: string, identifier: string, code?: string) =>
        app.request(`/api/member/otp/${endpoint}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'phone', identifier, code }),
        });

      const plain = await request('send', '0912345678');
      const dashed = await request('send', '0912-345-678');
      expect(plain.status).toBe(200);
      expect(dashed.status).toBe(200);
      expect(Number(dashed.headers.get('X-RateLimit-Remaining')))
        .toBe(Number(plain.headers.get('X-RateLimit-Remaining')) - 1);

      const { db, otpTokens } = await import('../src/db/index.js');
      const { eq } = await import('drizzle-orm');
      const devCode = (await dashed.json())._devCode as string;
      const tokens = await db.select({ code: otpTokens.code }).from(otpTokens)
        .where(eq(otpTokens.identifier, '0912345678'));
      expect(tokens).toEqual([{ code: otpCodeHash('0912345678', devCode) }]);
      expect(tokens[0].code).not.toBe(devCode);

      const storedHashAsCode = await request('verify', '0912345678', tokens[0].code);
      expect(storedHashAsCode.status).toBe(400);

      const wrong = await request('verify', '0912-345-678', '000000');
      const verified = await request('verify', '0912345678', devCode);
      expect(wrong.status).toBe(400);
      expect(verified.status).toBe(200);
      expect(Number(verified.headers.get('X-RateLimit-Remaining')))
        .toBe(Number(wrong.headers.get('X-RateLimit-Remaining')) - 1);
    });

    it('rejects a raw 6-digit OTP at the database boundary', async () => {
      const { db, otpTokens } = await import('../src/db/index.js');
      await expect(db.insert(otpTokens).values({
        identifier: '0912345678',
        identifierType: 'phone',
        code: '123456',
        expiresAt: new Date(Date.now() + 60_000),
      })).rejects.toMatchObject({
        cause: { constraint_name: 'otp_tokens_code_hashed' },
      });
    });

    it('caps sends per client IP even when every identifier is new', async () => {
      vi.stubEnv('TRUST_PROXY', '1');
      const send = (n: number, ip: string) => app.request('/api/member/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
        body: JSON.stringify({ identifier: `ip-cap-${n}@nowhere.test`, type: 'email' }),
      });
      try {
        // limitMax gives tests a budget of 100 (production: 30)
        for (let n = 0; n < 100; n++) expect((await send(n, '203.0.113.9')).status).toBe(200);
        const blocked = await send(100, '203.0.113.9');
        expect(blocked.status).toBe(429);
        expect((await send(101, '203.0.113.10')).status).toBe(200);
        // An internal address means a mis-set TRUST_PROXY: skip the IP cap rather than lock everyone out
        for (let n = 200; n <= 300; n++) expect((await send(n, '10.0.0.5')).status).toBe(200);
      } finally {
        vi.unstubAllEnvs();
        const { db, otpSendLogs } = await import('../src/db/index.js');
        const { like } = await import('drizzle-orm');
        await db.delete(otpSendLogs).where(like(otpSendLogs.identifier, 'ip-cap-%'));
      }
    });

    it('caps verifies per client IP before an identifier key is created', async () => {
      vi.stubEnv('TRUST_PROXY', '1');
      const verify = (identifier: string, ip: string) => app.request('/api/member/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
        body: JSON.stringify({ identifier, type: 'email', code: '000000' }),
      });
      try {
        // limitMax gives tests a budget of 100 (production: 100)
        for (let n = 0; n < 100; n++) expect((await verify(`verify-cap-${n}@nowhere.test`, '203.0.113.20')).status).toBe(400);
        expect((await verify('verify-cap-victim@nowhere.test', '203.0.113.20')).status).toBe(429);
        // The refused request created no identifier key: this is the identifier's first counted attempt.
        const other = await verify('verify-cap-victim@nowhere.test', '203.0.113.21');
        expect(other.headers.get('X-RateLimit-Remaining')).toBe('99');
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('POST /send should accept valid email OTP request', async () => {

      const res = await app.request('/api/member/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: 'member@test.test',
          type: 'email',
        }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data._devCode).toMatch(/^\d{6}$/);
    });

    it('POST /verify should reject wrong code', async () => {

      // Send OTP first
      await app.request('/api/member/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: '0912345678',
          type: 'phone',
        }),
      });

      // Try to verify with wrong code
      const res = await app.request('/api/member/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: '0912345678',
          type: 'phone',
          code: '000000',
        }),
      });

      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.code).toBe('WRONG_CODE');
    });

    it('POST /verify accepts a login code only once', async () => {
      const send = await app.request('/api/member/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '0912345678', type: 'phone' }),
      });
      const code = (await send.json())._devCode;
      const verify = () => app.request('/api/member/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '0912345678', type: 'phone', code }),
      });

      expect((await verify()).status).toBe(200);
      const again = await verify();
      expect(again.status).toBe(400);
      expect((await again.json()).code).toBe('INVALID_OTP');
    });

    it('POST /verify refuses an expired login code', async () => {
      const send = await app.request('/api/member/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '0912345678', type: 'phone' }),
      });
      const code = (await send.json())._devCode;
      const { db, otpTokens } = await import('../src/db/index.js');
      const { eq } = await import('drizzle-orm');
      await db.update(otpTokens).set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(otpTokens.identifier, '0912345678'));

      const res = await app.request('/api/member/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '0912345678', type: 'phone', code }),
      });
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe('INVALID_OTP');
    });

    it('POST /refresh should reject token for non-existent member', async () => {

      const tokens = generateMemberTokens({
        id: '00000000-0000-4000-8000-ffffffffffff',
        memberCode: 'GHOST',
        branchId: TEST_BRANCH_ID,
        tenantId: TEST_TENANT_ID,
      });

      const res = await app.request('/api/member/otp/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: tokens.refreshToken }),
      });

      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.code).toBe('MEMBER_NOT_FOUND');
    });

    it('POST /refresh should succeed with valid refresh token for existing member', async () => {

      const tokens = generateMemberTokens({
        id: TEST_MEMBER_ID,
        memberCode: 'M000001',
        branchId: TEST_BRANCH_ID,
        tenantId: TEST_TENANT_ID,
      });

      const res = await app.request('/api/member/otp/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: tokens.refreshToken }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data).toHaveProperty('accessToken');
      expect(data.data).toHaveProperty('refreshToken');
    });
  });
});
