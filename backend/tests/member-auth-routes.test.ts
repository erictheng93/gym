import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createHash, createHmac } from 'crypto';
import { eq, inArray } from 'drizzle-orm';
import { hash, verify } from '@node-rs/argon2';
import app from '../src/app.js';
import { db, members, memberCredentials, loginFailures } from '../src/db/index.js';
import { invalidateAuthChecks } from '../src/services/auth-cache.js';
import { generateMemberTokens, generateRecoveryToken } from '../src/services/member-jwt.js';
import { dummyHashes } from '../src/services/login-policy.js';
import { generateCoachTokens } from '../src/services/coach-jwt.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  TEST_MEMBER_ID,
  TEST_BRANCH_ID,
  TEST_TENANT_ID,
} from './helpers.js';
import { whileUncommitted } from './blocked-by.js';
import { localToday } from '../src/utils/report-dates.js';

// =============================================================================
// Member Auth Route Tests
// Endpoints:
//   POST /api/member/auth/login
//   GET  /api/member/auth/has-password
//   POST /api/member/auth/set-password
//   POST /api/member/auth/change-password
//   POST /api/member/auth/forgot-password
//   POST /api/member/auth/reset-password
// =============================================================================

const MEMBER_TOKEN_HEADER = 'X-Member-Token';

// Must match the route's hashing options so test-created hashes verify there
const ARGON2_OPTIONS = {
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
  outputLen: 32,
};

/** Build an HS256 JWT signed with an arbitrary secret. */
function forgeJwt(secret: string, payload: Record<string, unknown>) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', secret).update(`${header}.${body}`).digest().toString('base64url');
  return `${header}.${body}.${signature}`;
}

// Generate a valid member token for auth-protected endpoint tests
function getMemberAccessToken() {
  const tokens = generateMemberTokens({
    id: TEST_MEMBER_ID,
    memberCode: 'M000001',
    branchId: TEST_BRANCH_ID,
    tenantId: TEST_TENANT_ID,
  });
  return tokens.accessToken;
}

describe('Member Auth Routes', () => {
  // ---------------------------------------------------------------------------
  // Validation Tests (no DB needed)
  // ---------------------------------------------------------------------------

  describe('POST /api/member/auth/login - validation', () => {
    it('should reject empty body', async () => {
      const res = await app.request('/api/member/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
    });

    it('should reject invalid email format', async () => {
      const res = await app.request('/api/member/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'not-an-email',
          password: 'SomePass123!',
        }),
      });
      expect(res.status).toBe(400);
    });

    it('should reject password shorter than 8 chars', async () => {
      const res = await app.request('/api/member/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'test@example.com',
          password: 'short',
        }),
      });
      expect(res.status).toBe(400);
    });
  });

  describe('POST /api/member/auth/forgot-password - validation', () => {
    it('should reject empty body', async () => {
      const res = await app.request('/api/member/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
    });

    it('should reject invalid email', async () => {
      const res = await app.request('/api/member/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'bad-email' }),
      });
      expect(res.status).toBe(400);
    });
  });

  describe('POST /api/member/auth/reset-password - validation', () => {
    it('should reject empty body', async () => {
      const res = await app.request('/api/member/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
    });

    it('should reject weak password (no uppercase)', async () => {
      const res = await app.request('/api/member/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: 'some.fake.token',
          password: 'alllower1',
          confirmPassword: 'alllower1',
        }),
      });
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe('VALIDATION_ERROR');
    });

    it('should reject mismatched passwords', async () => {
      const res = await app.request('/api/member/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: 'some.fake.token',
          password: 'ValidPass1',
          confirmPassword: 'DifferentPass1',
        }),
      });
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe('VALIDATION_ERROR');
    });

    it('should reject invalid reset token', async () => {
      const res = await app.request('/api/member/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: 'invalid.reset.token',
          password: 'ValidPass1',
          confirmPassword: 'ValidPass1',
        }),
      });
      // Token verification fails before DB → returns 400
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.code).toBe('INVALID_TOKEN');
    });
  });

  // ---------------------------------------------------------------------------
  // Auth Rejection Tests (no DB needed - JWT validated without DB)
  // ---------------------------------------------------------------------------

  describe('protected endpoints - auth rejection', () => {
    it('GET /has-password without token should return 401', async () => {
      const res = await app.request('/api/member/auth/has-password', {
        method: 'GET',
      });
      expect(res.status).toBe(401);
    });

    it('GET /has-password with invalid token should return 401', async () => {
      const res = await app.request('/api/member/auth/has-password', {
        method: 'GET',
        headers: { [MEMBER_TOKEN_HEADER]: 'invalid-token' },
      });
      expect(res.status).toBe(401);
    });

    it('rejects expired, wrong-secret, refresh and coach tokens on a protected route', async () => {
      const identity = {
        id: TEST_MEMBER_ID,
        memberCode: 'M000001',
        branchId: TEST_BRANCH_ID,
        tenantId: TEST_TENANT_ID,
      };

      const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 2 * 60 * 60 * 1000);
      const expired = generateMemberTokens(identity).accessToken;
      spy.mockRestore();

      const now = Math.floor(Date.now() / 1000);
      const wrongSecret = forgeJwt('some-other-secret', {
        type: 'member',
        sub: TEST_MEMBER_ID,
        memberCode: 'M000001',
        branchId: TEST_BRANCH_ID,
        tenantId: TEST_TENANT_ID,
        iat: now,
        exp: now + 3600,
      });
      const refresh = generateMemberTokens(identity).refreshToken;
      const coach = generateCoachTokens({
        id: TEST_MEMBER_ID,
        employeeCode: 'EMP001',
        branchId: TEST_BRANCH_ID,
        tenantId: TEST_TENANT_ID,
        jobTitle: 'COACH',
      }).accessToken;

      for (const token of [expired, wrongSecret, refresh, coach]) {
        const res = await app.request('/api/member/auth/has-password', {
          headers: { [MEMBER_TOKEN_HEADER]: token },
        });
        expect(res.status).toBe(401);
      }
    });

    it('POST /set-password without token should return 401', async () => {
      const res = await app.request('/api/member/auth/set-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'ValidPass1',
          confirmPassword: 'ValidPass1',
        }),
      });
      expect(res.status).toBe(401);
    });

    it('POST /change-password without token should return 401', async () => {
      const res = await app.request('/api/member/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: 'OldPass123!',
          newPassword: 'NewPass123!',
          confirmPassword: 'NewPass123!',
        }),
      });
      expect(res.status).toBe(401);
    });
  });

  // ---------------------------------------------------------------------------
  // Integration Tests (DB needed)
  // ---------------------------------------------------------------------------

  describe('integration', () => {
    const TEST_MEMBER_PASSWORD = 'MemberPass1';

    beforeAll(async () => {
      await createTestFixtures();

      // Create member credentials for password-based login
      const passwordHash = await hash(TEST_MEMBER_PASSWORD, ARGON2_OPTIONS);
      await db.insert(memberCredentials).values({
        memberId: TEST_MEMBER_ID,
        passwordHash,
        lastPasswordChangeAt: new Date(),
      }).onConflictDoNothing();
    });

    afterAll(async () => {
      // Clean up member credentials first
      await db.delete(memberCredentials).where(eq(memberCredentials.memberId, TEST_MEMBER_ID));
      await cleanupTestFixtures();
    });

    const feedbackKey = (identifier: string, tenantSlug?: string, source = 'unknown') =>
      createHash('sha256').update(JSON.stringify(['feedback', '/api/member/auth/login', tenantSlug, identifier.trim().toLowerCase(), source])).digest('hex');

    beforeEach(async () => {
      const creds = await db.select({ id: memberCredentials.id }).from(memberCredentials)
        .where(eq(memberCredentials.memberId, TEST_MEMBER_ID));
      await db.delete(loginFailures).where(inArray(loginFailures.sourceKey, [
        feedbackKey('member@test.test'),
        feedbackKey('member@test.test', 'test-gym'),
        feedbackKey('0912345678'),
        feedbackKey('nonexistent@test.test'),
      ]));
      if (creds.length > 0) {
        await db.delete(loginFailures).where(inArray(loginFailures.memberCredentialId, creds.map(c => c.id)));
      }
    });

    it('treats the empty hash left by forgot-password as no password', async () => {
      const [before] = await db.select().from(memberCredentials).where(eq(memberCredentials.memberId, TEST_MEMBER_ID));
      await db.update(memberCredentials).set({ passwordHash: '' }).where(eq(memberCredentials.memberId, TEST_MEMBER_ID));
      const call = async (path: string, body?: object) => app.request(`/api/member/auth/${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', [MEMBER_TOKEN_HEADER]: getMemberAccessToken() },
        body: body && JSON.stringify(body),
      });
      try {
        await db.update(members).set({ tokenVersion: 0 }).where(eq(members.id, TEST_MEMBER_ID));
        await invalidateAuthChecks();
        expect((await (await call('has-password')).json()).data.hasPassword).toBe(false);
        const change = await call('change-password', { currentPassword: 'Whatever1', newPassword: 'NewPass123', confirmPassword: 'NewPass123' });
        expect(change.status).toBe(400);
        expect((await change.json()).code).toBe('NO_PASSWORD_SET');
        expect((await call('set-password', { password: 'NewPass123', confirmPassword: 'NewPass123' })).status).toBe(200);
        const [stored] = await db.select().from(memberCredentials).where(eq(memberCredentials.memberId, TEST_MEMBER_ID));
        // Unknown accounts must cost the same argon2 work as real member hashes.
        expect(stored.passwordHash.split('$')[3]).toBe(dummyHashes.member.split('$')[3]);
      } finally {
        await db.update(memberCredentials).set({ passwordHash: before.passwordHash }).where(eq(memberCredentials.memberId, TEST_MEMBER_ID));
        await db.update(members).set({ tokenVersion: 0 }).where(eq(members.id, TEST_MEMBER_ID));
        await invalidateAuthChecks();
      }
    });

    it('POST /login should authenticate with correct credentials', async () => {

      const res = await app.request('/api/member/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'member@test.test',
          password: TEST_MEMBER_PASSWORD,
        }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data).toHaveProperty('accessToken');
      expect(data.data).toHaveProperty('refreshToken');
      expect(data.data).toHaveProperty('expiresIn');
      expect(data.data.member.id).toBe(TEST_MEMBER_ID);
    });

    it('POST /login should succeed with phone number and valid password', async () => {

      const res = await app.request('/api/member/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: '0912345678',
          password: TEST_MEMBER_PASSWORD,
        }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.member.id).toBe(TEST_MEMBER_ID);
    });

    it.each(['0912-345-678', '+886 912 345 678', '886912345678'])('POST /login accepts formatted phone %s', async account => {

      const res = await app.request('/api/member/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          account,
          password: TEST_MEMBER_PASSWORD,
        }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.member.id).toBe(TEST_MEMBER_ID);
    });

    it('POST /login should succeed with member code and valid password', async () => {

      const res = await app.request('/api/member/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          account: 'M000001',
          password: TEST_MEMBER_PASSWORD,
        }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.member.id).toBe(TEST_MEMBER_ID);
    });

    it('POST /login should reject wrong password', async () => {

      const res = await app.request('/api/member/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'member@test.test',
          password: 'WrongPass1',
        }),
      });

      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.code).toBe('INVALID_CREDENTIALS');
    });

    it('POST /login should reject non-existent member', async () => {

      const res = await app.request('/api/member/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'nobody@test.test',
          password: 'SomePass123!',
        }),
      });

      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data.code).toBe('INVALID_CREDENTIALS');
    });

    it('GET /has-password should return true for member with password', async () => {

      const accessToken = getMemberAccessToken();
      const res = await app.request('/api/member/auth/has-password', {
        method: 'GET',
        headers: { [MEMBER_TOKEN_HEADER]: accessToken },
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.hasPassword).toBe(true);
    });

    it('POST /change-password should reject wrong current password', async () => {

      const accessToken = getMemberAccessToken();
      const res = await app.request('/api/member/auth/change-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [MEMBER_TOKEN_HEADER]: accessToken,
        },
        body: JSON.stringify({
          currentPassword: 'WrongCurrent1',
          newPassword: 'NewValid123',
          confirmPassword: 'NewValid123',
        }),
      });

      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data.code).toBe('WRONG_PASSWORD');
    });

    it('POST /forgot-password should always return success (prevent enumeration)', async () => {

      const forgot = (email: string) => app.request('/api/member/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });

      const unknown = await forgot('nonexistent@test.test');
      const known = await forgot('member@test.test');

      expect(unknown.status).toBe(200);
      expect(known.status).toBe(200);
      const data = await unknown.json();
      expect(data.success).toBe(true);
      expect(await known.json()).toEqual(data);
    });

    function login(body: Record<string, unknown>) {
      return app.request('/api/member/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    }

    async function resetMemberPassword(memberId: string, password: string) {
      const passwordHash = await hash(password, ARGON2_OPTIONS);
      await db.update(memberCredentials)
        .set({
          passwordHash,
          failedAttempts: 0,
          lockedUntil: null,
          passwordResetTokenHash: null,
          passwordResetExpiresAt: null,
        })
        .where(eq(memberCredentials.memberId, memberId));
      await db.update(members)
        .set({ tokenVersion: 0 })
        .where(eq(members.id, memberId));
      await invalidateAuthChecks();
    }

    async function createMemberWithoutPassword(memberCode: string, email: string, phone: string) {
      const [member] = await db.insert(members).values({
        fullName: `Member ${memberCode}`,
        phone,
        email,
        memberCode,
        branchId: TEST_BRANCH_ID,
        status: 'ACTIVE',
        joinDate: localToday(new Date()),
        tenantId: TEST_TENANT_ID,
      }).returning();
      return member;
    }

    it('POST /forgot-password stores a reset token for an existing member and keeps the password', async () => {
      const res = await app.request('/api/member/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'member@test.test' }),
      });
      expect(res.status).toBe(200);
      expect((await res.json()).success).toBe(true);

      const [row] = await db.select().from(memberCredentials).where(eq(memberCredentials.memberId, TEST_MEMBER_ID));
      expect(row.passwordResetTokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.passwordResetExpiresAt!.getTime()).toBeGreaterThan(Date.now());
      expect(await verify(row.passwordHash, TEST_MEMBER_PASSWORD, ARGON2_OPTIONS)).toBe(true);
    });

    it('POST /login rejects a banned member with 403 MEMBER_BANNED', async () => {
      await db.update(members).set({ status: 'BANNED' }).where(eq(members.id, TEST_MEMBER_ID));
      try {
        const res = await login({ email: 'member@test.test', password: TEST_MEMBER_PASSWORD });

        expect(res.status).toBe(403);
        expect((await res.json()).code).toBe('MEMBER_BANNED');
      } finally {
        await db.update(members).set({ status: 'ACTIVE' }).where(eq(members.id, TEST_MEMBER_ID));
      }
    });

    it('POST /login for a member without a password gives a generic credential error', async () => {
      const member = await createMemberWithoutPassword('M-NOPW-01', 'nopw@test.test', '0911222333');

      const res = await login({ email: member.email, password: 'SomePass123!' });

      expect(res.status).toBe(401);
      expect((await res.json()).code).toBe('INVALID_CREDENTIALS');
    });

    it('POST /login locks the account after 5 failed attempts, even for the right password', async () => {
      const [cred] = await db.select().from(memberCredentials).where(eq(memberCredentials.memberId, TEST_MEMBER_ID));
      await db.delete(loginFailures).where(eq(loginFailures.memberCredentialId, cred.id));
      try {
        const email = crypto.randomUUID() + '@test.test';
        await login({ email: 'member@test.test', password: TEST_MEMBER_PASSWORD });
        for (let attempt = 1; attempt <= 5; attempt++) {
          const res = await login({ email: 'member@test.test', password: 'WrongPass1' });
          const unknown = await login({ email, password: 'WrongPass1' });
          expect(res.status).toBe(unknown.status);
          const body = await res.json();
          expect(body).toEqual(await unknown.json());
          expect(body.retrySeconds).toBe(attempt === 5 ? 300 : undefined);
        }
        const correct = await login({ email: 'member@test.test', password: TEST_MEMBER_PASSWORD });
        expect(correct.status).toBe(401);
        expect((await correct.json()).retrySeconds).toBeGreaterThan(295);
        const [row] = await db.select().from(loginFailures).where(eq(loginFailures.memberCredentialId, cred.id));
        expect(row.attempts).toBe(5);
        expect(row.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
      } finally {
        await db.delete(loginFailures).where(eq(loginFailures.memberCredentialId, cred.id));
      }
    });

    it('POST /login resets the failed-attempt counter after a successful login', async () => {
      const [cred] = await db.select().from(memberCredentials).where(eq(memberCredentials.memberId, TEST_MEMBER_ID));
      await login({ email: 'member@test.test', password: 'WrongPass1' });
      await login({ email: 'member@test.test', password: 'WrongPass1' });
      expect((await login({ email: 'member@test.test', password: TEST_MEMBER_PASSWORD })).status).toBe(200);
      expect(await db.select().from(loginFailures).where(eq(loginFailures.memberCredentialId, cred.id))).toHaveLength(0);
    });

    it('POST /set-password creates a password once, then refuses with PASSWORD_ALREADY_SET', async () => {
      const member = await createMemberWithoutPassword('M-SETPW-01', 'setpw@test.test', '0911333444');
      const token = generateMemberTokens({
        id: member.id,
        memberCode: member.memberCode,
        branchId: TEST_BRANCH_ID,
        tenantId: TEST_TENANT_ID,
      }).accessToken;

      const hasBefore = await app.request('/api/member/auth/has-password', {
        headers: { [MEMBER_TOKEN_HEADER]: token },
      });
      expect((await hasBefore.json()).data.hasPassword).toBe(false);

      const body = JSON.stringify({ password: 'FreshPass1', confirmPassword: 'FreshPass1' });
      const first = await app.request('/api/member/auth/set-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [MEMBER_TOKEN_HEADER]: token },
        body,
      });
      expect(first.status).toBe(200);

      const fresh = await login({ email: member.email, password: 'FreshPass1' });
      expect(fresh.status).toBe(200);
      const freshToken = (await fresh.json()).data.accessToken;

      const second = await app.request('/api/member/auth/set-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [MEMBER_TOKEN_HEADER]: freshToken },
        body,
      });
      expect(second.status).toBe(400);
      expect((await second.json()).code).toBe('PASSWORD_ALREADY_SET');
    });

    it('POST /set-password rejects weak and mismatched passwords with 400', async () => {
      const token = getMemberAccessToken();

      for (const body of [
        { password: 'alllower1', confirmPassword: 'alllower1' },
        { password: 'ValidPass1', confirmPassword: 'Different1' },
      ]) {
        const res = await app.request('/api/member/auth/set-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', [MEMBER_TOKEN_HEADER]: token },
          body: JSON.stringify(body),
        });
        expect(res.status).toBe(400);
        expect((await res.json()).code).toBe('VALIDATION_ERROR');
      }
    });

    const refreshDevice = (refreshToken: string) => app.request('/api/member/otp/refresh', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken }),
    });
    const device = async () => (await (await login({ email: 'member@test.test', password: TEST_MEMBER_PASSWORD })).json()).data;
    const hasPassword = (token: string) => app.request('/api/member/auth/has-password', { headers: { [MEMBER_TOKEN_HEADER]: token } });

    it('logout revokes the refresh family on this device only', async () => {
      const here = await device();
      const peer = await device();
      const rotated = (await (await refreshDevice(here.refreshToken)).json()).data;
      expect((await hasPassword(here.accessToken)).status).toBe(200);
      const res = await app.request('/api/member/auth/logout', {
        method: 'POST', headers: { [MEMBER_TOKEN_HEADER]: here.accessToken },
      });
      expect(res.status).toBe(200);
      expect((await hasPassword(here.accessToken)).status).toBe(401);
      expect((await hasPassword(rotated.accessToken)).status).toBe(401);
      expect((await hasPassword(peer.accessToken)).status).toBe(200);
      expect((await refreshDevice(here.refreshToken)).status).toBe(401);
      expect((await refreshDevice(rotated.refreshToken)).status).toBe(401);
      expect((await refreshDevice(peer.refreshToken)).status).toBe(200);
    });

    it('upgrades a signed pre-sid refresh and refuses its replay', async () => {
      const modern = await device();
      const secret = process.env.MEMBER_JWT_SECRET || process.env.JWT_SECRET || 'dev-secret-change-in-production';
      const legacy = (token: string) => {
        const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
        delete claims.sid;
        return forgeJwt(secret, claims);
      };
      expect((await hasPassword(legacy(modern.accessToken))).status).toBe(401);
      const oldRefresh = legacy(modern.refreshToken);
      const rotated = await refreshDevice(oldRefresh);
      expect(rotated.status).toBe(200);
      const pair = (await rotated.json()).data;
      expect((await hasPassword(pair.accessToken)).status).toBe(200);
      expect((await refreshDevice(oldRefresh)).status).toBe(401);
      expect((await hasPassword(pair.accessToken)).status).toBe(401);
    });

    it('stops a banned member on live access and refresh tokens', async () => {
      const here = await device();
      await db.update(members).set({ status: 'BANNED' }).where(eq(members.id, TEST_MEMBER_ID));
      await invalidateAuthChecks();
      try {
        expect((await hasPassword(here.accessToken)).status).toBe(401);
        const refreshed = await refreshDevice(here.refreshToken);
        expect(refreshed.status).toBe(403);
        expect((await refreshed.json()).code).toBe('MEMBER_BANNED');
      } finally {
        await db.update(members).set({ status: 'ACTIVE' }).where(eq(members.id, TEST_MEMBER_ID));
        await invalidateAuthChecks();
      }
    });

    it('atomically consumes the refresh JWT and rejects its family on reuse', async () => {
      const here = await device();
      const responses = await Promise.all([refreshDevice(here.refreshToken), refreshDevice(here.refreshToken)]);
      expect(responses.map(r => r.status).sort()).toEqual([200, 401]);
      const winner = (await responses.find(r => r.status === 200)!.json()).data;
      expect((await hasPassword(winner.accessToken)).status).toBe(401);
      expect((await refreshDevice(winner.refreshToken)).status).toBe(401);
    });

    it('rejects an unchanged member password and keeps the original login', async () => {
      const res = await app.request('/api/member/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [MEMBER_TOKEN_HEADER]: getMemberAccessToken() },
        body: JSON.stringify({ currentPassword: TEST_MEMBER_PASSWORD, newPassword: TEST_MEMBER_PASSWORD, confirmPassword: TEST_MEMBER_PASSWORD }),
      });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('新密碼不可與目前密碼相同');
      expect((await login({ email: 'member@test.test', password: TEST_MEMBER_PASSWORD })).status).toBe(200);
    });

    it('POST /change-password changes the password: new one works, old one does not', async () => {
      const peer = await device();
      const token = getMemberAccessToken();
      expect((await hasPassword(token)).status).toBe(200);
      try {
        const res = await app.request('/api/member/auth/change-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', [MEMBER_TOKEN_HEADER]: token },
          body: JSON.stringify({
            currentPassword: TEST_MEMBER_PASSWORD,
            newPassword: 'ChangedPass1',
            confirmPassword: 'ChangedPass1',
          }),
        });
        expect(res.status).toBe(200);

        const current = (await res.json()).data;
        expect((await hasPassword(current.accessToken)).status).toBe(200);
        expect((await refreshDevice(current.refreshToken)).status).toBe(200);
        expect((await hasPassword(token)).status).toBe(401);
        expect((await refreshDevice(peer.refreshToken)).status).toBe(401);
        expect((await login({ email: 'member@test.test', password: 'ChangedPass1' })).status).toBe(200);
        expect((await login({ email: 'member@test.test', password: TEST_MEMBER_PASSWORD })).status).toBe(401);
      } finally {
        await resetMemberPassword(TEST_MEMBER_ID, TEST_MEMBER_PASSWORD);
      }
    });

    const changePassword = (currentPassword: string) => app.request('/api/member/auth/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [MEMBER_TOKEN_HEADER]: getMemberAccessToken() },
      body: JSON.stringify({ currentPassword, newPassword: 'ChangedPass1', confirmPassword: 'ChangedPass1' }),
    });
    const freshTokenVersion = async () => {
      await db.update(members).set({ tokenVersion: 0 }).where(eq(members.id, TEST_MEMBER_ID));
      await invalidateAuthChecks();
    };
    const ownCredentials = eq(memberCredentials.memberId, TEST_MEMBER_ID);

    it('change-password never overwrites a password reset committed meanwhile', async () => {
      await freshTokenVersion();
      const reset = await hash('OtherReset1', ARGON2_OPTIONS);
      try {
        const res = await whileUncommitted(
          tx => tx.update(memberCredentials).set({ passwordHash: reset }).where(ownCredentials),
          () => changePassword(TEST_MEMBER_PASSWORD));
        expect(res.status).toBe(401);
        const [row] = await db.select().from(memberCredentials).where(ownCredentials);
        expect(row!.passwordHash).toBe(reset);
      } finally {
        await resetMemberPassword(TEST_MEMBER_ID, TEST_MEMBER_PASSWORD);
      }
    });

    it('counts change-password guesses per account', async () => {
      await freshTokenVersion();
      const first = await changePassword('WrongCurrent1');
      const second = await changePassword('WrongCurrent2');
      expect(Number(second.headers.get('X-RateLimit-Remaining'))).toBe(Number(first.headers.get('X-RateLimit-Remaining')) - 1);
    });

    describe('POST /reset-password with a recovery token', () => {
      async function storeRecoveryToken(expiresAt: Date) {
        const { token, hash: tokenHash } = generateRecoveryToken(TEST_MEMBER_ID);
        await db.update(memberCredentials)
          .set({ passwordResetTokenHash: tokenHash, passwordResetExpiresAt: expiresAt })
          .where(eq(memberCredentials.memberId, TEST_MEMBER_ID));
        return token;
      }

      function reset(token: string, password = 'ResetPass1') {
        return app.request('/api/member/auth/reset-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token, password, confirmPassword: password }),
        });
      }

      it('sets the new password, clears lockout and cannot be replayed', async () => {
        await db.update(memberCredentials)
          .set({ failedAttempts: 5, lockedUntil: new Date(Date.now() + 60_000) })
          .where(eq(memberCredentials.memberId, TEST_MEMBER_ID));
        const token = await storeRecoveryToken(new Date(Date.now() + 60 * 60 * 1000));

        try {
          const res = await reset(token);
          expect(res.status).toBe(200);
          expect((await res.json()).success).toBe(true);

          const [row] = await db.select().from(memberCredentials).where(eq(memberCredentials.memberId, TEST_MEMBER_ID));
          expect(row.failedAttempts).toBe(0);
          expect(row.lockedUntil).toBeNull();
          expect(row.passwordResetTokenHash).toBeNull();

          expect((await login({ email: 'member@test.test', password: 'ResetPass1' })).status).toBe(200);
          expect((await login({ email: 'member@test.test', password: TEST_MEMBER_PASSWORD })).status).toBe(401);

          // Single use: the same token must not work twice
          const replay = await reset(token, 'AnotherPass1');
          expect(replay.status).toBe(400);
          expect((await replay.json()).code).toBe('INVALID_TOKEN');
        } finally {
          await resetMemberPassword(TEST_MEMBER_ID, TEST_MEMBER_PASSWORD);
        }
      });

      it('dies when the member changes the password', async () => {
        await freshTokenVersion();
        const token = await storeRecoveryToken(new Date(Date.now() + 60 * 60 * 1000));
        try {
          expect((await changePassword(TEST_MEMBER_PASSWORD)).status).toBe(200);
          expect((await reset(token)).status).toBe(400);
        } finally {
          await resetMemberPassword(TEST_MEMBER_ID, TEST_MEMBER_PASSWORD);
        }
      });

      it('lets only one of two concurrent resets succeed', async () => {
        const token = await storeRecoveryToken(new Date(Date.now() + 60 * 60 * 1000));
        try {
          const replies = await Promise.all([reset(token, 'FirstPass1'), reset(token, 'SecondPass1')]);
          expect(replies.map(r => r.status).sort()).toEqual([200, 400]);
        } finally {
          await resetMemberPassword(TEST_MEMBER_ID, TEST_MEMBER_PASSWORD);
        }
      });

      it('rejects a token whose stored expiry has passed', async () => {
        const token = await storeRecoveryToken(new Date(Date.now() - 1000));

        const res = await reset(token);

        expect(res.status).toBe(400);
        expect((await res.json()).code).toBe('INVALID_TOKEN');
        expect((await login({ email: 'member@test.test', password: TEST_MEMBER_PASSWORD })).status).toBe(200);
      });

      it('rejects a validly signed token that does not match the stored hash', async () => {
        await storeRecoveryToken(new Date(Date.now() + 60 * 60 * 1000));
        const { token: otherToken } = generateRecoveryToken(TEST_MEMBER_ID);

        const res = await reset(otherToken);

        expect(res.status).toBe(400);
        expect((await res.json()).code).toBe('INVALID_TOKEN');
        expect((await login({ email: 'member@test.test', password: TEST_MEMBER_PASSWORD })).status).toBe(200);
      });

      it('rejects an access token used as a recovery token', async () => {
        await storeRecoveryToken(new Date(Date.now() + 60 * 60 * 1000));

        const res = await reset(getMemberAccessToken());

        expect(res.status).toBe(400);
        expect((await res.json()).code).toBe('INVALID_TOKEN');
      });
    });
  });
});
