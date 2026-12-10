import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, memberWeeklyTargets, workoutLogs } from '../db/index.js';
import { eq, and, gte, lte, sql } from 'drizzle-orm';
import { memberAuthMiddleware, requireMember } from '../middleware/index.js';
import type { MemberVariables } from '../middleware/index.js';
import { localToday } from '../utils/report-dates.js';
import { DEFAULT_WEEKLY_TARGET, weekRange } from '../services/weekly-target.js';

// Weekly fitness targets for member-app /fitness. No stored row = defaults (3 days / 150 min).
const app = new Hono<{ Variables: MemberVariables }>();

app.use('*', memberAuthMiddleware);
app.use('*', requireMember);

const putSchema = z.object({
  targetDays: z.number().int().min(1).max(7),
  targetMinutes: z.number().int().min(10).max(3000),
});

async function payload(memberId: string) {
  const week = weekRange(localToday());
  const [[row], [actual]] = await Promise.all([
    db.select({ targetDays: memberWeeklyTargets.targetDays, targetMinutes: memberWeeklyTargets.targetMinutes })
      .from(memberWeeklyTargets).where(eq(memberWeeklyTargets.memberId, memberId)).limit(1),
    db.select({
      days: sql<number>`count(distinct ${workoutLogs.date})::int`,
      minutes: sql<number>`coalesce(sum(${workoutLogs.duration}), 0)::int`,
    }).from(workoutLogs).where(and(eq(workoutLogs.memberId, memberId), gte(workoutLogs.date, week.start), lte(workoutLogs.date, week.end))),
  ]);
  return {
    targetDays: row?.targetDays ?? DEFAULT_WEEKLY_TARGET.targetDays,
    targetMinutes: row?.targetMinutes ?? DEFAULT_WEEKLY_TARGET.targetMinutes,
    isDefault: !row,
    week: { ...week, actualDays: Number(actual?.days ?? 0), actualMinutes: Number(actual?.minutes ?? 0) },
  };
}

app.get('/weekly-target', async (c) => {
  return c.json({ success: true, data: await payload(c.get('member')!.id) });
});

app.put('/weekly-target', zValidator('json', putSchema), async (c) => {
  const memberId = c.get('member')!.id;
  const { targetDays, targetMinutes } = c.req.valid('json');
  await db.transaction(async tx => tx.insert(memberWeeklyTargets).values({ memberId, targetDays, targetMinutes })
    .onConflictDoUpdate({ target: memberWeeklyTargets.memberId, set: { targetDays, targetMinutes, updatedAt: new Date() } }));
  return c.json({ success: true, data: await payload(memberId) });
});

export default app;
