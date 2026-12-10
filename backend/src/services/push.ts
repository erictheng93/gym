import * as webPush from 'web-push';
import { db, pushSubscriptions } from '../db/index.js';
import { and, eq, inArray, type SQL } from 'drizzle-orm';

export function parsePushEndpoint(endpoint: string): URL | null {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) {
    return null;
  }

  const { hostname } = url;
  const allowed = hostname === 'fcm.googleapis.com'
    || hostname === 'updates.push.services.mozilla.com'
    || hostname === 'push.services.mozilla.com'
    || hostname.endsWith('.push.apple.com')
    || hostname.endsWith('.notify.windows.com');
  return allowed ? url : null;
}

// Type guard for web-push errors
function isWebPushError(error: unknown): error is { statusCode: number } {
  return typeof error === 'object' && error !== null && 'statusCode' in error;
}

interface PushPayload {
  title: string;
  body: string;
  icon?: string;
  badge?: string;
  data?: Record<string, unknown>;
}

const PUSH_SUBSCRIPTION_SELECT = {
  id: pushSubscriptions.id,
  endpoint: pushSubscriptions.endpoint,
  p256dh: pushSubscriptions.p256dh,
  auth: pushSubscriptions.auth,
};

class PushService {
  private initialized = false;

  constructor() {
    if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
      webPush.setVapidDetails(
        process.env.VAPID_SUBJECT || 'mailto:admin@gym-nexus.com',
        process.env.VAPID_PUBLIC_KEY,
        process.env.VAPID_PRIVATE_KEY
      );
      this.initialized = true;
    }
  }

  async sendToUser(userId: string, payload: PushPayload): Promise<number> {
    return this.sendToSubscriptions(eq(pushSubscriptions.userId, userId), payload);
  }

  async sendToMember(memberId: string, payload: PushPayload): Promise<number> {
    return this.sendToSubscriptions(eq(pushSubscriptions.memberId, memberId), payload);
  }

  async reminderSubscriptions(memberId: string, kind: 'contract_expiry' | 'booking_reminder') {
    const preference = kind === 'contract_expiry' ? pushSubscriptions.notifyContractExpiry : pushSubscriptions.notifyBookingReminder;
    return db.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(and(
      eq(pushSubscriptions.memberId, memberId), eq(pushSubscriptions.isActive, true), eq(preference, true),
    ));
  }

  async sendStaffReminder(subscriptionId: string, userId: string, payload: PushPayload) {
    return (await this.sendToSubscriptions(and(eq(pushSubscriptions.id, subscriptionId), eq(pushSubscriptions.userId, userId))!, payload)) > 0;
  }

  async sendReminder(subscriptionId: string, memberId: string, payload: PushPayload) {
    return (await this.sendToSubscriptions(and(eq(pushSubscriptions.id, subscriptionId), eq(pushSubscriptions.memberId, memberId))!, payload)) > 0;
  }

  private async sendToSubscriptions(owner: SQL, payload: PushPayload): Promise<number> {
    const subscriptions = await db.select(PUSH_SUBSCRIPTION_SELECT).from(pushSubscriptions).where(and(owner, eq(pushSubscriptions.isActive, true)));
    if (!this.initialized || subscriptions.length === 0) return 0;
    const stringifiedPayload = JSON.stringify(payload);
    const expiredIds: string[] = [];
    let successCount = 0;

    await Promise.all(
      subscriptions.map(async (sub) => {
        const endpoint = parsePushEndpoint(sub.endpoint);
        if (!endpoint) return;

        try {
          await webPush.sendNotification(
            {
              endpoint: endpoint.href,
              keys: {
                p256dh: sub.p256dh,
                auth: sub.auth,
              },
            },
            stringifiedPayload, { timeout: 10_000 }
          );
          successCount++;
        } catch (error: unknown) {
          if (isWebPushError(error) && (error.statusCode === 410 || error.statusCode === 404)) {
            expiredIds.push(sub.id);
          }
          console.error('[Push] Send failed');
        }
      })
    );

    if (expiredIds.length > 0) {
      await db.transaction(async tx => tx.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, expiredIds)));
    }

    return successCount;
  }

  getPublicKey(): string | null {
    return this.initialized ? process.env.VAPID_PUBLIC_KEY || null : null;
  }
}

export const pushService = new PushService();
