import { verifyClassQrToken } from '../services/checkin-qr.js';
import { markBookingAttendance } from '../services/booking.js';
import { getSystemSettings } from '../services/system-settings.js';
import { addDays, localToday, REPORT_TIME_ZONE } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, bookings, classes, classSessions, branches, employees } from '../db/index.js';
import { eq, and, gte, lte, inArray, asc, sql } from 'drizzle-orm';
import { memberAuthMiddleware, requireMember, rateLimiter } from '../middleware/index.js';
import type { MemberVariables } from '../middleware/index.js';
import { getTenantBranchIds } from '../utils/tenant-cache.js';

// =============================================================================
// MEMBER CLASSES ROUTES
// =============================================================================
// Class session browsing for member-app.
// Endpoints: GET /sessions, GET /sessions/:id
//
// Scoped to the branches of the tenant in the member token. Only member-facing
// fields are exposed (no cancelledBy, instructor contact details, ...).

const app = new Hono<{ Variables: MemberVariables }>();

app.use('*', memberAuthMiddleware);
app.use('*', requireMember);

const SESSION_SELECT = {
  id: classSessions.id,
  sessionDate: classSessions.sessionDate,
  startTime: classSessions.startTime,
  endTime: classSessions.endTime,
  room: classSessions.room,
  maxCapacity: classSessions.maxCapacity,
  currentCount: classSessions.currentCount,
  waitlistCount: classSessions.waitlistCount,
  sessionStatus: classSessions.sessionStatus,
  cancelledReason: classSessions.cancelledReason,
  class: {
    id: classes.id,
    name: classes.name,
    description: classes.description,
    category: classes.category,
    difficultyLevel: classes.difficultyLevel,
    durationMinutes: classes.durationMinutes,
    imageUrl: classes.imageUrl,
    nonCancellable: classes.nonCancellable,
  },
  instructor: {
    id: employees.id,
    fullName: employees.fullName,
  },
  branch: {
    id: branches.id,
    name: branches.name,
  },
};

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式: YYYY-MM-DD');

const listQuerySchema = z.object({
  branchId: z.string().uuid().optional(),
  startDate: isoDate.optional(),
  endDate: isoDate.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
});

function sessionsQuery() {
  return db
    .select(SESSION_SELECT)
    .from(classSessions)
    .innerJoin(classes, eq(classSessions.classId, classes.id))
    .leftJoin(employees, eq(classSessions.instructorId, employees.id))
    .leftJoin(branches, eq(classSessions.branchId, branches.id));
}

type SessionRow = Awaited<ReturnType<typeof sessionsQuery>>[number];

function formatSession(row: SessionRow) {
  return {
    ...row,
    currentCount: row.currentCount ?? 0,
    waitlistCount: row.waitlistCount ?? 0,
    instructor: row.instructor?.id ? row.instructor : null,
    branch: row.branch?.id ? row.branch : null,
  };
}

// -----------------------------------------------------------------------------
// GET /api/member/classes/sessions - Upcoming scheduled sessions
// -----------------------------------------------------------------------------

app.get('/sessions', zValidator('query', listQuerySchema), async (c) => {
  const memberInfo = c.get('member')!;
  if (!(await getSystemSettings(memberInfo.tenantId)).bookingSettings.groupClassesEnabled) {
    return c.json({ success: true, data: { sessions: [] } });
  }
  const { branchId, limit } = c.req.valid('query');
  const now = new Date();
  const today = localToday(now);
  const startDate = c.req.valid('query').startDate ?? today;
  const endDate = c.req.valid('query').endDate ?? addDays(startDate, 13);

  const tenantBranchIds = await getTenantBranchIds(memberInfo.tenantId);
  const branchIds = branchId ? tenantBranchIds.filter((id) => id === branchId) : tenantBranchIds;

  if (branchIds.length === 0) {
    return c.json({ success: true, data: { sessions: [] } });
  }

  const rows = await sessionsQuery()
    .where(and(
      inArray(classSessions.branchId, branchIds),
      eq(classSessions.sessionStatus, 'SCHEDULED'),
      gte(classSessions.sessionDate, startDate < today ? today : startDate),
      lte(classSessions.sessionDate, endDate),
      sql`(${classSessions.sessionDate} + ${classSessions.startTime}) > (${now.toISOString()}::timestamptz at time zone ${REPORT_TIME_ZONE})`,
    ))
    .orderBy(asc(classSessions.sessionDate), asc(classSessions.startTime))
    .limit(limit);

  return c.json({ success: true, data: { sessions: rows.map(formatSession) } });
});

// -----------------------------------------------------------------------------
// GET /api/member/classes/sessions/:id - Session detail
// -----------------------------------------------------------------------------

app.get('/sessions/:id', async (c) => {
  const memberInfo = c.get('member')!;
  const id = c.req.param('id');

  if (!z.string().uuid().safeParse(id).success) {
    return c.json({ success: false, error: '課程場次不存在', code: 'NOT_FOUND' }, 404);
  }

  const tenantBranchIds = await getTenantBranchIds(memberInfo.tenantId);
  const [row] = tenantBranchIds.length
    ? await sessionsQuery()
      .where(and(eq(classSessions.id, id), inArray(classSessions.branchId, tenantBranchIds)))
      .limit(1)
    : [];

  if (!row) {
    return c.json({ success: false, error: '課程場次不存在', code: 'NOT_FOUND' }, 404);
  }

  return c.json({ success: true, data: { session: formatSession(row) } });
});

app.post('/attend', rateLimiter({ windowMs: 60_000, max: 10, keyGenerator: c => 'class-attend:' + c.get('member').id }),
  zValidator('json', z.object({ token: z.string().max(1000) })), async c => {
    const member = c.get('member')!;
    const verified = verifyClassQrToken(c.req.valid('json').token);
    if (!verified.ok || verified.payload.tid !== member.tenantId) {
      return c.json({ success: false, error: '團課 QR 無效或已過期，請重新掃描' }, 400);
    }
    const { sid, cid, coachId } = verified.payload;
    const result = await db.transaction(async tx => {
      const [booking] = await tx.select({ id: bookings.id }).from(bookings)
        .innerJoin(classSessions, eq(classSessions.id, bookings.sessionId))
        .innerJoin(branches, eq(branches.id, classSessions.branchId))
        .where(and(eq(bookings.memberId, member.id), eq(bookings.sessionId, sid),
          eq(classSessions.classId, cid), eq(branches.tenantId, member.tenantId)));
      if (!booking) return null;
      return markBookingAttendance(tx, booking.id, { attended: true, coachId, scanningMemberId: member.id });
    });
    if (!result) return c.json({ success: false, error: '找不到您的團課預約' }, 404);
    if (!result.ok) return c.json({ success: false, error: result.error }, result.status);
    return c.json({ success: true, data: { status: result.status, remainingCounts: result.remainingCounts } });
  });

export default app;
