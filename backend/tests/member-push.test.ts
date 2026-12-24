import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import app from '../src/app.js';
import { pushService } from '../src/services/push.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import { db, pushSubscriptions } from '../src/db/index.js';
import { eq } from 'drizzle-orm';
import * as webPush from 'web-push';
import {
  createTestFixtures,
  cleanupTestFixtures,
  TEST_MEMBER_ID,
  TEST_BRANCH_ID,
  TEST_TENANT_ID,
  TEST_MEMBER_B_ID,
  TEST_BRANCH_B_ID,
  TEST_TENANT_B_ID,
} from './helpers.js';

vi.hoisted(() => {
  vi.stubEnv('VAPID_PUBLIC_KEY', 'test-public-key');
  vi.stubEnv('VAPID_PRIVATE_KEY', 'test-private-key');
});

vi.mock('web-push', () => ({
  setVapidDetails: vi.fn(), sendNotification: vi.fn(),
}));

// =============================================================================
// Member Push Notification Route Tests
// Endpoints:
//   GET    /api/member/push/vapid-public-key  (public)
//   POST   /api/member/push/subscribe
//   DELETE /api/member/push/unsubscribe
//   GET    /api/member/push/subscriptions
//   PATCH  /api/member/push/preferences
//   POST   /api/member/push/test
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

const OWN_ENDPOINT = 'https://fcm.googleapis.com/fcm/send/test-endpoint-1';
const OTHER_ENDPOINT = 'https://fcm.googleapis.com/fcm/send/other-member';
const otherSubscription = async () =>
  (await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, OTHER_ENDPOINT)))[0];

describe('Member Push Routes', () => {
  beforeAll(async () => {
    await createTestFixtures();
    await db.insert(pushSubscriptions).values({ endpoint: OTHER_ENDPOINT, memberId: TEST_MEMBER_B_ID, p256dh: 'test', auth: 'test' });
  });

  beforeEach(async () => {
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.memberId, TEST_MEMBER_ID));
    await db.insert(pushSubscriptions).values({ endpoint: OWN_ENDPOINT, memberId: TEST_MEMBER_ID, tenantId: TEST_TENANT_ID, p256dh: 'test', auth: 'test' });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.memberId, TEST_MEMBER_ID));
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, OTHER_ENDPOINT));
    await cleanupTestFixtures();
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/push/vapid-public-key (public endpoint)
  // ---------------------------------------------------------------------------

  describe('GET /api/member/push/vapid-public-key', () => {
    it('returns the VAPID public key without auth when configured', async () => {
      const spy = vi.spyOn(pushService, 'getPublicKey').mockReturnValue('test-public-key');
      try {
        const res = await app.request('/api/member/push/vapid-public-key');
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(data.data.publicKey).toBe('test-public-key');
      } finally {
        spy.mockRestore();
      }
    });

    it('returns 503 PUSH_NOT_CONFIGURED when no key is configured', async () => {
      const spy = vi.spyOn(pushService, 'getPublicKey').mockReturnValue(null);
      try {
        const res = await app.request('/api/member/push/vapid-public-key');
        expect(res.status).toBe(503);
        expect((await res.json()).code).toBe('PUSH_NOT_CONFIGURED');
      } finally {
        spy.mockRestore();
      }
    });

  });

  // ---------------------------------------------------------------------------
  // Auth validation
  // ---------------------------------------------------------------------------

  describe('Authentication', () => {
    it('should return 401 for subscribe without token', async () => {
      const res = await app.request('/api/member/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpoint: 'https://push.example.com/test',
          keys: { p256dh: 'test-p256dh', auth: 'test-auth' },
        }),
      });
      expect(res.status).toBe(401);
    });

    it('should return 401 for subscriptions without token', async () => {
      const res = await app.request('/api/member/push/subscriptions');
      expect(res.status).toBe(401);
    });
  });

  // ---------------------------------------------------------------------------
  // POST /api/member/push/subscribe
  // ---------------------------------------------------------------------------

  describe('POST /api/member/push/subscribe', () => {
    it('should reject missing endpoint', async () => {

      const res = await memberRequest('/api/member/push/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          keys: { p256dh: 'test', auth: 'test' },
        }),
      });

      expect(res.status).toBe(400);
    });

    it('should reject missing keys', async () => {

      const res = await memberRequest('/api/member/push/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          endpoint: 'https://fcm.googleapis.com/fcm/send/test',
        }),
      });

      expect(res.status).toBe(400);
    });

    it.each([
      'https://192.168.1.1/push',
      'https://[::1]/push',
      'https://fcm.googleapis.com.example.test/push',
      'https://storage.googleapis.com/push',
      'https://unrelated-notify.windows.com/push',
      'http://fcm.googleapis.com/fcm/send/test',
      'https://fcm.googleapis.com:8443/fcm/send/test',
    ])('rejects unsupported endpoint %s', async (endpoint) => {
      const res = await memberRequest('/api/member/push/subscribe', {
        method: 'POST',
        body: JSON.stringify({ endpoint, keys: { p256dh: 'test', auth: 'test' } }),
      });

      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
    });

    it('should subscribe successfully with valid data', async () => {
      await db.delete(pushSubscriptions).where(eq(pushSubscriptions.memberId, TEST_MEMBER_ID));

      const res = await memberRequest('/api/member/push/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          endpoint: 'https://fcm.googleapis.com/fcm/send/test-endpoint-1',
          keys: {
            p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8p8unFWVg',
            auth: 'tBHItJI5svbpC7htR-Ew_A',
          },
          userAgent: 'Test/1.0',
        }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      const rows = await db.select().from(pushSubscriptions)
        .where(eq(pushSubscriptions.endpoint, 'https://fcm.googleapis.com/fcm/send/test-endpoint-1'));
      expect(rows).toEqual([expect.objectContaining({ memberId: TEST_MEMBER_ID, tenantId: TEST_TENANT_ID, isActive: true })]);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/push/subscriptions
  // ---------------------------------------------------------------------------

  describe('GET /api/member/push/subscriptions', () => {
    it('should return member subscriptions', async () => {

      const res = await memberRequest('/api/member/push/subscriptions');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      // Only the own row, and only the provider origin, never the secret endpoint path
      expect(data.data.subscriptions.map((s: { endpoint: string }) => s.endpoint)).toEqual(['https://fcm.googleapis.com']);
    });
  });

  // ---------------------------------------------------------------------------
  // PATCH /api/member/push/preferences
  // ---------------------------------------------------------------------------

  describe('PATCH /api/member/push/preferences', () => {
    it('should update notification preferences', async () => {

      const res = await memberRequest('/api/member/push/preferences', {
        method: 'PATCH',
        body: JSON.stringify({
          notifyBookingReminder: false,
          notifyClassCancelled: true,
          notifyContractExpiry: true,
        }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      const own = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.memberId, TEST_MEMBER_ID));
      expect(own[0]).toMatchObject({ notifyBookingReminder: false, notifyClassCancelled: true });
      expect((await otherSubscription()).notifyBookingReminder).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // DELETE /api/member/push/unsubscribe
  // ---------------------------------------------------------------------------

  describe('DELETE /api/member/push/unsubscribe', () => {
    it('should unsubscribe specific endpoint', async () => {

      const res = await memberRequest(
        '/api/member/push/unsubscribe?endpoint=https://fcm.googleapis.com/fcm/send/test-endpoint-1',
        { method: 'DELETE' }
      );

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.memberId, TEST_MEMBER_ID))).toEqual([]);
    });

    it("cannot see or remove another member's subscription", async () => {
      const status = await memberRequest('/api/member/push/status', { method: 'POST', body: JSON.stringify({ endpoint: OTHER_ENDPOINT }) });
      expect(await status.json()).toEqual({ active: false });
      expect((await memberRequest(`/api/member/push/unsubscribe?endpoint=${OTHER_ENDPOINT}`, { method: 'DELETE' })).status).toBe(200);
      expect((await memberRequest('/api/member/push/unsubscribe', { method: 'DELETE' })).status).toBe(200);
      expect((await otherSubscription()).endpoint).toBe(OTHER_ENDPOINT);
    });
  });

  // ---------------------------------------------------------------------------
  // POST /api/member/push/test
  // ---------------------------------------------------------------------------

  describe('POST /api/member/push/test', () => {
    it('requires member authentication', async () => {
      const res = await app.request('/api/member/push/test', { method: 'POST' });
      expect(res.status).toBe(401);
    });

    it('sends to stored provider endpoints and skips unsupported legacy subscriptions', async () => {
      const allowedEndpoints = [
        'https://fcm.googleapis.com/fcm/send/stored-test',
        'https://updates.push.services.mozilla.com/wpush/v2/stored-test',
        'https://web.push.apple.com/stored-test',
        'https://wns2-by3p.notify.windows.com/stored-test',
      ];
      await db.delete(pushSubscriptions).where(eq(pushSubscriptions.memberId, TEST_MEMBER_ID));
      await db.insert(pushSubscriptions).values(
        [...allowedEndpoints, 'https://192.168.1.1/stored-test'].map(endpoint => ({
          endpoint, memberId: TEST_MEMBER_ID, p256dh: 'test', auth: 'test', isActive: true,
        })),
      );
      const sendNotification = vi.mocked(webPush.sendNotification);
      sendNotification.mockClear();
      sendNotification.mockResolvedValue({
        statusCode: 201, body: '', headers: {},
      });

      const res = await memberRequest('/api/member/push/test', { method: 'POST' });

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ success: true, data: { sent: allowedEndpoints.length } });
      expect(sendNotification.mock.calls.map(([subscription]) => subscription.endpoint).sort())
        .toEqual(allowedEndpoints.sort());
    });

    it('is rate limited per member', async () => {
      const isolatedToken = generateMemberTokens({
        id: TEST_MEMBER_B_ID,
        memberCode: 'OM0001',
        branchId: TEST_BRANCH_B_ID,
        tenantId: TEST_TENANT_B_ID,
      }).accessToken;
      const spy = vi.spyOn(pushService, 'sendToMember').mockResolvedValue(0);
      try {
        let limited = 0;
        for (let i = 0; i < 105; i++) {
          const res = await app.request('/api/member/push/test', {
            method: 'POST',
            headers: { [MEMBER_TOKEN_HEADER]: isolatedToken },
          });
          if (res.status === 429) limited++;
        }
        expect(limited).toBeGreaterThan(0);
      } finally {
        spy.mockRestore();
      }
    });
  });
});
