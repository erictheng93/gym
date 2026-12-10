import { runIdempotent } from '../services/idempotency.js';
import { isIsoDate, localToday, rollingWindow } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, bodyMeasurements } from '../db/index.js';
import { eq, and, desc, asc, count, sql, gte, lte } from 'drizzle-orm';
import { memberAuthMiddleware, requireMember } from '../middleware/index.js';
import type { MemberVariables } from '../middleware/index.js';

// =============================================================================
// MEMBER MEASUREMENTS ROUTES
// =============================================================================
// Body measurements tracking for member-app
// Endpoints: GET /, POST /, DELETE /:id, GET /progress, GET /stats, GET /latest

const app = new Hono<{ Variables: MemberVariables }>();

// Only UUIDs reach the :id handler, so a typo is a 404 instead of a 500.
const ID_PARAM = ':id{[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}}';

const STATS_METRICS = ['weight', 'bodyFat', 'muscleMass', 'bmi'] as const;
type StatsMetric = typeof STATS_METRICS[number];

/** first/last/change/trend of one metric; same 0.5 "stable" threshold as /progress. */
function metricTrend(values: number[]) {
  if (values.length === 0) return { first: null, last: null, change: null, trend: null };
  const first = values[0]!;
  const last = values[values.length - 1]!;
  const change = Number((last - first).toFixed(2));
  const trend = Math.abs(change) < 0.5 ? 'stable' : change > 0 ? 'up' : 'down';
  return { first, last, change, trend };
}

// -----------------------------------------------------------------------------
// Hoisted Query Projections
// -----------------------------------------------------------------------------

const MEASUREMENT_SELECT = {
  id: bodyMeasurements.id,
  date: bodyMeasurements.date,
  weight: bodyMeasurements.weight,
  bodyFat: bodyMeasurements.bodyFat,
  muscleMass: bodyMeasurements.muscleMass,
  bmi: bodyMeasurements.bmi,
  source: bodyMeasurements.source,
  createdAt: bodyMeasurements.createdAt,
};

const MEASUREMENT_TOTAL_COUNT_SELECT = {
  total: count(bodyMeasurements.id),
};

const MEASUREMENT_INSERT_RETURNING = {
  id: bodyMeasurements.id,
  date: bodyMeasurements.date,
  weight: bodyMeasurements.weight,
  bodyFat: bodyMeasurements.bodyFat,
  muscleMass: bodyMeasurements.muscleMass,
  bmi: bodyMeasurements.bmi,
  source: bodyMeasurements.source,
};

const MEASUREMENT_ID_RETURNING = {
  id: bodyMeasurements.id,
};

const MEASUREMENT_PROGRESS_LATEST_SELECT = {
  date: bodyMeasurements.date,
  weight: bodyMeasurements.weight,
  bodyFat: bodyMeasurements.bodyFat,
  muscleMass: bodyMeasurements.muscleMass,
  bmi: bodyMeasurements.bmi,
};

const MEASUREMENT_PROGRESS_METRIC_SELECT = {
  weight: { date: bodyMeasurements.date, value: bodyMeasurements.weight },
  bodyFat: { date: bodyMeasurements.date, value: bodyMeasurements.bodyFat },
  muscleMass: { date: bodyMeasurements.date, value: bodyMeasurements.muscleMass },
  bmi: { date: bodyMeasurements.date, value: bodyMeasurements.bmi },
} as const;

// Apply auth middleware
app.use('*', memberAuthMiddleware);
app.use('*', requireMember);

// -----------------------------------------------------------------------------
// Validation Schemas
// -----------------------------------------------------------------------------

const createMeasurementSchema = z.object({
  date: z.string().refine(isIsoDate, '請輸入有效日期').refine(date => date <= localToday(), '測量日期不可晚於今天'),
  weight: z.number().min(20).max(500).optional(), // kg
  bodyFat: z.number().min(1).max(80).optional(), // %
  muscleMass: z.number().min(10).max(200).optional(), // kg
  bmi: z.number().min(10).max(60).optional(),
  source: z.enum(['MANUAL', 'INBODY', 'APPLE_HEALTH']).default('MANUAL'),
  rawData: z.record(z.string(), z.unknown()).optional(),
});

const listQuerySchema = z.object({
  startDate: z.iso.date().optional(),
  endDate: z.iso.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

// -----------------------------------------------------------------------------
// GET /api/member/measurements - List measurements
// -----------------------------------------------------------------------------

app.get(
  '/',
  zValidator('query', listQuerySchema),
  async (c) => {
    const memberInfo = c.get('member')!;
    const { page, limit, startDate, endDate } = c.req.valid('query');
    const range = and(
      eq(bodyMeasurements.memberId, memberInfo.id),
      startDate ? gte(bodyMeasurements.date, startDate) : undefined,
      endDate ? lte(bodyMeasurements.date, endDate) : undefined,
    );
    const offset = (page - 1) * limit;

    // Concurrently get total count and measurements
    const [[{ total }], measurements] = await Promise.all([
      db
        .select(MEASUREMENT_TOTAL_COUNT_SELECT)
        .from(bodyMeasurements)
        .where(range),
      db
        .select(MEASUREMENT_SELECT)
        .from(bodyMeasurements)
        .where(range)
        .orderBy(desc(bodyMeasurements.date), desc(bodyMeasurements.createdAt), desc(bodyMeasurements.id))
        .limit(limit)
        .offset(offset),
    ]);

    return c.json({
      success: true,
      data: {
        measurements: measurements.map(m => ({
          id: m.id,
          date: m.date,
          weight: m.weight,
          bodyFat: m.bodyFat,
          muscleMass: m.muscleMass,
          bmi: m.bmi,
          source: m.source,
          createdAt: m.createdAt,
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
// POST /api/member/measurements - Create measurement
// -----------------------------------------------------------------------------

app.post(
  '/',
  zValidator('json', createMeasurementSchema),
  async (c) => {
    const memberInfo = c.get('member')!;
    const data = c.req.valid('json');

    return runIdempotent(c, 'member:' + memberInfo.id, data, async tx => {
      const [measurement] = await tx.insert(bodyMeasurements).values({
        memberId: memberInfo.id,
        date: data.date,
        weight: data.weight,
        bodyFat: data.bodyFat,
        muscleMass: data.muscleMass,
        bmi: data.bmi,
        source: data.source,
        rawData: data.rawData,
      }).returning(MEASUREMENT_INSERT_RETURNING);

      return c.json({
        success: true,
        message: '身體數據已記錄',
        data: {
          id: measurement.id,
          measurement: {
            id: measurement.id,
            date: measurement.date,
            weight: measurement.weight,
            bodyFat: measurement.bodyFat,
            muscleMass: measurement.muscleMass,
            bmi: measurement.bmi,
            source: measurement.source,
          },
        },
      }, 201);
    });
  }
);

// -----------------------------------------------------------------------------
// DELETE /api/member/measurements/:id - Delete measurement
// -----------------------------------------------------------------------------

app.delete(`/${ID_PARAM}`, async (c) => {
  const memberInfo = c.get('member')!;
  const measurementId = c.req.param('id');

  // Atomic delete with ownership check
  const [deleted] = await db.transaction(async tx => tx
    .delete(bodyMeasurements)
    .where(and(
      eq(bodyMeasurements.id, measurementId),
      eq(bodyMeasurements.memberId, memberInfo.id),
    ))
    .returning(MEASUREMENT_ID_RETURNING));

  if (!deleted) {
    return c.json({
      success: false,
      error: '記錄不存在',
      code: 'NOT_FOUND',
    }, 404);
  }

  return c.json({
    success: true,
    message: '記錄已刪除',
  });
});

// -----------------------------------------------------------------------------
// GET /api/member/measurements/progress - Get progress/trends
// -----------------------------------------------------------------------------

app.get('/progress', zValidator('query', z.object({ period: z.coerce.number().int().min(1).max(365).default(90) })), async (c) => {
  const memberInfo = c.get('member')!;
  const metric = c.req.query('metric') || 'weight'; // weight, bodyFat, muscleMass, bmi
  const { period } = c.req.valid('query');

  // Validate metric
  const validMetrics = ['weight', 'bodyFat', 'muscleMass', 'bmi'];
  if (!validMetrics.includes(metric)) {
    return c.json({
      success: false,
      error: '無效的指標',
      code: 'INVALID_METRIC',
    }, 400);
  }

  // Get all measurements within period
  const { start, end } = rollingWindow(period, localToday());

  const metricKey = metric as keyof typeof MEASUREMENT_PROGRESS_METRIC_SELECT;
  const metricColumn = bodyMeasurements[metricKey];
  const progressSelect = MEASUREMENT_PROGRESS_METRIC_SELECT[metricKey];

  const [measurements, [latest]] = await Promise.all([
    db
      .select(progressSelect)
      .from(bodyMeasurements)
      .where(and(
        eq(bodyMeasurements.memberId, memberInfo.id),
        gte(bodyMeasurements.date, start), lte(bodyMeasurements.date, end),
        sql`${metricColumn} IS NOT NULL`,
      ))
      .orderBy(asc(bodyMeasurements.date)),
    db
      .select(MEASUREMENT_PROGRESS_LATEST_SELECT)
      .from(bodyMeasurements)
      .where(eq(bodyMeasurements.memberId, memberInfo.id))
      .orderBy(desc(bodyMeasurements.date))
      .limit(1),
  ]);

  if (measurements.length === 0) {
    return c.json({
      success: true,
      data: {
        metric,
        period,
        dataPoints: [],
        trend: null,
        change: null,
      },
    });
  }

  // Calculate trend
  const dataPoints = measurements.map(m => ({
    date: m.date,
    value: m.value,
  }));

  const firstValue = dataPoints[0].value;
  const lastValue = dataPoints[dataPoints.length - 1].value;

  let change = null;
  let changePercentage = null;
  let trend: 'up' | 'down' | 'stable' | null = null;

  if (firstValue !== null && lastValue !== null) {
    change = lastValue - firstValue;
    changePercentage = ((change / firstValue) * 100).toFixed(1);

    if (Math.abs(change) < 0.5) {
      trend = 'stable';
    } else {
      trend = change > 0 ? 'up' : 'down';
    }
  }

  return c.json({
    success: true,
    data: {
      metric,
      period,
      dataPoints,
      trend,
      change: change !== null ? Number(change.toFixed(2)) : null,
      changePercentage: changePercentage !== null ? Number(changePercentage) : null,
      latest: latest ? {
        date: latest.date,
        weight: latest.weight,
        bodyFat: latest.bodyFat,
        muscleMass: latest.muscleMass,
        bmi: latest.bmi,
      } : null,
    },
  });
});

// -----------------------------------------------------------------------------
// GET /api/member/measurements/stats?period=<days> - Trends for every metric
// -----------------------------------------------------------------------------

app.get(
  '/stats',
  zValidator('query', z.object({ period: z.coerce.number().int().min(1).max(365).default(30) })),
  async (c) => {
    const memberInfo = c.get('member')!;
    const { period } = c.req.valid('query');

    const { start, end } = rollingWindow(period, localToday());

    const rows = await db
      .select(MEASUREMENT_PROGRESS_LATEST_SELECT)
      .from(bodyMeasurements)
      .where(and(
        eq(bodyMeasurements.memberId, memberInfo.id),
        gte(bodyMeasurements.date, start), lte(bodyMeasurements.date, end),
      ))
      .orderBy(asc(bodyMeasurements.date), asc(bodyMeasurements.createdAt));

    const trends = {} as Record<StatsMetric, ReturnType<typeof metricTrend>>;
    for (const metric of STATS_METRICS) {
      trends[metric] = metricTrend(rows.map((r) => r[metric]).filter((v): v is number => v !== null));
    }

    return c.json({
      success: true,
      data: {
        stats: { totalRecords: rows.length, periodDays: period, ...trends },
        daily: rows.map((r) => ({ date: r.date, weight: r.weight, bodyFat: r.bodyFat })),
      },
    });
  }
);

// -----------------------------------------------------------------------------
// GET /api/member/measurements/latest - Get latest measurement
// -----------------------------------------------------------------------------

app.get('/latest', async (c) => {
  const memberInfo = c.get('member')!;

  const [measurement] = await db
    .select(MEASUREMENT_SELECT)
    .from(bodyMeasurements)
    .where(eq(bodyMeasurements.memberId, memberInfo.id))
    .orderBy(desc(bodyMeasurements.date))
    .limit(1);

  if (!measurement) {
    return c.json({
      success: true,
      data: { measurement: null },
    });
  }

  return c.json({
    success: true,
    data: {
      measurement: {
        id: measurement.id,
        date: measurement.date,
        weight: measurement.weight,
        bodyFat: measurement.bodyFat,
        muscleMass: measurement.muscleMass,
        bmi: measurement.bmi,
        source: measurement.source,
        createdAt: measurement.createdAt,
      },
    },
  });
});

export default app;
