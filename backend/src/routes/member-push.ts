import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, pushSubscriptions } from '../db/index.js';
import { eq, and } from 'drizzle-orm';
import { memberAuthMiddleware, requireMember, rateLimiter, limitMax, getClientIp } from '../middleware/index.js';
import type { MemberVariables } from '../middleware/index.js';
import { subscribeSchema, registerPush, hasPushSubscription, endpointSchema } from '../services/push-subscriptions.js';
import { getSystemSettings } from '../services/system-settings.js';
import { parsePushEndpoint, pushService } from '../services/push.js';

// =============================================================================
// MEMBER PUSH NOTIFICATION ROUTES
// =============================================================================
// Push notification management for member-app
// Endpoints: /vapid-public-key, /subscribe, /unsubscribe, /preferences

const app = new Hono<{ Variables: MemberVariables }>();

// -----------------------------------------------------------------------------
// Hoisted Query Projections
// -----------------------------------------------------------------------------

const PUSH_SUBSCRIPTION_LIST_SELECT = {
  id: pushSubscriptions.id,
  endpoint: pushSubscriptions.endpoint,
  userAgent: pushSubscriptions.userAgent,
  isActive: pushSubscriptions.isActive,
  notifyBookingReminder: pushSubscriptions.notifyBookingReminder,
  notifyClassCancelled: pushSubscriptions.notifyClassCancelled,
  notifyContractExpiry: pushSubscriptions.notifyContractExpiry,
  createdAt: pushSubscriptions.createdAt,
};

// -----------------------------------------------------------------------------
// Validation Schemas
// -----------------------------------------------------------------------------

const preferencesSchema = z.object({
  notifyBookingReminder: z.boolean().optional(),
  notifyClassCancelled: z.boolean().optional(),
  notifyContractExpiry: z.boolean().optional(),
});

// -----------------------------------------------------------------------------
// GET /api/member/push/vapid-public-key - Get VAPID public key
// -----------------------------------------------------------------------------

app.get('/vapid-public-key', async (c) => {
  const publicKey = pushService.getPublicKey();

  if (!publicKey) {
    return c.json({
      success: false,
      error: '推播服務尚未設定',
      code: 'PUSH_NOT_CONFIGURED',
    }, 503);
  }

  return c.json({
    success: true,
    data: {
      publicKey,
    },
  });
});

// Apply auth middleware for authenticated routes
app.use('/subscribe', memberAuthMiddleware, requireMember);
app.use('/status', memberAuthMiddleware, requireMember);
app.use('/unsubscribe', memberAuthMiddleware, requireMember);
app.use('/subscriptions', memberAuthMiddleware, requireMember);
app.use('/preferences', memberAuthMiddleware, requireMember);
app.use('/test', memberAuthMiddleware, requireMember);

// -----------------------------------------------------------------------------
// POST /api/member/push/subscribe - Subscribe to push notifications
// -----------------------------------------------------------------------------

app.post(
  '/subscribe',
  zValidator('json', subscribeSchema),
  async (c) => {
    const memberInfo = c.get('member')!;
    const message = await registerPush(c.req.valid('json'), { memberId: memberInfo.id, userId: null, tenantId: memberInfo.tenantId });
    return c.json({ success: true, message });
  }
);

// -----------------------------------------------------------------------------
// DELETE /api/member/push/unsubscribe - Unsubscribe from push notifications
// -----------------------------------------------------------------------------

app.post('/status', zValidator('json', endpointSchema), async c => {
  const active = await hasPushSubscription(c.req.valid('json').endpoint, { memberId: c.get('member')!.id });
  return c.json({ active });
});

app.delete('/unsubscribe', async (c) => {
  const memberInfo = c.get('member')!;
  const endpoint = c.req.query('endpoint');

  if (endpoint) {
    // Unsubscribe specific endpoint
    await db.transaction(async tx => tx
      .delete(pushSubscriptions)
      .where(and(
        eq(pushSubscriptions.memberId, memberInfo.id),
        eq(pushSubscriptions.endpoint, endpoint),
      )));
  } else {
    // Unsubscribe all endpoints for this member
    await db.transaction(async tx => tx
      .delete(pushSubscriptions)
      .where(eq(pushSubscriptions.memberId, memberInfo.id)));
  }

  return c.json({
    success: true,
    message: '已取消推播訂閱',
  });
});

// -----------------------------------------------------------------------------
// GET /api/member/push/subscriptions - Get member's subscriptions
// -----------------------------------------------------------------------------

app.get('/subscriptions', async (c) => {
  const memberInfo = c.get('member')!;

  const subscriptions = await db
    .select(PUSH_SUBSCRIPTION_LIST_SELECT)
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.memberId, memberInfo.id));

  return c.json({
    success: true,
    data: {
      subscriptions: subscriptions.map(sub => ({
        id: sub.id,
        endpoint: parsePushEndpoint(sub.endpoint)?.origin ?? null,
        userAgent: sub.userAgent,
        isActive: sub.isActive,
        preferences: {
          bookingReminder: sub.notifyBookingReminder,
          classCancelled: sub.notifyClassCancelled,
          contractExpiry: sub.notifyContractExpiry,
        },
        createdAt: sub.createdAt,
      })),
    },
  });
});

// -----------------------------------------------------------------------------
// PATCH /api/member/push/preferences - Update notification preferences
// -----------------------------------------------------------------------------

app.patch(
  '/preferences',
  zValidator('json', preferencesSchema),
  async (c) => {
    const memberInfo = c.get('member')!;
    const preferences = c.req.valid('json');

    // Update all subscriptions for this member
    await db.transaction(async tx => tx
      .update(pushSubscriptions)
      .set({
        notifyBookingReminder: preferences.notifyBookingReminder,
        notifyClassCancelled: preferences.notifyClassCancelled,
        notifyContractExpiry: preferences.notifyContractExpiry,
        updatedAt: new Date(),
      })
      .where(eq(pushSubscriptions.memberId, memberInfo.id)));

    return c.json({
      success: true,
      message: '推播偏好已更新',
      data: {
        preferences: {
          bookingReminder: preferences.notifyBookingReminder,
          classCancelled: preferences.notifyClassCancelled,
          contractExpiry: preferences.notifyContractExpiry,
        },
      },
    });
  }
);

// -----------------------------------------------------------------------------
// POST /api/member/push/test - Send a test push to the calling member's own devices
// -----------------------------------------------------------------------------

app.post(
  '/test',
  rateLimiter({
    windowMs: 60 * 1000,
    max: limitMax(3),
    keyGenerator: (c) => `push:test:${c.get('member')?.id ?? 'unknown'}:${getClientIp(c)}`,
    message: '測試通知發送過於頻繁，請稍後再試',
  }),
  async (c) => {
    const memberInfo = c.get('member')!;

    if (!(await getSystemSettings(memberInfo.tenantId)).notificationSettings.pushEnabled) {
      return c.json({ success: false, error: '此健身房已關閉推播通知' }, 409);
    }
    const sent = await pushService.sendToMember(memberInfo.id, {
      title: '測試通知',
      body: '這是一則測試推播通知',
      icon: '/icons/icon-192x192.png',
      data: {
        type: 'test',
        timestamp: Date.now(),
      },
    });

    return c.json({
      success: true,
      message: `已發送 ${sent} 則測試通知`,
      data: { sent },
    });
  }
);

export default app;
