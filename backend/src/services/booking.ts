import { readSystemSettings } from './system-settings.js';
import type { DbTransaction } from './contract-payment.js';
import { localToday } from '../utils/report-dates.js';
import { db, bookings, classSessions, classes, branches, tenants, members, membershipPlans, contracts, contractLogs, notifications } from '../db/index.js';
import { eq, and, lte, gte, desc, inArray, max, or, sql } from 'drizzle-orm';

// =============================================================================
// BOOKING SERVICE
// =============================================================================
// Booking rules shared by the staff route (routes/bookings.ts) and the member
// self-service route (routes/member-bookings.ts), so both enforce the same rules:
// - the session must belong to one of the caller's tenant branches
// - only SCHEDULED, non-past sessions can be booked
// - the member must be ACTIVE and not already hold a CONFIRMED/WAITLIST booking
// - a full session puts the booking on the waitlist
// - an open booking may be cancelled without charge. Seats freed before the
//   session starts are offered to eligible waitlisted members.
// No class count is deducted here: COUNT_BASED deduction happens at attendance
// (POST /api/bookings/:id/attend).

export type BookingFailure = { ok: false; status: 400 | 404; error: string; code?: string };

export type CreateBookingResult =
  | {
      ok: true;
      booking: {
        id: string;
        sessionId: string;
        memberId: string;
        contractId: string | null;
        bookingStatus: string | null;
        waitlistPosition: number | null;
        createdAt: Date | null;
      };
      message: string;
    }
  | BookingFailure;

export type CancelBookingResult = { ok: true; message: string } | BookingFailure;

export const liveWaitlistRank = sql<number | null>`case when ${bookings.bookingStatus} = 'WAITLIST' then (select count(*)::int from bookings w where w.session_id = ${bookings.sessionId} and w.booking_status = 'WAITLIST' and (w.waitlist_position, w.booked_at, w.id) <= (${bookings.waitlistPosition}, ${bookings.bookedAt}, ${bookings.id})) end`;

const BOOKING_RETURNING = {
  id: bookings.id,
  sessionId: bookings.sessionId,
  memberId: bookings.memberId,
  contractId: bookings.contractId,
  bookingStatus: bookings.bookingStatus,
  waitlistPosition: bookings.waitlistPosition,
  createdAt: bookings.createdAt,
};

export async function reservedClassCounts(tx: DbTransaction, contractId: string, excludingBookingId?: string) {
  const [row] = await tx.select({
    total: sql<number>`count(*)`.mapWith(Number),
  }).from(bookings)
    .innerJoin(classSessions, eq(classSessions.id, bookings.sessionId))
    .innerJoin(classes, eq(classes.id, classSessions.classId))
    .where(and(eq(bookings.contractId, contractId), eq(classes.requiresCount, true),
      eq(classSessions.sessionStatus, 'SCHEDULED'), eq(bookings.bookingStatus, 'CONFIRMED'),
      excludingBookingId ? sql`${bookings.id} <> ${excludingBookingId}` : undefined,
      sql`(${classSessions.sessionDate} + ${classSessions.endTime}) > (now() at time zone 'Asia/Taipei')`));
  return row!.total;
}

// The caller owns the session lock. Temporarily ineligible candidates retain their place.
async function promoteWaitlist(tx: DbTransaction, session: {
  id: string; sessionDate: string; tenantId: string | null; requiresCount: boolean | null;
}, seats: number, now: Date) {
  const promoted: string[] = [];
  const cancelled: string[] = [];
  if (seats <= 0) return { promoted, cancelled };
  // Lock order is contracts before members, as in resume / transfer and the expiry cron; the
  // reverse deadlocks with them. The session lock keeps this waitlist stable between both reads.
  const waitingContracts = await tx.select({ contractId: bookings.contractId }).from(bookings)
    .where(and(eq(bookings.sessionId, session.id), eq(bookings.bookingStatus, 'WAITLIST')));
  const ids = waitingContracts.flatMap(b => b.contractId ? [b.contractId] : []);
  const locked = ids.length ? await tx.select({
    id: contracts.id, memberId: contracts.memberId, tenantId: contracts.tenantId, status: contracts.status,
    startDate: contracts.startDate, endDate: contracts.endDate, remainingCounts: contracts.remainingCounts, planType: membershipPlans.planType,
  }).from(contracts).innerJoin(membershipPlans, eq(contracts.planId, membershipPlans.id)).where(inArray(contracts.id, ids))
    .orderBy(desc(contracts.endDate), contracts.id).for('no key update', { of: contracts }) : [];
  const waiting = await tx.select({ id: bookings.id, memberId: bookings.memberId, contractId: bookings.contractId,
    overrideBy: bookings.overrideBy, memberStatus: members.status, tenantId: members.tenantId })
    .from(bookings).innerJoin(members, eq(members.id, bookings.memberId))
    .where(and(eq(bookings.sessionId, session.id), eq(bookings.bookingStatus, 'WAITLIST')))
    .orderBy(bookings.waitlistPosition, bookings.bookedAt, bookings.id).for('share', { of: members });
  const byId = new Map(locked.map(c => [c.id, c]));
  const today = localToday(now);
  for (const candidate of waiting) {
    const contract = candidate.contractId ? byId.get(candidate.contractId) : undefined;
    const usableContract = contract && contract.memberId === candidate.memberId && contract.tenantId === session.tenantId
      && !['EXPIRED', 'CANCELLED', 'TRANSFERRED'].includes(contract.status ?? '') && contract.endDate >= session.sessionDate;
    const approvedOverride = !candidate.contractId && candidate.overrideBy;
    if (candidate.memberStatus !== 'ACTIVE' || candidate.tenantId !== session.tenantId || (!approvedOverride && !usableContract)) {
      const reason = candidate.memberStatus === 'ACTIVE' ? '合約資格已失效' : '會員資格已失效';
      await tx.update(bookings).set({ bookingStatus: 'CANCELLED', waitlistPosition: null, cancelledAt: now,
        cancelReason: reason, updatedAt: now }).where(eq(bookings.id, candidate.id));
      const sameTenant = candidate.tenantId === session.tenantId;
      await tx.insert(notifications).values({ tenantId: candidate.tenantId, targetMemberId: candidate.memberId,
        notificationType: 'waitlist_cancelled', title: '課程候補已取消',
        ...(sameTenant ? { referenceType: 'booking', referenceId: candidate.id,
          message: `您在 ${session.sessionDate} 的課程候補因${reason}已取消，如有疑問請洽櫃台。` }
          : { message: '您的候補資格已變更，一筆候補已取消。' }),
      });
      cancelled.push(candidate.id);
      continue;
    }
    if (contract && (contract.status !== 'ACTIVE' || contract.startDate > today)) continue;
    if (contract?.planType === 'COUNT_BASED' && session.requiresCount &&
        (contract.remainingCounts ?? 0) - await reservedClassCounts(tx, contract.id) < 1) {
      const [notice] = await tx.select({ id: notifications.id }).from(notifications).where(and(
        eq(notifications.referenceId, candidate.id), eq(notifications.notificationType, 'waitlist_credit'),
        sql`${notifications.createdAt} >= (select booked_at from bookings where id = ${candidate.id})`,
      )).limit(1);
      if (!notice) await tx.insert(notifications).values({ tenantId: candidate.tenantId, targetMemberId: candidate.memberId,
        notificationType: 'waitlist_credit', title: '候補堂數不足', referenceType: 'booking', referenceId: candidate.id,
        message: `您在 ${session.sessionDate} 的課程因可用堂數不足未能遞補，已保留候補順位，請洽櫃台。` });
      continue;
    }
    await tx.update(bookings).set({ bookingStatus: 'CONFIRMED', waitlistPosition: null, updatedAt: now })
      .where(eq(bookings.id, candidate.id));
    await tx.insert(notifications).values({ tenantId: candidate.tenantId, targetMemberId: candidate.memberId,
      notificationType: 'waitlist_promoted', title: '候補成功', referenceType: 'booking', referenceId: candidate.id,
      message: `您在 ${session.sessionDate} 的課程候補已轉為正式預約，請準時出席；如無法參加請記得取消。` });
    promoted.push(candidate.id);
    if (promoted.length === seats) break;
  }
  return { promoted, cancelled };
}

function lockMemberBookings(tx: DbTransaction, memberId: string) {
  return tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'member-bookings:' + memberId.toLowerCase()}, 0))`);
}

function futureMemberBookings(tx: DbTransaction, tenantId: string, memberId: string) {
  return tx.select({ id: bookings.id, status: bookings.bookingStatus, sessionId: classSessions.id,
    branchId: classSessions.branchId, sessionDate: classSessions.sessionDate, startTime: classSessions.startTime })
    .from(bookings)
    .innerJoin(classSessions, eq(classSessions.id, bookings.sessionId))
    .innerJoin(branches, eq(branches.id, classSessions.branchId))
    .where(and(eq(bookings.memberId, memberId), eq(branches.tenantId, tenantId),
      inArray(bookings.bookingStatus, ['CONFIRMED', 'WAITLIST']), eq(classSessions.sessionStatus, 'SCHEDULED'),
      sql`(${classSessions.sessionDate} + ${classSessions.startTime}) > (now() at time zone 'Asia/Taipei')`))
    .orderBy(classSessions.id);
}

// Reserve the member's booking set before the refund locks its contract. Cancellations
// promote waitlists, which take session, contract and member locks in that order.
export async function prepareRefundBookings(tx: DbTransaction, input: { tenantId: string; memberId: string; contractId: string }) {
  await lockMemberBookings(tx, input.memberId);
  const open = await futureMemberBookings(tx, input.tenantId, input.memberId).for('no key update', { of: classSessions });
  if (!open.length) return;
  const waiting = tx.select({ id: bookings.contractId }).from(bookings)
    .where(and(inArray(bookings.sessionId, open.map(b => b.sessionId)), eq(bookings.bookingStatus, 'WAITLIST')));
  await tx.select({ id: contracts.id }).from(contracts)
    .where(or(eq(contracts.id, input.contractId), inArray(contracts.id, waiting)))
    .orderBy(desc(contracts.endDate), contracts.id).for('no key update');
}

export async function cancelRefundBookings(tx: DbTransaction, input: { tenantId: string; memberId: string }) {
  const open = await futureMemberBookings(tx, input.tenantId, input.memberId);
  for (const booking of open) {
    const result = await cancelBooking(tx, { branchIds: [booking.branchId], bookingId: booking.id,
      memberId: input.memberId, reason: '合約已全額退款', waiveCancellationDeadline: true });
    if (!result.ok) throw new Error(`Refund could not cancel booking ${booking.id}: ${result.error}`);
  }
  if (open.length) await tx.insert(notifications).values(open.map(b => ({
    tenantId: input.tenantId, targetMemberId: input.memberId, notificationType: 'booking_cancelled',
    title: b.status === 'WAITLIST' ? '課程候補已取消' : '課程預約已取消', referenceType: 'booking', referenceId: b.id,
    message: `您在 ${b.sessionDate} ${b.startTime.slice(0, 5)} 的課程因合約全額退款已取消，如有疑問請洽櫃台。`,
  })));
}

export async function createBooking(input: {
  tenantId: string;
  branchIds: string[];
  sessionId: string;
  memberId: string;
  contractId?: string | null;
  /** Manager+ exception: booked without a contract; recorded on the booking. Never deducts sessions. */
  override?: { reason: string; approvedBy: string };
}): Promise<CreateBookingResult> {
  const { branchIds, sessionId, memberId } = input;

  return db.transaction(async (tx) => {
    await lockMemberBookings(tx, memberId);
    const [member] = await tx.select({ status: members.status }).from(members)
      .where(and(eq(members.id, memberId), eq(members.tenantId, input.tenantId))).limit(1);
    if (!member || member.status !== 'ACTIVE') {
      return { ok: false, status: 400, error: '會員不存在或狀態無效' } as const;
    }

    const [session] = await tx
      .select({
        id: classSessions.id,
        branchId: classSessions.branchId,
        sessionStatus: classSessions.sessionStatus,
        sessionDate: classSessions.sessionDate,
        maxCapacity: classSessions.maxCapacity,
        startTime: classSessions.startTime,
        requiresCount: classes.requiresCount,
        currentCount: classSessions.currentCount,
        waitlistCount: classSessions.waitlistCount,
      })
      .from(classSessions)
      .innerJoin(classes, eq(classes.id, classSessions.classId))
      .where(and(eq(classSessions.id, sessionId), inArray(classSessions.branchId, branchIds)))
      .limit(1)
      .for('no key update', { of: classSessions });

    if (!session) {
      return { ok: false, status: 404, error: '課程場次不存在' } as const;
    }

    if (session.sessionStatus !== 'SCHEDULED') {
      return { ok: false, status: 400, error: '此課程已取消或已結束' } as const;
    }

    if (new Date(`${session.sessionDate}T${session.startTime}+08:00`) < new Date()) {
      return { ok: false, status: 400, error: '無法預約過去的課程' } as const;
    }

    const [existing] = await tx.select({ id: bookings.id, bookingStatus: bookings.bookingStatus })
      .from(bookings).where(and(eq(bookings.sessionId, sessionId), eq(bookings.memberId, memberId))).limit(1);

    if (existing && (existing.bookingStatus === 'CONFIRMED' || existing.bookingStatus === 'WAITLIST')) {
      return { ok: false, status: 400, error: '您已預約此課程' } as const;
    }

    // (sessionId, memberId) is unique, so a member who attended / no-showed cannot rebook.
    if (existing && existing.bookingStatus !== 'CANCELLED') {
      return { ok: false, status: 400, error: '此課程已有預約紀錄，無法重複預約' } as const;
    }

    const currentCount = session.currentCount ?? 0;
    const waitlistCount = session.waitlistCount ?? 0;
    const joinQueue = currentCount >= session.maxCapacity || waitlistCount > 0;
    const bookingStatus: 'CONFIRMED' | 'WAITLIST' = joinQueue ? 'WAITLIST' : 'CONFIRMED';
    let contractId = null;
    if (!input.override) {
      const today = localToday();
      const candidateQuery = tx.select({ id: contracts.id, remainingCounts: contracts.remainingCounts, planType: membershipPlans.planType })
        .from(contracts).innerJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
        .where(and(eq(contracts.memberId, memberId), eq(contracts.tenantId, input.tenantId),
          eq(contracts.status, 'ACTIVE'), lte(contracts.startDate, today), gte(contracts.endDate, session.sessionDate),
          input.contractId ? eq(contracts.id, input.contractId) : undefined))
        .orderBy(desc(contracts.endDate), contracts.id);
      const candidates = await (joinQueue ? candidateQuery : candidateQuery.for('no key update', { of: contracts }));
      if (!candidates.length) {
        return { ok: false, status: 400, code: 'NO_VALID_CONTRACT',
          error: input.contractId ? '此合約無法用於預約' : '沒有有效合約，無法預約課程' } as const;
      }
      // Keep the common contract lock order. Prefer a covering time-based plan so
      // the member's package credits remain available for classes that need them.
      contractId = candidates.find(c => c.planType === 'TIME_BASED')?.id ?? null;
      for (const contract of candidates) {
        if (contractId) break;
        if (session.requiresCount) {
          const reserved = await reservedClassCounts(tx, contract.id);
          if ((contract.remainingCounts ?? 0) - reserved < 1) continue;
        }
        contractId = contract.id;
        break;
      }
      if (!contractId) return { ok: false, status: 400, error: '合約可預約堂數不足' } as const;
    }

    let waitlistPosition = null;
    if (joinQueue) {
      // Removing or promoting a member leaves gaps in the stored queue positions.
      const [tail] = await tx.select({ position: max(bookings.waitlistPosition) })
        .from(bookings)
        .where(and(eq(bookings.sessionId, sessionId), eq(bookings.bookingStatus, 'WAITLIST')));
      waitlistPosition = Math.max(waitlistCount, tail?.position ?? 0) + 1;
    }

    const values = {
      contractId,
      overrideReason: input.override?.reason ?? null,
      overrideBy: input.override?.approvedBy ?? null,
      bookingStatus,
      waitlistPosition,
    };

    // A previously cancelled booking is re-activated in place (unique (session, member)).
    const [booking] = existing
      ? await tx
          .update(bookings)
          .set({ ...values, bookedAt: new Date(), cancelledAt: null, cancelReason: null, updatedAt: new Date() })
          .where(eq(bookings.id, existing.id))
          .returning(BOOKING_RETURNING)
      : await tx
          .insert(bookings)
          .values({ sessionId, memberId, ...values })
          .returning(BOOKING_RETURNING);

    const { promoted, cancelled } = joinQueue && session.maxCapacity > currentCount
      ? await promoteWaitlist(tx, { ...session, tenantId: input.tenantId },
        session.maxCapacity - currentCount, new Date()) : { promoted: [], cancelled: [] };
    await tx.update(classSessions).set({
      currentCount: currentCount + (joinQueue ? promoted.length : 1),
      waitlistCount: waitlistCount + Number(joinQueue) - promoted.length - cancelled.length,
      updatedAt: new Date(),
    }).where(eq(classSessions.id, sessionId));

    if (cancelled.includes(booking!.id)) {
      return { ok: false, status: 400, error: '會員或合約資格已失效，無法遞補' } as const;
    }
    const confirmed = !joinQueue || promoted.includes(booking!.id);
    return {
      ok: true,
      booking: confirmed ? { ...booking!, bookingStatus: 'CONFIRMED', waitlistPosition: null } : { ...booking!, waitlistPosition: waitlistCount + 1 - promoted.length - cancelled.length },
      message: confirmed ? '預約成功！' : `已加入候補名單，目前排序第 ${waitlistCount + 1 - promoted.length - cancelled.length} 位`,
    } as const;
  });
}

export async function cancelBooking(tx: DbTransaction, input: {
  branchIds: string[];
  bookingId: string;
  /** When set, the booking must belong to this member (member self-service). */
  memberId?: string;
  reason?: string;
  waiveCancellationDeadline?: boolean;
}): Promise<CancelBookingResult> {
  const { branchIds, bookingId } = input;

  // Booking creation also locks the session first. Read the booking status
  // in the next statement so it includes changes committed while waiting.
  const [session] = await tx
    .select({
      id: classSessions.id,
      sessionDate: classSessions.sessionDate,
      startTime: classSessions.startTime,
      currentCount: classSessions.currentCount,
      maxCapacity: classSessions.maxCapacity,
      requiresCount: classes.requiresCount,
      status: classSessions.sessionStatus,
      settings: tenants.settings,
      tenantId: branches.tenantId,
      waitlistCount: classSessions.waitlistCount,
    })
    .from(bookings)
    .innerJoin(classSessions, eq(bookings.sessionId, classSessions.id))
    .innerJoin(classes, eq(classes.id, classSessions.classId))
    .innerJoin(branches, eq(branches.id, classSessions.branchId))
    .innerJoin(tenants, eq(tenants.id, branches.tenantId))
    .where(and(
      eq(bookings.id, bookingId),
      inArray(classSessions.branchId, branchIds),
      input.memberId !== undefined ? eq(bookings.memberId, input.memberId) : undefined,
    ))
    .for('no key update', { of: classSessions });

  if (!session) {
    return { ok: false, status: 404, error: '預約不存在' } as const;
  }

  const [found] = await tx.select({ bookingStatus: bookings.bookingStatus })
    .from(bookings)
    .where(and(
      eq(bookings.id, bookingId),
      eq(bookings.sessionId, session.id),
      input.memberId !== undefined ? eq(bookings.memberId, input.memberId) : undefined,
    ))
    .for('no key update');

  if (!found) {
    return { ok: false, status: 404, error: '預約不存在' } as const;
  }
  if (found.bookingStatus !== 'CONFIRMED' && found.bookingStatus !== 'WAITLIST') {
    return { ok: false, status: 400, error: '此預約無法取消' } as const;
  }

  const sessionStart = new Date(`${session.sessionDate}T${session.startTime}+08:00`);
  const { cancelBeforeHours } = readSystemSettings(session.settings).bookingSettings;
  if (!input.waiveCancellationDeadline && found.bookingStatus === 'CONFIRMED' && cancelBeforeHours > 0 &&
      sessionStart.getTime() < Date.now() + cancelBeforeHours * 3600_000) {
    return { ok: false, status: 400, error: `本館須於課前 ${cancelBeforeHours} 小時取消正式預約` } as const;
  }
  const currentCount = session.currentCount ?? 0;
  const waitlistCount = session.waitlistCount ?? 0;
  const now = new Date();

  await tx
    .update(bookings)
    .set({ bookingStatus: 'CANCELLED', waitlistPosition: null, cancelledAt: now, cancelReason: input.reason, updatedAt: now })
    .where(eq(bookings.id, bookingId));

  const removedSeat = found.bookingStatus === 'CONFIRMED' ? 1 : 0;
  const { promoted, cancelled } = session.status === 'SCHEDULED' && sessionStart > now && waitlistCount > 0
    ? await promoteWaitlist(tx, session, session.maxCapacity - currentCount + removedSeat, now) : { promoted: [], cancelled: [] };
  await tx.update(classSessions).set({
    currentCount: Math.max(0, currentCount - removedSeat + promoted.length),
    waitlistCount: Math.max(0, waitlistCount - (found.bookingStatus === 'WAITLIST' ? 1 : 0) - promoted.length - cancelled.length),
    updatedAt: now,
  }).where(eq(classSessions.id, session.id));

  return { ok: true, message: '取消成功' } as const;
}

export async function markBookingAttendance(tx: DbTransaction, bookingId: string, input: {
  attended: boolean;
  employeeId?: string | null;
  coachId?: string;
  branchIds?: string[];
}) {
  // Cancellations also lock the session before the booking.
  const [session] = await tx.select({
    id: classSessions.id, date: classSessions.sessionDate, status: classSessions.sessionStatus,
    startTime: classSessions.startTime, endTime: classSessions.endTime, settings: tenants.settings,
    instructorId: classSessions.instructorId, requiresCount: classes.requiresCount,
  }).from(bookings)
    .innerJoin(classSessions, eq(classSessions.id, bookings.sessionId))
    .innerJoin(classes, eq(classes.id, classSessions.classId))
    .innerJoin(branches, eq(branches.id, classSessions.branchId))
    .innerJoin(tenants, eq(tenants.id, branches.tenantId))
    .where(and(eq(bookings.id, bookingId), input.branchIds ? inArray(classSessions.branchId, input.branchIds) : undefined))
    .for('no key update', { of: classSessions });
  if (!session) return { ok: false, status: 404, code: 'NOT_FOUND', error: '預約不存在' } as const;
  if (input.coachId && session.instructorId !== input.coachId) {
    return { ok: false, status: 403, code: 'FORBIDDEN', error: '無權操作此課程' } as const;
  }
  const today = localToday();
  if (session.status !== 'SCHEDULED' && (input.coachId || session.status !== 'COMPLETED')) {
    return { ok: false, status: 400, error: '此課程已取消或已結束' } as const;
  }
  const [booking] = await tx.select({ status: bookings.bookingStatus, contractId: bookings.contractId, deducted: bookings.countDeducted, deductedCounts: bookings.deductedCounts })
    .from(bookings).where(and(eq(bookings.id, bookingId), eq(bookings.sessionId, session.id))).for('no key update');
  const status = input.attended ? 'ATTENDED' : 'NO_SHOW';
  let remainingCounts: number | null = null;
  if (input.coachId && booking?.status === status && (input.attended || !booking.deducted)) {
    return { ok: true, status, sessionDate: session.date, remainingCounts } as const;
  }
  const correction = (booking?.status === 'ATTENDED' && !input.attended) ||
    (booking?.status === 'NO_SHOW' && (input.attended || booking.deducted));
  if (!correction && session.status !== 'SCHEDULED') {
    return { ok: false, status: 400, error: '已結束的課程僅能更正點名' } as const;
  }
  if (!booking || (booking.status !== 'CONFIRMED' && !correction)) return { ok: false, status: 400, error: '只有已確認的預約才能簽到' } as const;

  const now = new Date();
  const { attendanceOpenMinutes, attendanceCloseHours } = readSystemSettings(session.settings).bookingSettings;
  const opens = Date.parse(`${session.date}T${session.startTime}+08:00`) - attendanceOpenMinutes * 60_000;
  const closes = Date.parse(`${session.date}T${session.endTime}+08:00`) + attendanceCloseHours * 3600_000;
  const reversingCharge = !input.attended && booking.deducted;
  if ((now.getTime() < opens || (input.coachId && now.getTime() > closes)) && !reversingCharge) {
    return { ok: false, status: 400, error: `點名開放時間為開課前 ${attendanceOpenMinutes} 分鐘至課後 ${attendanceCloseHours} 小時` } as const;
  }
  // A legacy NO_SHOW could still be charged. Restoring attendance must preserve that charge.
  const alreadyCharged = input.attended && booking.deducted === true;
  let deductedCounts = alreadyCharged ? booking.deductedCounts : 0;
  if (!input.attended && booking.deducted) {
    let refund = booking.deductedCounts;
    if (refund === null && booking.contractId) {
      // Only logs explicitly linked to this booking can identify its historical cost.
      const history = await tx.select({ type: contractLogs.logType, amount: contractLogs.daysAffected })
        .from(contractLogs).where(and(eq(contractLogs.contractId, booking.contractId),
          sql`((${contractLogs.logType} = 'CLASS_USED' AND ${contractLogs.reason} = ${`課程點名 - ${bookingId}`})
            OR (${contractLogs.logType} = 'CLASS_REFUND' AND ${contractLogs.reason} = ${`點名更正 - ${bookingId}`}))`));
      if (!history.length) {
        // Historical staff sign-ins also flagged unlimited time-based contracts as deducted.
        const [unlimited] = await tx.select({ id: contracts.id }).from(contracts)
          .innerJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
          .where(and(eq(contracts.id, booking.contractId), eq(membershipPlans.planType, 'TIME_BASED'),
            sql`${contracts.remainingCounts} is null`)).for('no key update', { of: contracts });
        if (unlimited) refund = 0;
      } else if (history.every(row => row.amount !== null && row.amount > 0)) {
        refund = history.reduce((n, row) => n + (row.type === 'CLASS_USED' ? row.amount! : -row.amount!), 0);
      }
    }
    if (refund === null || refund < 0 || !booking.contractId) {
      return { ok: false, status: 409, error: '舊預約缺少實扣堂數，請櫃台核對原始扣堂紀錄並補登實扣堂數後再更正' } as const;
    }
    if (refund > 0) {
      const [refunded] = await tx.update(contracts)
        .set({ remainingCounts: sql`${contracts.remainingCounts} + ${refund}`, updatedAt: now })
        .where(and(eq(contracts.id, booking.contractId), sql`${contracts.remainingCounts} is not null`,
          sql`${contracts.status} <> 'TRANSFERRED'`))
        .returning({ remainingCounts: contracts.remainingCounts, tenantId: contracts.tenantId });
      if (!refunded) return { ok: false, status: 409, error: '原合約無法退堂，請櫃台核對' } as const;
      remainingCounts = refunded.remainingCounts;
      await tx.insert(contractLogs).values({
        contractId: booking.contractId, tenantId: refunded.tenantId, logType: 'CLASS_REFUND', startDate: session.date,
        endDate: session.date, daysAffected: refund, reason: `點名更正 - ${bookingId}`, createdByEmployee: input.employeeId,
      });
    }
  }
  if (input.attended && !alreadyCharged && session.requiresCount && booking.contractId) {
    const [contract] = await tx.select({ remainingCounts: contracts.remainingCounts, tenantId: contracts.tenantId, status: contracts.status,
      startDate: contracts.startDate, endDate: contracts.endDate, planType: membershipPlans.planType }).from(contracts)
      .innerJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
      .where(eq(contracts.id, booking.contractId)).for('no key update', { of: contracts });
    const expiredAfterClass = (booking.status === 'CONFIRMED' || (correction && !input.coachId)) && contract?.status === 'EXPIRED'
      && contract.startDate <= session.date && session.date <= contract.endDate && session.date < today;
    if (!contract || (contract.status !== 'ACTIVE' && !expiredAfterClass)) return { ok: false, status: 400, error: '合約已失效，無法扣堂' } as const;
    if (contract.planType === 'COUNT_BASED') {
      const reserved = await reservedClassCounts(tx, booking.contractId, bookingId);
      if (contract.remainingCounts === null || contract.remainingCounts - reserved < 1) return { ok: false, status: 400, error: '剩餘次數不足' } as const;
      deductedCounts = 1;
      remainingCounts = contract.remainingCounts - 1;
      await tx.update(contracts).set({ remainingCounts, updatedAt: now }).where(eq(contracts.id, booking.contractId));
      await tx.insert(contractLogs).values({
        contractId: booking.contractId, tenantId: contract.tenantId, logType: 'CLASS_USED', startDate: session.date, endDate: session.date,
        daysAffected: 1, reason: `課程點名 - ${bookingId}`, createdByEmployee: input.employeeId,
      });
    }
  }
  await tx.update(bookings).set({ bookingStatus: status, attendedAt: input.attended ? now : null,
    countDeducted: alreadyCharged || (deductedCounts ?? 0) > 0, deductedCounts, updatedAt: now }).where(eq(bookings.id, bookingId));
  return { ok: true, status, sessionDate: session.date, remainingCounts } as const;
}
