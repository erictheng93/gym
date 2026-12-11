import { Hono } from 'hono';
import { z } from 'zod';
import { and, desc, eq, gte, isNull, or } from 'drizzle-orm';
import { db, attendances } from '../db/index.js';
import { coachAuthMiddleware, requireCoach } from '../middleware/index.js';
import type { CoachVariables } from '../middleware/index.js';
import { getClientIp } from '../middleware/client-ip.js';
import { clockIn, clockOut } from '../services/attendance-clock.js';
import { zValidator } from '../utils/member-validator.js';
import { localToday } from '../utils/report-dates.js';

// Coach clock-in/out (decision 23). Employee and branch come from the coach token only.

const app = new Hono<{ Variables: CoachVariables }>();
app.use('*', coachAuthMiddleware, requireCoach);

const bodySchema = z.object({
  gps: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).optional(),
});

// GET /api/coach/attendance/today - the open record, else today's latest (to show its hours), else null
app.get('/today', async (c) => {
  const coach = c.get('coach')!;
  const [record] = await db.select().from(attendances)
    .where(and(eq(attendances.employeeId, coach.id), or(
      and(isNull(attendances.checkOut), gte(attendances.checkIn, new Date(Date.now() - 24 * 60 * 60 * 1000))),
      gte(attendances.checkIn, new Date(`${localToday()}T00:00:00+08:00`)),
    )))
    .orderBy(desc(attendances.checkIn))
    .limit(1);
  return c.json({ success: true, data: record ?? null });
});

app.post('/clock-in', zValidator('json', bodySchema), async (c) => {
  const coach = c.get('coach')!;
  const result = await db.transaction(tx => clockIn(tx, {
    employeeId: coach.id, branchId: coach.branchId, ip: getClientIp(c), gps: c.req.valid('json').gps,
  }));
  if (!result.ok) return c.json({ success: false, error: result.error }, result.status);
  return c.json({ success: true, data: result.record }, 201);
});

app.post('/clock-out', zValidator('json', bodySchema), async (c) => {
  const result = await db.transaction(tx => clockOut(tx, {
    employeeId: c.get('coach')!.id, ip: getClientIp(c), gps: c.req.valid('json').gps,
  }));
  if (!result.ok) return c.json({ success: false, error: result.error }, result.status);
  return c.json({ success: true, data: result.record });
});

export default app;
