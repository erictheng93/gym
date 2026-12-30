import { getStaffBranchIds, getStaffBranches, requireNonCoachStaff } from '../middleware/staff-scope.js';
import { addDays, addMonths, isIsoDate, localDay, localToday, rollingWindow, timestampInDays, type ReportWindow } from '../utils/report-dates.js';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { db, members, contracts, payments, branches, checkIns, classSessions, employees, jobTitles, bookings, classReviews, coachMemberAssignments, coachNotes, lessonPlans, classes, membershipPlans } from '../db/index.js';
import { eq, and, sql, gte, lte, count, inArray, avg, or, isNull, isNotNull } from 'drizzle-orm';
import type { Column, SQL } from 'drizzle-orm';
import { requireAuth, requireTenant } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';
import {
  generateExcel,
  generateCsv,
  revenueColumns,
  memberGrowthColumns,
  contractExpiryColumns,
  memberActivityColumns,
  branchPerformanceColumns,
  coachPerformanceColumns,
  EXPORT_ROW_LIMIT,
  lessonRevenueColumns,
  translateStatus,
} from '../services/export.js';
import { recordExport } from '../services/audit-context.js';
import { lessonRevenueRows, lessonRevenueTotals } from '../services/lesson-revenue.js';
import { zValidator } from '../utils/member-validator.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

const INVALID_DATE_ERROR = '日期格式必須為 YYYY-MM-DD';

/**
 * Half-open [startDate, endDate + 1 day) on the payment timestamp, so the whole
 * end day is included (same as paymentDateRange in payments.ts). Comparing the
 * timestamp to new Date(endDate) cut the range at the end day's midnight.
 * Returns null for a malformed date.
 */
function paymentDayRange(startDate: string, endDate: string): SQL[] | null {
  return dayRange(payments.paymentDate, startDate, endDate);
}

/** Same whole Taiwan-day window on any timestamp column; null for a malformed date. */
function dayRange(column: Column, startDate: string, endDate: string): SQL[] | null {
  if (!isIsoDate(startDate) || !isIsoDate(endDate)) return null;
  return [timestampInDays(column, startDate, endDate)];
}

/**
 * Branch performance windows, in Taiwan days: the last 7 days / month / year ending today,
 * and the same kind of period ending the day before that one starts.
 */
function branchWindow(period: string, today: string): ReportWindow {
  if (period === 'week') return rollingWindow(7, today);
  const startFor = (end: string) => addDays(addMonths(end, period === 'year' ? -12 : -1), 1);
  const start = startFor(today);
  const previousEnd = addDays(start, -1);
  return { start, end: today, previousStart: startFor(previousEnd), previousEnd };
}

/**
 * Optional startDate/endDate (YYYY-MM-DD, end day inclusive). Both or neither:
 * returns undefined when absent, null when malformed or only one is given.
 */
function optionalDayRange(column: Column, startDate?: string, endDate?: string): SQL[] | null | undefined {
  if (!startDate && !endDate) return undefined;
  if (!startDate || !endDate) return null;
  return dayRange(column, startDate, endDate);
}

const REPORT_EXPIRING_CONTRACT_SELECT = {
  id: contracts.id,
  contractNo: contracts.contractNo,
  memberId: contracts.memberId,
  planId: contracts.planId,
  branchId: contracts.branchId,
  salesPersonId: contracts.salesPersonId,
  status: contracts.status,
  signDate: contracts.signDate,
  startDate: contracts.startDate,
  originalEndDate: contracts.originalEndDate,
  endDate: contracts.endDate,
  remainingCounts: contracts.remainingCounts,
  totalAmount: contracts.totalAmount,
  paidAmount: contracts.paidAmount,
  paymentStatus: contracts.paymentStatus,
  notes: contracts.notes,
  createdBy: contracts.createdBy,
  createdAt: contracts.createdAt,
  updatedAt: contracts.updatedAt,
  tenantId: contracts.tenantId,
};

const REPORT_EXPIRING_MEMBER_SELECT = {
  id: members.id,
  fullName: members.fullName,
  memberCode: members.memberCode,
  phone: members.phone,
};

const REPORT_EXPIRING_BRANCH_SELECT = {
  id: branches.id,
  name: branches.name,
};

const REPORT_EXPIRING_EXPORT_CONTRACT_SELECT = {
  contractNo: contracts.contractNo,
  endDate: contracts.endDate,
  status: contracts.status,
};

const REPORT_REVENUE_BY_BRANCH_SELECT = {
  branchId: payments.branchId,
  branchName: branches.name,
  total: sql<number>`COALESCE(SUM(${payments.amount}), 0)`,
};

const REPORT_REVENUE_BY_DAY_SELECT = {
  date: localDay(payments.paymentDate),
  total: sql<number>`COALESCE(SUM(${payments.amount}), 0)`,
};

const REPORT_BRANCH_REVENUE_SELECT = {
  branchId: payments.branchId,
  total: sql<number>`COALESCE(SUM(${payments.amount}), 0)`,
};

const REPORT_BRANCH_MEMBERS_COUNT_SELECT = {
  branchId: members.branchId,
  count: count(),
};

const REPORT_BRANCH_CHECKINS_COUNT_SELECT = {
  branchId: checkIns.branchId,
  count: count(),
};

const REPORT_BRANCH_CONTRACTS_COUNT_SELECT = {
  branchId: contracts.branchId,
  count: count(),
};

const REPORT_COACH_COMPLETED_SESSIONS_SELECT = {
  instructorId: classSessions.instructorId,
  count: count(),
};

const REPORT_COACH_STUDENTS_COUNT_SELECT = {
  coachId: coachMemberAssignments.coachId,
  count: sql<number>`COUNT(DISTINCT ${coachMemberAssignments.memberId})`,
};

const REPORT_COACH_REVIEWS_SELECT = {
  instructorId: classReviews.coachId,
  avgRating: avg(classReviews.rating),
  reviewCount: count(),
};

const REPORT_COACH_BOOKING_STATS_SELECT = {
  instructorId: classSessions.instructorId,
  attended: sql<number>`COUNT(*) FILTER (WHERE ${bookings.bookingStatus} = 'ATTENDED')`,
  noShow: sql<number>`COUNT(*) FILTER (WHERE ${bookings.bookingStatus} = 'NO_SHOW')`,
};

const REPORT_COACH_NOTES_COUNT_SELECT = {
  coachId: coachNotes.coachId,
  count: count(),
};

const REPORT_COACH_LESSON_PLANS_COUNT_SELECT = {
  coachId: lessonPlans.coachId,
  count: count(),
};

const REPORT_COACH_CLASSES_BY_CATEGORY_SELECT = {
  instructorId: classSessions.instructorId,
  category: classes.category,
  count: count(),
};

const REPORT_MEMBER_GROWTH_TOTAL_SELECT = {
  count: count(),
};

const REPORT_MEMBER_GROWTH_BY_MONTH_SELECT = {
  month: sql<string>`left(${localDay(members.createdAt)}, 7)`,
  count: count(),
};

const REPORT_EXPIRING_JOIN_SELECT = {
  planType: membershipPlans.planType,
  contract: REPORT_EXPIRING_CONTRACT_SELECT,
  member: REPORT_EXPIRING_MEMBER_SELECT,
  branch: REPORT_EXPIRING_BRANCH_SELECT,
};

const REPORT_EXPIRING_EXPORT_JOIN_SELECT = {
  contract: REPORT_EXPIRING_EXPORT_CONTRACT_SELECT,
  member: REPORT_EXPIRING_MEMBER_SELECT,
  branch: REPORT_EXPIRING_BRANCH_SELECT,
};

const REPORT_MEMBER_ACTIVITY_BY_BRANCH_SELECT = {
  branchId: checkIns.branchId,
  branchName: branches.name,
  count: count(),
  uniqueMembers: sql<number>`COUNT(DISTINCT ${checkIns.memberId})`,
};

const REPORT_MEMBER_ACTIVITY_BY_DAY_SELECT = {
  date: localDay(checkIns.checkInTime),
  count: count(),
};

const REPORT_REVENUE_EXPORT_BY_DAY_SELECT = {
  date: localDay(payments.paymentDate),
  branchId: payments.branchId,
  branchName: branches.name,
  total: sql<number>`COALESCE(SUM(${payments.amount}), 0)`,
};

const REPORT_COACH_EMPLOYEES_SELECT = {
  id: employees.id,
  fullName: employees.fullName,
  employeeCode: employees.employeeCode,
  branchId: employees.branchId,
  branchName: branches.name,
  jobTitleName: jobTitles.name,
};

const REPORT_COACH_EXPORT_EMPLOYEES_SELECT = {
  id: employees.id,
  fullName: employees.fullName,
  employeeCode: employees.employeeCode,
  branchId: employees.branchId,
  branchName: branches.name,
};

const buildBranchFilter = (column: Column, branchIds: string[]) =>
  branchIds.length === 1 ? eq(column, branchIds[0]) : inArray(column, branchIds);

app.use('*', requireAuth);
app.use('*', requireTenant, requireNonCoachStaff);

app.get('/revenue', async (c) => {
  const branchId = c.req.query('branchId') || c.req.query('branch_id');
  const startDate = c.req.query('startDate') || c.req.query('start_date') || (() => {
    const d = new Date();
    d.setMonth(d.getMonth() - 1);
    return localToday(d);
  })();
  const endDate = c.req.query('endDate') || c.req.query('end_date') || localToday();
  const dayRange = paymentDayRange(startDate, endDate);
  if (!dayRange) {
    return c.json({ success: false, error: INVALID_DATE_ERROR }, 400);
  }

  const branchIds = await getStaffBranchIds(c);

  if (branchIds.length === 0 || (branchId && !branchIds.includes(branchId))) {
    return c.json({ success: true, data: { total: 0, byBranch: [], byDay: [] } });
  }

  const branchCondition = branchId
    ? eq(payments.branchId, branchId)
    : buildBranchFilter(payments.branchId, branchIds);

  const conditions = [
    branchCondition,
    ...dayRange,
    eq(payments.type, 'INCOME'),
    eq(payments.status, 'COMPLETED'),
  ];

  const [byBranch, byDay] = await Promise.all([
    db
      .select(REPORT_REVENUE_BY_BRANCH_SELECT)
      .from(payments)
      .innerJoin(branches, eq(payments.branchId, branches.id))
      .where(and(...conditions))
      .groupBy(payments.branchId, branches.name),
    db
      .select(REPORT_REVENUE_BY_DAY_SELECT)
      .from(payments)
      .where(and(...conditions))
      .groupBy(localDay(payments.paymentDate))
      .orderBy(localDay(payments.paymentDate)),
  ]);

  let total = 0;
  const mappedByBranch = new Array(byBranch.length);
  for (let i = 0; i < byBranch.length; i++) {
    const b = byBranch[i];
    const branchTotal = Number(b.total);
    total += branchTotal;
    mappedByBranch[i] = {
      branchId: b.branchId,
      branchName: b.branchName,
      total: branchTotal,
    };
  }

  return c.json({
    success: true,
    data: {
      total,
      byBranch: mappedByBranch,
      byDay: byDay.map(d => ({
        date: d.date,
        total: Number(d.total),
      })),
    },
  });
});

app.get('/member-growth', async (c) => {
  const branchId = c.req.query('branchId') || c.req.query('branch_id');
  const months = Number(c.req.query('months')) || 6;
  // Optional window for `newMembers` (members created in it, end day inclusive)
  const newMembersRange = optionalDayRange(
    members.createdAt,
    c.req.query('startDate') || c.req.query('start_date'),
    c.req.query('endDate') || c.req.query('end_date'),
  );
  if (newMembersRange === null) {
    return c.json({ success: false, error: INVALID_DATE_ERROR }, 400);
  }

  const branchIds = await getStaffBranchIds(c);

  if (branchIds.length === 0 || (branchId && !branchIds.includes(branchId))) {
    return c.json({ success: true, data: { total: 0, newMembers: 0, byMonth: [] } });
  }

  const branchCondition = branchId
    ? eq(members.branchId, branchId)
    : buildBranchFilter(members.branchId, branchIds);

  const conditions = [branchCondition];

  const startDate = new Date();
  startDate.setMonth(startDate.getMonth() - months);

  const [[totalResult], byMonth, newMembersResult] = await Promise.all([
    db
      .select(REPORT_MEMBER_GROWTH_TOTAL_SELECT)
      .from(members)
      .where(and(...conditions, eq(members.status, 'ACTIVE'))),
    db
      .select(REPORT_MEMBER_GROWTH_BY_MONTH_SELECT)
      .from(members)
      .where(and(...conditions, gte(members.createdAt, startDate)))
      .groupBy(sql`left(${localDay(members.createdAt)}, 7)`)
      .orderBy(sql`left(${localDay(members.createdAt)}, 7)`),
    newMembersRange
      ? db
        .select(REPORT_MEMBER_GROWTH_TOTAL_SELECT)
        .from(members)
        .where(and(...conditions, ...newMembersRange))
      : Promise.resolve([]),
  ]);

  return c.json({
    success: true,
    data: {
      total: Number(totalResult?.count || 0),
      // null when no startDate/endDate window was requested
      newMembers: newMembersRange ? Number(newMembersResult[0]?.count || 0) : null,
      byMonth: byMonth.map(m => ({
        month: m.month,
        count: Number(m.count),
      })),
    },
  });
});

app.get('/contract-expiry', async (c) => {
  const branchId = c.req.query('branchId') || c.req.query('branch_id');
  const days = Number(c.req.query('days') || c.req.query('days_ahead')) || 30;

  const branchIds = await getStaffBranchIds(c);

  if (branchIds.length === 0 || (branchId && !branchIds.includes(branchId))) {
    return c.json({ success: true, data: [] });
  }

  const today = new Date();
  const futureDate = new Date();
  futureDate.setDate(today.getDate() + days);

  const branchCondition = branchId
    ? eq(contracts.branchId, branchId)
    : buildBranchFilter(contracts.branchId, branchIds);

  const conditions = [
    branchCondition,
    eq(contracts.status, 'ACTIVE'),
    gte(contracts.endDate, localToday(today)),
    lte(contracts.endDate, localToday(futureDate)),
  ];

  const expiringContracts = await db
    .select(REPORT_EXPIRING_JOIN_SELECT)
    .from(contracts)
    .innerJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
    .innerJoin(members, and(eq(contracts.memberId, members.id), inArray(members.branchId, branchIds)))
    .innerJoin(branches, eq(contracts.branchId, branches.id))
    .where(and(...conditions))
    .orderBy(contracts.endDate);

  return c.json({
    success: true,
    data: expiringContracts.map(c => ({
      ...c.contract,
      member: c.member,
      branch: c.branch,
      planType: c.planType,
      daysUntilExpiry: (Date.parse(c.contract.endDate!) - Date.parse(localToday(today))) / 86_400_000,
    })),
  });
});

app.get('/member-activity', async (c) => {
  const branchId = c.req.query('branchId') || c.req.query('branch_id');
  const days = Number(c.req.query('days')) || 30;
  // startDate/endDate (end day inclusive) take precedence over `days`
  const checkInRange = optionalDayRange(
    checkIns.checkInTime,
    c.req.query('startDate') || c.req.query('start_date'),
    c.req.query('endDate') || c.req.query('end_date'),
  );
  if (checkInRange === null) {
    return c.json({ success: false, error: INVALID_DATE_ERROR }, 400);
  }

  const branchIds = await getStaffBranchIds(c);

  if (branchIds.length === 0 || (branchId && !branchIds.includes(branchId))) {
    return c.json({ success: true, data: { totalCheckIns: 0, byBranch: [], byDay: [] } });
  }

  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);

  const branchCondition = branchId
    ? eq(checkIns.branchId, branchId)
    : buildBranchFilter(checkIns.branchId, branchIds);

  const conditions = [
    branchCondition,
    ...(checkInRange ?? [gte(checkIns.checkInTime, startDate)]),
  ];

  const [byBranch, byDay] = await Promise.all([
    db
      .select(REPORT_MEMBER_ACTIVITY_BY_BRANCH_SELECT)
      .from(checkIns)
      .innerJoin(branches, eq(checkIns.branchId, branches.id))
      .where(and(...conditions))
      .groupBy(checkIns.branchId, branches.name),
    db
      .select(REPORT_MEMBER_ACTIVITY_BY_DAY_SELECT)
      .from(checkIns)
      .where(and(...conditions))
      .groupBy(localDay(checkIns.checkInTime))
      .orderBy(localDay(checkIns.checkInTime)),
  ]);

  let totalCheckIns = 0;
  const mappedByBranch = new Array(byBranch.length);
  for (let i = 0; i < byBranch.length; i++) {
    const b = byBranch[i];
    const count = Number(b.count);
    totalCheckIns += count;
    mappedByBranch[i] = {
      branchId: b.branchId,
      branchName: b.branchName,
      checkInCount: count,
      uniqueMembers: Number(b.uniqueMembers),
    };
  }

  return c.json({
    success: true,
    data: {
      totalCheckIns,
      byBranch: mappedByBranch,
      byDay: byDay.map(d => ({
        date: d.date,
        count: Number(d.count),
      })),
    },
  });
});

// -----------------------------------------------------------------------------
// GET /api/reports/revenue/export - Export Revenue Report
// -----------------------------------------------------------------------------

app.get('/revenue/export', async (c) => {
  const branchId = c.req.query('branchId') || c.req.query('branch_id');
  const startDate = c.req.query('startDate') || c.req.query('start_date') || (() => {
    const d = new Date();
    d.setMonth(d.getMonth() - 1);
    return localToday(d);
  })();
  const endDate = c.req.query('endDate') || c.req.query('end_date') || localToday();
  const format = c.req.query('format') || 'csv';
  const dayRange = paymentDayRange(startDate, endDate);
  if (!dayRange) {
    return c.json({ success: false, error: INVALID_DATE_ERROR }, 400);
  }

  const tenantBranches = await getStaffBranches(c);
  const branchIds = tenantBranches.map(b => b.id);

  if (branchIds.length === 0 || (branchId && !branchIds.includes(branchId))) {
    const result = generateCsv(revenueColumns, []);
    return new Response(result.buffer, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="revenue_report.csv"`,
      },
    });
  }

  const branchCondition = branchId
    ? eq(payments.branchId, branchId)
    : buildBranchFilter(payments.branchId, branchIds);

  const conditions = [
    branchCondition,
    ...dayRange,
    eq(payments.type, 'INCOME'),
    eq(payments.status, 'COMPLETED'),
  ];

  const byDay = await db
    .select(REPORT_REVENUE_EXPORT_BY_DAY_SELECT)
    .from(payments)
    .innerJoin(branches, eq(payments.branchId, branches.id))
    .where(and(...conditions))
    .groupBy(localDay(payments.paymentDate), payments.branchId, branches.name)
    .orderBy(localDay(payments.paymentDate));

  const exportData = byDay.map(d => ({
    date: d.date,
    branchName: d.branchName || '',
    total: Number(d.total),
  }));

  const filename = `營收報表_${startDate}_${endDate}`;

  if (format === 'xlsx' || format === 'excel') {
    const result = await generateExcel(revenueColumns, exportData, '營收報表');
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

  const result = generateCsv(revenueColumns, exportData);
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
// GET /api/reports/member-growth/export - Export Member Growth Report
// -----------------------------------------------------------------------------

app.get('/member-growth/export', async (c) => {
  const branchId = c.req.query('branchId') || c.req.query('branch_id');
  const months = Number(c.req.query('months')) || 6;
  const format = c.req.query('format') || 'csv';

  const branchIds = await getStaffBranchIds(c);

  if (branchIds.length === 0 || (branchId && !branchIds.includes(branchId))) {
    const result = generateCsv(memberGrowthColumns, []);
    return new Response(result.buffer, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="member_growth_report.csv"`,
      },
    });
  }

  const branchCondition = branchId
    ? eq(members.branchId, branchId)
    : buildBranchFilter(members.branchId, branchIds);

  const conditions = [branchCondition];

  const startDate = new Date();
  startDate.setMonth(startDate.getMonth() - months);

  const byMonth = await db
    .select(REPORT_MEMBER_GROWTH_BY_MONTH_SELECT)
    .from(members)
    .where(and(...conditions, gte(members.createdAt, startDate)))
    .groupBy(sql`left(${localDay(members.createdAt)}, 7)`)
    .orderBy(sql`left(${localDay(members.createdAt)}, 7)`);

  const exportData = byMonth.map(m => ({
    month: m.month,
    count: Number(m.count),
  }));

  const filename = `會員成長報表_${localToday()}`;

  if (format === 'xlsx' || format === 'excel') {
    const result = await generateExcel(memberGrowthColumns, exportData, '會員成長報表');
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

  const result = generateCsv(memberGrowthColumns, exportData);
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
// GET /api/reports/contract-expiry/export - Export Contract Expiry Report
// -----------------------------------------------------------------------------

app.get('/contract-expiry/export', async (c) => {
  const branchId = c.req.query('branchId') || c.req.query('branch_id');
  const days = Number(c.req.query('days') || c.req.query('days_ahead')) || 30;
  const format = c.req.query('format') || 'csv';

  const branchIds = await getStaffBranchIds(c);

  if (branchIds.length === 0 || (branchId && !branchIds.includes(branchId))) {
    const result = generateCsv(contractExpiryColumns, []);
    return new Response(result.buffer, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="contract_expiry_report.csv"`,
      },
    });
  }

  const today = new Date();
  const futureDate = new Date();
  futureDate.setDate(today.getDate() + days);

  const branchCondition = branchId
    ? eq(contracts.branchId, branchId)
    : buildBranchFilter(contracts.branchId, branchIds);

  const conditions = [
    branchCondition,
    eq(contracts.status, 'ACTIVE'),
    gte(contracts.endDate, localToday(today)),
    lte(contracts.endDate, localToday(futureDate)),
  ];

  const expiringContracts = await db
    .select(REPORT_EXPIRING_EXPORT_JOIN_SELECT)
    .from(contracts)
    .innerJoin(members, and(eq(contracts.memberId, members.id), inArray(members.branchId, branchIds)))
    .innerJoin(branches, eq(contracts.branchId, branches.id))
    .where(and(...conditions))
    .orderBy(contracts.endDate);

  const exportData = expiringContracts.map(c => ({
    contractNo: c.contract.contractNo || '',
    memberName: c.member.fullName || '',
    memberCode: c.member.memberCode || '',
    memberPhone: c.member.phone || '',
    branchName: c.branch.name || '',
    endDate: c.contract.endDate || '',
    daysUntilExpiry: (Date.parse(c.contract.endDate!) - Date.parse(localToday(today))) / 86_400_000,
    status: translateStatus(c.contract.status),
  }));

  const filename = `合約到期提醒_${localToday()}`;

  if (format === 'xlsx' || format === 'excel') {
    const result = await generateExcel(contractExpiryColumns, exportData, '合約到期提醒');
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

  const result = generateCsv(contractExpiryColumns, exportData);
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
// GET /api/reports/member-activity/export - Export Member Activity Report
// -----------------------------------------------------------------------------

app.get('/member-activity/export', async (c) => {
  const branchId = c.req.query('branchId') || c.req.query('branch_id');
  const days = Number(c.req.query('days')) || 30;
  const format = c.req.query('format') || 'csv';
  // Same window as GET /member-activity: startDate/endDate (whole Taiwan days, end day
  // inclusive) take precedence over the older `days` count back from now
  const checkInRange = optionalDayRange(
    checkIns.checkInTime,
    c.req.query('startDate') || c.req.query('start_date'),
    c.req.query('endDate') || c.req.query('end_date'),
  );
  if (checkInRange === null) {
    return c.json({ success: false, error: INVALID_DATE_ERROR }, 400);
  }

  const tenantBranches = await getStaffBranches(c);
  const branchIds = tenantBranches.map(b => b.id);

  if (branchIds.length === 0 || (branchId && !branchIds.includes(branchId))) {
    const result = generateCsv(memberActivityColumns, []);
    return new Response(result.buffer, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="member_activity_report.csv"`,
      },
    });
  }

  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);

  const branchCondition = branchId
    ? eq(checkIns.branchId, branchId)
    : buildBranchFilter(checkIns.branchId, branchIds);

  const conditions = [
    branchCondition,
    ...(checkInRange ?? [gte(checkIns.checkInTime, startDate)]),
  ];

  const byDay = await db
    .select(REPORT_MEMBER_ACTIVITY_BY_DAY_SELECT)
    .from(checkIns)
    .where(and(...conditions))
    .groupBy(localDay(checkIns.checkInTime))
    .orderBy(localDay(checkIns.checkInTime));

  const exportData = byDay.map(d => ({
    date: d.date,
    count: Number(d.count),
  }));

  const filename = `會員活躍度報表_${localToday()}`;

  if (format === 'xlsx' || format === 'excel') {
    const result = await generateExcel(memberActivityColumns, exportData, '會員活躍度報表');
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

  const result = generateCsv(memberActivityColumns, exportData);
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
// GET /api/reports/branch-performance - Branch Performance Report
// -----------------------------------------------------------------------------

app.get('/branch-performance', async (c) => {
  const branchId = c.req.query('branchId') || c.req.query('branch_id');
  const period = c.req.query('period') || 'month'; // week, month, year
  const compareWithPrevious = c.req.query('compareWithPrevious') !== 'false';

  // Calculate date ranges based on period
  const { start, end, previousStart, previousEnd } = branchWindow(period, localToday());

  // Get tenant branches
  const tenantBranches = await getStaffBranches(c);
  let branchIds = tenantBranches.map(b => b.id);

  if (branchId) {
    branchIds = branchIds.filter(id => id === branchId);
  }

  if (branchIds.length === 0) {
    return c.json({
      success: true,
      period: {
        current: { start, end },
        previous: { start: previousStart, end: previousEnd },
      },
      summary: {
        total_revenue: 0,
        total_revenue_growth: 0,
        total_new_members: 0,
        total_check_ins: 0,
        total_active_contracts: 0,
      },
      data: [],
      ranking: { by_revenue: [], by_growth: [], by_check_ins: [] },
    });
  }

  // Fetch current period data and optional previous period data concurrently
  const [
    currentRevenue,
    currentMembers,
    currentCheckIns,
    currentContracts,
    previousRevenue,
    previousMembers,
    previousCheckIns,
  ] = await Promise.all([
    // Revenue by branch
    db.select(REPORT_BRANCH_REVENUE_SELECT)
    .from(payments)
    .where(and(
      buildBranchFilter(payments.branchId, branchIds),
      eq(payments.type, 'INCOME'),
      eq(payments.status, 'COMPLETED'),
      timestampInDays(payments.paymentDate, start, end)
    ))
    .groupBy(payments.branchId),

    // New members by branch
    db.select(REPORT_BRANCH_MEMBERS_COUNT_SELECT)
    .from(members)
    .where(and(
      buildBranchFilter(members.branchId, branchIds),
      timestampInDays(members.createdAt, start, end)
    ))
    .groupBy(members.branchId),

    // Check-ins by branch
    db.select(REPORT_BRANCH_CHECKINS_COUNT_SELECT)
    .from(checkIns)
    .where(and(
      buildBranchFilter(checkIns.branchId, branchIds),
      timestampInDays(checkIns.checkInTime, start, end)
    ))
    .groupBy(checkIns.branchId),

    // Active contracts by branch
    db.select(REPORT_BRANCH_CONTRACTS_COUNT_SELECT)
    .from(contracts)
    .where(and(
      buildBranchFilter(contracts.branchId, branchIds),
      eq(contracts.status, 'ACTIVE')
    ))
    .groupBy(contracts.branchId),

    // Previous period revenue
    compareWithPrevious
      ? db.select(REPORT_BRANCH_REVENUE_SELECT)
        .from(payments)
        .where(and(
          buildBranchFilter(payments.branchId, branchIds),
          eq(payments.type, 'INCOME'),
          eq(payments.status, 'COMPLETED'),
          timestampInDays(payments.paymentDate, previousStart, previousEnd)
        ))
        .groupBy(payments.branchId)
      : Promise.resolve([]),

    // Previous period new members
    compareWithPrevious
      ? db.select(REPORT_BRANCH_MEMBERS_COUNT_SELECT)
        .from(members)
        .where(and(
          buildBranchFilter(members.branchId, branchIds),
          timestampInDays(members.createdAt, previousStart, previousEnd)
        ))
        .groupBy(members.branchId)
      : Promise.resolve([]),

    // Previous period check-ins
    compareWithPrevious
      ? db.select(REPORT_BRANCH_CHECKINS_COUNT_SELECT)
        .from(checkIns)
        .where(and(
          buildBranchFilter(checkIns.branchId, branchIds),
          timestampInDays(checkIns.checkInTime, previousStart, previousEnd)
        ))
        .groupBy(checkIns.branchId)
      : Promise.resolve([]),
  ]);

  // Build branch data map
  const branchMap = new Map<string, {
    branch_id: string;
    branch_name: string;
    current_period: { revenue: number; new_members: number; check_ins: number; active_contracts: number };
    previous_period: { revenue: number; new_members: number; check_ins: number };
    growth: { revenue_change: number; members_change: number; check_ins_change: number };
  }>();

  // Initialize all branches
  const branchIdSet = new Set(branchIds);
  tenantBranches.forEach(b => {
    if (branchIdSet.has(b.id)) {
      branchMap.set(b.id, {
        branch_id: b.id,
        branch_name: b.name,
        current_period: { revenue: 0, new_members: 0, check_ins: 0, active_contracts: 0 },
        previous_period: { revenue: 0, new_members: 0, check_ins: 0 },
        growth: { revenue_change: 0, members_change: 0, check_ins_change: 0 },
      });
    }
  });

  // Fill in current period data
  currentRevenue.forEach(r => {
    const branch = branchMap.get(r.branchId);
    if (branch) branch.current_period.revenue = Number(r.total);
  });

  currentMembers.forEach(m => {
    const branch = branchMap.get(m.branchId);
    if (branch) branch.current_period.new_members = Number(m.count);
  });

  currentCheckIns.forEach(c => {
    const branch = branchMap.get(c.branchId);
    if (branch) branch.current_period.check_ins = Number(c.count);
  });

  currentContracts.forEach(c => {
    const branch = branchMap.get(c.branchId);
    if (branch) branch.current_period.active_contracts = Number(c.count);
  });

  // Fill in previous period data
  previousRevenue.forEach(r => {
    const branch = branchMap.get(r.branchId);
    if (branch) branch.previous_period.revenue = Number(r.total);
  });

  previousMembers.forEach(m => {
    const branch = branchMap.get(m.branchId);
    if (branch) branch.previous_period.new_members = Number(m.count);
  });

  previousCheckIns.forEach(c => {
    const branch = branchMap.get(c.branchId);
    if (branch) branch.previous_period.check_ins = Number(c.count);
  });

  // Calculate growth percentages
  const calculateGrowth = (current: number, previous: number): number => {
    if (previous === 0) return current > 0 ? 100 : 0;
    return ((current - previous) / previous) * 100;
  };

  branchMap.forEach(branch => {
    branch.growth.revenue_change = calculateGrowth(
      branch.current_period.revenue,
      branch.previous_period.revenue
    );
    branch.growth.members_change = calculateGrowth(
      branch.current_period.new_members,
      branch.previous_period.new_members
    );
    branch.growth.check_ins_change = calculateGrowth(
      branch.current_period.check_ins,
      branch.previous_period.check_ins
    );
  });

  // Convert to array and calculate rankings
  const data = Array.from(branchMap.values());

  // Sort for rankings
  const byRevenue = [...data].sort((a, b) => b.current_period.revenue - a.current_period.revenue);
  const byGrowth = [...data].sort((a, b) => b.growth.revenue_change - a.growth.revenue_change);
  const byCheckIns = [...data].sort((a, b) => b.current_period.check_ins - a.current_period.check_ins);

  // Pre-index revenue rank for O(1) lookups
  const rankMap = new Map<string, number>();
  for (let i = 0; i < byRevenue.length; i++) {
    rankMap.set(byRevenue[i].branch_id, i + 1);
  }

  // Add rank to each item and calculate totals in a single pass
  let totalRevenue = 0;
  let totalPreviousRevenue = 0;
  let totalNewMembers = 0;
  let totalCheckIns = 0;
  let totalActiveContracts = 0;

  const dataWithRank = new Array(data.length);
  for (let i = 0; i < data.length; i++) {
    const d = data[i];
    totalRevenue += d.current_period.revenue;
    totalPreviousRevenue += d.previous_period.revenue;
    totalNewMembers += d.current_period.new_members;
    totalCheckIns += d.current_period.check_ins;
    totalActiveContracts += d.current_period.active_contracts;

    dataWithRank[i] = {
      ...d,
      rank: rankMap.get(d.branch_id) || 1,
    };
  }

  return c.json({
    success: true,
    period: {
      current: { start, end },
      previous: { start: previousStart, end: previousEnd },
    },
    summary: {
      total_revenue: totalRevenue,
      total_revenue_growth: calculateGrowth(totalRevenue, totalPreviousRevenue),
      total_new_members: totalNewMembers,
      total_check_ins: totalCheckIns,
      total_active_contracts: totalActiveContracts,
    },
    data: dataWithRank,
    ranking: {
      by_revenue: byRevenue.map((d, i) => ({ branch_id: d.branch_id, branch_name: d.branch_name, value: d.current_period.revenue, rank: i + 1 })),
      by_growth: byGrowth.map((d, i) => ({ branch_id: d.branch_id, branch_name: d.branch_name, value: d.growth.revenue_change, rank: i + 1 })),
      by_check_ins: byCheckIns.map((d, i) => ({ branch_id: d.branch_id, branch_name: d.branch_name, value: d.current_period.check_ins, rank: i + 1 })),
    },
  });
});

// -----------------------------------------------------------------------------
// GET /api/reports/branch-performance/export - Export Branch Performance Report
// -----------------------------------------------------------------------------

app.get('/branch-performance/export', async (c) => {
  const branchId = c.req.query('branchId') || c.req.query('branch_id');
  const period = c.req.query('period') || 'month';
  const format = c.req.query('format') || 'csv';

  // Reuse the same logic as branch-performance endpoint
  const { start, end, previousStart, previousEnd } = branchWindow(period, localToday());

  const tenantBranches = await getStaffBranches(c);
  let branchIds = tenantBranches.map(b => b.id);
  if (branchId) {
    branchIds = branchIds.filter(id => id === branchId);
  }

  if (branchIds.length === 0) {
    const result = generateCsv(branchPerformanceColumns, []);
    return new Response(result.buffer, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="branch_performance_report.csv"`,
      },
    });
  }

  // Fetch data
  const [currentRevenue, currentMembers, currentCheckIns, currentContracts, previousRevenue] = await Promise.all([
    db.select(REPORT_BRANCH_REVENUE_SELECT)
    .from(payments)
    .where(and(
      buildBranchFilter(payments.branchId, branchIds),
      eq(payments.type, 'INCOME'),
      eq(payments.status, 'COMPLETED'),
      timestampInDays(payments.paymentDate, start, end)
    ))
    .groupBy(payments.branchId),

    db.select(REPORT_BRANCH_MEMBERS_COUNT_SELECT)
    .from(members)
    .where(and(buildBranchFilter(members.branchId, branchIds), timestampInDays(members.createdAt, start, end)))
    .groupBy(members.branchId),

    db.select(REPORT_BRANCH_CHECKINS_COUNT_SELECT)
    .from(checkIns)
    .where(and(buildBranchFilter(checkIns.branchId, branchIds), timestampInDays(checkIns.checkInTime, start, end)))
    .groupBy(checkIns.branchId),

    db.select(REPORT_BRANCH_CONTRACTS_COUNT_SELECT)
    .from(contracts)
    .where(and(buildBranchFilter(contracts.branchId, branchIds), eq(contracts.status, 'ACTIVE')))
    .groupBy(contracts.branchId),

    db.select(REPORT_BRANCH_REVENUE_SELECT)
    .from(payments)
    .where(and(
      buildBranchFilter(payments.branchId, branchIds),
      eq(payments.type, 'INCOME'),
      eq(payments.status, 'COMPLETED'),
      timestampInDays(payments.paymentDate, previousStart, previousEnd)
    ))
    .groupBy(payments.branchId),
  ]);

  // Build export data
  const revenueMap = new Map(currentRevenue.map(r => [r.branchId, Number(r.total)]));
  const membersMap = new Map(currentMembers.map(m => [m.branchId, Number(m.count)]));
  const checkInsMap = new Map(currentCheckIns.map(c => [c.branchId, Number(c.count)]));
  const contractsMap = new Map(currentContracts.map(c => [c.branchId, Number(c.count)]));
  const prevRevenueMap = new Map(previousRevenue.map(r => [r.branchId, Number(r.total)]));
  const branchIdSet = new Set(branchIds);

  const exportData = tenantBranches
    .filter(b => branchIdSet.has(b.id))
    .map(b => {
      const currentRev = revenueMap.get(b.id) || 0;
      const prevRev = prevRevenueMap.get(b.id) || 0;
      const growth = prevRev === 0 ? (currentRev > 0 ? 100 : 0) : ((currentRev - prevRev) / prevRev) * 100;

      return {
        branchName: b.name,
        revenue: currentRev,
        previousRevenue: prevRev,
        revenueGrowth: growth.toFixed(1) + '%',
        newMembers: membersMap.get(b.id) || 0,
        checkIns: checkInsMap.get(b.id) || 0,
        activeContracts: contractsMap.get(b.id) || 0,
      };
    })
    .sort((a, b) => b.revenue - a.revenue);

  const filename = `分店業績報表_${localToday()}`;

  if (format === 'xlsx' || format === 'excel') {
    const result = await generateExcel(branchPerformanceColumns, exportData, '分店業績報表');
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

  const result = generateCsv(branchPerformanceColumns, exportData);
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
function coachScope(tenantId: string, branchIds: string[], start: Date, end: Date, coachId?: string) {
  const visits = db.select({ id: classSessions.instructorId }).from(classSessions)
    .where(and(inArray(classSessions.branchId, branchIds), eq(classSessions.sessionStatus, 'COMPLETED'),
      gte(classSessions.sessionDate, localToday(start)), lte(classSessions.sessionDate, localToday(end))));
  return and(eq(branches.tenantId, tenantId), eq(employees.status, 'ACTIVE'), coachId ? eq(employees.id, coachId) : undefined,
    or(buildBranchFilter(employees.branchId, branchIds), inArray(employees.id, visits)));
}

// GET /api/reports/coach-performance - Coach Performance Report
// -----------------------------------------------------------------------------

app.get('/coach-performance', async (c) => {
  const coachId = c.req.query('coachId') || c.req.query('coach_id');
  const branchId = c.req.query('branchId') || c.req.query('branch_id');
  const period = c.req.query('period') || 'month'; // month, quarter, year

  // Calculate date range based on period
  const today = new Date();
  let startDate: Date;
  let endDate: Date = new Date(today);

  switch (period) {
    case 'quarter':
      startDate = new Date(today);
      startDate.setMonth(startDate.getMonth() - 3);
      break;
    case 'year':
      startDate = new Date(today);
      startDate.setFullYear(startDate.getFullYear() - 1);
      break;
    case 'month':
    default:
      startDate = new Date(today);
      startDate.setMonth(startDate.getMonth() - 1);
      break;
  }

  // Get all branches for tenant
  const tenantBranches = await getStaffBranches(c);
  let branchIds = tenantBranches.map(b => b.id);
  if (branchId) {
    branchIds = branchIds.filter(id => id === branchId);
  }

  if (branchIds.length === 0) {
    return c.json({
      success: true,
      period: { start_date: localToday(startDate), end_date: localToday(endDate) },
      summary: {
        total_coaches: 0,
        total_classes_taught: 0,
        total_students: 0,
        average_satisfaction: 0,
      },
      data: [],
    });
  }

  const coachesWithClasses = await db
    .select(REPORT_COACH_EMPLOYEES_SELECT)
    .from(employees)
    .innerJoin(branches, eq(employees.branchId, branches.id))
    .innerJoin(jobTitles, eq(employees.jobTitleId, jobTitles.id))
    .where(coachScope(c.get('tenantId')!, branchIds, startDate, endDate, coachId));

  const coachIdList = coachesWithClasses.map(c => c.id);

  if (coachIdList.length === 0) {
    return c.json({
      success: true,
      period: { start_date: localToday(startDate), end_date: localToday(endDate) },
      summary: {
        total_coaches: 0,
        total_classes_taught: 0,
        total_students: 0,
        average_satisfaction: 0,
      },
      data: [],
    });
  }

  // Fetch all metrics in parallel
  const [
    classesCount,
    studentsCount,
    reviewsData,
    bookingStats,
    notesCount,
    lessonPlansCount,
    classesByCategory,
  ] = await Promise.all([
    // Classes taught (completed sessions)
    db.select(REPORT_COACH_COMPLETED_SESSIONS_SELECT)
    .from(classSessions)
    .where(and(
      isNotNull(classSessions.instructorId),
      inArray(classSessions.instructorId, coachIdList),
      inArray(classSessions.branchId, branchIds),
      eq(classSessions.sessionStatus, 'COMPLETED'),
      gte(classSessions.sessionDate, localToday(startDate)),
      lte(classSessions.sessionDate, localToday(endDate))
    ))
    .groupBy(classSessions.instructorId),

    // Students count (distinct members assigned to coach)
    db.select(REPORT_COACH_STUDENTS_COUNT_SELECT)
    .from(coachMemberAssignments)
    .innerJoin(members, and(eq(coachMemberAssignments.memberId, members.id), inArray(members.branchId, branchIds)))
    .where(and(
      inArray(coachMemberAssignments.coachId, coachIdList),
      or(
        sql`${coachMemberAssignments.unassignedAt} IS NULL`,
        gte(coachMemberAssignments.unassignedAt, startDate)
      )
    ))
    .groupBy(coachMemberAssignments.coachId),

    // Reviews (average rating and count)
    // Use coachId column directly - more reliable than joining through classes
    db.select(REPORT_COACH_REVIEWS_SELECT)
    .from(classReviews)
    .innerJoin(members, and(eq(classReviews.memberId, members.id), inArray(members.branchId, branchIds)))
    .where(and(
      isNotNull(classReviews.coachId),
      inArray(classReviews.coachId, coachIdList),
      gte(classReviews.createdAt, startDate),
      lte(classReviews.createdAt, endDate)
    ))
    .groupBy(classReviews.coachId),

    // Booking stats (attendance rate)
    db.select(REPORT_COACH_BOOKING_STATS_SELECT)
    .from(bookings)
    .innerJoin(classSessions, eq(bookings.sessionId, classSessions.id))
    .where(and(
      isNotNull(classSessions.instructorId),
      inArray(classSessions.instructorId, coachIdList),
      inArray(classSessions.branchId, branchIds),
      gte(classSessions.sessionDate, localToday(startDate)),
      lte(classSessions.sessionDate, localToday(endDate))
    ))
    .groupBy(classSessions.instructorId),

    // Notes created
    db.select(REPORT_COACH_NOTES_COUNT_SELECT)
    .from(coachNotes)
    .innerJoin(members, and(eq(coachNotes.memberId, members.id), inArray(members.branchId, branchIds)))
    .where(and(
      inArray(coachNotes.coachId, coachIdList),
      gte(coachNotes.createdAt, startDate),
      lte(coachNotes.createdAt, endDate)
    ))
    .groupBy(coachNotes.coachId),

    // Lesson plans created
    db.select(REPORT_COACH_LESSON_PLANS_COUNT_SELECT)
    .from(lessonPlans)
    .leftJoin(classSessions, eq(lessonPlans.sessionId, classSessions.id))
    .where(and(
      or(and(isNull(lessonPlans.sessionId), inArray(lessonPlans.coachId,
        coachesWithClasses.filter(coach => branchIds.includes(coach.branchId)).map(coach => coach.id))),
      inArray(classSessions.branchId, branchIds)),
      inArray(lessonPlans.coachId, coachIdList),
      gte(lessonPlans.createdAt, startDate),
      lte(lessonPlans.createdAt, endDate)
    ))
    .groupBy(lessonPlans.coachId),

    // Classes by category
    db.select(REPORT_COACH_CLASSES_BY_CATEGORY_SELECT)
    .from(classSessions)
    .innerJoin(classes, eq(classSessions.classId, classes.id))
    .where(and(
      isNotNull(classSessions.instructorId),
      inArray(classSessions.instructorId, coachIdList),
      inArray(classSessions.branchId, branchIds),
      eq(classSessions.sessionStatus, 'COMPLETED'),
      gte(classSessions.sessionDate, localToday(startDate)),
      lte(classSessions.sessionDate, localToday(endDate))
    ))
    .groupBy(classSessions.instructorId, classes.category),
  ]);

  // Build lookup maps for O(1) coach metric lookups
  const classCountMap = new Map(classesCount.map(c => [c.instructorId, c]));
  const studentCountMap = new Map(studentsCount.map(s => [s.coachId, s]));
  const reviewsMap = new Map(reviewsData.map(r => [r.instructorId, r]));
  const bookingMap = new Map(bookingStats.map(b => [b.instructorId, b]));
  const notesMap = new Map(notesCount.map(n => [n.coachId, n]));
  const plansMap = new Map(lessonPlansCount.map(p => [p.coachId, p]));

  // Group classes by category per instructor
  const categoriesMap = new Map<string, Array<{ category: string | null; count: number }>>();
  for (let i = 0; i < classesByCategory.length; i++) {
    const item = classesByCategory[i];
    if (!item.instructorId) continue;
    let list = categoriesMap.get(item.instructorId);
    if (!list) {
      list = [];
      categoriesMap.set(item.instructorId, list);
    }
    list.push({ category: item.category, count: Number(item.count) });
  }

  // Build coach data
  const coachData = coachesWithClasses.map(coach => {
    const classCount = classCountMap.get(coach.id);
    const studentCount = studentCountMap.get(coach.id);
    const reviews = reviewsMap.get(coach.id);
    const booking = bookingMap.get(coach.id);
    const notes = notesMap.get(coach.id);
    const plans = plansMap.get(coach.id);
    const categories = categoriesMap.get(coach.id) || [];

    const attended = Number(booking?.attended || 0);
    const noShow = Number(booking?.noShow || 0);
    const attendanceRate = attended + noShow > 0
      ? (attended / (attended + noShow)) * 100
      : 0;

    return {
      coach_id: coach.id,
      coach_name: coach.fullName,
      coach_code: coach.employeeCode,
      branch_id: coach.branchId,
      branch_name: coach.branchName,
      job_title: coach.jobTitleName,
      metrics: {
        classes_taught: Number(classCount?.count || 0),
        total_students: Number(studentCount?.count || 0),
        satisfaction_rating: reviews?.avgRating ? Number(Number(reviews.avgRating).toFixed(1)) : null,
        review_count: Number(reviews?.reviewCount || 0),
        renewal_rate: null, // Would need more complex calculation
        attendance_rate: Number(attendanceRate.toFixed(1)),
        notes_created: Number(notes?.count || 0),
        lesson_plans_created: Number(plans?.count || 0),
      },
      details: {
        classes_by_category: categories,
      },
    };
  });

  // Filter out coaches with no activity if no specific coach requested
  const filteredData = coachId
    ? coachData
    : coachData.filter(c =>
        c.metrics.classes_taught > 0 ||
        c.metrics.total_students > 0 ||
        c.metrics.notes_created > 0 ||
        c.metrics.lesson_plans_created > 0
      );

  // Calculate summary in a single pass
  const totalCoaches = filteredData.length;
  let totalClasses = 0;
  let totalStudents = 0;
  let satisfactionSum = 0;
  let satisfactionCount = 0;

  for (let i = 0; i < totalCoaches; i++) {
    const m = filteredData[i].metrics;
    totalClasses += m.classes_taught;
    totalStudents += m.total_students;
    if (m.satisfaction_rating !== null) {
      satisfactionSum += m.satisfaction_rating;
      satisfactionCount++;
    }
  }

  const avgSatisfaction = satisfactionCount > 0
    ? satisfactionSum / satisfactionCount
    : 0;

  return c.json({
    success: true,
    period: { start_date: localToday(startDate), end_date: localToday(endDate) },
    summary: {
      total_coaches: totalCoaches,
      total_classes_taught: totalClasses,
      total_students: totalStudents,
      average_satisfaction: Number(avgSatisfaction.toFixed(1)),
    },
    data: filteredData,
  });
});

// -----------------------------------------------------------------------------
// GET /api/reports/coach-performance/export - Export Coach Performance Report
// -----------------------------------------------------------------------------

app.get('/coach-performance/export', async (c) => {
  const coachId = c.req.query('coachId') || c.req.query('coach_id');
  const branchId = c.req.query('branchId') || c.req.query('branch_id');
  const period = c.req.query('period') || 'month';
  const format = c.req.query('format') || 'csv';

  // Calculate date range
  const today = new Date();
  let startDate: Date;
  let endDate: Date = new Date(today);

  switch (period) {
    case 'quarter':
      startDate = new Date(today);
      startDate.setMonth(startDate.getMonth() - 3);
      break;
    case 'year':
      startDate = new Date(today);
      startDate.setFullYear(startDate.getFullYear() - 1);
      break;
    case 'month':
    default:
      startDate = new Date(today);
      startDate.setMonth(startDate.getMonth() - 1);
      break;
  }

  const tenantBranches = await getStaffBranches(c);
  let branchIds = tenantBranches.map(b => b.id);
  if (branchId) {
    branchIds = branchIds.filter(id => id === branchId);
  }

  if (branchIds.length === 0) {
    if (format === 'xlsx' || format === 'excel') {
      const result = await generateExcel(coachPerformanceColumns, [], '教練績效報表');
      return new Response(result.buffer, {
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="coach_performance_report.xlsx"`,
        },
      });
    }
    const result = generateCsv(coachPerformanceColumns, []);
    return new Response(result.buffer, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="coach_performance_report.csv"`,
      },
    });
  }

  const coachesWithClasses = await db
    .select(REPORT_COACH_EXPORT_EMPLOYEES_SELECT)
    .from(employees)
    .innerJoin(branches, eq(employees.branchId, branches.id))
    .where(coachScope(c.get('tenantId')!, branchIds, startDate, endDate, coachId));

  const coachIdList = coachesWithClasses.map(c => c.id);

  if (coachIdList.length === 0) {
    if (format === 'xlsx' || format === 'excel') {
      const result = await generateExcel(coachPerformanceColumns, [], '教練績效報表');
      return new Response(result.buffer, {
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="coach_performance_report.xlsx"`,
        },
      });
    }
    const result = generateCsv(coachPerformanceColumns, []);
    return new Response(result.buffer, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="coach_performance_report.csv"`,
      },
    });
  }

  // Fetch metrics
  const [classesCount, studentsCount, reviewsData, bookingStats] = await Promise.all([
    db.select(REPORT_COACH_COMPLETED_SESSIONS_SELECT)
    .from(classSessions)
    .where(and(
      isNotNull(classSessions.instructorId),
      inArray(classSessions.instructorId, coachIdList),
      inArray(classSessions.branchId, branchIds),
      eq(classSessions.sessionStatus, 'COMPLETED'),
      gte(classSessions.sessionDate, localToday(startDate)),
      lte(classSessions.sessionDate, localToday(endDate))
    ))
    .groupBy(classSessions.instructorId),

    db.select(REPORT_COACH_STUDENTS_COUNT_SELECT)
    .from(coachMemberAssignments)
    .innerJoin(members, and(eq(coachMemberAssignments.memberId, members.id), inArray(members.branchId, branchIds)))
    .where(and(
      inArray(coachMemberAssignments.coachId, coachIdList),
      or(
        sql`${coachMemberAssignments.unassignedAt} IS NULL`,
        gte(coachMemberAssignments.unassignedAt, startDate)
      )
    ))
    .groupBy(coachMemberAssignments.coachId),

    // Use coachId column directly - more reliable than joining through classes
    db.select(REPORT_COACH_REVIEWS_SELECT)
    .from(classReviews)
    .innerJoin(members, and(eq(classReviews.memberId, members.id), inArray(members.branchId, branchIds)))
    .where(and(
      isNotNull(classReviews.coachId),
      inArray(classReviews.coachId, coachIdList),
      gte(classReviews.createdAt, startDate),
      lte(classReviews.createdAt, endDate)
    ))
    .groupBy(classReviews.coachId),

    db.select(REPORT_COACH_BOOKING_STATS_SELECT)
    .from(bookings)
    .innerJoin(classSessions, eq(bookings.sessionId, classSessions.id))
    .where(and(
      isNotNull(classSessions.instructorId),
      inArray(classSessions.instructorId, coachIdList),
      inArray(classSessions.branchId, branchIds),
      gte(classSessions.sessionDate, localToday(startDate)),
      lte(classSessions.sessionDate, localToday(endDate))
    ))
    .groupBy(classSessions.instructorId),
  ]);

  // Build lookup maps for O(1) coach metric lookups
  const classCountMap = new Map(classesCount.map(c => [c.instructorId, c]));
  const studentCountMap = new Map(studentsCount.map(s => [s.coachId, s]));
  const reviewsMap = new Map(reviewsData.map(r => [r.instructorId, r]));
  const bookingMap = new Map(bookingStats.map(b => [b.instructorId, b]));

  // Build export data
  const exportData = coachesWithClasses.map(coach => {
    const classCount = classCountMap.get(coach.id);
    const studentCount = studentCountMap.get(coach.id);
    const reviews = reviewsMap.get(coach.id);
    const booking = bookingMap.get(coach.id);

    const attended = Number(booking?.attended || 0);
    const noShow = Number(booking?.noShow || 0);
    const attendanceRate = attended + noShow > 0
      ? (attended / (attended + noShow)) * 100
      : 0;

    return {
      coachName: coach.fullName,
      coachCode: coach.employeeCode,
      branchName: coach.branchName,
      classesTaught: Number(classCount?.count || 0),
      totalStudents: Number(studentCount?.count || 0),
      satisfactionRating: reviews?.avgRating ? Number(Number(reviews.avgRating).toFixed(1)) : '-',
      reviewCount: Number(reviews?.reviewCount || 0),
      attendanceRate: attendanceRate.toFixed(1) + '%',
    };
  }).filter(c => c.classesTaught > 0 || c.totalStudents > 0);

  const filename = `教練績效報表_${localToday()}`;

  if (format === 'xlsx' || format === 'excel') {
    const result = await generateExcel(coachPerformanceColumns, exportData, '教練績效報表');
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

  const result = generateCsv(coachPerformanceColumns, exportData);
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
// GET /api/reports/lesson-revenue - Revenue recognised as members attend
// -----------------------------------------------------------------------------

const lessonRevenueQuery = z.object({
  startDate: z.iso.date().default(() => localToday().slice(0, 8) + '01'),
  endDate: z.iso.date().default(() => localToday()),
  branchId: z.uuid().optional(),
  coachId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  format: z.enum(['csv', 'xlsx']).default('csv'),
}).refine(q => q.startDate <= q.endDate, '結束日期不可早於開始日期');

/** null when the caller may not see any of the requested branches. */
async function lessonRevenueFilter(c: Context<{ Variables: AuthVariables & TenantVariables }>, q: z.infer<typeof lessonRevenueQuery>) {
  const branchIds = (await getStaffBranchIds(c)).filter(id => !q.branchId || id === q.branchId);
  return branchIds.length ? { tenantId: c.get('tenantId')!, branchIds, startDate: q.startDate, endDate: q.endDate, coachId: q.coachId } : null;
}

app.get('/lesson-revenue', zValidator('query', lessonRevenueQuery), async c => {
  const q = c.req.valid('query');
  const filter = await lessonRevenueFilter(c, q);
  const [totals, rows] = filter
    ? await Promise.all([lessonRevenueTotals(filter), lessonRevenueRows(filter, { limit: q.limit, offset: (q.page - 1) * q.limit })])
    : [{ total: 0, lessons: 0, byCoach: [], byBranch: [] }, []];
  return c.json({ success: true, data: { ...totals, rows },
    pagination: { page: q.page, limit: q.limit, total: totals.lessons, totalPages: Math.ceil(totals.lessons / q.limit) } });
});

app.get('/lesson-revenue/export', zValidator('query', lessonRevenueQuery), async c => {
  const q = c.req.valid('query');
  const filter = await lessonRevenueFilter(c, q);
  const rows = filter ? await lessonRevenueRows(filter, { limit: EXPORT_ROW_LIMIT + 1 }) : [];
  if (rows.length > EXPORT_ROW_LIMIT) {
    return c.json({ success: false, error: `資料超過 ${EXPORT_ROW_LIMIT.toLocaleString()} 筆，請縮小篩選範圍後再匯出` }, 413);
  }
  const excel = q.format === 'xlsx';
  const result = excel ? await generateExcel(lessonRevenueColumns, rows, '課程認列收入') : generateCsv(lessonRevenueColumns, rows);
  if (!result.buffer) return c.json({ success: false, error: result.error || '匯出失敗' }, 500);
  if (filter) {
    const { startDate, endDate, branchId, coachId } = q;
    await recordExport(c, 'lesson_revenue', { startDate, endDate, branchId, coachId }, rows.length, filter.branchIds);
  }
  return new Response(result.buffer, { headers: {
    'Content-Type': excel ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${encodeURIComponent(`課程認列收入_${q.startDate}_${q.endDate}`)}.${q.format}"`,
  } });
});

export default app;
