import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import app from '../src/app.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  TEST_MEMBER_ID,
  TEST_BRANCH_ID,
  TEST_TENANT_ID,
} from './helpers.js';

// =============================================================================
// Member Profile Route Tests
// Endpoints:
//   GET  /api/member/me
//   PUT  /api/member/me
//   POST /api/member/complete-profile
// =============================================================================

const MEMBER_TOKEN_HEADER = 'X-Member-Token';

function getMemberAccessToken() {
  return generateMemberTokens({
    id: TEST_MEMBER_ID,
    memberCode: 'M000001',
    branchId: TEST_BRANCH_ID,
    tenantId: TEST_TENANT_ID,
  }).accessToken;
}

function memberRequest(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  headers.set(MEMBER_TOKEN_HEADER, getMemberAccessToken());
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  return app.request(path, { ...options, headers });
}

describe('Member Profile Routes', () => {
  beforeAll(async () => {
    await createTestFixtures();
  });

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  // ---------------------------------------------------------------------------
  // Auth validation (no DB needed)
  // ---------------------------------------------------------------------------

  describe('Authentication', () => {
    it('should return 401 without token', async () => {
      const res = await app.request('/api/member/me');
      expect(res.status).toBe(401);
    });

    it('should return 401 with invalid token', async () => {
      const res = await app.request('/api/member/me', {
        headers: { [MEMBER_TOKEN_HEADER]: 'invalid-token' },
      });
      expect(res.status).toBe(401);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/me
  // ---------------------------------------------------------------------------

  describe('GET /api/member/me', () => {
    it('should return member profile', async () => {

      const res = await memberRequest('/api/member/me');
      expect(res.status).toBe(200);

      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data).toHaveProperty('member');
      expect(data.data.member.id).toBe(TEST_MEMBER_ID);
      expect(data.data.member).toHaveProperty('fullName');
      expect(data.data.member).toHaveProperty('phone');
      expect(data.data.member).toHaveProperty('email');
      expect(data.data.member).toHaveProperty('memberCode');
    });

    it('should include branch information', async () => {

      const res = await memberRequest('/api/member/me');
      const data = await res.json();

      expect(data.data).toHaveProperty('branch');
      expect(data.data.branch.id).toBe(TEST_BRANCH_ID);
      expect(data.data.branch).toHaveProperty('name');
      expect(data.data.branch).toHaveProperty('openingHours');
      expect(data.data.support).toEqual({ lineId: '', email: '', faq: [] });
    });

    it('should include contracts array', async () => {

      const res = await memberRequest('/api/member/me');
      const data = await res.json();

      expect(data.data).toHaveProperty('contracts');
      expect(Array.isArray(data.data.contracts)).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // PUT /api/member/me
  // ---------------------------------------------------------------------------

  describe('PUT /api/member/me', () => {
    it('should update member profile', async () => {

      const res = await memberRequest('/api/member/me', {
        method: 'PUT',
        body: JSON.stringify({
          fullName: 'Updated Name',
        }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      const stored = await (await memberRequest('/api/member/me')).json();
      expect(stored.data.member.fullName).toBe('Updated Name');
    });

    it('rejects an all-whitespace name with a readable message', async () => {
      const res = await memberRequest('/api/member/me', {
        method: 'PUT', body: JSON.stringify({ fullName: '   ' }),
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: '姓名至少 2 個字元', code: 'VALIDATION_ERROR' });
    });

    it('refuses a phone change without verification and changes nothing', async () => {
      const { db, members } = await import('../src/db/index.js');
      const { eq } = await import('drizzle-orm');
      const phoneOf = async () => (await db.select({ phone: members.phone, fullName: members.fullName })
        .from(members).where(eq(members.id, TEST_MEMBER_ID)))[0];
      const before = await phoneOf();

      const res = await memberRequest('/api/member/me', {
        method: 'PUT',
        body: JSON.stringify({ phone: '0933999888', fullName: 'Should Not Save' }),
      });

      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe('PHONE_VERIFICATION_REQUIRED');
      expect(await phoneOf()).toEqual(before);
    });

    it('should reject invalid email format', async () => {

      // PUT /me refuses every email, so the format is checked where an email can be set
      const res = await memberRequest('/api/member/me/email/otp', {
        method: 'POST',
        body: JSON.stringify({
          email: 'not-an-email',
        }),
      });

      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe('VALIDATION_ERROR');
    });

    it('should accept valid profile update fields', async () => {

      const res = await memberRequest('/api/member/me', {
        method: 'PUT',
        body: JSON.stringify({
          fullName: 'Test Member',
          gender: 'MALE',
          height: 175,
        }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      const stored = await (await memberRequest('/api/member/me')).json();
      expect(stored.data.member).toMatchObject({ fullName: 'Test Member', gender: 'MALE', height: 175 });
    });
  });

  // ---------------------------------------------------------------------------
  // POST /api/member/complete-profile
  // ---------------------------------------------------------------------------

  describe('POST /api/member/complete-profile', () => {
    it('should reject without required phone', async () => {

      const res = await memberRequest('/api/member/complete-profile', {
        method: 'POST',
        body: JSON.stringify({ otpCode: '123456' }),
      });

      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe('VALIDATION_ERROR');
    });

    it('should reject invalid phone format', async () => {

      const res = await memberRequest('/api/member/complete-profile', {
        method: 'POST',
        body: JSON.stringify({ phone: '12345', otpCode: '123456' }),
      });

      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe('VALIDATION_ERROR');
    });
  });
});
