import { attendanceTiming } from '../services/attendance-timing.js';
import { invalidStaffBranch, getStaffBranchIds } from '../middleware/staff-scope.js';
import { invalidateAuthChecks } from '../services/auth-cache.js';
import { addMonths, localToday } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, salaryRecords, promotionRecords, employees, jobTitles, branches } from '../db/index.js';
import { eq, ne, and, desc, sql, inArray } from 'drizzle-orm';
import { authMiddleware, requireAuth, requireTenant, requireRole } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';
import { generateExcel, generateCsv, payrollColumns, translateStatus } from '../services/export.js';

// =============================================================================
// HR PAYROLL ROUTES
// =============================================================================
// Every payroll row is scoped to the caller's tenant through its branch
// (getTenantBranchIds). inArray(col, []) renders as false, so a tenant without
// branches matches nothing.

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

function payrollWindow() {
  const today = localToday();
  return { first: addMonths(today, -2).slice(0, 7), last: today.slice(0, 7) };
}

function validPayroll() {
  const { first, last } = payrollWindow();
  return sql`${salaryRecords.netSalary} >= 0 AND ${salaryRecords.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
    AND ${salaryRecords.period} BETWEEN ${first} AND ${last}`;
}

// Monthly salary -> hourly rate (Taiwan Labor Standards Act: 30 days x 8 hours)
const MONTHLY_WORK_HOURS = 240;

function hourlyRateFor(baseSalary: number): number {
  return Math.round((baseSalary / MONTHLY_WORK_HOURS) * 100) / 100;
}

const EMPLOYEE_ID_SELECT = { id: employees.id };
const JOB_TITLE_ID_SELECT = { id: jobTitles.id };

function tenantEmployeeIds(branchIds: string[]) {
  return db.select(EMPLOYEE_ID_SELECT).from(employees).where(inArray(employees.branchId, branchIds));
}

const COUNT_SELECT = { count: sql<number>`count(*)` };

const PROMOTION_RECORD_RETURNING = {
  id: promotionRecords.id,
  employeeId: promotionRecords.employeeId,
  type: promotionRecords.type,
  fromJobTitleId: promotionRecords.fromJobTitleId,
  toJobTitleId: promotionRecords.toJobTitleId,
  fromBranchId: promotionRecords.fromBranchId,
  toBranchId: promotionRecords.toBranchId,
  effectiveDate: promotionRecords.effectiveDate,
  newBaseSalary: promotionRecords.newBaseSalary,
  reason: promotionRecords.reason,
  createdBy: promotionRecords.createdBy,
  createdAt: promotionRecords.createdAt,
  tenantId: promotionRecords.tenantId,
};

const SALARY_RECORD_LIST_SELECT = {
  id: salaryRecords.id,
  employeeId: salaryRecords.employeeId,
  period: salaryRecords.period,
  baseSalary: salaryRecords.baseSalary,
  overtimeHours: salaryRecords.overtimeHours,
  overtimePay: salaryRecords.overtimePay,
  overtimeRate: salaryRecords.overtimeRate,
  commission: salaryRecords.commission,
  bonus: salaryRecords.bonus,
  deductions: salaryRecords.deductions,
  netSalary: salaryRecords.netSalary,
  hourlyRate: salaryRecords.hourlyRate,
  workDays: salaryRecords.workDays,
  leaveDays: salaryRecords.leaveDays,
  notes: salaryRecords.notes,
  status: salaryRecords.status,
  approvedBy: salaryRecords.approvedBy,
  approvedAt: salaryRecords.approvedAt,
  paidAt: salaryRecords.paidAt,
  createdAt: salaryRecords.createdAt,
  employeeName: employees.fullName,
  employeeCode: employees.employeeCode,
  branchName: branches.name,
  jobTitleName: jobTitles.name,
};

const SALARY_RECORD_BY_ID_SELECT = {
  id: salaryRecords.id,
  employeeId: salaryRecords.employeeId,
  period: salaryRecords.period,
  baseSalary: salaryRecords.baseSalary,
  overtimeHours: salaryRecords.overtimeHours,
  overtimePay: salaryRecords.overtimePay,
  overtimeRate: salaryRecords.overtimeRate,
  commission: salaryRecords.commission,
  bonus: salaryRecords.bonus,
  deductions: salaryRecords.deductions,
  netSalary: salaryRecords.netSalary,
  hourlyRate: salaryRecords.hourlyRate,
  workDays: salaryRecords.workDays,
  leaveDays: salaryRecords.leaveDays,
  notes: salaryRecords.notes,
  status: salaryRecords.status,
  approvedBy: salaryRecords.approvedBy,
  approvedAt: salaryRecords.approvedAt,
  paidAt: salaryRecords.paidAt,
  createdAt: salaryRecords.createdAt,
  employeeName: employees.fullName,
  employeeCode: employees.employeeCode,
  branchId: salaryRecords.branchId,
  branchName: branches.name,
  jobTitleName: jobTitles.name,
};

const EMPLOYEE_GENERATE_SELECT = {
  id: employees.id,
  branchId: employees.branchId,
  basicSalary: employees.basicSalary,
};

const SALARY_RECORD_ID_SELECT = {
  id: salaryRecords.id,
};

const SALARY_RECORD_UPDATE_SELECT = {
  employeeId: salaryRecords.employeeId,
  overtimePay: salaryRecords.overtimePay,
  overtimeRate: salaryRecords.overtimeRate,
  id: salaryRecords.id,
  status: salaryRecords.status,
  baseSalary: salaryRecords.baseSalary,
  overtimeHours: salaryRecords.overtimeHours,
  hourlyRate: salaryRecords.hourlyRate,
  commission: salaryRecords.commission,
  bonus: salaryRecords.bonus,
  deductions: salaryRecords.deductions,
};

const SALARY_RECORD_EXPORT_SELECT = {
  workDays: salaryRecords.workDays,
  leaveDays: salaryRecords.leaveDays,
  id: salaryRecords.id,
  employeeId: salaryRecords.employeeId,
  period: salaryRecords.period,
  baseSalary: salaryRecords.baseSalary,
  overtimeHours: salaryRecords.overtimeHours,
  overtimePay: salaryRecords.overtimePay,
  overtimeRate: salaryRecords.overtimeRate,
  commission: salaryRecords.commission,
  bonus: salaryRecords.bonus,
  deductions: salaryRecords.deductions,
  netSalary: salaryRecords.netSalary,
  status: salaryRecords.status,
  employeeName: employees.fullName,
  employeeCode: employees.employeeCode,
  branchName: branches.name,
  jobTitleName: jobTitles.name,
};

const PROMOTION_RECORD_LIST_SELECT = {
  id: promotionRecords.id,
  employeeId: promotionRecords.employeeId,
  type: promotionRecords.type,
  fromJobTitleId: promotionRecords.fromJobTitleId,
  toJobTitleId: promotionRecords.toJobTitleId,
  fromBranchId: promotionRecords.fromBranchId,
  toBranchId: promotionRecords.toBranchId,
  effectiveDate: promotionRecords.effectiveDate,
  newBaseSalary: promotionRecords.newBaseSalary,
  reason: promotionRecords.reason,
  createdAt: promotionRecords.createdAt,
  employeeName: employees.fullName,
  employeeCode: employees.employeeCode,
};

const EMPLOYEE_PROMOTION_SELECT = {
  jobTitleId: employees.jobTitleId,
  branchId: employees.branchId,
};

// Salary data is not for every staff member: reading needs a manager, and
// anything that creates, changes, approves or pays a salary (or a promotion,
// which changes salary) needs an admin - the same split as branches/employees
// (writes: super_admin/admin/manager, deletes and money: super_admin/admin).
const HR_READ_ROLES = ['super_admin', 'admin', 'hr', 'manager'];
const HR_ADMIN_ROLES = ['super_admin', 'admin', 'hr'];

app.use('*', authMiddleware, requireAuth, requireTenant, requireRole(...HR_READ_ROLES));

// -----------------------------------------------------------------------------
// GET /api/payroll/salary-records - List Salary Records
// -----------------------------------------------------------------------------

app.get('/salary-records', async (c) => {
  const { employee_id, period, status, branch_id, limit = '20', offset = '0' } = c.req.query();
  const branchIds = await getStaffBranchIds(c);

  if (branch_id && !branchIds.includes(branch_id.toLowerCase())) return invalidStaffBranch(c);
  const conditions = [inArray(salaryRecords.branchId, branchIds)];
  if (employee_id) conditions.push(eq(salaryRecords.employeeId, employee_id));
  if (period) conditions.push(eq(salaryRecords.period, period));
  if (status) conditions.push(eq(salaryRecords.status, status as 'PENDING' | 'APPROVED' | 'PAID'));
  if (branch_id) conditions.push(eq(salaryRecords.branchId, branch_id));

  const [records, countResult] = await Promise.all([
    db
      .select(SALARY_RECORD_LIST_SELECT)
      .from(salaryRecords)
      .innerJoin(employees, eq(salaryRecords.employeeId, employees.id))
      .innerJoin(branches, eq(salaryRecords.branchId, branches.id))
      .leftJoin(jobTitles, eq(employees.jobTitleId, jobTitles.id))
      .where(and(...conditions))
      .orderBy(desc(salaryRecords.period), desc(salaryRecords.createdAt))
      .limit(parseInt(limit))
      .offset(parseInt(offset)),
    db
      .select(COUNT_SELECT)
      .from(salaryRecords)
      .where(and(...conditions)),
  ]);

  const formattedRecords = records.map(r => ({
    id: r.id,
    employee_id: r.employeeId,
    employee: {
      id: r.employeeId,
      full_name: r.employeeName,
      employee_code: r.employeeCode,
      job_title: r.jobTitleName ? { name: r.jobTitleName } : null,
      branch: { name: r.branchName },
    },
    period: r.period,
    base_salary: parseFloat(r.baseSalary),
    overtime_hours: parseFloat(r.overtimeHours || '0'),
    overtime_rate: r.overtimeRate === null ? null : Number(r.overtimeRate),
    overtime_pay: parseFloat(r.overtimePay || '0'),
    commission: parseFloat(r.commission || '0'),
    bonus: parseFloat(r.bonus || '0'),
    deductions: parseFloat(r.deductions || '0'),
    net_salary: parseFloat(r.netSalary),
    hourly_rate: r.hourlyRate ? parseFloat(r.hourlyRate) : null,
    work_days: r.workDays || 0,
    leave_days: r.leaveDays,
    notes: r.notes,
    status: r.status,
    approved_by: r.approvedBy,
    approved_at: r.approvedAt?.toISOString() || null,
    paid_at: r.paidAt?.toISOString() || null,
    date_created: r.createdAt?.toISOString() || null,
  }));

  return c.json({
    success: true,
    data: formattedRecords,
    meta: { total: Number(countResult[0]?.count || 0) },
  });
});

// -----------------------------------------------------------------------------
// GET /api/payroll/salary-records/:id - Get Single Salary Record
// -----------------------------------------------------------------------------

function previousPeriod(period: string): string {
  const [y, m] = period.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

app.get('/salary-records/:id', async (c) => {
  const id = c.req.param('id');
  const branchIds = await getStaffBranchIds(c);

  const [record] = await db
    .select(SALARY_RECORD_BY_ID_SELECT)
    .from(salaryRecords)
    .innerJoin(employees, eq(salaryRecords.employeeId, employees.id))
    .innerJoin(branches, eq(salaryRecords.branchId, branches.id))
    .leftJoin(jobTitles, and(eq(employees.jobTitleId, jobTitles.id), eq(jobTitles.tenantId, c.get('tenantId')!)))
    .where(and(eq(salaryRecords.id, id), inArray(salaryRecords.branchId, branchIds)))
    .limit(1);

  if (!record) {
    return c.json({ success: false, error: '找不到薪資記錄' }, 404);
  }

  const prevPeriod = previousPeriod(record.period);
  const [prev] = await db
    .select({ netSalary: salaryRecords.netSalary })
    .from(salaryRecords)
    .where(and(eq(salaryRecords.employeeId, record.employeeId), eq(salaryRecords.period, prevPeriod), inArray(salaryRecords.branchId, branchIds)))
    .limit(1);
  const prevNet = prev ? parseFloat(prev.netSalary) : null;
  const netSalary = parseFloat(record.netSalary);

  return c.json({
    success: true,
    data: {
      id: record.id,
      employee_id: record.employeeId,
      previous_period: prev ? prevPeriod : null,
      previous_net_salary: prevNet,
      net_salary_diff: prevNet === null ? null : Math.round((netSalary - prevNet) * 100) / 100,
      employee: {
        id: record.employeeId,
        full_name: record.employeeName,
        employee_code: record.employeeCode,
        job_title: record.jobTitleName,
      },
      branch_id: record.branchId,
      branch_name: record.branchName,
      job_title: record.jobTitleName,
      period: record.period,
      base_salary: parseFloat(record.baseSalary),
      overtime_hours: parseFloat(record.overtimeHours || '0'),
      overtime_rate: record.overtimeRate === null ? null : Number(record.overtimeRate),
      overtime_pay: parseFloat(record.overtimePay || '0'),
      commission: parseFloat(record.commission || '0'),
      bonus: parseFloat(record.bonus || '0'),
      deductions: parseFloat(record.deductions || '0'),
      net_salary: parseFloat(record.netSalary),
      hourly_rate: record.hourlyRate ? parseFloat(record.hourlyRate) : null,
      work_days: record.workDays || 0,
      leave_days: record.leaveDays,
      notes: record.notes,
      status: record.status,
      approved_by: record.approvedBy,
      approved_at: record.approvedAt?.toISOString() || null,
      paid_at: record.paidAt?.toISOString() || null,
      date_created: record.createdAt?.toISOString() || null,
    },
  });
});

// -----------------------------------------------------------------------------
// POST /api/payroll/generate - Generate Salary Records for Period
// -----------------------------------------------------------------------------

const generateSchema = z.object({
  overtime_rate: z.number().nonnegative().max(999999.99).multipleOf(0.01).optional(),
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Period must be YYYY-MM format'),
  branch_id: z.string().uuid().optional(),
  employee_ids: z.array(z.string().uuid()).optional(),
});

app.post('/generate', zValidator('json', generateSchema), async (c) => {
  const { period, branch_id, employee_ids, overtime_rate } = c.req.valid('json');
  const { first, last } = payrollWindow();
  if (period < first || period > last) return c.json({ success: false, error: '薪資期別限當月與前兩個月' }, 400);
  const tenantId = c.get('tenantId')!;
  const branchIds = await getStaffBranchIds(c);

  if (branch_id && !branchIds.includes(branch_id)) {
    return invalidStaffBranch(c);
  }

  // Get employees to generate records for: never outside the caller's tenant
  const conditions = [eq(employees.status, 'ACTIVE'), inArray(employees.branchId, branchIds)];
  if (branch_id) conditions.push(eq(employees.branchId, branch_id));
  if (employee_ids && employee_ids.length > 0) {
    const requestedIds = [...new Set(employee_ids)];
    const owned = await db
      .select(EMPLOYEE_ID_SELECT)
      .from(employees)
      .where(and(inArray(employees.id, requestedIds), inArray(employees.branchId, branchIds)));
    if (owned.length !== requestedIds.length) {
      return c.json({ success: false, error: '無效的員工' }, c.get('user')!.role === 'manager' ? 404 : 400);
    }
    conditions.push(inArray(employees.id, requestedIds));
  }

  const start = sql`${period + '-01'}::date`;
  const end = sql`(${start} + interval '1 month')::date`;
  const day = sql`(punch.check_in AT TIME ZONE 'Asia/Taipei')::date`;
  const employeeList = await db
    .select({
      ...EMPLOYEE_GENERATE_SELECT,
      attendance: sql<{ days: number; overtime: number }>`(SELECT json_build_object(
        'days',count(DISTINCT ${day}),'overtime',coalesce(sum(t.overtime),0))
        FROM attendances punch LEFT JOIN LATERAL (${attendanceTiming(sql`punch.employee_id`, sql`punch.branch_id`, day, sql`punch.check_in`, sql`punch.check_out`)}) t ON true
        WHERE punch.employee_id=employees.id AND ${day}>=${start} AND ${day}<${end})`,
      leaveDays: sql<Record<string, number>>`(SELECT coalesce(jsonb_object_agg(lower(leave_type), days), '{}'::jsonb) FROM (
        SELECT r.leave_type,sum(CASE WHEN r.is_half_day THEN 0.5 ELSE
          least((r.end_date AT TIME ZONE 'Asia/Taipei')::date, ${end}-1) -
          greatest((r.start_date AT TIME ZONE 'Asia/Taipei')::date, ${start}) + 1 END) AS days
        FROM leave_requests r WHERE r.employee_id=employees.id AND r.leave_status='APPROVED'
          AND (r.start_date AT TIME ZONE 'Asia/Taipei')::date<${end} AND (r.end_date AT TIME ZONE 'Asia/Taipei')::date>=${start}
        GROUP BY r.leave_type) totals)`,
    })
    .from(employees)
    .where(and(...conditions));

  if (!employeeList.length) {
    return c.json({ success: true, data: { generated: 0, recalculated: 0, skipped: 0 } });
  }

  const actorId = c.get('user')!.employeeId;
  if (overtime_rate !== undefined && actorId && employee_ids?.includes(actorId)) {
    return c.json({ success: false, error: '不可設定自己的加班費率' }, 403);
  }
  const eligible = employeeList.filter(emp => overtime_rate === undefined || emp.id !== actorId);
  const skippedSelf = employeeList.length - eligible.length;
  if (!eligible.length) return c.json({ success: true, data: { generated: 0, recalculated: 0, skipped: skippedSelf } });
  const rows = eligible.map(emp => {
    const baseSalary = Number(emp.basicSalary);
    const hours = emp.attendance.overtime;
    const payCents = Math.round(Math.round(hours * 100) * Math.round((overtime_rate ?? 0) * 100) / 100);
    return {
      employeeId: emp.id, branchId: emp.branchId, tenantId, period, baseSalary: baseSalary.toString(),
      hourlyRate: hourlyRateFor(baseSalary).toString(), workDays: emp.attendance.days, leaveDays: emp.leaveDays,
      overtimeHours: hours.toString(), overtimeRate: overtime_rate?.toString(), overtimePay: (payCents / 100).toFixed(2),
      netSalary: ((Math.round(baseSalary * 100) + payCents) / 100).toFixed(2),
    };
  }).sort((a, b) => a.employeeId.localeCompare(b.employeeId));
  if (rows.some(row => Number(row.baseSalary) < 0 || Number(row.netSalary) > 9_999_999_999.99 || Number(row.overtimeHours) > 9999.99)) {
    return c.json({ success: false, error: '薪資或加班時數超出可記錄範圍' }, 400);
  }

  try {
    const result = await db.transaction(async tx => {
      const inserted = await tx.insert(salaryRecords).values(rows).onConflictDoNothing()
        .returning({ id: salaryRecords.employeeId });
      const created = new Set(inserted.map(r => r.id));
      const existing = rows.filter(r => !created.has(r.employeeId));
      if (!existing.length) return { generated: inserted.length, recalculated: 0, skipped: skippedSelf };

      // A supplied rate replaces the draft's rate. Manually entered lump sums survive when neither provides a rate.
      const rate = sql`coalesce(excluded.overtime_rate, ${salaryRecords.overtimeRate})`;
      const overtimePay = sql`coalesce(round(excluded.overtime_hours * ${rate}, 2), ${salaryRecords.overtimePay}, 0)`;
      const refreshed = await tx.insert(salaryRecords).values(existing).onConflictDoUpdate({
        target: [salaryRecords.employeeId, salaryRecords.period],
        set: {
          overtimeRate: rate, overtimePay, overtimeHours: sql`excluded.overtime_hours`,
          workDays: sql`excluded.work_days`, leaveDays: sql`excluded.leave_days`, updatedAt: new Date(),
          netSalary: sql`${salaryRecords.baseSalary} + ${overtimePay} + coalesce(${salaryRecords.commission},0)
            + coalesce(${salaryRecords.bonus},0) - coalesce(${salaryRecords.deductions},0)`,
        },
        setWhere: and(eq(salaryRecords.status, 'PENDING'), inArray(salaryRecords.branchId, branchIds)),
      }).returning({ netSalary: salaryRecords.netSalary });
      if (refreshed.some(row => Number(row.netSalary) < 0)) throw new RangeError('重算後實領薪資為負，請先核對扣款');
      return { generated: inserted.length, recalculated: refreshed.length, skipped: skippedSelf + existing.length - refreshed.length };
    });
    return c.json({ success: true, data: result });
  } catch (error) {
    if (error instanceof RangeError) return c.json({ success: false, error: error.message }, 400);
    if (error instanceof Error && (error.cause as { code?: string } | undefined)?.code === '22003') {
      return c.json({ success: false, error: '重算後的薪資超出可記錄範圍' }, 400);
    }
    throw error;
  }
});

// -----------------------------------------------------------------------------
// PATCH /api/payroll/salary-records/:id - Update Salary Record
// -----------------------------------------------------------------------------

const payrollAmount = z.number().nonnegative().max(9_999_999_999.99).multipleOf(0.01);
const updateSchema = z.object({
  overtime_hours: z.number().nonnegative().max(9999.99).multipleOf(0.01).optional(),
  overtime_pay: payrollAmount.optional(),
  commission: payrollAmount.optional(),
  bonus: payrollAmount.optional(),
  deductions: payrollAmount.optional(),
  notes: z.string().optional(),
});

app.patch('/salary-records/:id', zValidator('json', updateSchema), async (c) => {
  const id = c.req.param('id');
  const updates = c.req.valid('json');
  const branchIds = await getStaffBranchIds(c);
  const scoped = and(eq(salaryRecords.id, id), inArray(salaryRecords.branchId, branchIds));

  return db.transaction(async tx => {
    // Get current record
    const [record] = await tx
      .select(SALARY_RECORD_UPDATE_SELECT)
      .from(salaryRecords)
      .where(scoped)
      .limit(1).for('update');

    if (!record) {
      return c.json({ success: false, error: '找不到薪資記錄' }, 404);
    }

    if (record.employeeId === c.get('user')!.employeeId) return c.json({ success: false, error: '不可調整自己的薪資' }, 403);
    if (record.status !== 'PENDING') {
      return c.json({ success: false, error: '僅待核准的薪資可修改' }, 400);
    }

    // Calculate new net salary
    const baseSalary = parseFloat(record.baseSalary);
    const overtimeHours = updates.overtime_hours ?? parseFloat(record.overtimeHours || '0');
    // Records generated before hourlyRate was stored fall back to the derived rate
    const hourlyRate = record.hourlyRate !== null ? parseFloat(record.hourlyRate) : hourlyRateFor(baseSalary);
    if (overtimeHours !== Number(record.overtimeHours) && updates.overtime_pay === undefined) {
      return c.json({ success: false, error: '調整加班時數時，請一併填寫核算後的加班費' }, 400);
    }
    const overtimePay = updates.overtime_pay ?? Number(record.overtimePay);
    const commission = updates.commission ?? parseFloat(record.commission || '0');
    const bonus = updates.bonus ?? parseFloat(record.bonus || '0');
    const deductions = updates.deductions ?? parseFloat(record.deductions || '0');
    const netSalary = baseSalary + overtimePay + commission + bonus - deductions;

    if (!Number.isFinite(netSalary) || netSalary < 0 || netSalary > 9_999_999_999.99 || overtimePay > 9_999_999_999.99) return c.json({ success: false, error: '實領薪資金額無效' }, 400);

    const [updated] = await tx
      .update(salaryRecords)
      .set({
        overtimeHours: overtimeHours.toString(),
        hourlyRate: hourlyRate.toString(),
        overtimePay: overtimePay.toString(),
        // An explicit change of amount or hours makes this a manual adjustment.
        ...(overtimePay !== Number(record.overtimePay) || overtimeHours !== Number(record.overtimeHours) ? { overtimeRate: null } : {}),
        commission: commission.toString(),
        bonus: bonus.toString(),
        deductions: deductions.toString(),
        netSalary: netSalary.toString(),
        notes: updates.notes,
        updatedAt: new Date(),
      })
      .where(and(scoped, eq(salaryRecords.status, 'PENDING')))
      .returning(SALARY_RECORD_ID_SELECT);

    if (!updated) return c.json({ success: false, error: '僅待核准的薪資可修改' }, 400);

    return c.json({ success: true, message: '薪資記錄已更新' });
  });
});

// -----------------------------------------------------------------------------
// POST /api/payroll/salary-records/:id/approve - Approve Salary Record
// -----------------------------------------------------------------------------

app.post('/salary-records/:id/approve', requireRole(...HR_ADMIN_ROLES), async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const branchIds = await getStaffBranchIds(c);

  // Fast-path atomic update if in PENDING status
  const [approved] = await db
    .update(salaryRecords)
    .set({
      status: 'APPROVED',
      approvedBy: user?.employeeId || null,
      approvedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(salaryRecords.id, id),
        eq(salaryRecords.status, 'PENDING'),
        validPayroll(),
        user?.employeeId ? ne(salaryRecords.employeeId, user.employeeId) : undefined,
        inArray(salaryRecords.branchId, branchIds)
      )
    )
    .returning(SALARY_RECORD_ID_SELECT);

  if (approved) {
    return c.json({ success: true, message: '薪資已核准' });
  }

  // Fallback to distinguish between 404 and 400
  const [record] = await db
    .select({ employeeId: salaryRecords.employeeId })
    .from(salaryRecords)
    .where(and(eq(salaryRecords.id, id), inArray(salaryRecords.branchId, branchIds)))
    .limit(1);

  if (!record) {
    return c.json({ success: false, error: '找不到薪資記錄' }, 404);
  }

  if (record.employeeId === user?.employeeId) return c.json({ success: false, error: '不能核准自己的薪資' }, 403);
  return c.json({ success: false, error: '此記錄無法核准' }, 400);
});

// -----------------------------------------------------------------------------
// POST /api/payroll/batch-approve - Batch Approve
// -----------------------------------------------------------------------------

const batchApproveSchema = z.object({
  ids: z.array(z.string().uuid()),
});

app.post('/batch-approve', requireRole(...HR_ADMIN_ROLES), zValidator('json', batchApproveSchema), async (c) => {
  const { ids } = c.req.valid('json');
  const user = c.get('user');
  const branchIds = await getStaffBranchIds(c);

  const approved = await db
    .update(salaryRecords)
    .set({
      status: 'APPROVED',
      approvedBy: user?.employeeId || null,
      approvedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        inArray(salaryRecords.id, ids),
        eq(salaryRecords.status, 'PENDING'),
        validPayroll(),
        user?.employeeId ? ne(salaryRecords.employeeId, user.employeeId) : undefined,
        inArray(salaryRecords.branchId, branchIds)
      )
    )
    .returning(SALARY_RECORD_ID_SELECT);

  return c.json({
    success: true,
    data: { approved_count: approved.length },
  });
});

// -----------------------------------------------------------------------------
// POST /api/payroll/salary-records/:id/pay - Mark as Paid
// -----------------------------------------------------------------------------

app.post('/salary-records/:id/pay', requireRole('super_admin', 'admin'), async (c) => {
  const id = c.req.param('id');
  const branchIds = await getStaffBranchIds(c);

  // Fast-path atomic update if in APPROVED status
  const [paid] = await db
    .update(salaryRecords)
    .set({
      status: 'PAID',
      paidAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(salaryRecords.id, id),
        eq(salaryRecords.status, 'APPROVED'),
        validPayroll(),
        inArray(salaryRecords.branchId, branchIds)
      )
    )
    .returning(SALARY_RECORD_ID_SELECT);

  if (paid) {
    return c.json({ success: true, message: '已標記為已發放' });
  }

  // Fallback to distinguish between 404 and 400
  const [record] = await db
    .select(SALARY_RECORD_ID_SELECT)
    .from(salaryRecords)
    .where(and(eq(salaryRecords.id, id), inArray(salaryRecords.branchId, branchIds)))
    .limit(1);

  if (!record) {
    return c.json({ success: false, error: '找不到薪資記錄' }, 404);
  }

  return c.json({ success: false, error: '只能標記已核准的記錄為已發放' }, 400);
});

// -----------------------------------------------------------------------------
// GET /api/payroll/export - Export Salary Records
// -----------------------------------------------------------------------------

app.get('/export', async (c) => {
  const { period, branch_id, status, format = 'csv' } = c.req.query();
  const branchIds = await getStaffBranchIds(c);

  if (branch_id && !branchIds.includes(branch_id.toLowerCase())) return invalidStaffBranch(c);
  const conditions = [inArray(salaryRecords.branchId, branchIds)];
  if (period) conditions.push(eq(salaryRecords.period, period));
  if (status) conditions.push(eq(salaryRecords.status, status as 'PENDING' | 'APPROVED' | 'PAID'));
  if (branch_id) conditions.push(eq(salaryRecords.branchId, branch_id));

  const records = await db
    .select(SALARY_RECORD_EXPORT_SELECT)
    .from(salaryRecords)
    .innerJoin(employees, eq(salaryRecords.employeeId, employees.id))
    .innerJoin(branches, eq(salaryRecords.branchId, branches.id))
    .leftJoin(jobTitles, eq(employees.jobTitleId, jobTitles.id))
    .where(and(...conditions))
    .orderBy(desc(salaryRecords.period), desc(salaryRecords.createdAt));

  // Transform data for export
  const exportData = records.map(r => ({
    workDays: r.workDays,
    leaveDays: r.leaveDays,
    employeeCode: r.employeeCode || '',
    employeeName: r.employeeName || '',
    jobTitle: r.jobTitleName || '',
    branchName: r.branchName || '',
    period: r.period,
    baseSalary: parseFloat(r.baseSalary),
    overtimeHours: parseFloat(r.overtimeHours || '0'),
    overtimePay: parseFloat(r.overtimePay || '0'),
    commission: parseFloat(r.commission || '0'),
    bonus: parseFloat(r.bonus || '0'),
    deductions: parseFloat(r.deductions || '0'),
    netSalary: parseFloat(r.netSalary),
    status: translateStatus(r.status),
  }));

  const filename = `薪資記錄_${period || localToday()}`;

  if (format === 'xlsx' || format === 'excel') {
    const result = await generateExcel(payrollColumns, exportData, '薪資記錄');
    if (!result.success || !result.buffer) {
      return c.json({ success: false, error: result.error || '匯出失敗' }, 500);
    }
    return new Response(result.buffer, {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}.xlsx"`,
      },
    });
  }

  // Default: CSV
  const result = generateCsv(payrollColumns, exportData);
  if (!result.success || !result.buffer) {
    return c.json({ success: false, error: result.error || '匯出失敗' }, 500);
  }
  return new Response(result.buffer, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}.csv"`,
    },
  });
});

// -----------------------------------------------------------------------------
// GET /api/payroll/promotions - List Promotion Records
// -----------------------------------------------------------------------------

app.get('/promotions', async (c) => {
  const { employee_id, type, limit = '20', offset = '0' } = c.req.query();
  const branchIds = await getStaffBranchIds(c);

  const conditions = [inArray(promotionRecords.employeeId, tenantEmployeeIds(branchIds))];
  if (employee_id) conditions.push(eq(promotionRecords.employeeId, employee_id));
  if (type) conditions.push(eq(promotionRecords.type, type as 'PROMOTION' | 'TRANSFER' | 'DEMOTION'));

  const [records, countResult] = await Promise.all([
    db
      .select(PROMOTION_RECORD_LIST_SELECT)
      .from(promotionRecords)
      .innerJoin(employees, eq(promotionRecords.employeeId, employees.id))
      .where(and(...conditions))
      .orderBy(desc(promotionRecords.effectiveDate))
      .limit(parseInt(limit))
      .offset(parseInt(offset)),
    db
      .select(COUNT_SELECT)
      .from(promotionRecords)
      .where(and(...conditions)),
  ]);

  return c.json({
    success: true,
    data: records.map(r => ({
      id: r.id,
      employee_id: r.employeeId,
      employee: {
        id: r.employeeId,
        full_name: r.employeeName,
        employee_code: r.employeeCode,
      },
      type: r.type,
      from_job_title_id: r.fromJobTitleId,
      to_job_title_id: r.toJobTitleId,
      from_branch_id: r.fromBranchId,
      to_branch_id: r.toBranchId,
      effective_date: r.effectiveDate,
      new_base_salary: c.get('user')?.role === 'manager' ? null : r.newBaseSalary ? parseFloat(r.newBaseSalary) : null,
      reason: r.reason,
      date_created: r.createdAt?.toISOString() || null,
    })),
    meta: { total: Number(countResult[0]?.count || 0) },
  });
});

// -----------------------------------------------------------------------------
// POST /api/payroll/promotions - Create Promotion Record
// -----------------------------------------------------------------------------

const promotionSchema = z.object({
  employee_id: z.string().uuid(),
  type: z.enum(['PROMOTION', 'TRANSFER', 'DEMOTION']),
  effective_date: z.string(),
  to_job_title_id: z.string().uuid().optional(),
  to_branch_id: z.string().uuid().optional(),
  new_base_salary: z.number().nonnegative().nullable().optional(),
  reason: z.string().optional(),
});

app.post('/promotions', requireRole(...HR_ADMIN_ROLES), zValidator('json', promotionSchema), async (c) => {
  const data = c.req.valid('json');
  const user = c.get('user');
  if (data.to_job_title_id && user?.role !== 'admin') {
    return c.json({ success: false, error: '無權限變更此職稱' }, 403);
  }
  const tenantId = c.get('tenantId')!;
  const branchIds = await getStaffBranchIds(c);

  // Get current employee data
  const [employee] = await db
    .select(EMPLOYEE_PROMOTION_SELECT)
    .from(employees)
    .where(and(eq(employees.id, data.employee_id), inArray(employees.branchId, branchIds)))
    .limit(1);

  if (!employee) {
    return c.json({ success: false, error: '找不到員工' }, 404);
  }

  if (data.to_branch_id && !branchIds.includes(data.to_branch_id)) {
    return invalidStaffBranch(c);
  }

  if (data.to_job_title_id) {
    const [jobTitle] = await db
      .select(JOB_TITLE_ID_SELECT)
      .from(jobTitles)
      .where(and(eq(jobTitles.id, data.to_job_title_id), eq(jobTitles.tenantId, tenantId)))
      .limit(1);
    if (!jobTitle) {
      return c.json({ success: false, error: '無效的職稱' }, 400);
    }
    if (data.employee_id.toLowerCase() === user?.employeeId) return c.json({ success: false, error: '不可修改自己的職稱' }, 403);
  }

  // Create promotion record
  const [record] = await db
    .insert(promotionRecords)
    .values({
      employeeId: data.employee_id,
      type: data.type,
      fromJobTitleId: employee.jobTitleId,
      toJobTitleId: data.to_job_title_id,
      fromBranchId: employee.branchId,
      toBranchId: data.to_branch_id,
      effectiveDate: data.effective_date,
      newBaseSalary: data.new_base_salary?.toString(),
      reason: data.reason,
      createdBy: user?.employeeId,
      tenantId,
    })
    .returning(PROMOTION_RECORD_RETURNING);

  // Update employee if changes are effective today or earlier
  const today = localToday();
  if (data.effective_date <= today) {
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (data.to_job_title_id) updates.jobTitleId = data.to_job_title_id;
    if (data.to_branch_id) updates.branchId = data.to_branch_id;
    if (data.new_base_salary != null) updates.basicSalary = data.new_base_salary.toString();

    await db.update(employees).set(updates).where(eq(employees.id, data.employee_id));
    if (data.to_job_title_id) await invalidateAuthChecks();
  }

  return c.json({ success: true, data: record });
});

export default app;
