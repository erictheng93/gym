import { getStaffBranchIds } from '../middleware/staff-scope.js';
import { COACH_JOB_TITLES } from '../services/coach-jwt.js';
import { getSystemSettings } from '../services/system-settings.js';
import { isTeachingClass } from '../services/booking-reservations.js';
import { cancelClassSession, CancelAttendanceError, RESERVED_REASON_ERROR, SCHEDULE_CANCEL_REASONS } from '../services/booking.js';
import type { DbTransaction } from '../services/contract-payment.js';
import { localToday, addDays, eachDay } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, classes, classSchedules, classSessions, branches, employees, jobTitles, ptSessions, bookings, coachTimeOff, notifications } from '../db/index.js';
import { eq, and, or, gte, lte, ne, inArray, sql } from 'drizzle-orm';
import { requireAuth, requireTenant, requireRole } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

app.use('*', requireAuth);
app.use('*', requireTenant);

function activeCoach(tenantId: string, branchId: string, coachId: string) {
  return and(eq(employees.id, coachId), eq(employees.branchId, branchId), eq(employees.tenantId, tenantId),
    eq(employees.status, 'ACTIVE'), inArray(jobTitles.code, COACH_JOB_TITLES));
}

async function validInstructor(tenantId: string, branchId: string, coachId?: string | null, reader: Pick<DbTransaction, 'select'> = db) {
  if (!coachId) return true;
  const [coach] = await reader.select({ id: employees.id }).from(employees)
    .innerJoin(jobTitles, eq(jobTitles.id, employees.jobTitleId)).where(activeCoach(tenantId, branchId, coachId));
  return !!coach;
}

const classFieldsSchema = z.object({
  name: z.string().min(1, '請輸入課程名稱'),
  description: z.string().optional().nullable(),
  durationMinutes: z.coerce.number().int().min(15).max(240),
  maxCapacity: z.coerce.number().int().min(1).max(100),
  instructorId: z.string().uuid().optional().nullable(),
  branchId: z.string().uuid(),
  // null clears it (未分類)
  category: z.enum(['YOGA', 'CARDIO', 'STRENGTH', 'DANCE', 'SPINNING', 'PILATES', 'BOXING', 'SWIMMING', 'OTHER']).optional().nullable(),
  difficultyLevel: z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED']),
  imageUrl: z.string().url().optional().nullable(),
  requiresCount: z.boolean(),
  countDeduction: z.literal(1),
});

const createClassSchema = classFieldsSchema.extend({
  durationMinutes: classFieldsSchema.shape.durationMinutes.default(60),
  maxCapacity: classFieldsSchema.shape.maxCapacity.default(20),
  difficultyLevel: classFieldsSchema.shape.difficultyLevel.default('BEGINNER'),
  requiresCount: classFieldsSchema.shape.requiresCount.default(true),
  countDeduction: classFieldsSchema.shape.countDeduction.default(1),
});

// Default-free: in zod v4 .partial() still applies .default()s, which would
// reset duration/capacity/difficulty/count settings on every PATCH.
const updateClassSchema = classFieldsSchema.partial();

const createScheduleSchema = z.object({
  classId: z.string().uuid(),
  branchId: z.string().uuid(),
  instructorId: z.string().uuid().optional().nullable(),
  dayOfWeek: z.coerce.number().int().min(0).max(6),
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '時間格式錯誤'),
  endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '時間格式錯誤'),
  room: z.string().trim().max(50).optional().nullable(),
  maxCapacity: z.coerce.number().int().min(1).max(100).optional().nullable(),
  validFrom: z.iso.date().optional().nullable(),
  validUntil: z.iso.date().optional().nullable(),
});

const CLASS_RETURNING = {
  id: classes.id,
  status: classes.status,
  createdAt: classes.createdAt,
  updatedAt: classes.updatedAt,
  name: classes.name,
  description: classes.description,
  durationMinutes: classes.durationMinutes,
  maxCapacity: classes.maxCapacity,
  instructorId: classes.instructorId,
  branchId: classes.branchId,
  category: classes.category,
  difficultyLevel: classes.difficultyLevel,
  imageUrl: classes.imageUrl,
  isActive: classes.isActive,
  requiresCount: classes.requiresCount,
  countDeduction: sql<number>`1`.as('count_deduction'),
};

const CLASS_SESSION_SELECT = {
  id: classSessions.id,
  status: classSessions.status,
  createdAt: classSessions.createdAt,
  updatedAt: classSessions.updatedAt,
  scheduleId: classSessions.scheduleId,
  classId: classSessions.classId,
  branchId: classSessions.branchId,
  instructorId: classSessions.instructorId,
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
  cancelledBy: classSessions.cancelledBy,
};

const CLASS_WITH_RELATIONS_SELECT = {
  class: CLASS_RETURNING,
  instructor: {
    id: employees.id,
    fullName: employees.fullName,
  },
  branch: {
    id: branches.id,
    name: branches.name,
  },
};

const CLASS_SCHEDULE_LIST_SELECT = {
  instructorId: classSchedules.instructorId,
  validFrom: classSchedules.validFrom,
  validUntil: classSchedules.validUntil,
  id: classSchedules.id,
  dayOfWeek: classSchedules.dayOfWeek,
  startTime: classSchedules.startTime,
  endTime: classSchedules.endTime,
  room: classSchedules.room,
  maxCapacity: classSchedules.maxCapacity,
  isRecurring: classSchedules.isRecurring,
  status: classSchedules.status,
};

const CLASS_BRANCH_ID_SELECT = {
  id: classes.id,
  branchId: classes.branchId,
};

const CLASS_SESSION_WITH_INSTRUCTOR_SELECT = {
  session: CLASS_SESSION_SELECT,
  instructor: {
    id: employees.id,
    fullName: employees.fullName,
  },
};

app.get('/', async (c) => {
  const branchId = c.req.query('branchId');

  const branchIds = await getStaffBranchIds(c);

  const emptyPagination = { total: 0, page: 1, limit: 0, totalPages: 0 };
  if (branchIds.length === 0) {
    return c.json({ success: true, data: [], pagination: emptyPagination });
  }

  if (branchId && !branchIds.includes(branchId)) {
    return c.json({ success: true, data: [], pagination: emptyPagination });
  }

  const branchCondition = branchId
    ? eq(classes.branchId, branchId)
    : (branchIds.length === 1 ? eq(classes.branchId, branchIds[0]) : inArray(classes.branchId, branchIds));

  const condition = and(branchCondition, eq(classes.status, 'active'));

  // Pagination is opt-in (?page=): other callers rely on getting the full list.
  const paginated = c.req.query('page') !== undefined;
  const page = Math.max(1, Number.parseInt(c.req.query('page') ?? '1', 10) || 1);
  const limit = Math.min(200, Math.max(1, Number.parseInt(c.req.query('limit') ?? '20', 10) || 20));

  const listQuery = db
    .select(CLASS_WITH_RELATIONS_SELECT)
    .from(classes)
    .leftJoin(employees, eq(classes.instructorId, employees.id))
    .leftJoin(branches, eq(classes.branchId, branches.id))
    .where(condition)
    .orderBy(classes.name, classes.id);
  const [result, [countRow]] = await Promise.all([
    paginated ? listQuery.limit(limit).offset((page - 1) * limit) : listQuery,
    db.select({ count: sql<number>`count(*)` }).from(classes).where(condition),
  ]);
  const total = Number(countRow?.count || 0);

  const data = new Array(result.length);
  for (let i = 0; i < result.length; i++) {
    const r = result[i];
    data[i] = {
      ...r.class,
      instructor: r.instructor,
      branch: r.branch,
    };
  }

  return c.json({
    success: true,
    data,
    pagination: paginated
      ? { total, page, limit, totalPages: Math.ceil(total / limit) }
      : { total, page: 1, limit: total, totalPages: total ? 1 : 0 },
  });
});

app.get('/:id', async (c) => {
  const id = c.req.param('id');

  const [[classItem], branchIds, schedules] = await Promise.all([
    db
      .select(CLASS_WITH_RELATIONS_SELECT)
      .from(classes)
      .leftJoin(employees, eq(classes.instructorId, employees.id))
      .leftJoin(branches, eq(classes.branchId, branches.id))
      .where(eq(classes.id, id))
      .limit(1),
    getStaffBranchIds(c),
    db
      .select(CLASS_SCHEDULE_LIST_SELECT)
      .from(classSchedules)
      .where(eq(classSchedules.classId, id))
      .orderBy(classSchedules.dayOfWeek, classSchedules.startTime),
  ]);

  if (!classItem || !branchIds.includes(classItem.class.branchId)) {
    return c.json({ success: false, error: '課程不存在' }, 404);
  }

  return c.json({
    success: true,
    data: {
      ...classItem.class,
      instructor: classItem.instructor,
      branch: classItem.branch,
      schedules,
    },
  });
});

const CLASS_SCHEDULE_RETURNING = {
  id: classSchedules.id,
  status: classSchedules.status,
  createdAt: classSchedules.createdAt,
  updatedAt: classSchedules.updatedAt,
  classId: classSchedules.classId,
  branchId: classSchedules.branchId,
  instructorId: classSchedules.instructorId,
  dayOfWeek: classSchedules.dayOfWeek,
  startTime: classSchedules.startTime,
  endTime: classSchedules.endTime,
  room: classSchedules.room,
  maxCapacity: classSchedules.maxCapacity,
  isRecurring: classSchedules.isRecurring,
  validFrom: classSchedules.validFrom,
  validUntil: classSchedules.validUntil,
};

app.post('/', zValidator('json', createClassSchema), async (c) => {
  const data = c.req.valid('json');

  const branchIds = await getStaffBranchIds(c);
  if (!branchIds.includes(data.branchId)) {
    return c.json({ success: false, error: '無效的分店' }, 400);
  }

  if (!await validInstructor(c.get('tenantId')!, data.branchId, data.instructorId)) {
    return c.json({ success: false, error: '請選擇本店在職教練' }, 400);
  }
  const [newClass] = await db.transaction(async tx => tx.insert(classes).values(data).returning(CLASS_RETURNING));

  return c.json({ success: true, data: newClass }, 201);
});

app.patch('/:id', zValidator('json', updateClassSchema), async (c) => {
  const id = c.req.param('id');
  const data = c.req.valid('json');

  const branchIds = await getStaffBranchIds(c);
  if (branchIds.length === 0) {
    return c.json({ success: false, error: '課程不存在' }, 404);
  }

  if (data.branchId && !branchIds.includes(data.branchId)) {
    return c.json({ success: false, error: '無效的分店' }, 400);
  }

  const branchCondition = branchIds.length === 1 ? eq(classes.branchId, branchIds[0]) : inArray(classes.branchId, branchIds);
  if (data.branchId || data.instructorId) {
    const [current] = await db.select({ branchId: classes.branchId, instructorId: classes.instructorId }).from(classes)
      .where(and(eq(classes.id, id), branchCondition));
    if (!current) return c.json({ success: false, error: '課程不存在' }, 404);
    const coachId = data.instructorId === undefined ? current.instructorId : data.instructorId;
    if (!await validInstructor(c.get('tenantId')!, data.branchId ?? current.branchId, coachId)) {
      return c.json({ success: false, error: '請選擇本店在職教練' }, 400);
    }
  }
  const [updatedClass] = await db.transaction(async tx => tx
    .update(classes)
    .set({
      ...data,
      updatedAt: new Date(),
    })
    .where(and(eq(classes.id, id), branchCondition))
    .returning(CLASS_RETURNING));

  if (!updatedClass) {
    return c.json({ success: false, error: '課程不存在' }, 404);
  }

  return c.json({ success: true, data: updatedClass });
});

app.get('/:id/sessions', async (c) => {
  const id = c.req.param('id');
  const now = new Date();
  const startDate = c.req.query('startDate') || localToday(now);
  const endDate = c.req.query('endDate') || addDays(localToday(now), 14);

  const [[classItem], branchIds, sessions] = await Promise.all([
    db
      .select(CLASS_BRANCH_ID_SELECT)
      .from(classes)
      .where(eq(classes.id, id))
      .limit(1),
    getStaffBranchIds(c),
    db
      .select(CLASS_SESSION_WITH_INSTRUCTOR_SELECT)
      .from(classSessions)
      .leftJoin(employees, eq(classSessions.instructorId, employees.id))
      .where(
        and(
          eq(classSessions.classId, id),
          gte(classSessions.sessionDate, startDate),
          lte(classSessions.sessionDate, endDate)
        )
      )
      .orderBy(classSessions.sessionDate, classSessions.startTime),
  ]);

  if (!classItem || !branchIds.includes(classItem.branchId)) {
    return c.json({ success: false, error: '課程不存在' }, 404);
  }

  const visibleSessions = sessions.filter(row => branchIds.includes(row.session.branchId));
  const data = new Array(visibleSessions.length);
  for (let i = 0; i < visibleSessions.length; i++) {
    const s = visibleSessions[i];
    data[i] = {
      ...s.session,
      instructor: s.instructor,
    };
  }

  return c.json({
    success: true,
    data,
  });
});

const manage = requireRole('admin', 'manager');
app.post('/schedules', manage, zValidator('json', createScheduleSchema), async (c) => {
  const data = c.req.valid('json');

  const [tenantBranchIds, [classItem]] = await Promise.all([
    getStaffBranchIds(c),
    db
      .select(CLASS_BRANCH_ID_SELECT)
      .from(classes)
      .where(eq(classes.id, data.classId))
      .limit(1),
  ]);

  if (!tenantBranchIds.includes(data.branchId)) {
    return c.json({ success: false, error: '無效的分店' }, 400);
  }

  if (!classItem || classItem.branchId !== data.branchId) {
    return c.json({ success: false, error: '無效的課程' }, 400);
  }

  if (data.startTime >= data.endTime || (data.validFrom && data.validUntil && data.validFrom > data.validUntil)) {
    return c.json({ success: false, error: '排程時間或有效期間無效' }, 400);
  }
  if (!await validInstructor(c.get('tenantId')!, data.branchId, data.instructorId)) {
    return c.json({ success: false, error: '請選擇本店在職教練' }, 400);
  }
  const [newSchedule] = await db.transaction(async tx => tx.insert(classSchedules).values(data).onConflictDoNothing().returning(CLASS_SCHEDULE_RETURNING));
  if (!newSchedule) return c.json({ success: false, error: '此時段已有每週排程' }, 409);

  return c.json({ success: true, data: newSchedule }, 201);
});

const sessionParams = z.object({ id: z.string().uuid(), sessionId: z.string().uuid() });
const sessionInput = z.union([
  z.object({ weeks: z.number().int().min(1).max(12) }).strict(),
  createScheduleSchema.pick({ startTime: true, endTime: true, room: true, instructorId: true, maxCapacity: true })
    .extend({ sessionDate: z.iso.date() }).strict().refine(row => row.startTime < row.endTime, '結束時間需晚於開始時間'),
]);

async function availableInstructor(tx: DbTransaction, tenantId: string, branchId: string, coachId: string,
  date: string, start: string, end: string, exceptSessionId?: string) {
  const [coach] = await tx.select({ id: employees.id }).from(employees)
    .innerJoin(jobTitles, eq(jobTitles.id, employees.jobTitleId))
    .where(activeCoach(tenantId, branchId, coachId)).for('no key update', { of: employees });
  if (!coach) return '請選擇本店在職教練';
  const dates = end < start && !/^00:00(:00)?$/.test(end) ? [date, addDays(date, 1)] : [date];
  const [off] = await tx.select({ date: coachTimeOff.offDate }).from(coachTimeOff).where(and(
    eq(coachTimeOff.tenantId, tenantId), eq(coachTimeOff.coachId, coachId), inArray(coachTimeOff.offDate, dates))).limit(1);
  if (off) return off.date + ' 教練已排休';
  const from = date + ' ' + start;
  const to = (end < start ? addDays(date, 1) : date) + ' ' + end;
  const [pt] = await tx.select({ id: ptSessions.id }).from(ptSessions).where(and(eq(ptSessions.coachId, coachId),
    inArray(ptSessions.status, ['BOOKED', 'COMPLETED']),
    sql`(${ptSessions.sessionDate} + ${ptSessions.startTime}) < ${to}::timestamp`,
    sql`(${ptSessions.sessionDate} + ${ptSessions.endTime}) > ${from}::timestamp`)).limit(1);
  if (pt) return '教練已有私人教練課';
  if (await isTeachingClass(tx, coachId, from, to, exceptSessionId)) return `${date} ${start.slice(0, 5)} 教練已有其他課程`;
  return null;
}

// Weeks start on Sunday, matching dayOfWeek 0-6: a schedule has at most one session per week.
const weekStart = (date: string) => addDays(date, -new Date(date).getUTCDay());

const schedulePatch = createScheduleSchema.omit({ classId: true, branchId: true }).partial()
  .extend({ status: z.enum(['active', 'inactive']).optional() }).strict().refine(data => Object.keys(data).length > 0);

app.patch('/schedules/:id', manage, zValidator('param', z.object({ id: z.string().uuid() })),
  zValidator('json', schedulePatch), async c => {
    const { id } = c.req.valid('param');
    const data = c.req.valid('json');
    const branchIds = await getStaffBranchIds(c);
    return db.transaction(async tx => {
      // Locks the class row too, so this edit and a batch generation of the class run one after the other.
      const [slot] = await tx.select({ ...CLASS_SCHEDULE_RETURNING, defaultCoach: classes.instructorId, defaultCapacity: classes.maxCapacity })
        .from(classSchedules)
        .innerJoin(classes, and(eq(classes.id, classSchedules.classId), eq(classes.branchId, classSchedules.branchId)))
        .where(and(eq(classSchedules.id, id), inArray(classSchedules.branchId, branchIds))).for('no key update');
      if (!slot) return c.json({ success: false, error: '找不到排程' }, 404);
      const next = { ...slot, ...data };
      if (next.startTime.slice(0, 5) >= next.endTime.slice(0, 5) ||
        (next.validFrom && next.validUntil && next.validFrom > next.validUntil)) {
        return c.json({ success: false, error: '排程時間或有效期間無效' }, 400);
      }
      const tenantId = c.get('tenantId')!;
      const coach = next.instructorId ?? slot.defaultCoach;
      if (coach && (data.instructorId || next.status === 'active') && !await validInstructor(tenantId, slot.branchId, coach, tx)) {
        return c.json({ success: false, error: '請選擇本店在職教練' }, 400);
      }
      const [updated] = await tx.update(classSchedules).set({ ...data, updatedAt: new Date() })
        .where(eq(classSchedules.id, id)).returning(CLASS_SCHEDULE_RETURNING);

      // Decision 87: unbooked future sessions follow the schedule, booked ones stay and are listed, conflicting dates are skipped.
      const future = await tx.select().from(classSessions).where(and(eq(classSessions.scheduleId, id),
        eq(classSessions.sessionStatus, 'SCHEDULED'),
        sql`(${classSessions.sessionDate} + ${classSessions.startTime}) > (now() at time zone 'Asia/Taipei')`))
        .orderBy(classSessions.sessionDate).for('no key update');
      const counts = future.length ? await tx.select({ sessionId: bookings.sessionId,
        booked: sql<number>`count(*) filter (where ${bookings.bookingStatus} <> 'WAITLIST')`.mapWith(Number),
        waitlist: sql<number>`count(*) filter (where ${bookings.bookingStatus} = 'WAITLIST')`.mapWith(Number) })
        .from(bookings).where(and(inArray(bookings.sessionId, future.map(s => s.id)),
          inArray(bookings.bookingStatus, ['CONFIRMED', 'WAITLIST', 'ATTENDED', 'NO_SHOW']))).groupBy(bookings.sessionId) : [];
      const kept = [];
      // Each skipped entry also says where the untouched session still is.
      const skipped: { sessionDate: string; startTime: string; reason: string; sessionId: string; fromDate: string; fromStartTime: string }[] = [];
      const cancelled: { id: string; sessionDate: string; startTime: string }[] = [];
      const time = (value: string) => value.slice(0, 5);
      for (const session of future) {
        const sessionDate = addDays(weekStart(session.sessionDate), next.dayOfWeek);
        const target = { sessionDate, startTime: next.startTime, endTime: next.endTime, instructorId: coach,
          room: next.room, maxCapacity: next.maxCapacity ?? slot.defaultCapacity };
        const moves = sessionDate !== session.sessionDate || time(target.startTime) !== time(session.startTime)
          || time(target.endTime) !== time(session.endTime) || coach !== session.instructorId;
        const remove = next.status !== 'active' || (next.validFrom && next.validFrom > sessionDate)
          || (next.validUntil && next.validUntil < sessionDate) || Date.parse(sessionDate + 'T' + time(target.startTime) + '+08:00') <= Date.now();
        if (!remove && !moves && target.room === session.room && target.maxCapacity === session.maxCapacity) continue;
        const booked = counts.find(row => row.sessionId === session.id);
        if (booked) {
          kept.push({ id: session.id, sessionDate: session.sessionDate, startTime: session.startTime,
            bookedCount: booked.booked, waitlistCount: booked.waitlist });
          continue;
        }
        if (remove) {
          await cancelClassSession(tx, session, tenantId, c.get('user')!.employeeId ?? null,
            next.status === 'active' ? SCHEDULE_CANCEL_REASONS[1] : SCHEDULE_CANCEL_REASONS[0]);
          cancelled.push({ id: session.id, sessionDate: session.sessionDate, startTime: session.startTime });
          continue;
        }
        const [taken] = moves ? await tx.select({ id: classSessions.id }).from(classSessions).where(and(
          eq(classSessions.classId, session.classId), eq(classSessions.branchId, session.branchId), eq(classSessions.sessionDate, sessionDate),
          eq(classSessions.startTime, target.startTime), ne(classSessions.id, session.id))) : [];
        const reason = taken ? '此時段已有場次' : moves && coach
          ? await availableInstructor(tx, tenantId, session.branchId, coach, sessionDate, target.startTime, target.endTime, session.id) : null;
        if (reason) {
          skipped.push({ sessionDate, startTime: target.startTime, reason, sessionId: session.id,
            fromDate: session.sessionDate, fromStartTime: session.startTime });
          continue;
        }
        await tx.update(classSessions).set({ ...target, updatedAt: new Date() }).where(eq(classSessions.id, session.id));
      }
      return c.json({ success: true, data: updated, kept, skipped, cancelled });
    }).catch((error: unknown) => {
      if ((error as { cause?: { code?: string } }).cause?.code === '23505') {
        return c.json({ success: false, error: '此時段已有每週排程' }, 409);
      }
      throw error;
    });
  });

app.post('/:id/sessions', manage, zValidator('param', sessionParams.pick({ id: true })), zValidator('json', sessionInput), async c => {
  const { id } = c.req.valid('param');
  const input = c.req.valid('json');
  const tenantId = c.get('tenantId')!;
  const branchIds = await getStaffBranchIds(c);
  if (!(await getSystemSettings(tenantId)).bookingSettings.groupClassesEnabled) {
    return c.json({ success: false, error: '請先在系統設定開放團課' }, 400);
  }
  return db.transaction(async tx => {
    const [course] = await tx.select().from(classes).where(and(eq(classes.id, id), eq(classes.status, 'active'),
      eq(classes.isActive, true), inArray(classes.branchId, branchIds))).for('no key update');
    if (!course) return c.json({ success: false, error: '課程不存在或已停用' }, 404);
    const { branchId } = course;
    const today = localToday();
    const rows: (typeof classSessions.$inferInsert)[] = [];
    if ('weeks' in input) {
      const schedules = await tx.select().from(classSchedules).where(and(eq(classSchedules.classId, id),
        eq(classSchedules.branchId, branchId), eq(classSchedules.status, 'active'), eq(classSchedules.isRecurring, true)));
      for (const sessionDate of eachDay(today, addDays(today, input.weeks * 7 - 1))) {
        for (const slot of schedules) {
          if (new Date(sessionDate).getUTCDay() !== slot.dayOfWeek || (slot.validFrom && slot.validFrom > sessionDate)
            || (slot.validUntil && slot.validUntil < sessionDate) || Date.parse(sessionDate + 'T' + slot.startTime + '+08:00') <= Date.now()) continue;
          rows.push({ classId: id, branchId, sessionDate, scheduleId: slot.id, startTime: slot.startTime, endTime: slot.endTime,
            instructorId: slot.instructorId ?? course.instructorId, room: slot.room, maxCapacity: slot.maxCapacity ?? course.maxCapacity });
        }
      }
    } else {
      if (Date.parse(input.sessionDate + 'T' + input.startTime + '+08:00') <= Date.now()) return c.json({ success: false, error: '請選擇未來的時間' }, 400);
      rows.push({ ...input, classId: id, branchId, instructorId: input.instructorId ?? course.instructorId,
        maxCapacity: input.maxCapacity ?? course.maxCapacity });
    }
    const created = [];
    const skipped: { sessionDate: string; startTime: string; reason: string }[] = [];
    // Lock coaches in a stable order across concurrent batches.
    for (const row of rows.sort((a, b) => (a.instructorId ?? '').localeCompare(b.instructorId ?? ''))) {
      const week = weekStart(row.sessionDate);
      const matches = await tx.select({ id: classSessions.id, sessionDate: classSessions.sessionDate, startTime: classSessions.startTime,
        status: classSessions.sessionStatus, cancelledReason: classSessions.cancelledReason }).from(classSessions)
        .where(and(eq(classSessions.classId, id), eq(classSessions.branchId, branchId), or(
          and(eq(classSessions.sessionDate, row.sessionDate), eq(classSessions.startTime, row.startTime)),
          row.scheduleId ? and(eq(classSessions.scheduleId, row.scheduleId),
            gte(classSessions.sessionDate, week), lte(classSessions.sessionDate, addDays(week, 6))) : undefined)));
      const released = (match: typeof matches[number]) => !!row.scheduleId && match.status === 'CANCELLED'
        && SCHEDULE_CANCEL_REASONS.includes(match.cancelledReason ?? '');
      const reused = matches.find(match => released(match) && match.sessionDate === row.sessionDate
        && match.startTime.slice(0, 5) === row.startTime.slice(0, 5));
      const reason = matches.some(match => !released(match)) ? '此時段已有場次' : row.instructorId &&
        await availableInstructor(tx, tenantId, branchId, row.instructorId, row.sessionDate, row.startTime, row.endTime);
      if (reason) {
        if (!('weeks' in input)) return c.json({ success: false, error: reason }, 409);
        skipped.push({ sessionDate: row.sessionDate, startTime: row.startTime, reason });
        continue;
      }
      // A released slot at the same date and time is reopened in place (uq_session covers cancelled rows too).
      const [session] = reused
        ? await tx.update(classSessions).set({ ...row, sessionStatus: 'SCHEDULED', currentCount: 0, waitlistCount: 0,
          cancelledReason: null, cancelledAt: null, cancelledBy: null, updatedAt: new Date() })
          .where(eq(classSessions.id, reused.id)).returning(CLASS_SESSION_SELECT)
        : await tx.insert(classSessions).values(row).returning(CLASS_SESSION_SELECT);
      created.push(session);
    }
    return c.json({ success: true, data: created, skipped }, 201);
  });
});

app.patch('/:id/sessions/:sessionId', manage, zValidator('param', sessionParams),
  zValidator('json', z.union([z.object({ instructorId: z.string().uuid() }).strict(),
    z.object({ reason: z.string().trim().min(1).max(500) }).strict()])), async c => {
    const { id, sessionId } = c.req.valid('param');
    const data = c.req.valid('json');
    if ('reason' in data && SCHEDULE_CANCEL_REASONS.includes(data.reason)) return c.json({ success: false, error: RESERVED_REASON_ERROR }, 400);
    const tenantId = c.get('tenantId')!;
    const branchIds = await getStaffBranchIds(c);
    return db.transaction(async tx => {
      const [session] = await tx.select().from(classSessions).where(and(eq(classSessions.id, sessionId),
        eq(classSessions.classId, id), inArray(classSessions.branchId, branchIds))).for('no key update');
      if (!session) return c.json({ success: false, error: '場次不存在' }, 404);
      if (session.sessionStatus !== 'SCHEDULED') return c.json({ success: false, error: '場次已結束或取消' }, 409);
      if ('reason' in data) {
        await cancelClassSession(tx, session, tenantId, c.get('user')!.employeeId ?? null, data.reason);
      } else if (data.instructorId !== session.instructorId) {
        const error = await availableInstructor(tx, tenantId, session.branchId, data.instructorId,
          session.sessionDate, session.startTime, session.endTime);
        if (error) return c.json({ success: false, error }, 409);
        await tx.update(classSessions).set({ instructorId: data.instructorId, updatedAt: new Date() }).where(eq(classSessions.id, sessionId));
        const [course] = await tx.select({ name: classes.name, coach: employees.fullName }).from(classes)
          .innerJoin(employees, eq(employees.id, data.instructorId)).where(eq(classes.id, id));
        const participants = await tx.select({ targetMemberId: bookings.memberId }).from(bookings)
          .where(and(eq(bookings.sessionId, sessionId), inArray(bookings.bookingStatus, ['CONFIRMED', 'WAITLIST'])));
        const recipients = [...participants, { targetEmployeeId: data.instructorId }];
        if (session.instructorId) recipients.push({ targetEmployeeId: session.instructorId });
        await tx.insert(notifications).values(recipients.map(target => ({
          ...target, tenantId, referenceType: 'class_session', referenceId: sessionId, notificationType: 'class_instructor_changed',
          title: '團課教練異動', message: `${session.sessionDate} ${session.startTime.slice(0, 5)} 的「${course.name}」改由 ${course.coach} 授課。`,
        })));
      }
      return c.json({ success: true });
    }).catch((error: unknown) => {
      if (error instanceof CancelAttendanceError) return c.json({ success: false, error: error.message }, 409);
      throw error;
    });
  });

export default app;
