import { getSystemSettings } from '../services/system-settings.js';
import { runIdempotent } from '../services/idempotency.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, bookings, classSessions, classes, employees, classReviews, BOOKING_STATUS } from '../db/index.js';
import { eq, and, sql, inArray, desc, asc } from 'drizzle-orm';
import { memberAuthMiddleware, requireMember } from '../middleware/index.js';
import type { MemberVariables } from '../middleware/index.js';
import { getTenantBranchIds } from '../utils/tenant-cache.js';
import { liveWaitlistRank, createBooking, cancelBooking } from '../services/booking.js';

// =============================================================================
// MEMBER BOOKINGS ROUTES
// =============================================================================
// Class booking self-service for member-app.
// Endpoints: GET /, POST /, DELETE /:id
//
// The member always comes from the token (never the body) and every query is
// scoped by that member id AND the token's tenant branches. Booking/cancel rules
// are the staff ones (services/booking.ts); on top of that a member can only book
// with one of their own contracts that is valid today. No class count is deducted
// when booking: COUNT_BASED deduction happens at attendance.

const app = new Hono<{ Variables: MemberVariables }>();

app.use('*', memberAuthMiddleware);
app.use('*', requireMember);

const listQuerySchema = z.object({
  status: z.enum(BOOKING_STATUS).optional(),
  upcoming: z.enum(['true', 'false']).optional(),
  order: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const createSchema = z.object({
  sessionId: z.string().uuid(),
  contractId: z.string().uuid().optional().nullable(),
  acceptNonCancellable: z.boolean().optional(),
});

const BOOKING_LIST_SELECT = {
  id: bookings.id,
  sessionId: bookings.sessionId,
  contractId: bookings.contractId,
  bookingStatus: bookings.bookingStatus,
  // Live 1-based rank among the session's current waitlist (stored positions can have gaps)
  waitlistPosition: liveWaitlistRank,
  waitlistTotal: sql<number | null>`case when ${bookings.bookingStatus} = 'WAITLIST' then (select count(*)::int from bookings w where w.session_id = ${bookings.sessionId} and w.booking_status = 'WAITLIST') end`,
  bookedAt: bookings.bookedAt,
  cancelledAt: bookings.cancelledAt,
  attendedAt: bookings.attendedAt,
  attendanceMethod: bookings.attendanceMethod,
  nonCancellable: bookings.nonCancellable,
  session: {
    sessionDate: classSessions.sessionDate,
    startTime: classSessions.startTime,
    endTime: classSessions.endTime,
    room: classSessions.room,
    sessionStatus: classSessions.sessionStatus,
  },
  class: {
    id: classes.id,
    name: classes.name,
    category: classes.category,
  },
  instructor: {
    id: employees.id,
    fullName: employees.fullName,
  },
  reviewId: classReviews.id,
};

// -----------------------------------------------------------------------------
// GET /api/member/bookings - Own bookings
// -----------------------------------------------------------------------------

app.get('/', zValidator('query', listQuerySchema), async (c) => {
  const memberInfo = c.get('member')!;
  const { status, upcoming, order, limit } = c.req.valid('query');

  const branchIds = await getTenantBranchIds(memberInfo.tenantId);
  if (branchIds.length === 0) {
    return c.json({ success: true, data: { bookings: [] } });
  }

  const conditions = [
    eq(bookings.memberId, memberInfo.id),
    inArray(classSessions.branchId, branchIds),
  ];
  if (status) conditions.push(eq(bookings.bookingStatus, status));
  if (upcoming === 'true') conditions.push(eq(classSessions.sessionStatus, 'SCHEDULED'), sql`(${classSessions.sessionDate} + ${classSessions.endTime}) > (now() AT TIME ZONE 'Asia/Taipei')`);

  const { bookingSettings } = await getSystemSettings(memberInfo.tenantId);
  const rows = await db
    .select(BOOKING_LIST_SELECT)
    .from(bookings)
    .innerJoin(classSessions, eq(bookings.sessionId, classSessions.id))
    .innerJoin(classes, eq(classSessions.classId, classes.id))
    .leftJoin(employees, eq(classSessions.instructorId, employees.id))
    .leftJoin(classReviews, and(eq(classReviews.bookingId, bookings.id), eq(classReviews.memberId, memberInfo.id)))
    .where(and(...conditions))
    .orderBy(...(order === 'asc' ? [asc(classSessions.sessionDate), asc(classSessions.startTime)] : [desc(classSessions.sessionDate), desc(classSessions.startTime)]))
    .limit(limit);

  return c.json({
    success: true,
    data: {
      bookings: rows.map(({ reviewId, instructor, ...r }) => ({
        ...r,
        cancelBeforeHours: bookingSettings.cancelBeforeHours,
        instructor: instructor?.id ? instructor : null,
        hasReview: reviewId !== null,
      })),
    },
  });
});

// -----------------------------------------------------------------------------
// POST /api/member/bookings - Book a session
// -----------------------------------------------------------------------------

app.post('/', zValidator('json', createSchema), async (c) => {
  const memberInfo = c.get('member')!;
  const { sessionId, contractId, acceptNonCancellable } = c.req.valid('json');
  const result = await createBooking({
    tenantId: memberInfo.tenantId,
    branchIds: await getTenantBranchIds(memberInfo.tenantId),
    sessionId,
    memberId: memberInfo.id,
    contractId,
    acceptNonCancellable,
  });

  if (!result.ok) {
    return c.json({ success: false, error: result.error, code: result.code }, result.status);
  }

  const { memberId: _memberId, ...booking } = result.booking;
  return c.json({ success: true, message: result.message, data: { booking } }, 201);
});

// -----------------------------------------------------------------------------
// DELETE /api/member/bookings/:id - Cancel own booking
// -----------------------------------------------------------------------------

app.delete('/:id', async (c) => {
  const memberInfo = c.get('member')!;
  const bookingId = c.req.param('id');

  if (!z.string().uuid().safeParse(bookingId).success) {
    return c.json({ success: false, error: '預約不存在' }, 404);
  }

  const branchIds = await getTenantBranchIds(memberInfo.tenantId);
  return runIdempotent(c, 'member:' + memberInfo.id, null, async tx => {
    const result = await cancelBooking(tx, {
      branchIds,
      bookingId,
      memberId: memberInfo.id,
    });

    if (!result.ok) {
      return c.json({ success: false, error: result.error }, result.status);
    }

    return c.json({ success: true, message: result.message });
  });
});

export default app;
