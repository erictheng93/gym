import { and, eq, gt, inArray, ne, or, sql } from 'drizzle-orm';
import { bookings, checkIns, classes, classSchedules, classSessions, contracts, employees, members, membershipPlans,
  notifications, ptSessions, salaryRecords } from '../../db/index.js';
import { staffMayAccess } from '../../middleware/staff-permissions.js';
import { validInstructor, availableInstructor, cancelBooking, changeSessionInstructor, createBookingIn, lockBookingContracts,
  markBookingAttendance, refundBookingDeduction } from '../booking.js';
import { lockCoach } from '../branch-memberships.js';
import { lockMemberBookings, reservedClassCounts } from '../booking-reservations.js';
import { bookPtSession, cancelPtSession, lockedSession, notifyPtGroup, recordAttendance } from '../personal-training.js';
import { readSystemSettings } from '../system-settings.js';
import { assertUnchanged, blocked, netChanges, RevertError, type Change, type RevertContext, type RevertFlow, type RevertFlows } from './core.js';
import { restoreRows } from './rows.js';

const REVERT_REASON = '由操作紀錄還原';
const started = (date: string, time: string) => Date.parse(`${date}T${time}+08:00`) <= Date.now();
const hhmm = (time: string) => time.slice(0, 5);
const of = (ctx: RevertContext, id: string) => ({ tx: ctx.tx, changes: ctx.changes.filter(row => row.resourceId === id) });

/** A store manager needs the right to do the inverse by hand. */
async function needs(ctx: RevertContext, path: string) {
  if (ctx.user.role !== 'admin' && !await staffMayAccess(ctx.user, 'POST', path)) throw new RevertError(403, '權限不足');
}

function inBranch(ctx: RevertContext, branchId: string) {
  if (!ctx.branchIds.includes(branchId)) throw new RevertError(403, '沒有此分店的權限');
}

/** The one row of `table` the operation is about. */
function only(changes: Change[], table: string, match: (row: ReturnType<typeof netChanges>[number]) => boolean) {
  const rows = netChanges(changes, table).filter(match);
  if (rows.length !== 1) blocked('無法辨識這次操作的資料，請改用平常的功能處理');
  return rows[0]!;
}

async function bookingInfo(ctx: RevertContext, id: string) {
  const [row] = await ctx.tx.select({ memberId: bookings.memberId, member: members.fullName, contractId: bookings.contractId,
    sessionId: classSessions.id, date: classSessions.sessionDate, startTime: classSessions.startTime, course: classes.name,
    branchId: classSessions.branchId, instructorId: classSessions.instructorId })
    .from(bookings).innerJoin(classSessions, eq(classSessions.id, bookings.sessionId))
    .innerJoin(classes, eq(classes.id, classSessions.classId)).innerJoin(members, eq(members.id, bookings.memberId))
    .where(eq(bookings.id, id));
  if (!row) blocked('找不到這筆預約');
  inBranch(ctx, row.branchId);
  return { ...row, label: `${row.member} ${row.date} ${hhmm(row.startTime)}「${row.course}」` };
}

// Member lock, then the session, then the booking: the order booking and cancelling use.
async function lockBooking(ctx: RevertContext, id: string) {
  const info = await bookingInfo(ctx, id);
  await lockMemberBookings(ctx.tx, info.memberId);
  const [session] = await ctx.tx.select().from(classSessions).where(eq(classSessions.id, info.sessionId)).for('no key update');
  const [booking] = await ctx.tx.select().from(bookings).where(eq(bookings.id, id)).for('no key update');
  return { info, session: session!, booking: booking! };
}

const undoBooking: RevertFlow = { async run(ctx) {
  // A cancelled booking is re-activated in place; other rows of the operation are waitlist promotions, which stand.
  const { id } = only(ctx.changes, 'bookings', row => row.created || row.before.booking_status === 'CANCELLED');
  await needs(ctx, `/api/bookings/${id}/cancel`);
  const { info, session, booking } = await lockBooking(ctx, id);
  if (booking.bookingStatus === 'ATTENDED' || booking.bookingStatus === 'NO_SHOW') blocked('此預約已點名，無法撤銷；點名有誤請更正點名');
  if (booking.bookingStatus === 'CANCELLED') blocked('此預約已取消，不需再撤銷');
  if (session.sessionStatus !== 'SCHEDULED' || started(session.sessionDate, session.startTime)) blocked('課程已開始或已結束，無法撤銷預約');
  await assertUnchanged(of(ctx, id), 'bookings', ['booking_status', 'waitlist_position']);
  const result = await cancelBooking(ctx.tx, { branchIds: ctx.branchIds, bookingId: id, reason: `操作還原：${ctx.reason}`, waiveCancellationDeadline: true });
  if (!result.ok) blocked(result.error);
  return { effects: [`取消 ${info.label} 的${booking.bookingStatus === 'WAITLIST' ? '候補' : '預約'}，不受取消期限限制`,
    ...booking.bookingStatus === 'CONFIRMED' ? ['釋出的名額會依順位遞補候補'] : []] };
} };

const undoCancellation: RevertFlow = { async run(ctx) {
  const id = ctx.params[0]!;
  await needs(ctx, '/api/bookings');
  const { info, session, booking } = await lockBooking(ctx, id);
  if (booking.bookingStatus !== 'CANCELLED') blocked('會員已重新預約，或預約紀錄已變更');
  await assertUnchanged(of(ctx, id), 'bookings');
  if (session.sessionStatus !== 'SCHEDULED' || started(session.sessionDate, session.startTime)) blocked('課程已開始、結束或取消，無法恢復預約');
  if ((session.currentCount ?? 0) >= session.maxCapacity) blocked(`課堂已額滿（${session.currentCount}/${session.maxCapacity} 人），無法恢復預約`);
  if (session.waitlistCount) blocked(`目前有 ${session.waitlistCount} 人候補，恢復預約會插隊；請改由櫃檯重新預約排入候補`);
  const override = !booking.contractId && booking.overrideBy
    ? { reason: booking.overrideReason ?? ctx.reason, approvedBy: booking.overrideBy } : undefined;
  if (!booking.contractId && !override) blocked('原預約沒有指定合約，請由櫃檯重新預約');
  const result = await createBookingIn(ctx.tx, { tenantId: ctx.tenantId, branchIds: ctx.branchIds, sessionId: session.id,
    memberId: info.memberId, contractId: booking.contractId, restoredNonCancellable: booking.nonCancellable, override });
  if (!result.ok) blocked(result.error);
  if (result.booking.bookingStatus !== 'CONFIRMED') blocked('課堂已沒有空位，無法恢復預約');
  return { effects: [`重新成立 ${info.label} 的正式預約，沿用原合約`] };
} };

async function assertContractKept(ctx: RevertContext, contractId: string | null) {
  if (!contractId) return;
  const [contract] = await ctx.tx.select({ status: contracts.status }).from(contracts).where(eq(contracts.id, contractId)).for('no key update');
  if (contract?.status === 'TRANSFERRED') blocked('原合約已轉讓，無法更改點名');
}

async function assertPayrollOpen(ctx: RevertContext, coachId: string | null, date: string) {
  if (!coachId) return;
  const period = date.slice(0, 7);
  const slips = await ctx.tx.select({ status: salaryRecords.status }).from(salaryRecords)
    .where(and(eq(salaryRecords.employeeId, coachId), eq(salaryRecords.period, period))).for('share');
  if (slips.some(slip => slip.status === 'APPROVED' || slip.status === 'PAID')) blocked(`教練 ${period} 的薪資單已核准，無法更改點名`);
}

const summarize = (lines: string[]) => lines.length > 3 ? [...lines.slice(0, 3), `另有 ${lines.length - 3} 筆點名一併還原`] : lines;

/** Group attendance by staff, coach, member QR or the closing job: every mark of the operation, or none. */
const undoAttendance: RevertFlow = { async run(ctx) {
  const marks = netChanges(ctx.changes, 'bookings')
    .filter(row => ['ATTENDED', 'NO_SHOW'].includes(row.after.booking_status as string)
      && ['CONFIRMED', 'ATTENDED', 'NO_SHOW'].includes(row.before.booking_status as string));
  const records = ctx.changes.filter(row => row.resourceType === 'class_records');
  if (!marks.length && !records.length) blocked('這次操作沒有可還原的點名（自動結課本身無法還原）');
  const lines: string[] = [];
  if (marks.length) {
    await needs(ctx, `/api/bookings/${marks[0]!.id}/attend`);
    const info = new Map<string, Awaited<ReturnType<typeof bookingInfo>>>();
    for (const { id } of marks) info.set(id, await bookingInfo(ctx, id));
    await ctx.tx.select({ id: classSessions.id }).from(classSessions)
      .where(inArray(classSessions.id, [...info.values()].map(row => row.sessionId))).orderBy(classSessions.id).for('no key update');
    await lockBookingContracts(ctx.tx, [...info.values()].map(row => row.contractId));
    const key = (id: string) => info.get(id)!.contractId + id;
    for (const { id, before, after } of [...marks].sort((a, b) => key(a.id).localeCompare(key(b.id)))) {
      const row = info.get(id)!;
      const [session] = await ctx.tx.select().from(classSessions).where(eq(classSessions.id, row.sessionId));
      const [booking] = await ctx.tx.select().from(bookings).where(eq(bookings.id, id)).for('no key update');
      await assertUnchanged(of(ctx, id), 'bookings');
      if (session!.sessionStatus === 'CANCELLED') blocked('課堂已取消，無法更改點名');
      await assertContractKept(ctx, booking!.contractId);
      await assertPayrollOpen(ctx, session!.instructorId, session!.sessionDate);
      const prior = before.booking_status as string;
      const previous = {
        ...'attended_at' in before && { attendedAt: before.attended_at ? new Date(before.attended_at as string) : null },
        ...'attendance_method' in before && { attendanceMethod: before.attendance_method as 'QR' | 'MANUAL' | null },
      };
      if (prior === 'CONFIRMED' && session!.sessionStatus === 'SCHEDULED') {
        let refunded = 0;
        if (booking!.countDeducted) {
          const refund = await refundBookingDeduction(ctx.tx, { bookingId: id, contractId: booking!.contractId, memberId: booking!.memberId,
            tenantId: ctx.tenantId, deductedCounts: booking!.deductedCounts, sessionDate: session!.sessionDate,
            employeeId: ctx.user.employeeId, now: new Date() });
          if (!refund.ok) blocked(refund.error);
          refunded = refund.remainingCounts === null ? 0 : booking!.deductedCounts ?? 1;
        }
        await ctx.tx.update(bookings).set({ bookingStatus: 'CONFIRMED', attendedAt: null, attendanceMethod: null, ...previous,
          recognizedAmount: null, attendanceCorrectionReason: REVERT_REASON,
          countDeducted: false, deductedCounts: (before.deducted_counts ?? (booking!.countDeducted ? 0 : booking!.deductedCounts)) as number | null,
          updatedAt: new Date() }).where(eq(bookings.id, id));
        await assertCreditStillCovers(ctx, booking!.contractId);
        lines.push(`${row.label}：回到已預約${refunded ? `，退回 ${refunded} 堂` : ''}`);
      } else {
        const attended = prior === 'CONFIRMED' ? after.booking_status !== 'ATTENDED' : prior === 'ATTENDED';
        const result = await markBookingAttendance(ctx.tx, id, { attended, reason: REVERT_REASON, branchIds: ctx.branchIds,
          employeeId: ctx.user.employeeId });
        if (!result.ok) blocked(`${row.label}：${result.error}`);
        if (prior !== 'CONFIRMED' && Object.keys(previous).length) await ctx.tx.update(bookings).set(previous).where(eq(bookings.id, id));
        lines.push(`${row.label}：更正為${attended ? '出席' : '未到'}${result.remainingCounts === null ? '' : `，合約剩餘 ${result.remainingCounts} 堂`}`);
      }
    }
  }
  if (records.length) await restoreRows(ctx.tx, records);
  return { effects: [...summarize(lines), ...records.length ? ['本次填寫的上課紀錄一併還原'] : []] };
} };

async function assertCreditStillCovers(ctx: RevertContext, contractId: string | null) {
  if (!contractId) return;
  const [contract] = await ctx.tx.select({ remaining: contracts.remainingCounts, planType: membershipPlans.planType }).from(contracts)
    .innerJoin(membershipPlans, eq(membershipPlans.id, contracts.planId)).where(eq(contracts.id, contractId));
  if (contract?.planType === 'COUNT_BASED' && (contract.remaining ?? 0) < await reservedClassCounts(ctx.tx, contractId)) {
    blocked('合約剩餘堂數已被其他預約使用，無法回到已預約');
  }
}

async function ptInfo(ctx: RevertContext, id: string) {
  const [row] = await ctx.tx.select({ session: ptSessions, member: members.fullName, coach: employees.fullName }).from(ptSessions)
    .innerJoin(members, eq(members.id, ptSessions.memberId)).innerJoin(employees, eq(employees.id, ptSessions.coachId))
    .where(and(eq(ptSessions.id, id), eq(ptSessions.tenantId, ctx.tenantId)));
  if (!row) blocked('找不到這筆教練課');
  inBranch(ctx, row.session.branchId);
  return { ...row, label: `${row.member} ${row.session.sessionDate} ${hhmm(row.session.startTime)} 的教練課（${row.coach}）` };
}

const undoPtAttendance: RevertFlow = { async run(ctx) {
  const marks = netChanges(ctx.changes, 'pt_sessions').filter(row => ['COMPLETED', 'NO_SHOW'].includes(row.after.status as string));
  if (!marks.length) blocked('這次操作沒有可還原的教練課點名');
  const lines: string[] = [];
  await ctx.tx.select({ id: ptSessions.id }).from(ptSessions).where(inArray(ptSessions.id, marks.map(row => row.id)))
    .orderBy(ptSessions.id).for('no key update');
  const info = new Map<string, Awaited<ReturnType<typeof ptInfo>>>();
  for (const { id } of marks) info.set(id, await ptInfo(ctx, id));
  await lockBookingContracts(ctx.tx, [...info.values()].map(row => row.session.contractId));
  for (const { id, after } of marks.sort((a, b) => a.id.localeCompare(b.id))) {
    const { label } = info.get(id)!;
    const row = (await lockedSession(ctx.tx, id))!;
    if (row.session.attendanceCorrectedAt) blocked(`${label}：教練課點名只能更正一次，這堂已更正過`);
    await assertUnchanged(of(ctx, id), 'pt_sessions');
    await assertContractKept(ctx, row.session.contractId);
    await assertPayrollOpen(ctx, row.session.coachId, row.session.sessionDate);
    const attended = after.status !== 'COMPLETED';
    const result = await recordAttendance(ctx.tx, row.session, attended, readSystemSettings(row.settings).bookingSettings.deductNoShow,
      new Date(), ctx.user.employeeId ?? undefined, 'MANUAL', REVERT_REASON);
    if (!result.ok) blocked(`${label}：${result.error}`);
    const change = Number(row.session.countDeducted) - Number(result.session.countDeducted);
    lines.push(`${label}：更正為${attended ? '出席' : '未到'}${change > 0 ? '，退回 1 堂' : change < 0 ? '，扣 1 堂' : ''}`);
  }
  return { effects: [...summarize(lines), '教練課只能更正一次，還原後無法再改點名'] };
} };

type PtSession = typeof ptSessions.$inferSelect;

async function lockPtParticipants(ctx: RevertContext, sessions: PtSession[]) {
  for (const mid of [...new Set(sessions.map(s => s.memberId))].sort()) await lockMemberBookings(ctx.tx, mid);
  for (const cid of [...new Set(sessions.map(s => s.coachId))].sort()) await lockCoach(ctx.tx, cid);
}

function ptSummary(rows: PtSession[]) {
  const lessons = new Set(rows.map(s => s.groupId ?? s.id)).size;
  const people = rows.some(s => s.groupId) ? `，影響 ${new Set(rows.map(s => s.memberId)).size} 人` : '';
  const from = rows[0]!.sessionDate, to = rows[rows.length - 1]!.sessionDate;
  return `${lessons} 堂教練課（${from === to ? from : `${from} 至 ${to}`}）${people}`;
}

const undoPtBooking: RevertFlow = { async run(ctx) {
  const created = netChanges(ctx.changes, 'pt_sessions').filter(row => row.created);
  if (!created.length) blocked('找不到這次預約的教練課');
  const ids = created.map(row => row.id).sort();
  await needs(ctx, `/api/pt-sessions/${ids[0]!}/cancel`);
  // A coach can also add seats via /sessions. Only the operation that opened the lesson owns later joins.
  const groupIds = new Set(created.flatMap(r => typeof r.after.group_id === 'string' ? [r.after.group_id] : []));
  if (ctx.params.length) groupIds.clear(); // POST /member/pt/groups/:id only joins an existing lesson.
  if (groupIds.size === 1) {
    const [first] = await ctx.tx.select({ id: ptSessions.id }).from(ptSessions)
      .where(and(eq(ptSessions.tenantId, ctx.tenantId), inArray(ptSessions.groupId, [...groupIds])))
      .orderBy(ptSessions.createdAt, ptSessions.id).limit(1);
    if (!first || !ids.includes(first.id)) groupIds.clear();
  }
  const roster = () => ctx.tx.select().from(ptSessions).where(and(eq(ptSessions.tenantId, ctx.tenantId),
    or(inArray(ptSessions.id, ids), and(inArray(ptSessions.groupId, [...groupIds]), ne(ptSessions.status, 'CANCELLED')))))
    .orderBy(ptSessions.id);
  const before = await roster();
  if (ids.some(id => !before.some(s => s.id === id))) blocked('找不到這筆教練課');
  for (const row of before) inBranch(ctx, row.branchId);
  await lockPtParticipants(ctx, before);
  const liveRows = await roster().for('no key update');
  if (liveRows.length !== before.length || liveRows.some((s, i) => s.id !== before[i]!.id || s.memberId !== before[i]!.memberId
    || s.coachId !== before[i]!.coachId || s.branchId !== before[i]!.branchId || s.groupId !== before[i]!.groupId)) {
    blocked('名單剛有變動，請重新操作');
  }
  const multi = liveRows.length > 1;
  if (liveRows.some(r => r.status !== 'BOOKED' && r.status !== 'CANCELLED')) {
    blocked(multi ? '其中已有教練課完成點名，無法整批撤銷；請改用「取消這堂與之後的同一時段」' : '這堂教練課已點名，無法撤銷預約');
  }
  const toCancel = liveRows.filter(r => r.status === 'BOOKED')
    .sort((a, b) => a.sessionDate.localeCompare(b.sessionDate) || a.startTime.localeCompare(b.startTime));
  if (!toCancel.length) blocked(multi ? '這些教練課都已取消，不需再撤銷' : '這堂教練課已取消，不需再撤銷');
  if (toCancel.some(r => started(r.sessionDate, r.startTime))) {
    blocked(multi ? '其中已有教練課開始，無法整批撤銷；請改用「取消這堂與之後的同一時段」' : '這堂教練課已開始，無法撤銷預約');
  }
  const reason = `操作還原：${ctx.reason}`;
  if (!multi && !toCancel[0]!.groupId) {
    const onlyId = toCancel[0]!.id;
    const result = await cancelPtSession(ctx.tx, onlyId, { by: 'STAFF', reason, enforceDeadline: false });
    if (!result.ok) blocked(result.error);
    return { effects: [`取消 ${(await ptInfo(ctx, onlyId)).label}`, '會員與教練會收到取消通知，內容包含你填寫的還原原因'] };
  }
  const cancelled = [];
  for (const row of toCancel) {
    const result = await cancelPtSession(ctx.tx, row.id, { by: 'STAFF', reason, enforceDeadline: false, notify: false });
    if (!result.ok) blocked(result.error);
    cancelled.push(result.session);
  }
  await notifyPtGroup(ctx.tx, cancelled, 'pt_cancelled', { member: true, coach: true }, reason);
  const action = !groupIds.size && cancelled[0]!.groupId ? '撤銷補加名額' : '取消本次建立的';
  return { effects: [
    `${action} ${ptSummary(cancelled)}`,
    '會員與教練各會收到一則取消通知，內容包含你填寫的還原原因',
  ] };
} };

const undoPtCancellation: RevertFlow = { async run(ctx) {
  const rows = netChanges(ctx.changes, 'pt_sessions').filter(row => row.after.status === 'CANCELLED');
  if (!rows.length) blocked('找不到這次取消的教練課');
  const infos = new Map<string, Awaited<ReturnType<typeof ptInfo>>>();
  for (const { id } of rows) infos.set(id, await ptInfo(ctx, id));
  const items = [...infos.values()].sort((a, b) =>
    a.session.sessionDate.localeCompare(b.session.sessionDate) || a.session.startTime.localeCompare(b.session.startTime));
  await lockPtParticipants(ctx, items.map(i => i.session));
  const groups = items.flatMap(i => i.session.groupId ? [i.session.groupId] : []);
  if (groups.length) await ctx.tx.select({ id: ptSessions.id }).from(ptSessions)
    .where(and(eq(ptSessions.tenantId, ctx.tenantId), inArray(ptSessions.groupId, groups)))
    .orderBy(ptSessions.id).for('no key update');
  await lockBookingContracts(ctx.tx, items.map(i => i.session.contractId));
  const multi = items.length > 1 || groups.length > 0;
  const booked = [];
  for (const { session } of items) {
    if (session.status !== 'CANCELLED') blocked('教練課紀錄已變更');
    await assertUnchanged(of(ctx, session.id), 'pt_sessions');
    const result = await bookPtSession(ctx.tx, {
      tenantId: ctx.tenantId, coachId: session.coachId, memberId: session.memberId,
      sessionDate: session.sessionDate, startTime: hhmm(session.startTime),
      branchId: session.branchId, contractId: session.contractId, bookedBy: session.bookedBy,
      group: session.groupId ? { id: session.groupId, size: session.groupSize } : undefined,
      notify: !multi,
    });
    if (!result.ok) blocked(multi ? `${session.sessionDate} ${hhmm(session.startTime)}：${result.error}` : result.error);
    inBranch(ctx, result.session.branchId);
    booked.push(result.session);
  }
  if (multi) {
    await notifyPtGroup(ctx.tx, booked, 'pt_booked', { member: true, coach: true });
    return { effects: [
      `重新預約 ${ptSummary(booked)}，沿用原合約`,
      '會員與教練各會收到一則通知',
    ] };
  }
  return { effects: [`重新預約 ${items[0]!.label}，沿用原合約`, '會通知相關的會員與教練'] };
} };

const undoCheckIn: RevertFlow = { async run(ctx) {
  const { id } = only(ctx.changes, 'check_ins', row => row.created);
  const [row] = await ctx.tx.select({ member: members.fullName, at: checkIns.checkInTime, branchId: checkIns.branchId }).from(checkIns)
    .innerJoin(members, eq(members.id, checkIns.memberId)).where(eq(checkIns.id, id));
  if (!row) blocked('這筆入場紀錄已不存在');
  inBranch(ctx, row.branchId);
  await restoreRows(ctx.tx, ctx.changes);
  const at = row.at!.toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });
  return { effects: [`刪除 ${row.member} 於 ${at} 的入場紀錄`, '會員當天可重新入場；入場不扣堂，沒有堂數需要退回'] };
} };

async function sessionLabel(ctx: RevertContext, id: string) {
  const [row] = await ctx.tx.select({ session: classSessions, course: classes.name, active: classes.isActive, status: classes.status })
    .from(classSessions).innerJoin(classes, eq(classes.id, classSessions.classId)).where(eq(classSessions.id, id));
  if (!row) blocked('找不到這堂課');
  inBranch(ctx, row.session.branchId);
  return { ...row, label: `${row.session.sessionDate} ${hhmm(row.session.startTime)}「${row.course}」` };
}

async function assertCoachFree(ctx: RevertContext, session: typeof classSessions.$inferSelect) {
  if (!session.instructorId) return;
  const error = await availableInstructor(ctx.tx, ctx.tenantId, session.branchId, session.instructorId,
    session.sessionDate, session.startTime, session.endTime, session.id);
  if (error) blocked(error);
}

/** A single session was cancelled, or given to another coach. */
const undoSessionEdit: RevertFlow = { async run(ctx) {
  const { id, before, after } = only(ctx.changes, 'class_sessions', () => true);
  await ctx.tx.select({ id: classSessions.id }).from(classSessions).where(eq(classSessions.id, id)).for('no key update');
  const { session, label, active, status } = await sessionLabel(ctx, id);
  await assertUnchanged(of(ctx, id), 'class_sessions', ['current_count', 'waitlist_count']);

  if (after.session_status === 'CANCELLED') {
    if (started(session.sessionDate, session.startTime)) blocked('已過開課時間，無法重新開放');
    const { bookingSettings } = readSystemSettings(await tenantSettings(ctx));
    if (!bookingSettings.groupClassesEnabled) blocked('請先在系統設定開放團課');
    if (!active || status !== 'active') blocked('課程已停用，無法重新開放');
    await assertCoachFree(ctx, session);
    await ctx.tx.update(classSessions).set({ sessionStatus: 'SCHEDULED', currentCount: 0, waitlistCount: 0,
      cancelledReason: null, cancelledAt: null, cancelledBy: null, updatedAt: new Date() }).where(eq(classSessions.id, id));
    if (session.instructorId) await ctx.tx.insert(notifications).values({ tenantId: ctx.tenantId, targetEmployeeId: session.instructorId,
      notificationType: 'class_instructor_changed', referenceType: 'class_session', referenceId: id, title: '團課場次已恢復',
      message: `${label} 重新開放，請照常授課。` });
    const gone = netChanges(ctx.changes, 'bookings').filter(row => row.after.booking_status === 'CANCELLED').map(row => row.id);
    const names = gone.length ? await ctx.tx.select({ name: members.fullName }).from(bookings)
      .innerJoin(members, eq(members.id, bookings.memberId)).where(inArray(bookings.id, gone)).orderBy(members.fullName) : [];
    return { effects: [`重新開放 ${label}`, gone.length
      ? `原本取消的 ${gone.length} 位會員不會自動恢復，需由櫃檯重新預約：${names.slice(0, 5).map(row => row.name).join('、')}${names.length > 5 ? '等' : ''}`
      : '取消時沒有會員預約', ...gone.length ? ['取消時退回的堂數維持已退回'] : []] };
  }

  if (!('instructor_id' in after)) blocked('無法自動還原這次課堂修改，請從課表編輯');
  if (session.sessionStatus !== 'SCHEDULED') blocked('場次已結束或取消');
  const previous = before.instructor_id as string | null;
  if (!previous) blocked('原本沒有指定教練，請從課表編輯');
  const error = await changeSessionInstructor(ctx.tx, ctx.tenantId, session, previous);
  if (error) blocked(error);
  const [coach] = await ctx.tx.select({ name: employees.fullName }).from(employees).where(eq(employees.id, previous));
  return { effects: [`${label} 的教練改回 ${coach!.name}`, '會通知教練與已預約的會員'] };
} };

async function tenantSettings(ctx: RevertContext) {
  const [row] = await ctx.tx.execute<{ settings: unknown }>(sql`select settings from tenants where id=${ctx.tenantId}`);
  return row?.settings;
}

async function assertNoBookings(ctx: RevertContext, sessionIds: string[]) {
  if (!sessionIds.length) return;
  const rows = await ctx.tx.select({ id: bookings.id }).from(bookings)
    .where(and(inArray(bookings.sessionId, sessionIds), ne(bookings.bookingStatus, 'CANCELLED')));
  if (rows.length) blocked(`相關場次已有 ${rows.length} 筆預約，無法還原；請改為逐堂取消或調整`);
}

const lockSessions = (ctx: RevertContext, ids: string[]) => ctx.tx.select({ id: classSessions.id }).from(classSessions)
  .where(inArray(classSessions.id, ids)).orderBy(classSessions.id).for('no key update');

const undoSessionCreation: RevertFlow = { async run(ctx) {
  const rows = netChanges(ctx.changes, 'class_sessions');
  if (!rows.length) blocked('這次操作沒有建立任何場次');
  await lockSessions(ctx, rows.map(row => row.id));
  const labels = [];
  for (const { id } of rows) labels.push((await sessionLabel(ctx, id)).label);
  await assertNoBookings(ctx, rows.map(row => row.id));
  await restoreRows(ctx.tx, ctx.changes);
  return { effects: [`移除本次建立的 ${rows.length} 堂課（${labels.sort().slice(0, 3).join('、')}${labels.length > 3 ? '等' : ''}）`] };
} };

async function scheduleRow(ctx: RevertContext, id: string) {
  const [slot] = await ctx.tx.select({ slot: classSchedules, coach: classes.instructorId, course: classes.name }).from(classSchedules)
    .innerJoin(classes, eq(classes.id, classSchedules.classId)).where(eq(classSchedules.id, id)).for('no key update');
  if (!slot) blocked('找不到這筆每週排程');
  inBranch(ctx, slot.slot.branchId);
  return slot;
}

const undoScheduleCreation: RevertFlow = { async run(ctx) {
  const { id } = only(ctx.changes, 'class_schedules', row => row.created);
  const { course } = await scheduleRow(ctx, id);
  const [generated] = await ctx.tx.select({ id: classSessions.id }).from(classSessions).where(eq(classSessions.scheduleId, id)).limit(1);
  if (generated) blocked('已依此排程產生場次，無法撤回新增；請改為停用排程');
  await restoreRows(ctx.tx, ctx.changes);
  return { effects: [`刪除「${course}」本次新增的每週排程`] };
} };

const undoScheduleEdit: RevertFlow = { async run(ctx) {
  const scheduleId = ctx.params[0]!;
  await scheduleRow(ctx, scheduleId);
  const ids = netChanges(ctx.changes, 'class_sessions').map(row => row.id);
  if (ctx.changes.some(row => !['class_schedules', 'class_sessions'].includes(row.resourceType))) blocked('這次修改連帶異動了預約，無法自動還原');
  if (ids.length) await lockSessions(ctx, ids);
  await assertNoBookings(ctx, ids);
  const [later] = await ctx.tx.select({ id: classSessions.id }).from(classSessions)
    .where(and(eq(classSessions.scheduleId, scheduleId), gt(classSessions.createdAt, ctx.changes[0]!.createdAt!))).limit(1);
  if (later) blocked('修改後已依新排程產生場次，無法自動還原；請直接修改排程');
  const read = () => ids.length ? ctx.tx.select().from(classSessions).where(inArray(classSessions.id, ids)) : Promise.resolve([]);
  const assertFuture = (rows: Awaited<ReturnType<typeof read>>) => {
    if (rows.some(row => started(row.sessionDate, row.startTime))) blocked('部分場次已過開課時間，無法還原');
  };
  assertFuture(await read());
  await restoreRows(ctx.tx, ctx.changes);
  const restored = await read();
  assertFuture(restored);
  for (const session of restored) if (session.sessionStatus === 'SCHEDULED') await assertCoachFree(ctx, session);
  const { slot, coach, course } = await scheduleRow(ctx, scheduleId);
  const instructor = slot.instructorId ?? coach;
  if (slot.status === 'active' && instructor) {
    if (!await validInstructor(ctx.tx, ctx.tenantId, slot.branchId, instructor)) {
      blocked('原排程的教練已不在職或不可在本店授課，無法還原');
    }
  }
  return { effects: [`「${course}」的每週排程回到修改前`, ...ids.length ? [`${ids.length} 堂尚無人預約的場次一併恢復原狀`] : []] };
} };

export const bookingFlows: RevertFlows = {
  'POST /api/bookings': undoBooking,
  'POST /api/member/bookings': undoBooking,
  'POST /api/bookings/:id/cancel': undoCancellation,
  'DELETE /api/member/bookings/:id': undoCancellation,
  'POST /api/bookings/:id/attend': undoAttendance,
  'POST /api/coach/classes/:id/attendance': undoAttendance,
  'POST /api/member/classes/attend': undoAttendance,
  'SYSTEM cron:class-attendance': undoAttendance,
  'POST /api/member/pt/sessions': undoPtBooking,
  'POST /api/member/pt/groups/:id': undoPtBooking,
  'POST /api/coach/pt/sessions': undoPtBooking,
  'POST /api/coach/pt/sessions/recurring': undoPtBooking,
  'POST /api/pt-sessions/:id/cancel': undoPtCancellation,
  'POST /api/member/pt/sessions/:id/cancel': undoPtCancellation,
  'POST /api/coach/pt/sessions/:id/cancel': undoPtCancellation,
  'POST /api/coach/pt/sessions/:id/attendance': undoPtAttendance,
  'POST /api/coach/pt/sessions/:id/signature': undoPtAttendance,
  'POST /api/member/pt/attend': undoPtAttendance,
  'SYSTEM cron:pt-attendance': undoPtAttendance,
  'POST /api/check-ins': undoCheckIn,
  'PATCH /api/classes/:id/sessions/:id': undoSessionEdit,
  'POST /api/coach/classes/:id/cancel': undoSessionEdit,
  'POST /api/classes/:id/sessions': undoSessionCreation,
  'POST /api/classes/schedules': undoScheduleCreation,
  'PATCH /api/classes/schedules/:id': undoScheduleEdit,
  'POST /api/coach/classes/:id/complete': { deny: '教練手動結課無法還原；點名有誤請到該筆點名紀錄個別更正' },
};
