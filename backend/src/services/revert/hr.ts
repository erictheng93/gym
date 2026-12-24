import { and, eq, inArray, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { attendances, employees, leaveBalances, performanceReviews, salaryRecords } from '../../db/index.js';
import { adjustBalance, canReview, logAction } from '../../routes/hr-requests.js';
import { addDays, addMonths, localToday } from '../../utils/report-dates.js';
import { closedPayrollMonth } from '../payroll-base.js';
import { blocked, netChanges, RevertError, type Change, type RevertContext, type RevertFlow, type RevertFlows } from './core.js';
import { restoreRows } from './rows.js';

type Row = Record<string, unknown>;
type Tx = RevertContext['tx'];

const monthOf = (value: unknown) => localToday(new Date(value as string | Date)).slice(0, 7);
const clockTime = (value: unknown) => value
  ? new Date(value as string | Date).toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }).slice(0, 16) : '未打卡';

async function employeeName(tx: Tx, id: string) {
  const [employee] = await tx.select({ name: employees.fullName }).from(employees).where(eq(employees.id, id));
  return employee?.name ?? '員工';
}

/** Payroll already approved for a month is final: nothing that feeds it may move. */
async function refuseClosedMonths(tx: Tx, employeeId: string, start: string, end: string) {
  const closed = await closedPayrollMonth(tx, employeeId, start, end);
  if (closed) blocked(`${closed} 的薪資單已核准或發放，無法還原；請改在之後的薪資單調整`);
}

// ---------------------------------------------------------------------------
// Attendance
// ---------------------------------------------------------------------------

/** Restores attendance rows after the checks shared with make-up approval undo. */
async function restoreAttendance(ctx: RevertContext, changes: Change[]) {
  const { tx } = ctx;
  const [row] = netChanges(changes, 'attendances');
  const [live] = await tx.select().from(attendances).where(eq(attendances.id, row!.id));
  if (!live && !row!.deleted) blocked('補打卡寫入的出勤紀錄之後已被刪除，請改用出勤更正');
  const employeeId = live?.employeeId ?? row!.before.employee_id as string;
  // Decision 102: a punch belongs to the month it started, also when an overnight check-out is in the next one
  const values = [live?.checkIn ?? live?.checkOut, row!.before.check_in ?? live?.checkIn ?? row!.before.check_out,
    row!.after.check_in ?? live?.checkIn ?? row!.after.check_out];
  const months = values.filter(Boolean).map(monthOf).sort();
  await refuseClosedMonths(tx, employeeId, months[0]!, months.at(-1)!);
  // Payroll before the punch, as corrections and make-up approvals lock them; the reverse order deadlocks with them.
  await tx.select({ id: attendances.id }).from(attendances).where(eq(attendances.id, row!.id)).for('update');
  await restoreRows(tx, changes);
  const [restored] = await tx.select().from(attendances).where(eq(attendances.id, row!.id));
  return { row: row!, employeeId, live, restored };
}

async function undoAttendance(ctx: RevertContext) {
  const { tx, user, changes } = ctx;
  const [row] = netChanges(changes, 'attendances');
  const [current] = await tx.select().from(attendances).where(eq(attendances.id, row!.id));
  // An update holds only the changed columns, so without the live row there is nothing left to go by.
  if (!current && !row!.deleted) blocked('這筆出勤紀錄之後已被刪除，請直接用打卡或補打卡處理');
  const owner = current?.employeeId ?? row!.before.employee_id as string;
  if (owner === user.employeeId) throw new RevertError(403, '不可更正自己的考勤記錄，請由其他主管處理');
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('attendance-clock'), hashtext(${owner}))`);
  if (row!.created && current?.checkOut && !row!.after.check_out) blocked('這筆打卡之後已打卡下班，請先還原下班打卡，或改用出勤更正');
  const { live, restored } = await restoreAttendance(ctx, changes);
  const name = await employeeName(tx, owner);
  if (!restored) return { effects: [`刪除 ${name} 於 ${clockTime(live!.checkIn)} 的打卡紀錄`] };
  const start = restored.checkIn ?? restored.checkOut!;
  if (row!.deleted) {
    const end = restored.checkOut ?? start;
    const [overlap] = await tx.execute(sql`select 1 from attendances where employee_id=${owner} and id<>${restored.id}
      and coalesce(check_in,check_out)<=${end.toISOString()}::timestamptz and coalesce(check_out,check_in)>=${start.toISOString()}::timestamptz limit 1`);
    if (overlap) blocked('刪除後同一時段已有其他出勤紀錄，請改用出勤更正');
  } else if (!restored.checkOut) {
    const [later] = await tx.execute(sql`select 1 from attendances where employee_id=${owner} and id<>${restored.id}
      and check_in>${start.toISOString()}::timestamptz limit 1`);
    if (later) blocked('下班打卡之後又有新的打卡紀錄，請改用出勤更正');
  }
  const times = `${clockTime(restored.checkIn)} 上班、${clockTime(restored.checkOut)}${restored.checkOut ? ' 下班' : '（下班）'}`;
  return { effects: [`${name} 的出勤${row!.deleted ? '重新建立' : '回到修改前'}：${times}`] };
}

// ---------------------------------------------------------------------------
// Leave and make-up requests
// ---------------------------------------------------------------------------

const requestKinds = {
  leave: { table: 'leave_requests', status: 'leave_status', label: '請假申請' },
  makeup: { table: 'makeup_requests', status: 'request_status', label: '補打卡申請' },
} as const;
const statusNames: Record<string, string> = { PENDING: '待審核', APPROVED: '已核准', REJECTED: '已退回', CANCELLED: '已取消' };

type Request = {
  employee_id: string; state: string; reviewable: boolean; leave_type: string | null; is_half_day: boolean | null;
  half_day_type: string | null; start_day: string; end_day: string; charged: number;
};

async function undoRequest(ctx: RevertContext, kind: keyof typeof requestKinds) {
  const { tx, user, changes, tenantId, reason } = ctx;
  const spec = requestKinds[kind];
  const change = changes.find(row => row.resourceType === spec.table)!;
  const created = change.action === 'create';
  // An early return moves the end date and leaves the request approved
  const longerEnd = kind === 'leave' && !created && !(spec.status in (change.oldValues as Row)) && (change.oldValues as Row).end_date
    ? localToday(new Date((change.oldValues as Row).end_date as string)) : null;
  const previous = created ? 'CANCELLED' : longerEnd ? 'APPROVED' : (change.oldValues as Row)[spec.status] as string;
  const done = longerEnd ? 'APPROVED' : (change.newValues as Row)[spec.status] as string;
  if (!user.employeeId) throw new RevertError(403, '帳號未連結員工');
  // Bringing approved leave back is approving it again, with the same right to decide on your own.
  const reviewable = canReview(user, kind === 'leave' && previous === 'APPROVED');
  const fields = kind === 'leave'
    ? sql`r.leave_type, r.is_half_day, r.half_day_type, (r.start_date AT TIME ZONE 'Asia/Taipei')::date::text AS start_day,
        (r.end_date AT TIME ZONE 'Asia/Taipei')::date::text AS end_day,
        coalesce((SELECT sum((a->>'days')::numeric) FROM jsonb_array_elements(r.balance_allocations) a), r.days_requested, 0)::float8 AS charged`
    : sql`r.target_date::text AS start_day, r.target_date::text AS end_day`;
  const [request] = await tx.execute<Request>(sql`SELECT r.employee_id, r.${sql.identifier(spec.status)} AS state, ${reviewable} AS reviewable, ${fields}
    FROM ${sql.identifier(spec.table)} r JOIN employees e ON e.id=r.employee_id JOIN branches b ON b.id=e.branch_id
    WHERE r.id=${change.resourceId} AND b.tenant_id=${tenantId} FOR NO KEY UPDATE OF e,r`);
  if (!request) blocked('找不到這筆申請');
  // Taking back a submission or a cancellation is also the applicant's own to do; a review never is.
  const ownAct = request.employee_id === user.employeeId && (created || (done === 'CANCELLED' && previous === 'PENDING'));
  if (!request.reviewable && !ownAct) throw new RevertError(403, '權限不足：需由有權審核這筆申請的主管還原');
  if (request.state !== done) blocked('這筆申請之後又有異動，請先還原較新的操作');

  // The days this undo moves: all of the request, or only those an early return gave back
  const from = longerEnd ? addDays(request.end_day, 1) : request.start_day;
  const to = longerEnd ?? request.end_day;
  await refuseClosedMonths(tx, request.employee_id, from, to);

  if (kind === 'leave' && done === 'APPROVED' && !longerEnd) {
    const charged = netChanges(changes, 'leave_balances').reduce((sum, row) => sum + Number(row.after.used_days ?? 0) - Number(row.before.used_days ?? 0), 0);
    if (charged > request.charged) blocked('這筆休假之後已提早銷假，請先還原提早銷假');
  }
  if (kind === 'leave' && (longerEnd || ['CANCELLED', 'REJECTED'].includes(done)) && previous !== 'CANCELLED') {
    const [overlap] = await tx.execute(sql`SELECT 1 FROM leave_requests WHERE employee_id=${request.employee_id} AND id<>${change.resourceId}
      AND leave_status IN ('PENDING','APPROVED') AND (start_date AT TIME ZONE 'Asia/Taipei')::date<=${to}::date
      AND (end_date AT TIME ZONE 'Asia/Taipei')::date>=${from}::date
      AND (NOT ${!!request.is_half_day} OR NOT coalesce(is_half_day,false) OR half_day_type IS NULL OR half_day_type=${request.half_day_type}) LIMIT 1`);
    if (overlap) blocked('這段期間之後又有其他請假申請，請先取消該申請');
  }

  // Move balances by exactly what the operation moved, so later requests on the same balance stay counted.
  for (const row of netChanges(changes, 'leave_balances')) {
    const [balance] = await tx.select().from(leaveBalances).where(eq(leaveBalances.id, row.id));
    if (!balance) blocked('找不到請假餘額');
    const delta = (field: string) => Number(row.before[field] ?? 0) - Number(row.after[field] ?? 0);
    try {
      await adjustBalance(tx, balance.employeeId, balance.leaveType, balance.year, delta('pending_days'), delta('used_days'), true);
    } catch (error) {
      if (error instanceof HTTPException) blocked(error.message);
      throw error;
    }
  }

  if (kind === 'makeup') {
    const punches = changes.filter(row => row.resourceType === 'attendances');
    if (punches.length) {
      try {
        await restoreAttendance(ctx, punches);
      } catch (error) {
        if (error instanceof RevertError && error.conflicts.length) blocked('補打卡寫入的出勤紀錄之後又被修改，請改用出勤更正');
        throw error;
      }
    }
  }

  // History is never removed: a submission is withdrawn as cancelled, and every undo adds its own log entry.
  if (created) await tx.execute(sql`UPDATE ${sql.identifier(spec.table)} SET ${sql.identifier(spec.status)}='CANCELLED' WHERE id=${change.resourceId}`);
  else await restoreRows(tx, [change]);
  await logAction(tx, kind, change.resourceId!, user.employeeId, 'REVOKE', previous, reason, done);

  const effects = [longerEnd
    ? `${await employeeName(tx, request.employee_id)} 的休假結束日由 ${request.end_day} 改回 ${longerEnd}`
    : `${await employeeName(tx, request.employee_id)} 的${spec.label}（${request.start_day}${request.end_day === request.start_day ? '' : ' 至 ' + request.end_day}）由「${statusNames[done]}」改為「${statusNames[previous]}」`];
  if (netChanges(changes, 'leave_balances').length) effects.push('假別餘額同步加回或扣除');
  if (changes.some(row => row.resourceType === 'attendances')) effects.push('補打卡寫入的出勤紀錄回到核准前');
  return { effects };
}

// ---------------------------------------------------------------------------
// Payroll
// ---------------------------------------------------------------------------

async function slipsOf(ctx: RevertContext) {
  const ids = netChanges(ctx.changes, 'salary_records').map(row => row.id);
  const slips = await ctx.tx.select().from(salaryRecords)
    .where(and(inArray(salaryRecords.id, ids), eq(salaryRecords.tenantId, ctx.tenantId)))
    .orderBy(salaryRecords.employeeId, salaryRecords.period).for('update');
  if (slips.length !== ids.length) blocked('薪資單之後已被刪除');
  return slips;
}

const slipNames = async (tx: Tx, slips: { employeeId: string; period: string }[]) =>
  slips.length === 1 ? `${await employeeName(tx, slips[0]!.employeeId)} ${slips[0]!.period} 的薪資單` : `${slips.length} 張薪資單`;

const generatePayroll: RevertFlow = { adminOnly: true, async run(ctx) {
  const slips = await slipsOf(ctx);
  const closed = slips.find(slip => slip.status !== 'PENDING');
  if (closed) blocked(`${await employeeName(ctx.tx, closed.employeeId)} ${closed.period} 的薪資單已核准或發放，整批無法還原`);
  await restoreRows(ctx.tx, ctx.changes);
  const rows = netChanges(ctx.changes, 'salary_records');
  const created = rows.filter(row => row.created).length;
  return { effects: [
    ...(created ? [`刪除本次新產生的 ${created} 張待核准薪資單`] : []),
    ...(rows.length > created ? [`${rows.length - created} 張重新計算的薪資單回到計算前的金額`] : []),
  ] };
} };

const editSlip: RevertFlow = { adminOnly: true, async run(ctx) {
  const slips = await slipsOf(ctx);
  if (slips[0]!.employeeId === ctx.user.employeeId) throw new RevertError(403, '不可調整自己的薪資');
  if (slips[0]!.status !== 'PENDING') blocked('薪資單已核准，不可改寫；請先還原核准');
  await restoreRows(ctx.tx, ctx.changes);
  return { effects: [`${await slipNames(ctx.tx, slips)}回到修改前的金額`] };
} };

async function unapprove(ctx: RevertContext) {
  const { tx, tenantId, user, changes } = ctx;
  const ids = netChanges(changes, 'salary_records').map(row => row.id);
  const keys = await tx.select({ employeeId: salaryRecords.employeeId, period: salaryRecords.period }).from(salaryRecords)
    .where(and(inArray(salaryRecords.id, ids), eq(salaryRecords.tenantId, tenantId)))
    .orderBy(salaryRecords.employeeId, salaryRecords.period);
  const first = addMonths(localToday(), -2).slice(0, 7);
  // Same advisory locks in the same order as approveSalaries: receipts being posted finish first.
  const locked = new Set<string>();
  for (const key of keys) {
    for (let month = first < key.period ? first : key.period; month <= key.period; month = addMonths(month + '-01', 1).slice(0, 7)) {
      if (locked.has(key.employeeId + month)) continue;
      locked.add(key.employeeId + month);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('payroll'), hashtext(${key.employeeId} || ${month}))`);
    }
  }
  const slips = await slipsOf(ctx);
  for (const slip of slips) {
    const who = `${await employeeName(tx, slip.employeeId)} ${slip.period}`;
    if (slip.employeeId === user.employeeId) throw new RevertError(403, '不能退回自己的薪資核准');
    if (slip.status === 'PAID') blocked(`${who} 的薪資單已發放，請先還原發放`);
    if (slip.status !== 'APPROVED') blocked(`${who} 的薪資單目前不是已核准狀態`);
    if (slip.period < first) blocked(`${who} 已超出可核准的三個月期間，退回後無法重新核准`);
    const [later] = await tx.execute<{ period: string }>(sql`select period from salary_records where employee_id=${slip.employeeId}
      and tenant_id=${tenantId} and period>${slip.period} and status in ('APPROVED','PAID')
      and id not in (${sql.join(ids.map(id => sql`${id}`), sql`, `)}) order by period limit 1`);
    if (later) blocked(`${who}：較晚的 ${later.period} 薪資單已核准，請先處理較晚的月份`);
    // Commission posted past this month because it was closed would be left in the wrong month.
    const approval = changes.find(row => row.resourceId === slip.id)!;
    const since = (field: string) => sql`exists (select 1 from audit_logs a where a.resource_type='payments' and a.resource_id=p.id
      and a.new_values ? ${field}::text and a.created_at > (select created_at from audit_logs where id=${approval.id}))`;
    const ownMonth = sql`greatest(${slip.period}::text, to_char(p.payment_date at time zone 'Asia/Taipei','YYYY-MM'))`;
    const [moved] = await tx.execute(sql`select 1 from payments p where p.tenant_id=${tenantId} and (
      p.commission_employee_id=${slip.employeeId} and p.commission_period > ${ownMonth} and ${since('commission_period')}
      or p.status='COMPLETED' and ${since('commission_clawback')} and exists (
        select 1 from jsonb_to_recordset(p.commission_clawback) part(employee_id uuid, period text)
        where part.employee_id=${slip.employeeId} and part.period > ${ownMonth})
      -- A voided refund's deduction handed back in a later month because this one was closed.
      or p.type='REFUND' and exists (
        select 1 from jsonb_to_recordset(p.commission_clawback) part(employee_id uuid, period text, returned_period text)
        where part.employee_id=${slip.employeeId} and part.period <= ${slip.period} and part.returned_period > ${slip.period})) limit 1`);
    if (moved) blocked(`${who}：核准後已有收款、作廢或退款的佣金順延到之後的月份，無法退回核准；請在下一期薪資單調整`);
  }
  await restoreRows(tx, changes);
  return { effects: [`${await slipNames(tx, slips)}回到待核准`,
    ...(changes.some(row => row.resourceType === 'payments') ? ['核准時併入本月的較早收款回到原佣金月份'] : [])] };
}

const unpay: RevertFlow = { adminOnly: true, async run(ctx) {
  const slips = await slipsOf(ctx);
  if (slips[0]!.status !== 'PAID') blocked('薪資單目前不是已發放狀態');
  await restoreRows(ctx.tx, ctx.changes);
  return { effects: [`${await slipNames(ctx.tx, slips)}回到已核准（僅用於誤按；已匯出的款項不會收回）`] };
} };

// ---------------------------------------------------------------------------
// Performance reviews
// ---------------------------------------------------------------------------

/** `decision` marks submit/approve/reject, where the four-eyes rule of decision 63 applies too. */
function review(effect: string, { decision = false, draft = false, untouched = false } = {}): RevertFlow {
  return { adminOnly: true, async run(ctx) {
    const { tx, user, changes, tenantId } = ctx;
    const change = changes.find(row => row.resourceType === 'performance_reviews')!;
    const [row] = await tx.select().from(performanceReviews)
      .where(and(eq(performanceReviews.id, change.resourceId!), eq(performanceReviews.tenantId, tenantId))).for('update');
    if (!row) blocked('這筆考核已不存在');
    if (row.employeeId === user.employeeId) throw new RevertError(403, '不可還原自己的績效考核');
    if (decision && (row.creatorUserId === user.id || (user.employeeId && [row.creatorEmployeeId, row.reviewerId].includes(user.employeeId)))) {
      throw new RevertError(403, '不可核准或退回自己撰寫的考核，請由其他主管處理');
    }
    if (draft && row.status !== 'DRAFT') blocked('考核已送出，請先還原送出或退回');
    if (untouched) {
      // Edits that were themselves reverted do not count.
      const [later] = await tx.execute(sql`select 1 from audit_logs a where a.resource_type='performance_reviews' and a.resource_id=${row.id}
        and a.created_at > (select created_at from audit_logs where id=${change.id}) and a.reverts_operation_id is null
        and not exists (select 1 from audit_logs r where r.reverts_operation_id=a.operation_id) limit 1`);
      if (later) blocked('退回之後考核內容又有修改，請先還原較新的操作');
    }
    await restoreRows(tx, changes);
    return { effects: [`${await employeeName(tx, row.employeeId)} ${row.reviewPeriod} 的績效考核${effect}`] };
  } };
}

/** Undoing a quota change needs the right to make it; a quota already drawn on fails the row or balance check. */
async function undoQuota({ tx, user, tenantId, changes }: RevertContext) {
  const [row] = netChanges(changes, 'leave_balances');
  const [balance] = await tx.execute<{ full_name: string; year: number; reviewable: boolean }>(sql`SELECT e.full_name, lb.year, ${canReview(user)} AS reviewable
    FROM leave_balances lb JOIN employees e ON e.id=lb.employee_id JOIN branches b ON b.id=e.branch_id WHERE lb.id=${row!.id} AND b.tenant_id=${tenantId}
    FOR UPDATE OF lb`); // Locked, so an application charging it now is either seen below or finds it gone
  if (!balance) blocked('找不到請假餘額');
  if (!balance.reviewable) throw new RevertError(403, '權限不足：需由有權審核該員工請假的主管還原');
  await restoreRows(tx, changes);
  return { effects: [`${balance.full_name} ${balance.year} 年度的特休額度${row!.created ? '改回未設定' : '回到修改前'}`] };
}

export const hrFlows: RevertFlows = {
  'POST /api/leave_balances/annual': { run: undoQuota },
  'POST /api/attendances': { run: undoAttendance },
  'PATCH /api/attendances/:id': { run: undoAttendance },
  'DELETE /api/attendances/:id': { run: undoAttendance },
  'POST /api/coach/attendance/clock-in': { run: undoAttendance },
  'POST /api/coach/attendance/clock-out': { run: undoAttendance },
  'POST /api/leave_requests': { run: ctx => undoRequest(ctx, 'leave') },
  'PATCH /api/leave_requests/:id': { run: ctx => undoRequest(ctx, 'leave') },
  'POST /api/leave_requests/:id/early-return': { run: ctx => undoRequest(ctx, 'leave') },
  'POST /api/makeup_requests': { run: ctx => undoRequest(ctx, 'makeup') },
  'POST /api/coach/me/makeup_requests': { run: ctx => undoRequest(ctx, 'makeup') },
  'PATCH /api/makeup_requests/:id': { run: ctx => undoRequest(ctx, 'makeup') },
  'POST /api/payroll/generate': generatePayroll,
  'PATCH /api/payroll/salary-records/:id': editSlip,
  'POST /api/payroll/salary-records/:id/approve': { adminOnly: true, run: unapprove },
  'POST /api/payroll/batch-approve': { adminOnly: true, run: unapprove },
  'POST /api/payroll/salary-records/:id/pay': unpay,
  'POST /api/performance/reviews': review('刪除', { draft: true }),
  'PATCH /api/performance/reviews/:id': review('回到修改前的內容', { draft: true }),
  'POST /api/performance/reviews/:id/submit': review('回到草稿', { decision: true }),
  'POST /api/performance/reviews/:id/approve': review('回到已提交，待審核', { decision: true }),
  'POST /api/performance/reviews/:id/reject': review('回到已提交，待審核', { decision: true, untouched: true }),
};
