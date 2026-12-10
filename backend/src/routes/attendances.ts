import { getStaffBranchIds } from '../middleware/staff-scope.js';
import { attendanceTiming } from '../services/attendance-timing.js';
import { localToday } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { isIP } from 'node:net';
import { getClientIp } from '../middleware/client-ip.js';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, attendances, employees, branches, jobTitles } from '../db/index.js';
import { eq, and, desc, asc, sql, gte, lte, inArray, isNull } from 'drizzle-orm';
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
  timing: sql<{late: number; early: number; overtime: number} | null>`(SELECT row_to_json(t) FROM (${attendanceTiming(
    attendances.employeeId, sql`coalesce(${attendances.branchId}, ${employees.branchId})`,
    sql`(coalesce(${attendances.checkIn}, ${attendances.checkOut}) AT TIME ZONE 'Asia/Taipei')::date`,
    attendances.checkIn, attendances.checkOut,
  )}) t)`,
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

app.use('*', authMiddleware, requireAuth, requireTenant);

// -----------------------------------------------------------------------------
// GET /api/attendances - List Attendances
// -----------------------------------------------------------------------------

app.get('/', async (c) => {
  try {
  const {
    id,
    employee_id,
    branch_id,
    attendance_date,
    attendance_date_gte,
    attendance_date_lte,
    limit = '50',
    offset = '0',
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
      .limit(parseInt(limit))
      .offset(parseInt(offset)),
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
      page: Math.floor(parseInt(offset) / parseInt(limit)) + 1,
      limit: parseInt(limit),
      totalPages: Math.ceil(Number(countResult[0]?.count || 0) / parseInt(limit)),
    },
  });
  } catch (error) {
    console.error('[Attendances Error]', error);
    return c.json({ success: false, error: '無法查詢考勤紀錄' }, 500);
  }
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

  // An employee has at most one open (not checked-out) record per shift. A record
  // left open for more than a day (forgot to check out) does not block a new one.
  const openSince = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [open] = await db
    .select(ATTENDANCE_ID_SELECT)
    .from(attendances)
    .where(and(
      eq(attendances.employeeId, employee.id),
      isNull(attendances.checkOut),
      gte(attendances.checkIn, openSince),
    ))
    .limit(1);

  if (open) {
    return c.json({ success: false, error: '此員工已打卡上班，尚未打卡下班' }, 409);
  }

  const checkInTime = new Date();
  const ip = getClientIp(c);

  const [created] = await db.transaction(async tx => tx
    .insert(attendances)
    .values({
      employeeId: employee.id,
      branchId: employee.branchId,
      checkIn: checkInTime,
      locationIp: isIP(ip) ? ip : null,
      locationGps: data.gps ? `${data.gps.latitude},${data.gps.longitude}` : null,
    })
    .returning(ATTENDANCE_ID_SELECT));

  const record = await findTenantAttendance(created!.id, branchIds);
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
    const [changed] = await db.transaction(async tx => tx.update(attendances).set({ checkOut: end, workHours: duration.toFixed(2) })
      .where(and(eq(attendances.id, id), sql`date_trunc('milliseconds', ${attendances.checkIn}) = ${checkIn.toISOString()}::timestamptz`,
        sql`date_trunc('milliseconds', ${attendances.checkOut}) = ${checkOut.toISOString()}::timestamptz`)).returning(ATTENDANCE_ID_SELECT));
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

  const updates: Record<string, unknown> = {};

  if (data.check_out) {
    const checkOutTime = new Date();
    updates.checkOut = checkOutTime;
    const ip = getClientIp(c);
    updates.checkoutIp = isIP(ip) ? ip : null;
    updates.checkoutGps = data.gps ? `${data.gps.latitude},${data.gps.longitude}` : null;

    // Calculate work hours if check_in exists
    if (existing.checkIn) {
      const diffMs = checkOutTime.getTime() - new Date(existing.checkIn).getTime();
      const hours = Math.round((diffMs / (1000 * 60 * 60)) * 100) / 100;
      if (hours < 0 || hours > 24) return c.json({ success: false, error: '工時超出單日範圍，請申請補打卡' }, 400);
      updates.workHours = hours.toString();
    }
  }

  if (Object.keys(updates).length > 0) {
    const [updated] = await db.transaction(async tx => tx
      .update(attendances)
      .set(updates)
      .where(and(eq(attendances.id, id), data.check_out ? isNull(attendances.checkOut) : undefined))
      .returning(ATTENDANCE_ID_SELECT));
    if (!updated) return c.json({ success: false, error: '考勤記錄已變更' }, 409);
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
  await db.transaction(async tx => tx.delete(attendances).where(eq(attendances.id, id)));

  return c.json({ success: true, message: '考勤記錄已刪除' });
});

export default app;
