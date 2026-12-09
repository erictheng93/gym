import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, pushSubscriptions } from '../db/index.js';
import { parsePushEndpoint } from './push.js';

export const subscribeSchema = z.object({
  endpoint: z.string().refine(endpoint => parsePushEndpoint(endpoint) !== null, '請提供有效的推播端點'),
  keys: z.object({
    p256dh: z.string().min(1, '請提供 p256dh key'),
    auth: z.string().min(1, '請提供 auth key'),
  }),
  userAgent: z.string().optional(),
});

export const endpointSchema = subscribeSchema.pick({ endpoint: true });

export async function hasPushSubscription(endpoint: string, owner: { memberId: string } | { userId: string }) {
  const filter = 'memberId' in owner ? eq(pushSubscriptions.memberId, owner.memberId) : eq(pushSubscriptions.userId, owner.userId);
  const [row] = await db.select({ id: pushSubscriptions.id }).from(pushSubscriptions)
    .where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.isActive, true), filter)).limit(1);
  return !!row;
}

export async function registerPush(
  { endpoint, keys, userAgent }: z.infer<typeof subscribeSchema>,
  owner: { memberId: string; userId: null; tenantId: string } | { memberId: null; userId: string; tenantId: string },
) {
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${endpoint}, 0))`);
    const where = eq(pushSubscriptions.endpoint, endpoint);
    const [existing] = await tx.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(where).limit(1);
    const values = { ...owner, p256dh: keys.p256dh, auth: keys.auth, userAgent: userAgent || null, isActive: true, errorCount: 0 };
    if (existing) await tx.update(pushSubscriptions).set({ ...values, updatedAt: new Date() }).where(where);
    else await tx.insert(pushSubscriptions).values({ ...values, endpoint });
    return existing ? '推播訂閱已更新' : '推播訂閱成功';
  });
}
