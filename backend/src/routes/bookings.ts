import { getStaffBranchIds } from '../middleware/staff-scope.js';
import { runIdempotent } from '../services/idempotency.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { isIsoDate } from '../utils/report-dates.js';
import { z } from 'zod';
import { db, bookings, classSessions, classes, members, BOOKING_STATUS } from '../db/index.js';
import { eq, and, sql, desc, inArray } from 'drizzle-orm';
import { requireAuth, requireTenant } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';
import { liveWaitlistRank, createBooking, cancelBooking, correctionReason, markBookingAttendance } from '../services/booking.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

const BOOKING_SELECT = {
  id: bookings.id,
  status: bookings.status,
  createdAt: bookings.createdAt,
  updatedAt: bookings.updatedAt,
  sessionId: bookings.sessionId,
  memberId: bookings.memberId,
  contractId: bookings.contractId,
  bookingStatus: bookings.bookingStatus,
  waitlistPosition: liveWaitlistRank,
  bookedAt: bookings.bookedAt,
  cancelledAt: bookings.cancelledAt,
  cancelReason: bookings.cancelReason,
  attendedAt: bookings.attendedAt,
  attendanceMethod: bookings.attendanceMethod,
  countDeducted: bookings.countDeducted,
  overrideReason: bookings.overrideReason,
  overrideBy: bookings.overrideBy,
};
const BOOKING_COUNT_SELECT = { count: sql<number>`count(*)` };

const BOOKING_LIST_JOIN_SELECT = {
  booking: BOOKING_SELECT,
  session: {
    id: classSessions.id,
    sessionDate: classSessions.sessionDate,
    startTime: classSessions.startTime,
    endTime: classSessions.endTime,
    sessionStatus: classSessions.sessionStatus,
  },
  class: {
    id: classes.id,
    name: classes.name,
    category: classes.category,
  },
  member: {
    id: members.id,
    fullName: members.fullName,
    memberCode: members.memberCode,
  },
};

const BOOKING_DETAIL_JOIN_SELECT = {
  booking: BOOKING_SELECT,
  session: {
    id: classSessions.id,
    branchId: classSessions.branchId,
    classId: classSessions.classId,
    instructorId: classSessions.instructorId,
    sessionDate: classSessions.sessionDate,
    startTime: classSessions.startTime,
    endTime: classSessions.endTime,
    sessionStatus: classSessions.sessionStatus,
    maxCapacity: classSessions.maxCapacity,
    currentCount: classSessions.currentCount,
    waitlistCount: classSessions.waitlistCount,
  },
  class: {
    id: classes.id,
    name: classes.name,
    category: classes.category,
    description: classes.description,
    durationMinutes: classes.durationMinutes,
  },
  member: {
    id: members.id,
    fullName: members.fullName,
    memberCode: members.memberCode,
    phone: members.phone,
    email: members.email,
    status: members.status,
  },
};

app.use('*', requireAuth);
app.use('*', requireTenant);

const createBookingSchema = z.object({
  sessionId: z.string().uuid(),
  memberId: z.string().uuid(),
  contractId: z.string().uuid().optional().nullable(),
  // The desk confirms it told the member this class cannot be cancelled.
  acceptNonCancellable: z.boolean().optional(),
  // Manager+ only: book without a valid contract (trial / make-up class), with a reason.
  override: z.object({
    reason: z.string().trim().min(2, '請填寫例外原因（至少 2 字）').max(200, '例外原因不可超過 200 字'),
  }).strict().optional(),
}).refine(d => !(d.override && d.contractId), {
  message: '例外預約不可同時指定合約',
  path: ['override'],
});

const OVERRIDE_ROLES = ['super_admin', 'admin', 'manager'];

const cancelBookingSchema = z.object({
  reason: z.string().optional(),
});

function bookingScope(branchIds: string[], date?: string) {
  return and(
    inArray(classSessions.branchId, branchIds),
    date ? eq(classSessions.sessionDate, date) : undefined,
  );
}

app.get('/', async (c) => {
  const memberId = c.req.query('memberId');
  const sessionId = c.req.query('sessionId');
  const status = c.req.query('status');
  // Session day (YYYY-MM-DD)
  const date = c.req.query('date');
  const page = Number(c.req.query('page')) || 1;
  const limit = Math.min(Number(c.req.query('limit')) || 20, 100);
  const offset = (page - 1) * limit;

  if (date && !isIsoDate(date)) {
    return c.json({ success: false, error: '日期格式必須為 YYYY-MM-DD' }, 400);
  }

  const branchIds = await getStaffBranchIds(c);

  if (branchIds.length === 0) {
    return c.json({ success: true, data: [], meta: { total: 0, page, limit } });
  }

  const whereCondition = and(
    bookingScope(branchIds, date),
    memberId ? eq(bookings.memberId, memberId) : undefined,
    sessionId ? eq(bookings.sessionId, sessionId) : undefined,
    status ? eq(bookings.bookingStatus, status as typeof BOOKING_STATUS[number]) : undefined,
  );

  const [[countResult], result] = await Promise.all([
    db
      .select(BOOKING_COUNT_SELECT)
      .from(bookings)
      .innerJoin(classSessions, eq(bookings.sessionId, classSessions.id))
      .where(whereCondition),
    db
      .select(BOOKING_LIST_JOIN_SELECT)
      .from(bookings)
      .innerJoin(classSessions, eq(bookings.sessionId, classSessions.id))
      .innerJoin(classes, eq(classSessions.classId, classes.id))
      .innerJoin(members, eq(bookings.memberId, members.id))
      .where(whereCondition)
      .orderBy(desc(classSessions.sessionDate), classSessions.startTime)
      .limit(limit)
      .offset(offset),
  ]);

  const total = Number(countResult?.count || 0);

  const data = new Array(result.length);
  for (let i = 0; i < result.length; i++) {
    const r = result[i]!;
    data[i] = {
      ...r.booking,
      session: r.session,
      class: r.class,
      member: r.member,
    };
  }

  return c.json({
    success: true,
    data,
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
  });
});

app.get('/stats', async (c) => {
  const date = c.req.query('date');
  if (date && !isIsoDate(date)) {
    return c.json({ success: false, error: '日期格式必須為 YYYY-MM-DD' }, 400);
  }

  const branchIds = await getStaffBranchIds(c);
  const rows = branchIds.length === 0 ? [] : await db
    .select({ status: bookings.bookingStatus, ...BOOKING_COUNT_SELECT })
    .from(bookings)
    .innerJoin(classSessions, eq(bookings.sessionId, classSessions.id))
    .where(bookingScope(branchIds, date))
    .groupBy(bookings.bookingStatus);

  const totals = new Map(rows.map(row => [row.status, Number(row.count)]));
  return c.json({
    success: true,
    data: {
      confirmed: totals.get('CONFIRMED') ?? 0,
      waitlist: totals.get('WAITLIST') ?? 0,
      attended: totals.get('ATTENDED') ?? 0,
      noShow: totals.get('NO_SHOW') ?? 0,
      cancelled: totals.get('CANCELLED') ?? 0,
    },
  });
});

app.get('/:id', async (c) => {
  const id = c.req.param('id');

  const [[booking], branchIds] = await Promise.all([
    db
      .select(BOOKING_DETAIL_JOIN_SELECT)
      .from(bookings)
      .innerJoin(classSessions, eq(bookings.sessionId, classSessions.id))
      .innerJoin(classes, eq(classSessions.classId, classes.id))
      .innerJoin(members, eq(bookings.memberId, members.id))
      .where(eq(bookings.id, id))
      .limit(1),
    getStaffBranchIds(c),
  ]);

  if (!booking || !branchIds.includes(booking.session.branchId)) {
    return c.json({ success: false, error: '預約不存在' }, 404);
  }

  return c.json({
    success: true,
    data: {
      ...booking.booking,
      session: booking.session,
      class: booking.class,
      member: booking.member,
    },
  });
});

app.post('/', zValidator('json', createBookingSchema), async (c) => {
  const tenantId = c.get('tenantId')!;
  const user = c.get('user')!;
  const data = c.req.valid('json');

  if (data.override && !OVERRIDE_ROLES.includes(user.role)) {
    return c.json({ success: false, error: '權限不足：僅主管以上可建立例外預約' }, 403);
  }

  const result = await createBooking({
    tenantId,
    branchIds: await getStaffBranchIds(c),
    sessionId: data.sessionId,
    memberId: data.memberId,
    contractId: data.contractId,
    acceptNonCancellable: data.acceptNonCancellable,
    override: data.override ? { reason: data.override.reason, approvedBy: user.id } : undefined,
  });

  if (!result.ok) {
    return c.json({ success: false, error: result.error, code: result.code }, result.status);
  }

  return c.json({ success: true, data: result.booking, message: result.message }, 201);
});

app.post('/:id/cancel', zValidator('json', cancelBookingSchema), async (c) => {
  const tenantId = c.get('tenantId')!;
  const data = c.req.valid('json');

  const branchIds = await getStaffBranchIds(c);
  return runIdempotent(c, `staff:${tenantId}:${c.get('user')!.id}`, data, async tx => {
    const result = await cancelBooking(tx, {
      branchIds,
      bookingId: c.req.param('id'),
      reason: data.reason,
    });

    if (!result.ok) {
      return c.json({ success: false, error: result.error }, result.status);
    }

    return c.json({ success: true, message: result.message });
  });
});

app.post('/:id/attend', async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;

  // Older clients send an empty POST to sign in.
  const raw = await c.req.text();
  let body: unknown = {};
  if (raw) {
    try { body = JSON.parse(raw); }
    catch { return c.json({ success: false, error: '點名資料格式錯誤' }, 400); }
  }
  const parsed = z.object({ attended: z.boolean().default(true), reason: correctionReason }).strict().safeParse(body);
  if (!parsed.success) return c.json({ success: false, error: '點名資料格式錯誤' }, 400);
  const { attended, reason } = parsed.data;
  const branchIds = await getStaffBranchIds(c);
  return runIdempotent(c, `staff:${tenantId}:${c.get('user')!.id}`, attended && !reason ? null : { attended, reason }, async tx => {
    const result = await markBookingAttendance(tx, id, { attended, reason, branchIds, employeeId: c.get('user')?.employeeId });
    if (!result.ok) return c.json({ success: false, error: result.error }, result.status);
    const { remainingCounts } = result;
    return c.json({ success: true, data: { remainingCounts }, message: attended ? '簽到成功！' : '已標記未出席' });
  });
});

export default app;
