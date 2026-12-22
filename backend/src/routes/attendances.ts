import { getStaffBranchIds } from '../middleware/staff-scope.js';
import { attendanceTiming } from '../services/attendance-timing.js';
import { closedPayrollError, closedPayrollMonth } from '../services/payroll-base.js';
import type { DbTransaction } from '../services/contract-payment.js';
import { clockIn, clockOut } from '../services/attendance-clock.js';
import { addDays, addMonths, localToday, timestampInDays } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { getClientIp } from '../middleware/client-ip.js';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, attendances, employees, branches, jobTitles } from '../db/index.js';
import { eq, and, desc, asc, sql, gte, lte, inArray } from 'drizzle-orm';
import { authMiddleware, requireAuth, requireTenant, requireRole } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';

// =============================================================================
// ATTENDANCE ROUTES
// =============================================================================
// Every attendance row is scoped to the caller's tenant through its employee's
// branch (getTenantBranchIds). Another tenant's record gets the same 404 as a
// missing one. inArray(col, []) renders as false, so a tenant without branches
// matches nothing.

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

const NOT_FOUND = '找不到考勤記錄';
const MANAGER_ROLES = ['super_admin', 'admin', 'manager'];
function visibleAttendance(user: NonNullable<AuthVariables['user']>) {
  if ([...MANAGER_ROLES, 'hr'].includes(user.role)) return undefined;
  return user.employeeId ? eq(attendances.employeeId, user.employeeId) : sql`false`;
}

const punchTiming = attendanceTiming(
  attendances.employeeId, sql`coalesce(${attendances.branchId}, ${employees.branchId})`,
  sql`(coalesce(${attendances.checkIn}, ${attendances.checkOut}) AT TIME ZONE 'Asia/Taipei')::date`,
  attendances.checkIn, attendances.checkOut,
);

const ATTENDANCE_SELECT = {
  id: attendances.id,
  employeeId: attendances.employeeId,
  checkIn: attendances.checkIn,
  checkOut: attendances.checkOut,
  workHours: attendances.workHours,
  branchId: attendances.branchId,
  locationIp: attendances.locationIp,
  locationGps: attendances.locationGps,
  checkoutIp: attendances.checkoutIp,
  checkoutGps: attendances.checkoutGps,
  employeeFullName: employees.fullName,
  employeeCode: employees.employeeCode,
  branchName: branches.name,
  jobTitleName: jobTitles.name,
  timing: sql<{late: number; early: number; overtime: number} | null>`(SELECT row_to_json(t) FROM (${punchTiming}) t)`,
};

const ATTENDANCE_ID_SELECT = { id: attendances.id };
const EMPLOYEE_BRANCH_SELECT = { id: employees.id, branchId: employees.branchId };
const ATTENDANCE_COUNT_SELECT = { count: sql<number>`count(*)` };

type AttendanceRow = {
  timing: { late: number; early: number; overtime: number } | null;
  id: string;
  employeeId: string;
  checkIn: Date | null;
  checkOut: Date | null;
  workHours: string | null;
  branchId: string | null;
  locationIp: string | null;
  locationGps: string | null;
  checkoutIp: string | null;
  checkoutGps: string | null;
  employeeFullName: string;
  employeeCode: string;
  branchName: string | null;
  jobTitleName: string | null;
};

function formatAttendance(r: AttendanceRow) {
  const checkInDate = r.checkIn ? new Date(r.checkIn) : null;
  const lateMinutes = r.timing?.late ?? 0;
  const earlyLeaveMinutes = r.timing?.early ?? 0;

  let attendanceStatus = 'PRESENT';
  if (lateMinutes > 0) attendanceStatus = 'LATE';
  else if (earlyLeaveMinutes > 0) attendanceStatus = 'EARLY_LEAVE';

  const attendanceDateStr = checkInDate
    ? localToday(checkInDate)
    : localToday(r.checkOut ?? new Date());

  return {
    id: r.id,
    employee_id: r.employeeId,
    employee: {
      id: r.employeeId,
      full_name: r.employeeFullName,
      employee_code: r.employeeCode,
      job_title: r.jobTitleName ? { name: r.jobTitleName } : null,
      branch: r.branchName ? { name: r.branchName } : null,
    },
    check_in: r.checkIn?.toISOString() || null,
    check_out: r.checkOut?.toISOString() || null,
    attendance_date: attendanceDateStr,
    check_type: 'REGULAR',
    attendance_status: attendanceStatus,
    late_minutes: lateMinutes,
    early_leave_minutes: earlyLeaveMinutes,
    work_hours: r.workHours ? parseFloat(r.workHours) : null,
    overtime_hours: r.timing?.overtime ?? 0,
    branch_id: r.branchId,
    location_ip: r.locationIp,
    location_gps: r.locationGps,
    checkout_ip: r.checkoutIp,
    checkout_gps: r.checkoutGps,
    notes: null,
    date_created: null,
  };
}

/** One attendance row of the caller's tenant, or undefined (missing and foreign look the same). */
async function findTenantAttendance(id: string, branchIds: string[], user?: NonNullable<AuthVariables['user']>) {
  const [record] = await db
    .select(ATTENDANCE_SELECT)
    .from(attendances)
    .innerJoin(employees, eq(attendances.employeeId, employees.id))
    .leftJoin(branches, eq(attendances.branchId, branches.id))
    .leftJoin(jobTitles, eq(employees.jobTitleId, jobTitles.id))
    .where(and(eq(attendances.id, id), inArray(employees.branchId, branchIds), user && visibleAttendance(user)))
    .limit(1);
  return record;
}

/** The approved or paid payroll month a punch belongs to, by the day it started. */
async function closedMonthOf(tx: DbTransaction, punch: { employeeId: string; checkIn: Date | null; checkOut: Date | null }) {
  const start = punch.checkIn ?? punch.checkOut;
  return start ? closedPayrollMonth(tx, punch.employeeId, localToday(start)) : undefined;
}

app.use('*', authMiddleware, requireAuth, requireTenant);

// -----------------------------------------------------------------------------
// GET /api/attendances - List Attendances
// -----------------------------------------------------------------------------

const paginationSchema = z.object({
  limit: z.coerce.number().int().positive().default(50).transform(n => Math.min(n, 200)),
  offset: z.coerce.number().int().nonnegative().default(0),
});

app.get('/', zValidator('query', paginationSchema), async (c) => {
  try {
  const { limit, offset } = c.req.valid('query');
  const {
    id,
    employee_id,
    branch_id,
    attendance_date,
    attendance_date_gte,
    attendance_date_lte,
    sortBy = 'check_in',
    sortOrder = 'desc'
  } = c.req.query();

  const branchIds = await getStaffBranchIds(c);
  const conditions = [inArray(employees.branchId, branchIds), visibleAttendance(c.get('user')!)];

  if (id) {
    conditions.push(eq(attendances.id, id));
  }

  if (employee_id) {
    conditions.push(eq(attendances.employeeId, employee_id));
  }

  if (branch_id) {
    conditions.push(eq(attendances.branchId, branch_id));
  }

  // Handle date filtering - attendance_date filters by the date part of check_in
  if (attendance_date) {
    const startOfDay = new Date(`${attendance_date}T00:00:00.000+08:00`);
    const endOfDay = new Date(`${attendance_date}T23:59:59.999+08:00`);
    conditions.push(gte(attendances.checkIn, startOfDay));
    conditions.push(lte(attendances.checkIn, endOfDay));
  }

  if (attendance_date_gte) {
    const startDate = new Date(`${attendance_date_gte}T00:00:00.000+08:00`);
    conditions.push(gte(attendances.checkIn, startDate));
  }

  if (attendance_date_lte) {
    const endDate = new Date(`${attendance_date_lte}T23:59:59.999+08:00`);
    conditions.push(lte(attendances.checkIn, endDate));
  }

  // Determine sort column and order
  const sortColumn = sortBy === 'check_in' ? attendances.checkIn :
                     sortBy === 'check_out' ? attendances.checkOut :
                     sortBy === 'employee_id' ? attendances.employeeId :
                     attendances.checkIn;

  const orderFn = sortOrder === 'asc' ? asc : desc;
  const where = and(...conditions);

  const [records, countResult] = await Promise.all([
    db
      .select(ATTENDANCE_SELECT)
      .from(attendances)
      .innerJoin(employees, eq(attendances.employeeId, employees.id))
      .leftJoin(branches, eq(attendances.branchId, branches.id))
      .leftJoin(jobTitles, eq(employees.jobTitleId, jobTitles.id))
      .where(where)
      .orderBy(orderFn(sortColumn))
      .limit(limit)
      .offset(offset),
    db
      .select(ATTENDANCE_COUNT_SELECT)
      .from(attendances)
      .innerJoin(employees, eq(attendances.employeeId, employees.id))
      .where(where),
  ]);

  return c.json({
    success: true,
    data: records.map(formatAttendance),
    pagination: {
      total: Number(countResult[0]?.count || 0),
      page: Math.floor(offset / limit) + 1,
      limit,
      totalPages: Math.ceil(Number(countResult[0]?.count || 0) / limit),
    },
  });
  } catch (error) {
    console.error('[Attendances Error]', error);
    return c.json({ success: false, error: '無法查詢考勤紀錄' }, 500);
  }
});

const monthlyQuery = z.object({
  year: z.coerce.number().int().min(1000).max(9998),
  month: z.coerce.number().int().min(1).max(12),
  branch_id: z.string().uuid().optional(),
});

app.get('/monthly-stats', zValidator('query', monthlyQuery), async (c) => {
  const { year, month, branch_id } = c.req.valid('query');
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  const branchIds = await getStaffBranchIds(c);
  const data = await db.select({
    employeeId: attendances.employeeId,
    employeeName: employees.fullName,
    employeeCode: employees.employeeCode,
    totalDays: sql`count(*)`.mapWith(Number),
    // Match formatAttendance: each punch counts as present, and late takes precedence over early.
    lateDays: sql`count(*) filter (where timing.late > 0)`.mapWith(Number),
    earlyLeaveDays: sql`count(*) filter (where timing.late = 0 and timing.early > 0)`.mapWith(Number),
    totalWorkHours: sql`coalesce(sum(${attendances.workHours}), 0)`.mapWith(Number),
    totalOvertimeHours: sql`coalesce(sum(timing.overtime), 0)`.mapWith(Number),
    totalLateMinutes: sql`coalesce(sum(timing.late), 0)`.mapWith(Number),
  }).from(attendances)
    .innerJoin(employees, eq(attendances.employeeId, employees.id))
    .leftJoin(sql`lateral (${punchTiming}) timing`, sql`true`)
    .where(and(
      inArray(employees.branchId, branchIds),
      visibleAttendance(c.get('user')!),
      branch_id ? eq(attendances.branchId, branch_id) : undefined,
      timestampInDays(attendances.checkIn, start, addDays(addMonths(start, 1), -1)),
    ))
    .groupBy(attendances.employeeId, employees.fullName, employees.employeeCode)
    .orderBy(asc(attendances.employeeId));

  return c.json({
    success: true,
    data: data.map(row => ({ ...row, presentDays: row.totalDays, absentDays: 0, leaveDays: 0 })),
  });
});

// -----------------------------------------------------------------------------
// GET /api/attendances/:id - Get Single Attendance
// -----------------------------------------------------------------------------

app.get('/:id', async (c) => {
  const branchIds = await getStaffBranchIds(c);
  const record = await findTenantAttendance(c.req.param('id'), branchIds, c.get('user')!);

  if (!record) {
    return c.json({ success: false, error: NOT_FOUND }, 404);
  }

  return c.json({ success: true, data: formatAttendance(record) });
});

// -----------------------------------------------------------------------------
// POST /api/attendances - Create Attendance (Check-in)
// -----------------------------------------------------------------------------

const gps = z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).optional();

const createSchema = z.object({
  employee_id: z.string().uuid(),
  branch_id: z.string().uuid().optional(),
  check_in: z.string().optional(),
  gps,
  notes: z.string().optional(),
});

app.post('/', zValidator('json', createSchema), async (c) => {
  const data = c.req.valid('json');
  const branchIds = await getStaffBranchIds(c);

  const [employee] = await db
    .select(EMPLOYEE_BRANCH_SELECT)
    .from(employees)
    .where(and(eq(employees.id, data.employee_id), inArray(employees.branchId, branchIds)))
    .limit(1);

  if (!employee) {
    return c.json({ success: false, error: '員工不存在' }, 404);
  }

  if (employee.id !== c.get('user')!.employeeId || (data.branch_id && data.branch_id !== employee.branchId)) {
    return c.json({ success: false, error: '只能在所屬分店替自己打卡' }, 403);
  }

  const result = await db.transaction(tx => clockIn(tx, {
    employeeId: employee.id, branchId: employee.branchId, ip: getClientIp(c), gps: data.gps,
  }));
  if (!result.ok) return c.json({ success: false, error: result.error }, result.status);

  const record = await findTenantAttendance(result.record.id, branchIds);
  return c.json({ success: true, data: formatAttendance(record!) }, 201);
});

// -----------------------------------------------------------------------------
// PATCH /api/attendances/:id - Update Attendance (Check-out)
// -----------------------------------------------------------------------------
// Employees clock out their own open record.
// Changing a record that is already checked out, or overriding work_hours, is
// a correction and needs a manager.

const updateSchema = z.object({
  check_out: z.string().optional(),
  corrected_check_out: z.iso.datetime({ offset: true }).optional(),
  gps,
  work_hours: z.number().min(0).max(24).multipleOf(0.01).optional(),
  notes: z.string().optional(),
});

app.patch('/:id', zValidator('json', updateSchema), async (c) => {
  const id = c.req.param('id');
  const data = c.req.valid('json');
  const branchIds = await getStaffBranchIds(c);

  const existing = await findTenantAttendance(id, branchIds);
  if (!existing) {
    return c.json({ success: false, error: NOT_FOUND }, 404);
  }

  const isManager = MANAGER_ROLES.includes(c.get('user')!.role);
  if (data.corrected_check_out !== undefined || data.work_hours !== undefined) {
    if (!isManager || existing.employeeId === c.get('user')!.employeeId) {
      return c.json({ success: false, error: '只能由主管更正其他員工的考勤' }, 403);
    }
    const { checkIn, checkOut } = existing;
    if (!checkIn || !checkOut || data.check_out !== undefined ||
        (data.corrected_check_out !== undefined && data.work_hours !== undefined)) {
      return c.json({ success: false, error: '請為已完成的打卡提供單一更正時間或工時' }, 400);
    }
    const end = data.corrected_check_out ? new Date(data.corrected_check_out)
      : new Date(checkIn.getTime() + data.work_hours! * 3_600_000);
    const duration = (end.getTime() - checkIn.getTime()) / 3_600_000;
    if (duration < 0 || duration > 24) return c.json({ success: false, error: '工時必須介於 0 至 24 小時' }, 400);
    const { closed, changed } = await db.transaction(async tx => {
      const closed = await closedMonthOf(tx, existing);
      if (closed) return { closed };
      const [changed] = await tx.update(attendances).set({ checkOut: end, workHours: duration.toFixed(2) })
        .where(and(eq(attendances.id, id), sql`date_trunc('milliseconds', ${attendances.checkIn}) = ${checkIn.toISOString()}::timestamptz`,
          sql`date_trunc('milliseconds', ${attendances.checkOut}) = ${checkOut.toISOString()}::timestamptz`)).returning(ATTENDANCE_ID_SELECT);
      return { changed };
    });
    if (closed) return c.json({ success: false, error: closedPayrollError(closed) }, 409);
    if (!changed) return c.json({ success: false, error: '考勤記錄已變更' }, 409);
    return c.json({ success: true, data: formatAttendance((await findTenantAttendance(id, branchIds))!) });
  }
  if (data.check_out !== undefined && existing.employeeId !== c.get('user')!.employeeId) {
    return c.json({ success: false, error: '只能替自己打卡' }, 403);
  }
  if (data.check_out !== undefined && existing.checkOut !== null) {
    return c.json({ success: false, error: '此筆考勤已打卡下班' }, 409);
  }
  const isCorrection = existing.checkOut !== null;
  if (isCorrection && isManager && existing.employeeId === c.get('user')!.employeeId) {
    return c.json({ success: false, error: '不可更正自己的考勤記錄' }, 403);
  }
  if (!isManager && existing.employeeId !== c.get('user')!.employeeId) {
    return c.json({ success: false, error: '權限不足' }, 403);
  }
  if (isCorrection && !isManager) {
    return c.json({
      success: false,
      error: existing.checkOut !== null ? '此筆考勤已打卡下班' : '權限不足',
    }, existing.checkOut !== null ? 409 : 403);
  }

  if (data.check_out) {
    const result = await db.transaction(tx => clockOut(tx, {
      employeeId: existing.employeeId, attendanceId: id, ip: getClientIp(c), gps: data.gps,
    }));
    if (!result.ok) return c.json({ success: false, error: result.error }, result.status);
  }

  const record = await findTenantAttendance(id, branchIds);
  return c.json({ success: true, message: '考勤記錄已更新', data: formatAttendance(record!) });
});

// -----------------------------------------------------------------------------
// DELETE /api/attendances/:id - Delete Attendance
// -----------------------------------------------------------------------------

app.delete('/:id', requireRole(...MANAGER_ROLES), async (c) => {
  const id = c.req.param('id');
  const branchIds = await getStaffBranchIds(c);

  const existing = await findTenantAttendance(id, branchIds);
  if (!existing) {
    return c.json({ success: false, error: NOT_FOUND }, 404);
  }

  if (existing.employeeId === c.get('user')!.employeeId) {
    return c.json({ success: false, error: '不可刪除自己的考勤記錄' }, 403);
  }
  const closed = await db.transaction(async tx => {
    const closed = await closedMonthOf(tx, existing);
    if (!closed) await tx.delete(attendances).where(eq(attendances.id, id));
    return closed;
  });
  if (closed) return c.json({ success: false, error: closedPayrollError(closed) }, 409);

  return c.json({ success: true, message: '考勤記錄已刪除' });
});

export default app;
