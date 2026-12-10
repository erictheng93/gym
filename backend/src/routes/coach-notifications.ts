import { Hono } from 'hono';
import { and, desc, eq, gt, isNull, or } from 'drizzle-orm';
import { db, employees, pushSubscriptions, notifications } from '../db/index.js';
import { coachAuthMiddleware, requireCoach, type CoachVariables } from '../middleware/index.js';

import { subscribeSchema, registerPush, hasPushSubscription, endpointSchema } from '../services/push-subscriptions.js';
import { zValidator } from '../utils/member-validator.js';

const app = new Hono<{ Variables: CoachVariables }>();
app.use('*', coachAuthMiddleware, requireCoach);

async function coachUser(id: string) {
  const [row] = await db.select({ userId: employees.userId }).from(employees).where(eq(employees.id, id)).limit(1);
  return row?.userId;
}

app.post('/push/subscribe', zValidator('json', subscribeSchema), async c => {
  const coach = c.get('coach')!;
  const userId = await coachUser(coach.id);
  if (!userId) return c.json({ success: false, error: '找不到教練帳號' }, 404);
  const message = await registerPush(c.req.valid('json'), { memberId: null, userId, tenantId: coach.tenantId });
  return c.json({ success: true, message });
});

app.post('/push/status', zValidator('json', endpointSchema), async c => {
  const userId = await coachUser(c.get('coach')!.id);
  const active = !!userId && await hasPushSubscription(c.req.valid('json').endpoint, { userId });
  return c.json({ active });
});

app.delete('/push/unsubscribe', async c => {
  const userId = await coachUser(c.get('coach')!.id);
  const endpoint = c.req.query('endpoint');
  if (!endpoint) return c.json({ success: false, error: '請指定推播裝置' }, 400);
  if (userId) await db.transaction(async tx => tx.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint))));
  return c.json({ success: true });
});

function inbox(coach: { id: string; tenantId: string; branchId: string }) {
  return and(
    eq(notifications.targetEmployeeId, coach.id),
    or(eq(notifications.tenantId, coach.tenantId), and(isNull(notifications.tenantId), eq(notifications.branchId, coach.branchId))),
    or(isNull(notifications.expiresAt), gt(notifications.expiresAt, new Date())),
    or(isNull(notifications.status), eq(notifications.status, 'active'),
      and(eq(notifications.status, 'pending'), eq(notifications.referenceType, 'contract_expiration'))),
  );
}

app.get('/', async (c) => {
  const page = Math.max(1, Math.min(1000, Number(c.req.query('page')) || 1));
  const rows = await db.select({
    id: notifications.id,
    title: notifications.title,
    message: notifications.message,
    readAt: notifications.readAt,
    createdAt: notifications.createdAt,
  }).from(notifications).where(inbox(c.get('coach')!))
    .orderBy(desc(notifications.createdAt), desc(notifications.id)).limit(21).offset((Math.floor(page) - 1) * 20);
  return c.json({ success: true, data: rows.slice(0, 20), hasMore: rows.length > 20 });
});

app.post('/:id/read', async (c) => {
  const now = new Date();
  const [updated] = await db.transaction(async tx => tx.update(notifications).set({ readAt: now, isRead: true, readStatus: true, updatedAt: now })
    .where(and(inbox(c.get('coach')!), eq(notifications.id, c.req.param('id'))))
    .returning({ id: notifications.id, readAt: notifications.readAt }));
  if (!updated) return c.json({ success: false, error: '通知不存在' }, 404);
  return c.json({ success: true, data: updated });
});

export default app;
