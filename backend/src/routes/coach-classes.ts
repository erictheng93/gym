import { getSystemSettings } from '../services/system-settings.js';
import type { coachSessionSchema, coachSessionDetailSchema } from '../api-contracts/coach-session.js';
import { runIdempotent } from '../services/idempotency.js';
import { markBookingAttendance } from '../services/booking.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import {
  db,
  bookings,
  classSessions,
  classes,
  members,
  classRecords,
  lessonPlans,
  notifications,
} from '../db/index.js';
import { eq, and, desc, count, inArray } from 'drizzle-orm';
import { coachAuthMiddleware, requireCoach } from '../middleware/index.js';
import type { CoachVariables } from '../middleware/index.js';

// =============================================================================
// COACH CLASSES ROUTES
// =============================================================================
// Endpoints for coach to manage their classes, attendance, and cancellations

const app = new Hono<{ Variables: CoachVariables }>();

// Apply auth middleware to all routes
app.use('*', coachAuthMiddleware, requireCoach);

const COACH_SESSION_BOOKING_SELECT = {
  sessionId: bookings.sessionId,
  memberId: bookings.memberId,
  memberName: members.fullName,
  memberCode: members.memberCode,
  bookingStatus: bookings.bookingStatus,
};

const COACH_SESSION_DETAIL_BOOKING_SELECT = {
  id: bookings.id,
  memberId: bookings.memberId,
  memberName: members.fullName,
  memberCode: members.memberCode,
  memberPhone: members.phone,
  memberEmail: members.email,
  bookingStatus: bookings.bookingStatus,
  bookedAt: bookings.bookedAt,
  attendedAt: bookings.attendedAt,
  cancelledAt: bookings.cancelledAt,
  cancelReason: bookings.cancelReason,
  contractId: bookings.contractId,
};

const COACH_SESSION_LESSON_PLAN_SELECT = {
  id: lessonPlans.id,
  title: lessonPlans.title,
  objectives: lessonPlans.objectives,
  warmupExercises: lessonPlans.warmupExercises,
  mainExercises: lessonPlans.mainExercises,
  cooldownExercises: lessonPlans.cooldownExercises,
};

const COACH_CLASSES_LIST_SELECT = {
  id: classSessions.id,
  classId: classSessions.classId,
  sessionDate: classSessions.sessionDate,
  startTime: classSessions.startTime,
  endTime: classSessions.endTime,
  room: classSessions.room,
  maxCapacity: classSessions.maxCapacity,
  currentCount: classSessions.currentCount,
  waitlistCount: classSessions.waitlistCount,
  sessionStatus: classSessions.sessionStatus,
  cancelledReason: classSessions.cancelledReason,
  cancelledAt: classSessions.cancelledAt,
  className: classes.name,
  classCategory: classes.category,
  classDuration: classes.durationMinutes,
  branchId: classSessions.branchId,
};

const COUNT_SELECT = {
  count: count(),
};

const COACH_CLASS_DETAIL_SELECT = {
  id: classSessions.id,
  classId: classSessions.classId,
  sessionDate: classSessions.sessionDate,
  startTime: classSessions.startTime,
  endTime: classSessions.endTime,
  room: classSessions.room,
  maxCapacity: classSessions.maxCapacity,
  currentCount: classSessions.currentCount,
  waitlistCount: classSessions.waitlistCount,
  sessionStatus: classSessions.sessionStatus,
  cancelledReason: classSessions.cancelledReason,
  cancelledAt: classSessions.cancelledAt,
  instructorId: classSessions.instructorId,
  className: classes.name,
  classCategory: classes.category,
  classDuration: classes.durationMinutes,
  classDescription: classes.description,
  branchId: classSessions.branchId,
};

const CLASS_RECORDS_LIST_SELECT = {
  id: classRecords.id,
  bookingId: classRecords.bookingId,
  warmupContent: classRecords.warmupContent,
  mainContent: classRecords.mainContent,
  cooldownContent: classRecords.cooldownContent,
  memberCondition: classRecords.memberCondition,
  coachNotes: classRecords.coachNotes,
  nextPlan: classRecords.nextPlan,
};

const CLASS_RECORD_ID_SELECT = {
  id: classRecords.id,
};

const SESSION_ACTION_SELECT = {
  id: classSessions.id,
  instructorId: classSessions.instructorId,
  sessionStatus: classSessions.sessionStatus,
  sessionDate: classSessions.sessionDate,
  startTime: classSessions.startTime,
  endTime: classSessions.endTime,
};

// -----------------------------------------------------------------------------
// Validation Schemas
// -----------------------------------------------------------------------------

const attendanceSchema = z.object({
  attended: z.boolean(),
  notes: z.string().optional(),
  class_record: z.object({
    warmup: z.string().optional(),
    main: z.record(z.string(), z.unknown()).optional(),
    cooldown: z.string().optional(),
    member_condition: z.string().optional(),
    coach_notes: z.string().optional(),
    next_plan: z.string().optional(),
  }).optional(),
});

class CancelAttendanceError extends Error {}

const cancelSchema = z.object({
  reason: z.string().min(1, '請填寫取消原因'),
});

// -----------------------------------------------------------------------------
// GET /api/coach/classes - List Coach's Classes
// -----------------------------------------------------------------------------

app.get('/', async (c) => {
  const coach = c.get('coach')!;
  const { date, status, limit = '20', offset = '0' } = c.req.query();

  const limitNum = Math.min(parseInt(limit), 100);
  const offsetNum = parseInt(offset);

  // Build conditions
  const conditions = [
    eq(classSessions.instructorId, coach.id),
  ];

  if (date) {
    conditions.push(eq(classSessions.sessionDate, date));
  }

  if (status) {
    conditions.push(eq(classSessions.sessionStatus, status as 'SCHEDULED' | 'CANCELLED' | 'COMPLETED'));
  }

  // Get sessions with class info and total count in parallel
  const [sessionsData, [countResult]] = await Promise.all([
    db
      .select(COACH_CLASSES_LIST_SELECT)
      .from(classSessions)
      .innerJoin(classes, eq(classSessions.classId, classes.id))
      .where(and(...conditions))
      .orderBy(desc(classSessions.sessionDate), classSessions.startTime)
      .limit(limitNum)
      .offset(offsetNum),
    db
      .select(COUNT_SELECT)
      .from(classSessions)
      .where(and(...conditions)),
  ]);

  // Get bookings for each session
  const sessionIds = sessionsData.map(s => s.id);

  let bookingsData: Array<{
    sessionId: string;
    memberId: string;
    memberName: string;
    memberCode: string;
    bookingStatus: string | null;
  }> = [];

  if (sessionIds.length > 0) {
    bookingsData = await db
      .select(COACH_SESSION_BOOKING_SELECT)
      .from(bookings)
      .innerJoin(members, eq(bookings.memberId, members.id))
      .where(
        and(
          inArray(bookings.sessionId, sessionIds),
          inArray(bookings.bookingStatus, ['CONFIRMED', 'ATTENDED', 'NO_SHOW'])
        )
      );
  }

  // Group bookings by session
  const bookingsBySession = bookingsData.reduce((acc, b) => {
    if (!acc[b.sessionId]) {
      acc[b.sessionId] = [];
    }
    acc[b.sessionId].push({
      member_id: b.memberId,
      member_name: b.memberName,
      member_code: b.memberCode,
      booking_status: b.bookingStatus || 'UNKNOWN',
    });
    return acc;
  }, {} as Record<string, Array<{
    member_id: string;
    member_name: string;
    member_code: string;
    booking_status: string;
  }>>);

  // Format response
  const formattedData = sessionsData.map(session => ({
    id: session.id,
    class_id: session.classId,
    class_name: session.className,
    class_category: session.classCategory,
    scheduled_at: `${session.sessionDate}T${session.startTime}`,
    session_date: session.sessionDate,
    start_time: session.startTime,
    end_time: session.endTime,
    duration_minutes: session.classDuration,
    room: session.room,
    max_capacity: session.maxCapacity,
    current_count: session.currentCount,
    waitlist_count: session.waitlistCount,
    status: session.sessionStatus,
    cancelled_reason: session.cancelledReason,
    cancelled_at: session.cancelledAt,
    branch_id: session.branchId,
    bookings: bookingsBySession[session.id] || [],
  }) satisfies z.input<typeof coachSessionSchema> & Record<string, unknown>);

  return c.json({
    success: true,
    data: formattedData,
    meta: {
      total: Number(countResult?.count || 0),
      limit: limitNum,
      offset: offsetNum,
    },
  });
});

// -----------------------------------------------------------------------------
// GET /api/coach/classes/:id - Get Class Details
// -----------------------------------------------------------------------------

app.get('/:id', async (c) => {
  const coach = c.get('coach')!;
  const { id } = c.req.param();

  // Concurrently fetch session, bookings with member details, and lesson plan
  const [[session], bookingsData, [lessonPlan]] = await Promise.all([
    db
      .select(COACH_CLASS_DETAIL_SELECT)
      .from(classSessions)
      .innerJoin(classes, eq(classSessions.classId, classes.id))
      .where(eq(classSessions.id, id))
      .limit(1),
    db
      .select(COACH_SESSION_DETAIL_BOOKING_SELECT)
      .from(bookings)
      .innerJoin(members, eq(bookings.memberId, members.id))
      .where(eq(bookings.sessionId, id))
      .orderBy(bookings.bookedAt),
    db
      .select(COACH_SESSION_LESSON_PLAN_SELECT)
      .from(lessonPlans)
      .where(eq(lessonPlans.sessionId, id))
      .limit(1),
  ]);

  if (!session) {
    return c.json({
      success: false,
      error: '找不到課程',
      code: 'NOT_FOUND',
    }, 404);
  }

  // Verify coach owns this session
  if (session.instructorId !== coach.id) {
    return c.json({
      success: false,
      error: '無權查看此課程',
      code: 'FORBIDDEN',
    }, 403);
  }

  // Get class records for attended bookings
  const bookingIds = bookingsData.map(b => b.id);
  let recordsMap: Record<string, {
    id: string;
    warmupContent: string | null;
    mainContent: unknown;
    cooldownContent: string | null;
    memberCondition: string | null;
    coachNotes: string | null;
    nextPlan: string | null;
  }> = {};

  if (bookingIds.length > 0) {
    const records = await db
      .select(CLASS_RECORDS_LIST_SELECT)
      .from(classRecords)
      .where(inArray(classRecords.bookingId, bookingIds));

    recordsMap = records.reduce((acc, r) => {
      acc[r.bookingId] = {
        id: r.id,
        warmupContent: r.warmupContent,
        mainContent: r.mainContent,
        cooldownContent: r.cooldownContent,
        memberCondition: r.memberCondition,
        coachNotes: r.coachNotes,
        nextPlan: r.nextPlan,
      };
      return acc;
    }, {} as typeof recordsMap);
  }

  // Format response
  const formattedBookings = bookingsData.map(b => ({
    id: b.id,
    member_id: b.memberId,
    member_name: b.memberName,
    member_code: b.memberCode,
    member_phone: b.memberPhone,
    member_email: b.memberEmail,
    booking_status: b.bookingStatus,
    booked_at: b.bookedAt,
    attended_at: b.attendedAt,
    cancelled_at: b.cancelledAt,
    cancel_reason: b.cancelReason,
    contract_id: b.contractId,
    record: recordsMap[b.id] ? {
      id: recordsMap[b.id].id,
      warmup_content: recordsMap[b.id].warmupContent,
      main_content: recordsMap[b.id].mainContent,
      cooldown_content: recordsMap[b.id].cooldownContent,
      member_condition: recordsMap[b.id].memberCondition,
      coach_notes: recordsMap[b.id].coachNotes,
      next_plan: recordsMap[b.id].nextPlan,
    } : null,
  }));

  return c.json({
    success: true,
    data: {
      id: session.id,
      class_id: session.classId,
      class_name: session.className,
      class_category: session.classCategory,
      class_description: session.classDescription,
      scheduled_at: `${session.sessionDate}T${session.startTime}`,
      session_date: session.sessionDate,
      start_time: session.startTime,
      end_time: session.endTime,
      duration_minutes: session.classDuration,
      room: session.room,
      max_capacity: session.maxCapacity,
      current_count: session.currentCount,
      waitlist_count: session.waitlistCount,
      status: session.sessionStatus,
      cancelled_reason: session.cancelledReason,
      cancelled_at: session.cancelledAt,
      branch_id: session.branchId,
      bookings: formattedBookings,
      lesson_plan: lessonPlan ? {
        id: lessonPlan.id,
        title: lessonPlan.title,
        objectives: lessonPlan.objectives,
        warmup_exercises: lessonPlan.warmupExercises,
        main_exercises: lessonPlan.mainExercises,
        cooldown_exercises: lessonPlan.cooldownExercises,
      } : null,
    } satisfies z.input<typeof coachSessionDetailSchema> & Record<string, unknown>,
  });
});

// -----------------------------------------------------------------------------
// POST /api/coach/classes/:id/attendance - Mark Attendance
// -----------------------------------------------------------------------------

app.post(
  '/:id/attendance',
  zValidator('json', attendanceSchema),
  async (c) => {
    const coach = c.get('coach')!;
    const { id } = c.req.param();
    const { attended, notes, class_record } = c.req.valid('json');

    return runIdempotent(c, 'coach:' + coach.id, c.req.valid('json'), async tx => {
      const result = await markBookingAttendance(tx, id, { attended, coachId: coach.id, employeeId: coach.id });
      if (!result.ok) return c.json({ success: false, error: result.error, code: result.code }, result.status);
      const now = new Date();
      if (class_record || notes !== undefined) {
        const fields = {
          warmupContent: class_record?.warmup,
          mainContent: class_record?.main,
          cooldownContent: class_record?.cooldown,
          memberCondition: class_record?.member_condition,
          coachNotes: class_record?.coach_notes || notes,
          nextPlan: class_record?.next_plan,
        };
        const [existing] = await tx.select(CLASS_RECORD_ID_SELECT)
          .from(classRecords).where(eq(classRecords.bookingId, id)).limit(1);
        if (existing) {
          await tx.update(classRecords).set({ ...fields, updatedAt: now })
            .where(eq(classRecords.id, existing.id));
        } else {
          await tx.insert(classRecords).values({
            ...fields, bookingId: id, coachId: coach.id, classDate: result.sessionDate,
          });
        }
      }

      return c.json({
        success: true,
        message: attended ? '已標記出席' : '已標記未到',
        status: result.status,
      });
    });
  }
);

// -----------------------------------------------------------------------------
// POST /api/coach/classes/:id/cancel - Cancel Class (Coach-initiated)
// -----------------------------------------------------------------------------

app.post(
  '/:id/cancel',
  zValidator('json', cancelSchema),
  async (c) => {
    const coach = c.get('coach')!;
    const { id } = c.req.param();
    const { reason } = c.req.valid('json');

    return Promise.resolve(runIdempotent(c, 'coach:' + coach.id, c.req.valid('json'), async tx => {
      const [session] = await tx
        .select(SESSION_ACTION_SELECT)
        .from(classSessions)
        .where(eq(classSessions.id, id))
        .for('no key update');

      if (!session) {
        return c.json({
          success: false,
          error: '找不到課程',
          code: 'NOT_FOUND',
        }, 404);
      }

      if (session.instructorId !== coach.id) {
        return c.json({
          success: false,
          error: '無權取消此課程',
          code: 'FORBIDDEN',
        }, 403);
      }

      if (session.sessionStatus === 'CANCELLED') {
        return c.json({
          success: false,
          error: '課程已取消',
          code: 'ALREADY_CANCELLED',
        }, 400);
      }

      if (session.sessionStatus === 'COMPLETED') {
        return c.json({
          success: false,
          error: '課程已完成，無法取消',
          code: 'ALREADY_COMPLETED',
        }, 400);
      }

      const charged = await tx.select({ id: bookings.id }).from(bookings).where(and(
        eq(bookings.sessionId, session.id),
        inArray(bookings.bookingStatus, ['ATTENDED', 'NO_SHOW']),
        eq(bookings.countDeducted, true),
      )).orderBy(bookings.contractId, bookings.id);
      for (const booking of charged) {
        const refund = await markBookingAttendance(tx, booking.id, {
          attended: false, coachId: coach.id, employeeId: coach.id,
        });
        if (!refund.ok) throw new CancelAttendanceError(refund.error);
      }

      const now = new Date();
      await tx
        .update(classSessions)
        .set({
          sessionStatus: 'CANCELLED',
          currentCount: 0,
          waitlistCount: 0,
          cancelledReason: reason,
          cancelledAt: now,
          cancelledBy: coach.id,
          updatedAt: now,
        })
        .where(eq(classSessions.id, session.id));

      // Keep class notes and contract logs for audit.
      const affected = await tx
        .update(bookings)
        .set({
          bookingStatus: 'CANCELLED',
          waitlistPosition: null,
          cancelledAt: now,
          cancelReason: `教練取消: ${reason}`,
          updatedAt: now,
        })
        .where(
          and(
            eq(bookings.sessionId, session.id),
            inArray(bookings.bookingStatus, ['CONFIRMED', 'WAITLIST', 'ATTENDED', 'NO_SHOW'])
          )
        ).returning({ id: bookings.id, memberId: bookings.memberId });

      if (affected.length) {
        await tx.insert(notifications).values(affected.map(booking => ({
          tenantId: coach.tenantId,
          targetMemberId: booking.memberId,
          notificationType: 'booking_cancelled',
          title: '課程已取消',
          message: `${session.sessionDate} ${session.startTime.slice(0, 5)} 的課程已由教練取消。原因：${reason}`,
          referenceType: 'booking',
          referenceId: booking.id,
        })));
      }

      return c.json({
        success: true,
        message: '課程已取消',
      });
    })).catch((error: unknown) => {
      if (error instanceof CancelAttendanceError) return c.json({ success: false, error: error.message }, 409);
      throw error;
    });
  }
);

// Attendance and cancellation take the same session lock before changing bookings.
app.post('/:id/complete', async (c) => {
  const coach = c.get('coach')!;
  const { bookingSettings } = await getSystemSettings(coach.tenantId);
  const id = c.req.param('id');
  return db.transaction(async (tx) => {
    const [session] = await tx.select(SESSION_ACTION_SELECT).from(classSessions)
      .where(eq(classSessions.id, id)).for('no key update');
    if (!session) return c.json({ success: false, error: '找不到課程' }, 404);
    if (session.instructorId !== coach.id) return c.json({ success: false, error: '無權完成此課程' }, 403);
    if (session.sessionStatus === 'COMPLETED') return c.json({ success: true, message: '課程已完成' });
    if (session.sessionStatus !== 'SCHEDULED') return c.json({ success: false, error: '此課程已取消' }, 409);

    const now = new Date();
    const end = Date.parse(`${session.sessionDate}T${session.endTime}+08:00`);
    if (now.getTime() > end + bookingSettings.attendanceCloseHours * 3600_000) {
      return c.json({ success: false, error: `已超過課後 ${bookingSettings.attendanceCloseHours} 小時的結課期限` }, 409);
    }
    if (end > now.getTime()) {
      return c.json({ success: false, error: '課程結束後才能完成課程' }, 409);
    }
    const [pending] = await tx.select({ id: bookings.id }).from(bookings)
      .where(and(eq(bookings.sessionId, id), eq(bookings.bookingStatus, 'CONFIRMED'))).limit(1);
    if (pending) return c.json({ success: false, error: '請先完成所有已確認預約的點名' }, 409);

    const waitlisted = await tx.update(bookings).set({
      bookingStatus: 'CANCELLED', waitlistPosition: null, cancelReason: '課程已結束，候補未遞補',
      cancelledAt: now, updatedAt: now,
    }).where(and(eq(bookings.sessionId, id), eq(bookings.bookingStatus, 'WAITLIST')))
      .returning({ id: bookings.id, memberId: bookings.memberId });
    if (waitlisted.length) {
      await tx.insert(notifications).values(waitlisted.map(booking => ({
        tenantId: coach.tenantId,
        targetMemberId: booking.memberId,
        notificationType: 'booking_cancelled',
        title: '候補未遞補',
        message: `${session.sessionDate} ${session.startTime.slice(0, 5)} 的課程已結束，您的候補未遞補。`,
        referenceType: 'booking',
        referenceId: booking.id,
      })));
    }
    await tx.update(classSessions).set({ sessionStatus: 'COMPLETED', waitlistCount: 0, updatedAt: now })
      .where(eq(classSessions.id, id));
    return c.json({ success: true, message: '課程已完成' });
  });
});

export default app;
