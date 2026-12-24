import { createHash } from 'node:crypto';
import { addDays, localToday, periodWindow } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, workoutLogs } from '../db/index.js';
import { eq, and, desc, gte, lte, count, avg, sum } from 'drizzle-orm';
import { memberAuthMiddleware, requireMember } from '../middleware/index.js';
import type { MemberVariables } from '../middleware/index.js';

// =============================================================================
// MEMBER WORKOUTS ROUTES
// =============================================================================
// Workout logging for member-app
// Endpoints: GET /, POST /, GET /stats, GET /stats/summary, GET /:id, PUT /:id, DELETE /:id

const app = new Hono<{ Variables: MemberVariables }>();

const COUNT_TOTAL_SELECT = { total: count(workoutLogs.id) };

const WORKOUT_LOG_SELECT = {
  id: workoutLogs.id,
  date: workoutLogs.date,
  duration: workoutLogs.duration,
  calories: workoutLogs.calories,
  exercises: workoutLogs.exercises,
  notes: workoutLogs.notes,
  createdAt: workoutLogs.createdAt,
};

const WORKOUT_LOG_UPDATE_RETURNING = {
  id: workoutLogs.id,
  date: workoutLogs.date,
  duration: workoutLogs.duration,
  calories: workoutLogs.calories,
  exercises: workoutLogs.exercises,
  notes: workoutLogs.notes,
};

const WORKOUT_DELETE_RETURNING = { id: workoutLogs.id };

const WORKOUT_STATS_SELECT = {
  totalWorkouts: count(workoutLogs.id),
  totalDuration: sum(workoutLogs.duration),
  totalCalories: sum(workoutLogs.calories),
  avgDuration: avg(workoutLogs.duration),
};

const WORKOUT_RECENT_DATE_SELECT = { date: workoutLogs.date };

const WORKOUT_DAILY_SELECT = {
  date: workoutLogs.date,
  duration: sum(workoutLogs.duration),
  calories: sum(workoutLogs.calories),
  count: count(workoutLogs.id),
};

// Only UUIDs reach the :id handlers, so /stats or a typo is a 404 instead of a 500.
const ID_PARAM = ':id{[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}}';

const STATS_PERIODS = ['week', 'month', 'year'] as const;

/** First day (YYYY-MM-DD, Asia/Taipei) of the current calendar week (Mon), month or year. */
export function periodStartDate(period: typeof STATS_PERIODS[number], now = new Date()): string {
  return periodWindow(period, localToday(now)).start;
}

// Apply auth middleware
app.use('*', memberAuthMiddleware);
app.use('*', requireMember);

// -----------------------------------------------------------------------------
// Validation Schemas
// -----------------------------------------------------------------------------

const exerciseSchema = z.object({
  name: z.string().min(1, '請輸入運動名稱'),
  category: z.enum(['STRENGTH', 'CARDIO', 'FLEXIBILITY', 'BALANCE', 'OTHER']).optional(),
  sets: z.number().min(1).optional(),
  reps: z.number().min(1).optional(),
  weight: z.number().min(0).optional(), // kg
  duration: z.number().min(1).optional(), // minutes
  distance: z.number().min(0).optional(), // km
  notes: z.string().optional(),
});

const workoutFieldsSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式: YYYY-MM-DD'),
  duration: z.number().min(1).max(600).nullish(),
  calories: z.number().min(0).nullish(),
  notes: z.string().max(1000).optional(),
  exercises: z.array(exerciseSchema),
});

const createWorkoutSchema = workoutFieldsSchema.extend({
  exercises: workoutFieldsSchema.shape.exercises.default([]),
});

// Default-free: in zod v4 .partial() still applies .default()s, which would
// wipe the exercises on every PATCH that does not send them.
const updateWorkoutSchema = workoutFieldsSchema.partial();

const listQuerySchema = z.object({
  page: z.coerce.number().min(1).default(1),
  limit: z.coerce.number().min(1).max(100).default(20),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
});

// -----------------------------------------------------------------------------
// GET /api/member/workouts - List workouts
// -----------------------------------------------------------------------------

app.get(
  '/',
  zValidator('query', listQuerySchema),
  async (c) => {
    const memberInfo = c.get('member')!;
    const { page, limit, startDate, endDate } = c.req.valid('query');
    const offset = (page - 1) * limit;

    const conditions = [eq(workoutLogs.memberId, memberInfo.id)];

    if (startDate) {
      conditions.push(gte(workoutLogs.date, startDate));
    }

    if (endDate) {
      conditions.push(lte(workoutLogs.date, endDate));
    }

    // Concurrently get total count and workouts
    const [[{ total }], workouts] = await Promise.all([
      db
        .select(COUNT_TOTAL_SELECT)
        .from(workoutLogs)
        .where(and(...conditions)),
      db
        .select(WORKOUT_LOG_SELECT)
        .from(workoutLogs)
        .where(and(...conditions))
        // Ties on the day need a stable order, or paging skips and repeats records
        .orderBy(desc(workoutLogs.date), desc(workoutLogs.createdAt), workoutLogs.id)
        .limit(limit)
        .offset(offset),
    ]);

    return c.json({
      success: true,
      data: {
        workouts: workouts.map(w => ({
          id: w.id,
          date: w.date,
          duration: w.duration,
          calories: w.calories,
          exercises: w.exercises,
          notes: w.notes,
          createdAt: w.createdAt,
        })),
        pagination: {
          total: Number(total),
          page,
          limit,
          totalPages: Math.ceil(Number(total) / limit),
        },
      },
    });
  }
);

// -----------------------------------------------------------------------------
// POST /api/member/workouts - Create workout
// -----------------------------------------------------------------------------

app.post(
  '/',
  zValidator('json', createWorkoutSchema),
  async (c) => {
    const memberInfo = c.get('member')!;
    const data = c.req.valid('json');

    const key = c.req.header('Idempotency-Key');
    if (key !== undefined && (key.length > 128 || !key.trim())) {
      return c.json({ success: false, error: '無效的 Idempotency-Key' }, 400);
    }
    // Scope the stable primary key to this member, including older offline queue IDs.
    let id: string | undefined;
    if (key) {
      const digest = createHash('sha256').update(memberInfo.id + '/' + key).digest().subarray(0, 16);
      digest[6] = (digest[6] & 0x0f) | 0x80; // UUIDv8, application-defined hash
      digest[8] = (digest[8] & 0x3f) | 0x80;
      id = digest.toString('hex');
    }
    const [created] = await db.transaction(async tx => tx.insert(workoutLogs).values({
      id,
      memberId: memberInfo.id,
      date: data.date,
      duration: data.duration,
      calories: data.calories,
      exercises: data.exercises,
      notes: data.notes,
    }).onConflictDoNothing({ target: workoutLogs.id }).returning(WORKOUT_LOG_SELECT));

    const workout = created ?? (id && (await db.select(WORKOUT_LOG_SELECT).from(workoutLogs)
      .where(and(eq(workoutLogs.id, id), eq(workoutLogs.memberId, memberInfo.id))).limit(1))[0]);
    if (!workout) return c.json({ success: false, error: '運動紀錄已變更' }, 409);

    const workoutData = {
      id: workout.id,
      date: workout.date,
      duration: workout.duration,
      calories: workout.calories,
      exercises: workout.exercises,
      notes: workout.notes,
      createdAt: workout.createdAt,
    };

    return c.json({
      success: true,
      message: '運動紀錄已建立',
      data: {
        ...workoutData,
        workout: workoutData,
      },
    }, 201);
  }
);

// -----------------------------------------------------------------------------
// GET /api/member/workouts/stats?period=week|month|year - Calendar-period stats
// -----------------------------------------------------------------------------

app.get(
  '/stats',
  zValidator('query', z.object({ period: z.enum(STATS_PERIODS).default('week') })),
  async (c) => {
    const memberInfo = c.get('member')!;
    const { period } = c.req.valid('query');
    const startDate = periodStartDate(period);

    const daily = await db
      .select(WORKOUT_DAILY_SELECT)
      .from(workoutLogs)
      .where(and(eq(workoutLogs.memberId, memberInfo.id), gte(workoutLogs.date, startDate)))
      .groupBy(workoutLogs.date)
      .orderBy(workoutLogs.date);

    const days = daily.map((d) => ({
      date: d.date,
      duration: Number(d.duration ?? 0),
      calories: Number(d.calories ?? 0),
      count: Number(d.count),
    }));
    const totalWorkouts = days.reduce((n, d) => n + d.count, 0);
    const totalDuration = days.reduce((n, d) => n + d.duration, 0);
    const totalCalories = days.reduce((n, d) => n + d.calories, 0);

    return c.json({
      success: true,
      data: {
        stats: {
          period,
          startDate,
          totalWorkouts,
          totalDuration,
          totalCalories,
          avgDuration: totalWorkouts ? Math.round(totalDuration / totalWorkouts) : 0,
          avgCalories: totalWorkouts ? Math.round(totalCalories / totalWorkouts) : 0,
          workoutDays: days.length,
        },
        daily: days,
      },
    });
  }
);

// -----------------------------------------------------------------------------
// GET /api/member/workouts/:id - Get workout by ID
// -----------------------------------------------------------------------------

app.get(`/${ID_PARAM}`, async (c) => {
  const memberInfo = c.get('member')!;
  const workoutId = c.req.param('id');

  const [workout] = await db
    .select(WORKOUT_LOG_SELECT)
    .from(workoutLogs)
    .where(and(
      eq(workoutLogs.id, workoutId),
      eq(workoutLogs.memberId, memberInfo.id),
    ))
    .limit(1);

  if (!workout) {
    return c.json({
      success: false,
      error: '運動紀錄不存在',
      code: 'NOT_FOUND',
    }, 404);
  }

  const workoutData = {
    id: workout.id,
    date: workout.date,
    duration: workout.duration,
    calories: workout.calories,
    exercises: workout.exercises,
    notes: workout.notes,
    createdAt: workout.createdAt,
  };

  return c.json({
    success: true,
    data: {
      ...workoutData,
      workout: workoutData,
    },
  });
});

// -----------------------------------------------------------------------------
// PUT /api/member/workouts/:id - Update workout
// -----------------------------------------------------------------------------

app.put(
  `/${ID_PARAM}`,
  zValidator('json', updateWorkoutSchema),
  async (c) => {
    const memberInfo = c.get('member')!;
    const workoutId = c.req.param('id');
    const updates = c.req.valid('json');

    if (Object.keys(updates).length === 0) {
      return c.json({ success: false, error: '沒有要更新的欄位' }, 400);
    }

    // Atomic update with ownership check in a single round trip
    const [workout] = await db.transaction(async tx => tx
      .update(workoutLogs)
      .set(updates)
      .where(and(
        eq(workoutLogs.id, workoutId),
        eq(workoutLogs.memberId, memberInfo.id),
      ))
      .returning(WORKOUT_LOG_UPDATE_RETURNING));

    if (!workout) {
      return c.json({
        success: false,
        error: '運動紀錄不存在',
        code: 'NOT_FOUND',
      }, 404);
    }

    const workoutData = {
      id: workout.id,
      date: workout.date,
      duration: workout.duration,
      calories: workout.calories,
      exercises: workout.exercises,
      notes: workout.notes,
    };

    return c.json({
      success: true,
      message: '運動紀錄已更新',
      data: {
        ...workoutData,
        workout: workoutData,
      },
    });
  }
);

// -----------------------------------------------------------------------------
// DELETE /api/member/workouts/:id - Delete workout
// -----------------------------------------------------------------------------

app.delete(`/${ID_PARAM}`, async (c) => {
  const memberInfo = c.get('member')!;
  const workoutId = c.req.param('id');

  // Atomic delete with ownership check in a single round trip
  const [deleted] = await db.transaction(async tx => tx
    .delete(workoutLogs)
    .where(and(
      eq(workoutLogs.id, workoutId),
      eq(workoutLogs.memberId, memberInfo.id),
    ))
    .returning(WORKOUT_DELETE_RETURNING));

  if (!deleted) {
    return c.json({
      success: false,
      error: '運動紀錄不存在',
      code: 'NOT_FOUND',
    }, 404);
  }

  return c.json({
    success: true,
    message: '運動紀錄已刪除',
  });
});

// -----------------------------------------------------------------------------
// GET /api/member/workouts/stats/summary - Get workout statistics
// -----------------------------------------------------------------------------

app.get('/stats/summary', async (c) => {
  const memberInfo = c.get('member')!;
  const period = c.req.query('period') || '30'; // days

  const today = localToday();
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - parseInt(period));
  const startDateStr = localToday(startDate);

  // Concurrently get stats for period and recent workouts for streak
  const [[stats], recentWorkouts] = await Promise.all([
    db
      .select(WORKOUT_STATS_SELECT)
      .from(workoutLogs)
      .where(and(
        eq(workoutLogs.memberId, memberInfo.id),
        gte(workoutLogs.date, startDateStr),
      )),
    db
      .selectDistinct(WORKOUT_RECENT_DATE_SELECT)
      .from(workoutLogs)
      .where(and(eq(workoutLogs.memberId, memberInfo.id), lte(workoutLogs.date, today)))
      .orderBy(desc(workoutLogs.date))
      .limit(60),
  ]);

  // recentWorkouts holds distinct days, newest first
  let currentStreak = 0;
  let maxStreak = 0;
  let streak = 0;
  // The newest run is current only while it reaches today or yesterday
  let inCurrentRun = (recentWorkouts[0]?.date ?? '') >= addDays(today, -1);
  let prevDay: string | null = null;

  for (const { date } of recentWorkouts) {
    if (prevDay && addDays(prevDay, -1) === date) {
      streak++;
    } else {
      if (prevDay) inCurrentRun = false;
      streak = 1;
    }
    if (inCurrentRun) currentStreak = streak;
    maxStreak = Math.max(maxStreak, streak);
    prevDay = date;
  }

  return c.json({
    success: true,
    data: {
      period: parseInt(period),
      totalWorkouts: Number(stats?.totalWorkouts || 0),
      totalDuration: Number(stats?.totalDuration || 0),
      totalCalories: Number(stats?.totalCalories || 0),
      averageDuration: stats?.avgDuration ? Math.round(Number(stats.avgDuration)) : null,
      currentStreak,
      maxStreak,
    },
  });
});

export default app;
