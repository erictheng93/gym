import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import app from '../src/app.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import { db, members, notifications } from '../src/db/index.js';
import { eq } from 'drizzle-orm';
import {
  createTestFixtures,
  cleanupTestFixtures,
  TEST_MEMBER_ID,
  TEST_BRANCH_B_ID,
  TEST_BRANCH_ID,
  TEST_TENANT_ID,
} from './helpers.js';

// =============================================================================
// Member Notification Route Tests
// Endpoints:
//   GET  /api/member/notifications/preferences
//   PUT  /api/member/notifications/preferences
//   GET  /api/member/notifications/channels
//   GET  /api/member/notifications/history
//   GET  /api/member/notifications/unread-count
//   POST /api/member/notifications/:id/read
//   POST /api/member/notifications/read-all
// =============================================================================

const MEMBER_TOKEN_HEADER = 'X-Member-Token';
let testNotificationId: string;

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

describe('Member Notification Routes', () => {
  beforeAll(async () => {
    await createTestFixtures();

    // Create a test notification
    const [notif] = await db.insert(notifications).values({
      title: 'Test Notification',
      message: 'Test notification body',
      type: 'SYSTEM',
      notificationType: 'system',
      targetMemberId: TEST_MEMBER_ID,
      recipientType: 'member',
      recipientId: TEST_MEMBER_ID,
      branchId: TEST_BRANCH_ID,
      tenantId: TEST_TENANT_ID,
      isRead: false,
      readStatus: false,
    }).returning();
    testNotificationId = notif.id;
  });

  beforeEach(async () => {
    await db.update(notifications).set({ isRead: false, readStatus: false, readAt: null }).where(eq(notifications.id, testNotificationId));
  });

  it('hides legacy notices sent from a branch outside the member tenant', async () => {
    const [foreign] = await db.insert(notifications).values({
      title: 'Legacy', message: 'Message', notificationType: 'system',
      targetMemberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_B_ID, tenantId: null,
    }).returning({ id: notifications.id });
    const res = await memberRequest('/api/member/notifications/history');
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).not.toContain(foreign!.id);
    expect((await memberRequest('/api/member/notifications/' + foreign!.id + '/read', { method: 'POST' })).status).toBe(404);
  });

  afterAll(async () => {
    await db.delete(notifications).where(eq(notifications.targetMemberId, TEST_MEMBER_ID));
    await cleanupTestFixtures();
  });

  // ---------------------------------------------------------------------------
  // Authentication
  // ---------------------------------------------------------------------------

  describe('Authentication', () => {
    it('should return 401 without token', async () => {
      const res = await app.request('/api/member/notifications/preferences');
      expect(res.status).toBe(401);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/notifications/preferences
  // ---------------------------------------------------------------------------

  describe('GET /api/member/notifications/preferences', () => {
    it('should return notification preferences', async () => {

      const res = await memberRequest('/api/member/notifications/preferences');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data).toHaveProperty('preferences');
    });
  });

  // ---------------------------------------------------------------------------
  // PUT /api/member/notifications/preferences
  // ---------------------------------------------------------------------------

  describe('PUT /api/member/notifications/preferences', () => {
    it('should update notification preferences', async () => {

      const res = await memberRequest('/api/member/notifications/preferences', {
        method: 'PUT',
        body: JSON.stringify({
          channels: {
            push: true,
            email: true,
            line: false,
            sms: false,
          },
          types: {
            booking_reminder: true,
            contract_expiry: true,
            class_cancelled: true,
            promotions: false,
            system: true,
          },
        }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/notifications/channels
  // ---------------------------------------------------------------------------

  describe('GET /api/member/notifications/channels', () => {
    it('should return available channels', async () => {

      const res = await memberRequest('/api/member/notifications/channels');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.channels).toEqual([
        { channel: 'push', connected: false, details: null },
        { channel: 'email', connected: true, details: { email: 'mem***@test.test' } },
        { channel: 'line', connected: false, details: null },
        { channel: 'sms', connected: true, details: { phone: '0912***678' } },
      ]);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/notifications/history
  // ---------------------------------------------------------------------------

  describe('GET /api/member/notifications/history', () => {
    it('should return notification history with pagination', async () => {

      const res = await memberRequest('/api/member/notifications/history');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data).toHaveProperty('notifications');
      expect(data.data).toHaveProperty('pagination');
      expect(data.data.notifications.map((n: { id: string }) => n.id)).toEqual([testNotificationId]);
    });

    it('should support pagination parameters', async () => {

      const res = await memberRequest('/api/member/notifications/history?page=1&limit=5');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.pagination.limit).toBe(5);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/notifications/unread-count
  // ---------------------------------------------------------------------------

  describe('GET /api/member/notifications/unread-count', () => {
    it('should return unread count', async () => {

      const res = await memberRequest('/api/member/notifications/unread-count');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.unreadCount).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // POST /api/member/notifications/:id/read
  // ---------------------------------------------------------------------------

  describe('POST /api/member/notifications/:id/read', () => {
    it('should mark notification as read', async () => {

      const res = await memberRequest(`/api/member/notifications/${testNotificationId}/read`, {
        method: 'POST',
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      const [row] = await db.select().from(notifications).where(eq(notifications.id, testNotificationId));
      expect(row).toMatchObject({ isRead: true, readStatus: true });
      expect(row.readAt).not.toBeNull();
    });

    it('should return 404 for non-existent notification', async () => {

      const res = await memberRequest(
        '/api/member/notifications/00000000-0000-4000-8000-000000099999/read',
        { method: 'POST' }
      );

      expect(res.status).toBe(404);
    });
  });

  // ---------------------------------------------------------------------------
  // POST /api/member/notifications/read-all
  // ---------------------------------------------------------------------------

  describe('POST /api/member/notifications/read-all', () => {
    it('should mark all notifications as read', async () => {
      const res = await memberRequest('/api/member/notifications/read-all', {
        method: 'POST',
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      const [row] = await db.select().from(notifications).where(eq(notifications.id, testNotificationId));
      expect(row.isRead).toBe(true);
    });
  });

  describe('Cross-member isolation', () => {
    const otherId = crypto.randomUUID();
    let otherNoticeId: string;

    // Same gym and branch, so only the member id keeps the two inboxes apart
    beforeAll(async () => {
      await db.insert(members).values({
        id: otherId, fullName: 'Neighbour', phone: '0911000555', memberCode: 'M000095',
        branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, status: 'ACTIVE', joinDate: '2026-01-01',
      });
      const [notice] = await db.insert(notifications).values({
        title: 'Neighbour notice', message: 'Private', notificationType: 'system',
        targetMemberId: otherId, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, isRead: false,
      }).returning({ id: notifications.id });
      otherNoticeId = notice.id;
    });

    afterAll(async () => {
      await db.delete(notifications).where(eq(notifications.targetMemberId, otherId));
      await db.delete(members).where(eq(members.id, otherId));
    });

    it("cannot see, count or mark another member's notices", async () => {
      expect(JSON.stringify(await (await memberRequest('/api/member/notifications/history')).json())).not.toContain(otherNoticeId);
      expect((await (await memberRequest('/api/member/notifications/unread-count')).json()).data.unreadCount).toBe(1); // the own notice only
      expect((await memberRequest(`/api/member/notifications/${otherNoticeId}/read`, { method: 'POST' })).status).toBe(404);
      expect((await memberRequest('/api/member/notifications/read-all', { method: 'POST' })).status).toBe(200);
      const [row] = await db.select().from(notifications).where(eq(notifications.id, otherNoticeId));
      expect(row.isRead).toBe(false);
    });
  });
});
