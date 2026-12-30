import { baseSalaryFor, basicSalaryAt, resignedOn } from '../services/payroll-base.js';
import { getSystemSettings } from '../services/system-settings.js';
import { recordExport } from '../services/audit-context.js';
import { attendanceTiming } from '../services/attendance-timing.js';
import { invalidStaffBranch, getStaffBranchIds } from '../middleware/staff-scope.js';
import { applyDuePromotions } from '../services/promotions.js';
import { addMonths, localToday } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, salaryRecords, promotionRecords, employees, jobTitles, branches } from '../db/index.js';
import { eq, ne, and, or, desc, sql, inArray, notInArray } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { DbTransaction } from '../services/contract-payment.js';
import { salaryLevelCap, employeesAboveLevel, HR_READ_ROLES, payrollScope } from '../services/salary-visibility.js';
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

// Decision 67: approved personal leave (事假) is unpaid at the daily rate of base salary / 30
const PERSONAL_LEAVE_DAILY_DIVISOR = 30;

function personalLeaveDeduction(baseSalary: number, leaveDays: Record<string, number> | null | undefined) {
  return Math.round(baseSalary * (leaveDays?.personal ?? 0) / PERSONAL_LEAVE_DAILY_DIVISOR);
}

// Compare rounded totals. Older slips may have recorded days without charging them.
const personalLeaveDeltaSql = sql`excluded.personal_leave_deduction - coalesce(${salaryRecords.personalLeaveDeduction}, 0)`;

function payrollWindow() {
  const today = localToday();
  return { first: addMonths(today, -2).slice(0, 7), last: today.slice(0, 7) };
}

function validPayroll() {
  const { first, last } = payrollWindow();
  return sql`${salaryRecords.netSalary} >= 0 AND ${salaryRecords.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
    AND ${salaryRecords.period} BETWEEN ${first} AND ${last}`;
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
  paidBy: salaryRecords.paidBy,
  approvedByUserId: salaryRecords.approvedByUserId,
  paidByUserId: salaryRecords.paidByUserId,
  paidAt: salaryRecords.paidAt,
  createdAt: salaryRecords.createdAt,
  employeeName: employees.fullName,
  employeeCode: employees.employeeCode,
  branchName: branches.name,
  jobTitleName: jobTitles.name,
};

const SALARY_RECORD_BY_ID_SELECT = {
  calculatedCommission: salaryRecords.calculatedCommission,
  calculatedBonus: salaryRecords.calculatedBonus,
  commissionCarry: salaryRecords.commissionCarry,
  id: salaryRecords.id,
  employeeId: salaryRecords.employeeId,
  period: salaryRecords.period,
  baseSalary: salaryRecords.baseSalary,
  overtimeHours: salaryRecords.overtimeHours,
  overtimePay: salaryRecords.overtimePay,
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
  paidBy: salaryRecords.paidBy,
  approvedByUserId: salaryRecords.approvedByUserId,
  paidByUserId: salaryRecords.paidByUserId,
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
  id: salaryRecords.id,
  status: salaryRecords.status,
  baseSalary: salaryRecords.baseSalary,
  commission: salaryRecords.commission,
  bonus: salaryRecords.bonus,
  deductions: salaryRecords.deductions,
  manualFields: salaryRecords.manualFields,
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

const HR_ADMIN_ROLES = ['super_admin', 'admin', 'hr'];

app.use('*', authMiddleware, requireAuth, requireTenant, requireRole(...HR_READ_ROLES));

// -----------------------------------------------------------------------------
// GET /api/payroll/salary-records - List Salary Records
// -----------------------------------------------------------------------------

app.get('/salary-records', async (c) => {
  const { employee_id, period, status, branch_id, limit = '20', offset = '0' } = c.req.query();
  const branchIds = await getStaffBranchIds(c);
  const salaryScope = await payrollScope(c.get('user')!, branchIds);

  if (branch_id && !branchIds.includes(branch_id.toLowerCase())) return invalidStaffBranch(c);
  const conditions = [salaryScope];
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
    paid_by: r.paidBy,
    paid_by_user_id: r.paidByUserId,
    approved_by_user_id: r.approvedByUserId,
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
  const salaryScope = await payrollScope(c.get('user')!, branchIds);

  const [record] = await db
    .select(SALARY_RECORD_BY_ID_SELECT)
    .from(salaryRecords)
    .innerJoin(employees, eq(salaryRecords.employeeId, employees.id))
    .innerJoin(branches, eq(salaryRecords.branchId, branches.id))
    .leftJoin(jobTitles, and(eq(employees.jobTitleId, jobTitles.id), eq(jobTitles.tenantId, c.get('tenantId')!)))
    .where(and(eq(salaryRecords.id, id), salaryScope))
    .limit(1);

  if (!record) {
    return c.json({ success: false, error: '找不到薪資記錄' }, 404);
  }

  const prevPeriod = previousPeriod(record.period);
  const [prev] = await db
    .select({ netSalary: salaryRecords.netSalary })
    .from(salaryRecords)
    .where(and(eq(salaryRecords.employeeId, record.employeeId), eq(salaryRecords.period, prevPeriod), salaryScope))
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
      overtime_pay: parseFloat(record.overtimePay || '0'),
      calculated_commission: record.calculatedCommission === null ? null : Number(record.calculatedCommission),
      calculated_bonus: record.calculatedBonus === null ? null : Number(record.calculatedBonus),
      commission_carry: Number(record.commissionCarry),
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
      paid_by: record.paidBy,
      paid_by_user_id: record.paidByUserId,
      approved_by_user_id: record.approvedByUserId,
      paid_at: record.paidAt?.toISOString() || null,
      date_created: record.createdAt?.toISOString() || null,
    },
  });
});

// -----------------------------------------------------------------------------
// POST /api/payroll/generate - Generate Salary Records for Period
// -----------------------------------------------------------------------------

// Decision 80: a month keeps the start date it was first calculated with, like its percent
function commissionStartDate(tenantId: string, period: string, rates: PayrollRates) {
  const current = rates.commissionStartDate ?? localToday().slice(0, 7) + '-01';
  return sql`coalesce((select commission_start_date from salary_records where employee_id=employees.id
    and tenant_id=${tenantId} and period=${period}), ${current}::date)`;
}

/** A pending slip's frozen percent (decision 80). Rate 0 zeroes the stored one, so the audit trail keeps what it was. */
function frozenPercent(slip: SQL) {
  return sql`coalesce(nullif(${slip}.commission_percent, 0), (select (a.old_values->>'commission_percent')::numeric from audit_logs a
    where a.resource_type='salary_records' and a.resource_id=${slip}.id and (a.old_values->>'commission_percent')::numeric > 0
    order by a.created_at desc limit 1))`;
}

// An open posting can age out of the window. Closed months have already settled everything through that month.
function lateMonth(col: SQL, tenantId: string, employee: SQL = sql`employees.id`) {
  return sql`(${col} < ${payrollWindow().first} and ${col} > coalesce((select max(period) from salary_records
    where employee_id=${employee} and tenant_id=${tenantId} and status in ('APPROVED','PAID')), ''))`;
}

function postingMonth(col: SQL, tenantId: string, period: string) {
  return period === payrollWindow().first
    ? sql`case when ${lateMonth(col, tenantId)} then ${period} else ${col} end` : col;
}

// Voiding moves commission_period to the deduction month. Recover the slip that paid it.
function voidedFrom(tenantId: string, receipt: SQL = sql`p.id`) {
  return sql`(select a.old_values->>'commission_period' from audit_logs a
    where a.tenant_id=${tenantId} and a.resource_type='payments' and a.resource_id=${receipt}
      and a.new_values->>'status'='VOIDED' order by a.created_at desc limit 1)`;
}

/**
 * Claw-back cutoff: the start date of the closed slip that paid the receipt, else `startDate`.
 * The paying slip is the posting month's; an open one has not frozen a date yet. The month the money came in only
 * stands in when the posting month is unknown.
 */
function clawbackCutoff(tenantId: string, paidOn: SQL, rated: SQL, startDate: SQL) {
  const paidMonth = sql`to_char(${paidOn} at time zone 'Asia/Taipei','YYYY-MM')`;
  return sql`(coalesce((select s.commission_start_date from salary_records s where s.employee_id=employees.id
    and s.tenant_id=${tenantId} and s.status in ('APPROVED','PAID') and s.period=coalesce(${rated}, ${paidMonth})),
    ${startDate})::timestamp at time zone 'Asia/Taipei')`;
}

// Refund parts: what each deducts in its month, and what a voided refund gives back later. A returned part counts as a
// negative refund after its own, so a receipt's cumulative refund, and a later real one, stay right.
// Ordered by when they were recorded, not dated: a backdated refund must not reprice parts of an approved month.
function clawbackParts(tenantId: string) {
  return sql`(select x.income_id, x.employee_id, x.income_date, v.period, v.amount, v.at, p.created_at, p.id
    from payments p, jsonb_to_recordset(p.commission_clawback) x(income_id uuid, employee_id uuid, period text, amount numeric,
      income_date timestamptz, returned_period text, returned_at timestamptz)
    cross join lateral (values (x.period, x.amount, p.created_at), (x.returned_period, -x.amount, x.returned_at)) v(period, amount, at)
    where p.tenant_id=${tenantId} and p.type='REFUND' and v.period is not null
      and (p.status='COMPLETED' or p.status='VOIDED' and x.returned_period is not null))`;
}

// The month whose slip paid a receipt, also after the receipt itself was voided.
const paidPeriod = (tenantId: string) => sql`coalesce(case when receipt.status='VOIDED' then ${voidedFrom(tenantId, sql`receipt.id`)} end, receipt.commission_period)`;

/** Commission posted to `period` for the employee: a receipt (while the rate is set), a void or a claw-back */
function commissionActivity(tenantId: string, period: string, rates: PayrollRates) {
  const startDate = commissionStartDate(tenantId, period, rates);
  const cutoff = sql`(${startDate}::timestamp at time zone 'Asia/Taipei')`;
  return sql`(exists (
    select 1 from payments p where p.commission_employee_id=employees.id and p.tenant_id=${tenantId}
      and ${postingMonth(sql`p.commission_period`, tenantId, period)}=${period}
      and (p.status='VOIDED' and p.payment_date >= ${clawbackCutoff(tenantId, sql`p.payment_date`, voidedFrom(tenantId), startDate)}
        or p.status='COMPLETED' and ${rates.commissionPercent}::numeric>0 and p.payment_date >= ${cutoff})
  ) or exists (
    -- A claw-back is recorded on a slip (as carry), also for a resigned seller and at rate 0
    select 1 from ${clawbackParts(tenantId)} part join payments receipt on receipt.id=part.income_id
    where part.employee_id=employees.id
      and ${postingMonth(sql`part.period`, tenantId, period)}=${period}
      and part.income_date >= ${clawbackCutoff(tenantId, sql`part.income_date`, paidPeriod(tenantId), startDate)}
  ))`;
}

type PayrollRates = Awaited<ReturnType<typeof getSystemSettings>>['payrollSettings'];

/** One calculated salary row per employee matching `where`, as generation would write it */
async function calculateSalaries(exec: typeof db | DbTransaction, tenantId: string, period: string, rates: PayrollRates, where: SQL) {
  const start = sql`${period + '-01'}::date`;
  const end = sql`(${start} + interval '1 month')::date`;
  const day = sql`(punch.check_in AT TIME ZONE 'Asia/Taipei')::date`;
  const startDate = commissionStartDate(tenantId, period, rates);
  const cutoff = sql`(${startDate}::timestamp at time zone 'Asia/Taipei')`;
  const { first } = payrollWindow();
  const incomeMonth = postingMonth(sql`p.commission_period`, tenantId, period);
  const employeeList = await exec
    .select({
      ...EMPLOYEE_GENERATE_SELECT,
      basicSalary: basicSalaryAt(period),
      status: employees.status,
      hireDate: employees.hireDate,
      resignedOn: sql<string | null>`to_char(${resignedOn}, 'YYYY-MM-DD')`,
      commissionStart: sql<string>`to_char(${startDate}, 'YYYY-MM-DD')`,
      // A pending slip keeps its percent (decision 80), also across the rate being turned off and on again
      commissionRate: sql<string>`case when ${rates.commissionPercent}::numeric = 0 then 0 else coalesce((select ${frozenPercent(sql`s`)}
        from salary_records s where s.employee_id=employees.id and s.tenant_id=${tenantId} and s.period=${period}), ${rates.commissionPercent}::numeric) end`,
      ptBonus: sql<number>`(select coalesce(sum(case j.code when 'SRCOACH' then ${rates.seniorCoachBonus}::int
          when 'COACH' then ${rates.coachBonus}::int else 0 end),0)
        from (
          select distinct on (coalesce(group_id, id)) coach_id, session_date
          from pt_sessions
          where tenant_id=${tenantId} and coach_id=employees.id
            and session_date>=${start} and session_date<${end}
            and status in ('COMPLETED','NO_SHOW') and count_deducted
        ) p join job_titles j on j.id=coalesce(
          (select to_job_title_id from promotion_records h where h.employee_id=p.coach_id
            and h.effective_date<=p.session_date and h.to_job_title_id is not null
            order by effective_date desc, created_at desc limit 1),
          (select from_job_title_id from promotion_records h where h.employee_id=p.coach_id
            and h.effective_date>p.session_date and h.from_job_title_id is not null and h.to_job_title_id is not null
            order by effective_date, created_at limit 1),
          (select (a.old_values->>'job_title_id')::uuid from audit_logs a
            where a.resource_type='employees' and a.resource_id=p.coach_id and a.old_values ? 'job_title_id'
              and a.created_at >= ((p.session_date + 1)::timestamp at time zone 'Asia/Taipei')
              -- An undone title change, and its undo, never counted
              and a.reverts_operation_id is null and not exists (select 1 from audit_logs undo where undo.reverts_operation_id=a.operation_id)
            order by a.created_at limit 1), employees.job_title_id))`,
      groupCount: sql<number>`(select count(*) from class_sessions s join branches b on b.id=s.branch_id
        where s.instructor_id=employees.id and b.tenant_id=${tenantId} and s.session_status='COMPLETED'
        and s.session_date>=${start} and s.session_date<${end})`,
      // Start with the last recorded debt. Replay only missing months so a skipped payroll
      // cannot erase a refund, and never reprice a period that already has a salary record.
      // Entries: receipts (+), voids of receipts already paid out and refund parts (-), decision 83.
      sales: sql<{ carry: number; months: Record<string, number> }>`(
        with prior as (
          select period, commission_carry from salary_records
          where employee_id=employees.id and tenant_id=${tenantId} and period<${period}
          ${period === first ? sql`and status in ('APPROVED','PAID')` : sql``}
          order by period desc limit 1
        ), entries as (
          -- paid_on/rated locate the slip that paid the receipt; a refund part carries the receipt's amount
          -- and how much of it has been refunded up to and including this part.
          select ${incomeMonth} as month, p.payment_date as paid_on,
            coalesce(case when p.status='VOIDED' and p.commission_period is not null then ${voidedFrom(tenantId)} end,
              ${incomeMonth}) as rated, p.payment_date as earned,
            case when p.status='COMPLETED' then p.amount else -p.amount end as amount, null::numeric as part, null::numeric as refunded
          from payments p where p.tenant_id=${tenantId} and p.commission_employee_id=employees.id
            and p.type='INCOME' and p.status in ('COMPLETED','VOIDED')
          union all
          select ${postingMonth(sql`part.period`, tenantId, period)}, receipt.payment_date,
            ${postingMonth(paidPeriod(tenantId), tenantId, period)}, part.income_date, receipt.amount, part.amount,
            sum(part.amount) over (partition by part.income_id order by part.at, part.created_at, part.id)
          from ${clawbackParts(tenantId)} part join payments receipt on receipt.id=part.income_id
          where part.employee_id=employees.id
        ), priced as (
          -- The rate the receipt was paid at: an approved or paid slip's stored percent (none stored = 0);
          -- otherwise what its still open slip will be calculated with.
          select e.*, case
              when original.status in ('APPROVED','PAID') then coalesce(original.commission_percent, 0)
              when applied.status in ('APPROVED','PAID') then coalesce(applied.commission_percent, 0)
              when ${rates.commissionPercent}::numeric = 0 then 0
              else coalesce(${frozenPercent(sql`original`)}, ${frozenPercent(sql`applied`)}, ${rates.commissionPercent}::numeric)
            end as rate,
            -- Never claw back what was not paid; what was paid stays owed if the start date later moves past it
            case when e.part is null and e.amount > 0 then ${cutoff}
              else ${clawbackCutoff(tenantId, sql`e.paid_on`, sql`e.rated`, startDate)} end as cutoff
          from entries e
          left join salary_records original on original.employee_id=employees.id
            and original.period=to_char(e.paid_on at time zone 'Asia/Taipei','YYYY-MM') and original.tenant_id=${tenantId}
            ${period === first ? sql`and (original.status in ('APPROVED','PAID') or original.period >= ${first})` : sql``}
          left join salary_records applied on applied.employee_id=employees.id
            and applied.period=e.rated and applied.tenant_id=${tenantId}
        ), monthly as (
          -- Claw-back of a receipt is cumulative: round(rate x refunded so far), never more than was paid for it
          select month, sum(case when part is null then round(amount * rate)
              else least(round(amount * rate), round((refunded - part) * rate)) - least(round(amount * rate), round(refunded * rate)) end) as cents
          from priced
          where earned >= cutoff and month > coalesce((select period from prior),'') and month <= ${period}
          group by 1
        )
        select json_build_object('carry', coalesce((select commission_carry * 100 from prior), 0),
          'months', coalesce(json_object_agg(month, cents), '{}'::json)) from monthly)`,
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
    .where(where);

  return employeeList.map(emp => {
    const base = baseSalaryFor(emp, period);
    // Decision 67: a day costs 1/30 of the full monthly salary, also in a month whose base is prorated
    const deduction = Math.min(base, personalLeaveDeduction(Number(emp.basicSalary ?? 0), emp.leaveDays));
    const bonus = Number(emp.ptBonus) + rates.groupBonus * emp.groupCount;
    const { months } = emp.sales;
    let debt = emp.sales.carry;
    for (const month of Object.keys(months).sort()) {
      if (month < period) debt = Math.max(0, debt - months[month]);
    }
    const cents = (months[period] ?? 0) - debt;
    const commission = Math.max(0, cents) / 100;
    const commissionCarry = Math.max(0, -cents) / 100;
    return {
      employeeId: emp.id, branchId: emp.branchId, tenantId, period,
      personalLeaveDeduction: deduction.toFixed(2),
      baseSalary: base.toFixed(2), deductions: deduction.toFixed(2), netSalary: (base + bonus + commission - deduction).toFixed(2),
      commission: commission.toFixed(2), bonus: bonus.toFixed(2), commissionCarry: commissionCarry.toFixed(2),
      commissionPercent: emp.commissionRate,
      commissionStartDate: rates.commissionPercent ? emp.commissionStart : null,
      // At rate 0 nothing new is filled in, but claw-backs of commission already paid still count
      calculatedCommission: rates.commissionPercent || cents ? commission.toFixed(2) : null,
      calculatedBonus: rates.coachBonus || rates.seniorCoachBonus || rates.groupBonus ? bonus.toFixed(2) : null,
      workDays: emp.attendance.days, leaveDays: emp.leaveDays, overtimeHours: emp.attendance.overtime.toString(),
    };
  }).sort((a, b) => a.employeeId.localeCompare(b.employeeId));
}

const generateSchema = z.strictObject({
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Period must be YYYY-MM format'),
  branch_id: z.string().uuid().optional(),
  employee_ids: z.array(z.string().uuid()).optional(),
});

app.post('/generate', zValidator('json', generateSchema), async (c) => {
  const { period, branch_id, employee_ids } = c.req.valid('json');
  const { first, last } = payrollWindow();
  if (period < first || period > last) return c.json({ success: false, error: '薪資期別限當月與前兩個月' }, 400);
  const tenantId = c.get('tenantId')!;
  const rates = (await getSystemSettings(tenantId)).payrollSettings;
  if (rates.payrollStartPeriod && period < rates.payrollStartPeriod) {
    return c.json({ success: false, error: `薪資自 ${rates.payrollStartPeriod} 起由本系統計算` }, 400);
  }
  const branchIds = await getStaffBranchIds(c);
  const salaryScope = await payrollScope(c.get('user')!, branchIds);

  if (branch_id && !branchIds.includes(branch_id)) {
    return invalidStaffBranch(c);
  }

  // Get employees to generate records for: never outside the caller's tenant
  // A pending slip stays recalculable whatever happened to its employee since, or it could never be approved
  const pendingSlip = sql`exists (select 1 from salary_records s where s.employee_id=employees.id
    and s.tenant_id=${tenantId} and s.period=${period} and s.status='PENDING')`;
  const conditions = [or(inArray(employees.status, ['ACTIVE', 'RESIGNED']), pendingSlip)!, inArray(employees.branchId, branchIds)];
  const cap = await salaryLevelCap(c.get('user')!);
  if (cap !== null) conditions.push(notInArray(employees.id, employeesAboveLevel(cap)));
  if (branch_id) conditions.push(eq(employees.branchId, branch_id));
  if (employee_ids && employee_ids.length > 0) {
    const requestedIds = [...new Set(employee_ids)];
    const owned = await db
      .select(EMPLOYEE_ID_SELECT)
      .from(employees)
      .where(and(inArray(employees.id, requestedIds), inArray(employees.branchId, branchIds),
        cap === null ? undefined : notInArray(employees.id, employeesAboveLevel(cap))));
    if (owned.length !== requestedIds.length) {
      return c.json({ success: false, error: '無效的員工' }, c.get('user')!.role === 'manager' ? 404 : 400);
    }
    conditions.push(inArray(employees.id, requestedIds));
  }

  conditions.push(sql`(employees.status='ACTIVE' or ${resignedOn} >= ${period + '-01'}::date
    or ${commissionActivity(tenantId, period, rates)} or ${pendingSlip})`);
  // Commission activity still needs a slip (a rehire's claw-back), or later months could not be approved
  conditions.push(sql`(employees.hire_date < ${period + '-01'}::date + interval '1 month'
    or ${commissionActivity(tenantId, period, rates)} or ${pendingSlip})`);
  const rows = await calculateSalaries(db, tenantId, period, rates, and(...conditions)!);
  if (!rows.length) {
    return c.json({ success: true, data: { generated: 0, recalculated: 0, skipped: 0 } });
  }
  if (rows.some(row => Number(row.baseSalary) < 0 || [row.netSalary, row.bonus, row.commission, row.commissionCarry].some(v => Number(v) > 9_999_999_999.99) || Number(row.overtimeHours) > 9999.99)) {
    return c.json({ success: false, error: '薪資或加班時數超出可記錄範圍' }, 400);
  }

  const result = await db.transaction(async tx => {
    const inserted = await tx.insert(salaryRecords).values(rows).onConflictDoNothing()
      .returning({ id: salaryRecords.employeeId });
    const created = new Set(inserted.map(row => row.id));
    const existing = rows.filter(row => !created.has(row.employeeId));
    if (!existing.length) return { generated: inserted.length, recalculated: 0, skipped: 0 };

    // Refresh only amounts nobody set by hand. Historical manual values have no calculation snapshot.
    const automatic = (field: 'bonus' | 'commission') => {
      const [value, calculated] = [sql.identifier(field), sql.identifier('calculated_' + field)];
      return sql`case when ${field}=any(coalesce(${salaryRecords.manualFields}, '{}'))
        or salary_records.${value}<>coalesce(salary_records.${calculated},0) then salary_records.${value} else excluded.${value} end`;
    };
    const bonus = automatic('bonus');
    const commission = automatic('commission');
    // A manually lowered total must not go below zero when the leave charge is taken back
    const deductions = sql`greatest(${salaryRecords.deductions} + ${personalLeaveDeltaSql}, 0)`;
    const refreshed = await tx.insert(salaryRecords).values(existing).onConflictDoUpdate({
      target: [salaryRecords.employeeId, salaryRecords.period],
      set: {
        overtimeHours: sql`excluded.overtime_hours`, workDays: sql`excluded.work_days`,
        leaveDays: sql`excluded.leave_days`, updatedAt: new Date(), baseSalary: sql`excluded.base_salary`,
        personalLeaveDeduction: sql`excluded.personal_leave_deduction`,
        deductions,
        commissionPercent: sql`excluded.commission_percent`, commissionStartDate: sql`excluded.commission_start_date`,
        bonus, commission, commissionCarry: sql`excluded.commission_carry`,
        calculatedBonus: sql`excluded.calculated_bonus`, calculatedCommission: sql`excluded.calculated_commission`,
        netSalary: sql`${salaryRecords.netSalary} - (${deductions} - ${salaryRecords.deductions}) + excluded.base_salary - ${salaryRecords.baseSalary}
          + (${bonus}) - ${salaryRecords.bonus} + (${commission}) - ${salaryRecords.commission}`,
      },
      setWhere: and(eq(salaryRecords.status, 'PENDING'), salaryScope),
    }).returning(SALARY_RECORD_ID_SELECT);
    return { generated: inserted.length, recalculated: refreshed.length, skipped: existing.length - refreshed.length };
  });
  return c.json({ success: true, data: result });
});

// -----------------------------------------------------------------------------
// PATCH /api/payroll/salary-records/:id - Update Salary Record
// -----------------------------------------------------------------------------

const payrollAmount = z.number().nonnegative().max(9_999_999_999.99).multipleOf(0.01);
const updateSchema = z.strictObject({
  overtime_pay: payrollAmount.optional(),
  commission: payrollAmount.optional(),
  bonus: payrollAmount.optional(),
  deductions: payrollAmount.optional(),
  notes: z.string().optional(),
});

app.patch('/salary-records/:id', requireRole('admin', 'manager'), zValidator('json', updateSchema), async (c) => {
  const id = c.req.param('id');
  const updates = c.req.valid('json');
  const branchIds = await getStaffBranchIds(c);
  const salaryScope = await payrollScope(c.get('user')!, branchIds);
  const scoped = and(eq(salaryRecords.id, id), salaryScope);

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
    const overtimePay = updates.overtime_pay ?? Number(record.overtimePay);
    const commission = updates.commission ?? parseFloat(record.commission || '0');
    const bonus = updates.bonus ?? parseFloat(record.bonus || '0');
    const deductions = updates.deductions ?? parseFloat(record.deductions || '0');
    const netSalary = baseSalary + overtimePay + commission + bonus - deductions;

    if (!Number.isFinite(netSalary) || netSalary < 0 || netSalary > 9_999_999_999.99 || overtimePay > 9_999_999_999.99) return c.json({ success: false, error: '實領薪資金額無效' }, 400);

    const [updated] = await tx
      .update(salaryRecords)
      .set({
        overtimePay: overtimePay.toString(),
        commission: commission.toString(),
        bonus: bonus.toString(),
        deductions: deductions.toString(),
        netSalary: netSalary.toString(),
        // F8: a value typed in stays even when it equals the calculation
        manualFields: [...new Set([...record.manualFields ?? [], ...(['commission', 'bonus'] as const).filter(field => updates[field] !== undefined)])],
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

const STALE_PAYROLL = '薪資單產生後收款、退款、作廢或課堂有變動，請先重新計算再核准';
const UNMARKED_LESSONS = '尚有課程未完成點名，請完成點名後重新計算再核准';

/** Started lessons of the month, in any branch, that still have no result: approving now would lose their bonus */
function hasUnmarkedLessons(employeeId: string, tenantId: string, period: string) {
  const due = sql`l.session_date >= ${period + '-01'}::date and l.session_date < ${period + '-01'}::date + interval '1 month'
    and (l.session_date + l.start_time) at time zone 'Asia/Taipei' <= ${new Date().toISOString()}::timestamptz`;
  return sql<boolean>`(exists (select 1 from pt_sessions l where l.tenant_id=${tenantId} and l.coach_id=${employeeId} and l.status='BOOKED' and ${due})
    or exists (select 1 from class_sessions l join branches b on b.id=l.branch_id
      where b.tenant_id=${tenantId} and l.instructor_id=${employeeId} and l.session_status='SCHEDULED' and ${due}))`;
}

const months = (from: string, to: string) => {
  const list: string[] = [];
  for (let month = from; month < to; month = addMonths(month + '-01', 1).slice(0, 7)) list.push(month);
  return list;
};

/**
 * Decision 84: approves only slips whose commission and bonus still match a fresh calculation.
 * Commission months are approved in order: a month waits while an earlier month of the payroll window
 * has commission activity but no approved slip, so every receipt is priced and clawed back at one rate.
 */
function approveSalaries(ids: string[], user: NonNullable<AuthVariables['user']>, scope: SQL, tenantId: string) {
  const filter = and(
    inArray(salaryRecords.id, ids), eq(salaryRecords.status, 'PENDING'), validPayroll(),
    user.role !== 'manager' && user.employeeId ? ne(salaryRecords.employeeId, user.employeeId) : undefined,
    scope,
  );
  const { first } = payrollWindow();
  return db.transaction(async tx => {
    const keys = await tx.select({ employeeId: salaryRecords.employeeId, period: salaryRecords.period })
      .from(salaryRecords).where(filter).orderBy(salaryRecords.employeeId, salaryRecords.period);
    // Same keys and order as open_commission_period: payments being recorded for these or earlier
    // months of the window finish first, later ones see the approval and move on
    const locked = new Set<string>();
    for (const key of keys) {
      for (const month of [...months(first, key.period), key.period]) {
        if (locked.has(key.employeeId + month)) continue;
        locked.add(key.employeeId + month);
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('payroll'), hashtext(${key.employeeId} || ${month}))`);
      }
    }
    const slips = await tx.select({
      id: salaryRecords.id, employeeId: salaryRecords.employeeId, period: salaryRecords.period,
      calculatedCommission: salaryRecords.calculatedCommission, calculatedBonus: salaryRecords.calculatedBonus,
      baseSalary: salaryRecords.baseSalary, commissionCarry: salaryRecords.commissionCarry,
      personalLeaveDeduction: salaryRecords.personalLeaveDeduction,
    }).from(salaryRecords).where(filter).orderBy(salaryRecords.period, salaryRecords.employeeId).for('update');
    const rates = (await getSystemSettings(tenantId, tx)).payrollSettings;
    const approved: { id: string }[] = [];
    const skipped: (typeof slips[number] & { reason: string })[] = [];
    // Earlier periods first, so approving Oct and Nov together lets Nov see Oct approved
    for (const slip of slips) {
      let reason = STALE_PAYROLL;
      // A month before the system took over cannot be generated, so it is not waited for
      for (const month of months(first, slip.period).filter(m => m >= (rates.payrollStartPeriod ?? m))) {
        const [open] = await tx.select(EMPLOYEE_ID_SELECT).from(employees).where(and(eq(employees.id, slip.employeeId),
          commissionActivity(tenantId, month, rates), sql`not exists (select 1 from salary_records s where s.employee_id=employees.id
            and s.tenant_id=${tenantId} and s.period=${month} and s.status in ('APPROVED','PAID'))`));
        if (open) { reason = `請先核准 ${month} 的薪資單：該月有佣金異動，佣金需依月份順序核准`; break; }
      }
      if (reason === STALE_PAYROLL) {
        // Asked before the bonus is recalculated: a lesson marked in between then shows up there as a change
        const [lessons] = await tx.select({ unmarked: hasUnmarkedLessons(slip.employeeId, tenantId, slip.period) }).from(employees).where(eq(employees.id, slip.employeeId));
        if (lessons?.unmarked) reason = UNMARKED_LESSONS;
      }
      const lateIncome = slip.period === first ? sql`tenant_id=${tenantId} and commission_employee_id=${slip.employeeId}
        and type='INCOME' and status='COMPLETED'
        and ${lateMonth(sql`commission_period`, tenantId, sql`${slip.employeeId}`)}` : null;
      // A concurrent void locks the expired month, outside our window locks. Wait for it before pricing.
      if (lateIncome) await tx.execute(sql`select id from payments where ${lateIncome} for update`);
      const [row] = reason === STALE_PAYROLL
        ? await calculateSalaries(tx, tenantId, slip.period, rates, eq(employees.id, slip.employeeId)) : [];
      if (row && row.calculatedCommission === slip.calculatedCommission
        && row.calculatedBonus === slip.calculatedBonus && row.commissionCarry === slip.commissionCarry) {
        if (row.baseSalary !== slip.baseSalary) {
          skipped.push({ ...slip, reason: '底薪、到職日或離職日有變動，請先重新計算再核准' });
          continue;
        }
        if (Number(row.personalLeaveDeduction) !== Number(slip.personalLeaveDeduction ?? 0)) {
          skipped.push({ ...slip, reason: '事假扣款有變動，請先重新計算再核准' });
          continue;
        }
        // Save the paying slip for later refunds before approval advances the closed month.
        if (lateIncome) await tx.execute(sql`update payments set commission_period=${first} where ${lateIncome}`);
        approved.push(...await tx.update(salaryRecords).set({
          status: 'APPROVED', approvedBy: user.employeeId, approvedByUserId: user.id, approvedAt: new Date(), updatedAt: new Date(),
        }).where(and(eq(salaryRecords.id, slip.id), filter)).returning(SALARY_RECORD_ID_SELECT));
      } else skipped.push({ ...slip, reason });
    }
    const names = skipped.length ? await tx.select({ id: employees.id, name: employees.fullName }).from(employees)
      .where(inArray(employees.id, skipped.map(slip => slip.employeeId))) : [];
    return {
      approved,
      skipped: skipped.map(slip => ({ id: slip.id, period: slip.period, employee_name: names.find(n => n.id === slip.employeeId)?.name ?? '', reason: slip.reason })),
    };
  });
}

app.post('/salary-records/:id/approve', async (c) => {
  const id = c.req.param('id');
  const user = c.get('user')!;
  const branchIds = await getStaffBranchIds(c);
  const salaryScope = await payrollScope(user, branchIds);
  const { approved: [approved], skipped } = await approveSalaries([id], user, salaryScope, c.get('tenantId')!);

  if (approved) {
    return c.json({ success: true, message: '薪資已核准' });
  }
  if (skipped.length) return c.json({ success: false, error: skipped[0].reason }, 409);

  // Fallback to distinguish between 404 and 400
  const [record] = await db
    .select({ employeeId: salaryRecords.employeeId })
    .from(salaryRecords)
    .where(and(eq(salaryRecords.id, id), salaryScope))
    .limit(1);

  if (!record) {
    return c.json({ success: false, error: '找不到薪資記錄' }, 404);
  }

  if (user.role !== 'manager' && record.employeeId === user.employeeId) return c.json({ success: false, error: '不能核准自己的薪資' }, 403);
  return c.json({ success: false, error: '此記錄無法核准' }, 400);
});

// -----------------------------------------------------------------------------
// POST /api/payroll/batch-approve - Batch Approve
// -----------------------------------------------------------------------------

const batchApproveSchema = z.object({
  ids: z.array(z.string().uuid()),
});

app.post('/batch-approve', zValidator('json', batchApproveSchema), async (c) => {
  const { ids } = c.req.valid('json');
  const user = c.get('user')!;
  const branchIds = await getStaffBranchIds(c);
  const salaryScope = await payrollScope(user, branchIds);

  const { approved, skipped } = await approveSalaries(ids, user, salaryScope, c.get('tenantId')!);

  return c.json({
    success: true,
    data: { approved_count: approved.length, skipped },
  });
});

// -----------------------------------------------------------------------------
// POST /api/payroll/salary-records/:id/pay - Mark as Paid
// -----------------------------------------------------------------------------

app.post('/salary-records/:id/pay', requireRole('super_admin', 'admin', 'manager'), async (c) => {
  const id = c.req.param('id');
  const branchIds = await getStaffBranchIds(c);
  const salaryScope = await payrollScope(c.get('user')!, branchIds);

  // Fast-path atomic update if in APPROVED status
  const [paid] = await db.transaction(async tx => tx
    .update(salaryRecords)
    .set({
      status: 'PAID',
      paidBy: c.get('user')!.employeeId,
      paidByUserId: c.get('user')!.id,
      paidAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(salaryRecords.id, id),
        eq(salaryRecords.status, 'APPROVED'),
        validPayroll(),
        salaryScope
      )
    )
    .returning(SALARY_RECORD_ID_SELECT));

  if (paid) {
    return c.json({ success: true, message: '已標記為已發放' });
  }

  // Fallback to distinguish between 404 and 400
  const [record] = await db
    .select(SALARY_RECORD_ID_SELECT)
    .from(salaryRecords)
    .where(and(eq(salaryRecords.id, id), salaryScope))
    .limit(1);

  if (!record) {
    return c.json({ success: false, error: '找不到薪資記錄' }, 404);
  }

  return c.json({ success: false, error: '只能標記已核准的記錄為已發放' }, 400);
});

// -----------------------------------------------------------------------------
// GET /api/payroll/export - Export Salary Records
// -----------------------------------------------------------------------------

const leaveNames: Record<string, string> = { annual: '特休', sick: '病假', personal: '事假', maternity: '產假', bereavement: '喪假', other: '其他' };

app.get('/export', async (c) => {
  const { period, branch_id, status, format = 'csv' } = c.req.query();
  const branchIds = await getStaffBranchIds(c);
  const salaryScope = await payrollScope(c.get('user')!, branchIds);

  if (branch_id && !branchIds.includes(branch_id.toLowerCase())) return invalidStaffBranch(c);
  const conditions = [salaryScope];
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
    leaveDays: Object.entries(r.leaveDays ?? {}).map(([type, days]) => `${leaveNames[type.toLowerCase()] ?? type} ${days} 天`).join('、') || '無',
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

  const auditExport = () => recordExport(c, 'salary_records', { period, status, branchId: branch_id }, records.length, branchIds);
  const filename = `薪資記錄_${period || localToday()}`;

  if (format === 'xlsx' || format === 'excel') {
    const result = await generateExcel(payrollColumns, exportData, '薪資記錄');
    if (!result.success || !result.buffer) {
      return c.json({ success: false, error: result.error || '匯出失敗' }, 500);
    }
    await auditExport();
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
  await auditExport();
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
  // Decision 62: title, salary and branch changes need an admin
  const changesEmployee = !!(data.to_job_title_id || data.to_branch_id || data.new_base_salary != null);
  if (changesEmployee && user?.role !== 'admin') {
    return c.json({ success: false, error: '僅管理員可變更職稱、底薪或分店' }, 403);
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
  }

  if (changesEmployee && data.employee_id.toLowerCase() === user?.employeeId) {
    return c.json({ success: false, error: '不可修改自己的職稱、底薪或分店' }, 403);
  }

  // Create promotion record
  const [record] = await db.transaction(async tx => tx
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
    .returning(PROMOTION_RECORD_RETURNING));

  // Future-dated records are applied by the daily promotions cron (decision 96)
  if (data.effective_date <= localToday()) await applyDuePromotions(data.employee_id);

  return c.json({ success: true, data: record });
});

export default app;
