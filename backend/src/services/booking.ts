import { z } from 'zod';
import { hasGroupOverlap, hasPtOverlap, inSpendOrder, isTeachingClass, lockBookingContracts, lockMemberBookings, reservedClassCounts } from './booking-reservations.js';
import { cancelPtSession, notifyPtGroup } from './personal-training.js';
export { lockBookingContracts, reservedClassCounts, reservedClassCountsQuery } from './booking-reservations.js';
import { readSystemSettings } from './system-settings.js';
import { contractUsableOn, reopenRefundedPack, usableOn } from './contract-deadline.js';
import type { DbTransaction } from './contract-payment.js';
import { lessonValue } from './lesson-value.js';
import { addDays, localToday } from '../utils/report-dates.js';
import { db, bookings, classSessions, branches, tenants, members, membershipPlans, contracts, contractLogs, notifications, ptSessions, classes, coachTimeOff, employees, jobTitles } from '../db/index.js';
import { COACH_JOB_TITLES } from './coach-jwt.js';
import { canTeachAt, lockCoach } from './branch-memberships.js';
import { eq, and, lt, lte, desc, inArray, isNotNull, max, or, sql } from 'drizzle-orm';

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

async function hasBookingCredit(tx: DbTransaction, contract: {
  id: string; planType: string; includesGroupClasses: boolean; remainingCounts: number | null;
}) {
  // Decision 48: a class pack always spends a credit; the plan flag only covers time-based plans.
  if (contract.planType !== 'COUNT_BASED') return true;
  return (contract.remainingCounts ?? 0) > await reservedClassCounts(tx, contract.id);
}

// The caller owns the session lock. Temporarily ineligible candidates retain their place.
async function promoteWaitlist(tx: DbTransaction, session: {
  id: string; sessionDate: string; branchId: string; tenantId: string | null; deductNoShow: boolean; allowCrossBranchEntry: boolean;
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
    includesGroupClasses: membershipPlans.includesGroupClasses,
  }).from(contracts).innerJoin(membershipPlans, eq(contracts.planId, membershipPlans.id)).where(inArray(contracts.id, ids))
    .orderBy(desc(contracts.endDate), contracts.id).for('no key update', { of: contracts }) : [];
  const waiting = await tx.select({ id: bookings.id, memberId: bookings.memberId, contractId: bookings.contractId,
    overrideBy: bookings.overrideBy, nonCancellable: bookings.nonCancellable, memberStatus: members.status, branchId: members.branchId, tenantId: members.tenantId })
    .from(bookings).innerJoin(members, eq(members.id, bookings.memberId))
    .where(and(eq(bookings.sessionId, session.id), eq(bookings.bookingStatus, 'WAITLIST')))
    .orderBy(bookings.waitlistPosition, bookings.bookedAt, bookings.id).for('share', { of: members });
  const byId = new Map(locked.map(c => [c.id, c]));
  const today = localToday(now);
  for (const candidate of waiting) {
    const contract = candidate.contractId ? byId.get(candidate.contractId) : undefined;
    const usableContract = contract && contract.memberId === candidate.memberId && contract.tenantId === session.tenantId
      && (contract.includesGroupClasses || contract.planType === 'COUNT_BASED')
      && !['EXPIRED', 'CANCELLED', 'TRANSFERRED'].includes(contract.status ?? '') && contractUsableOn(contract, session.sessionDate);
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
    if (!session.allowCrossBranchEntry && candidate.branchId !== session.branchId) continue;
    if (contract && (contract.status !== 'ACTIVE' || contract.startDate > today)) continue;
    if (contract && !await hasBookingCredit(tx, contract)) {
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
      message: `您在 ${session.sessionDate} 的課程候補已轉為正式預約，請準時出席；${candidate.nonCancellable ? '此課程不可取消' : '如無法參加請記得取消'}。` });
    promoted.push(candidate.id);
    if (promoted.length === seats) break;
  }
  return { promoted, cancelled };
}

// startedToo: contract cancellation and refund also reach a session in progress (decision 88);
// expiry only reaches sessions that have not started, the contract covered the rest.
function openMemberBookings(tx: DbTransaction, tenantId: string, memberId: string, startedToo = true) {
  return tx.select({ id: bookings.id, status: bookings.bookingStatus, contractId: bookings.contractId, sessionId: classSessions.id,
    branchId: classSessions.branchId, sessionDate: classSessions.sessionDate, startTime: classSessions.startTime })
    .from(bookings)
    .innerJoin(classSessions, eq(classSessions.id, bookings.sessionId))
    .innerJoin(branches, eq(branches.id, classSessions.branchId))
    .where(and(eq(bookings.memberId, memberId), eq(branches.tenantId, tenantId),
      inArray(bookings.bookingStatus, ['CONFIRMED', 'WAITLIST']), eq(classSessions.sessionStatus, 'SCHEDULED'),
      startedToo
        ? sql`(${classSessions.sessionDate} + (${classSessions.endTime} < ${classSessions.startTime})::int + ${classSessions.endTime}) > (now() at time zone 'Asia/Taipei')`
        : sql`(${classSessions.sessionDate} + ${classSessions.startTime}) > (now() at time zone 'Asia/Taipei')`))
    .orderBy(classSessions.id);
}

type ContractBookingTarget = { tenantId: string; memberId: string; contractId: string };

function openContractPt(tx: DbTransaction, targets: ContractBookingTarget[], startedToo = true) {
  return tx.select({ id: ptSessions.id }).from(ptSessions).where(and(
    or(...targets.map(t => and(eq(ptSessions.tenantId, t.tenantId), eq(ptSessions.memberId, t.memberId), eq(ptSessions.contractId, t.contractId)))),
    eq(ptSessions.status, 'BOOKED'),
    sql`(${ptSessions.sessionDate} + ${startedToo ? ptSessions.endTime : ptSessions.startTime}) > (now() at time zone 'Asia/Taipei')`,
  )).orderBy(ptSessions.id);
}

// Contract changes can remove seats for different partners concurrently. Serialize the
// final headcount with joins and cancellations before locking any lesson or contract.
export async function lockMemberPtBookings(tx: DbTransaction, ...memberIds: string[]) {
  for (const id of [...new Set(memberIds)].sort()) await lockMemberBookings(tx, id);
  const coaches = tx.select({ id: ptSessions.coachId }).from(ptSessions).where(and(
    inArray(ptSessions.memberId, memberIds), isNotNull(ptSessions.groupId), eq(ptSessions.status, 'BOOKED')));
  await tx.select({ id: employees.id }).from(employees).where(inArray(employees.id, coaches))
    .orderBy(employees.id).for('no key update');
}

// Reserve the member's booking set before the operation locks its contract. Cancellations
// promote waitlists, which take session, contract and member locks in that order.
export async function prepareContractBookings(tx: DbTransaction, ...targets: ContractBookingTarget[]) {
  if (!targets.length) return;
  await lockMemberPtBookings(tx, ...targets.map(t => t.memberId));
  // Attendance locks the PT session before its contract.
  await openContractPt(tx, targets).for('no key update');
  for (const target of targets) await lockGroupBookingSessions(tx, target);
}

// Caller holds lockMemberBookings. Match promotion's session → contract → member order.
export async function lockGroupBookingSessions(tx: DbTransaction, input: { tenantId: string; memberId: string; contractId?: string }) {
  const open = await openMemberBookings(tx, input.tenantId, input.memberId, !!input.contractId)
    .for('no key update', { of: classSessions });
  if (!open.length) return;
  const waiting = tx.select({ id: bookings.contractId }).from(bookings)
    .where(and(inArray(bookings.sessionId, open.map(b => b.sessionId)), eq(bookings.bookingStatus, 'WAITLIST')));
  await tx.select({ id: contracts.id }).from(contracts)
    .where(or(input.contractId ? eq(contracts.id, input.contractId) : undefined, inArray(contracts.id, waiting)))
    .orderBy(desc(contracts.endDate), contracts.id).for('no key update');
}

export async function cancelContractBookings(tx: DbTransaction, input: { tenantId: string; memberId: string; contractId: string },
  reason = '合約已全額退款', startedToo = true) {
  const cancelledPt = [];
  for (const session of await openContractPt(tx, [input], startedToo)) {
    const result = await cancelPtSession(tx, session.id, { by: 'SYSTEM', reason, enforceDeadline: false, notify: false });
    if (!result.ok) throw new Error(result.error);
    cancelledPt.push(result.session);
  }
  await notifyPtGroup(tx, cancelledPt, 'pt_cancelled', { member: true, coach: true }, reason);
  await cancelFutureGroupBookings(tx, input, reason, startedToo);
}

export async function cancelPausedPt(tx: DbTransaction, input: { tenantId: string; memberId: string; contractId: string; before: string }): Promise<string[]> {
  const rows = await tx.select({ id: ptSessions.id }).from(ptSessions).where(and(
    eq(ptSessions.tenantId, input.tenantId),
    eq(ptSessions.memberId, input.memberId),
    eq(ptSessions.contractId, input.contractId),
    eq(ptSessions.status, 'BOOKED'),
    lt(ptSessions.sessionDate, input.before),
    sql`(${ptSessions.sessionDate} + ${ptSessions.startTime}) > (now() at time zone 'Asia/Taipei')`,
  )).orderBy(ptSessions.sessionDate, ptSessions.startTime, ptSessions.id);
  const cancelled = [];
  for (const row of rows) {
    const result = await cancelPtSession(tx, row.id, { by: 'SYSTEM', reason: '合約暫停', enforceDeadline: false, notify: false });
    if (!result.ok) throw new Error(result.error);
    cancelled.push(result.session);
  }
  await notifyPtGroup(tx, cancelled, 'pt_cancelled', { member: true, coach: true }, '合約暫停');
  return cancelled.map(s => s.sessionDate);
}

export async function cancelFutureGroupBookings(tx: DbTransaction, input: { tenantId: string; memberId: string; contractId?: string },
  reason = '會員資格已過期', startedToo = false) {
  const open = (await openMemberBookings(tx, input.tenantId, input.memberId, startedToo)).filter(b => !input.contractId || b.contractId === input.contractId);
  for (const booking of open) {
    const result = await cancelBooking(tx, { branchIds: [booking.branchId], bookingId: booking.id,
      memberId: input.memberId, reason, waiveCancellationDeadline: true });
    if (!result.ok) throw new Error(`Could not cancel booking ${booking.id}: ${result.error}`);
  }
  if (open.length) await tx.insert(notifications).values(open.map(b => ({
    tenantId: input.tenantId, targetMemberId: input.memberId, notificationType: 'booking_cancelled',
    title: b.status === 'WAITLIST' ? '課程候補已取消' : '課程預約已取消', referenceType: 'booking', referenceId: b.id,
    message: `您在 ${b.sessionDate} ${b.startTime.slice(0, 5)} 的課程因${reason}已取消，如有疑問請洽櫃台。`,
  })));
}

export function createBooking(input: BookingInput) {
  return db.transaction(tx => createBookingIn(tx, input));
}

export type BookingInput = {
  tenantId: string;
  branchIds: string[];
  sessionId: string;
  memberId: string;
  contractId?: string | null;
  /** The member knows this class cannot be cancelled once booked (decision 109). */
  acceptNonCancellable?: boolean;
  /** Restoring a booking: the rule it was made under, whatever the class says now. */
  restoredNonCancellable?: boolean;
  /** Manager+ exception: booked without a contract; recorded on the booking. Never deducts sessions. */
  override?: { reason: string; approvedBy: string };
};

export async function createBookingIn(tx: DbTransaction, input: BookingInput): Promise<CreateBookingResult> {
  const { branchIds, sessionId, memberId } = input;
  await lockMemberBookings(tx, memberId);
  const [member] = await tx.select({ status: members.status, branchId: members.branchId, settings: tenants.settings })
    .from(tenants).leftJoin(members, and(eq(members.id, memberId), eq(members.tenantId, tenants.id)))
    .where(eq(tenants.id, input.tenantId)).limit(1);
  const { bookingSettings, businessSettings } = readSystemSettings(member?.settings);
  if (!bookingSettings.groupClassesEnabled) {
    return { ok: false, status: 400, code: 'GROUP_CLASSES_DISABLED', error: '團課目前未開放' } as const;
  }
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
      endTime: classSessions.endTime,
      currentCount: classSessions.currentCount,
      waitlistCount: classSessions.waitlistCount,
      nonCancellable: classes.nonCancellable,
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

  if (!businessSettings.allowCrossBranchEntry && member.branchId !== session.branchId) {
    return { ok: false, status: 400, error: '此場館未開放跨分店預約，請選擇所屬分店的課程' } as const;
  }
  const timeUntilStart = Date.parse(`${session.sessionDate}T${session.startTime}+08:00`) - Date.now();
  if (timeUntilStart > bookingSettings.advanceBookingDays * 86_400_000) {
    return { ok: false, status: 400, error: `課程於開課前 ${bookingSettings.advanceBookingDays} 天開放預約` } as const;
  }
  if (timeUntilStart <= 0) {
    return { ok: false, status: 400, error: '無法預約過去的課程' } as const;
  }
  if (input.restoredNonCancellable === undefined && session.nonCancellable && !input.acceptNonCancellable) {
    return { ok: false, status: 400, code: 'NON_CANCELLABLE_UNCONFIRMED', error: '此課程報名後不可取消，請確認後再報名' } as const;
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

  const endDate = session.endTime < session.startTime ? addDays(session.sessionDate, 1) : session.sessionDate;
  const span = [memberId, session.sessionDate + ' ' + session.startTime, endDate + ' ' + session.endTime] as const;
  if (await hasGroupOverlap(tx, ...span)) {
    return { ok: false, status: 400, error: '此課程與已預約或候補的課程時間重疊' } as const;
  }
  if (await hasPtOverlap(tx, ...span)) return { ok: false, status: 400, error: '此課程與已預約的教練課時間重疊' } as const;

  const currentCount = session.currentCount ?? 0;
  const waitlistCount = session.waitlistCount ?? 0;
  const joinQueue = currentCount >= session.maxCapacity || waitlistCount > 0;
  const bookingStatus: 'CONFIRMED' | 'WAITLIST' = joinQueue ? 'WAITLIST' : 'CONFIRMED';
  let contractId = null;
  if (!input.override) {
    const today = localToday();
    const candidateQuery = tx.select({ id: contracts.id, remainingCounts: contracts.remainingCounts, planType: membershipPlans.planType,
      includesGroupClasses: membershipPlans.includesGroupClasses, endDate: contracts.endDate, groupSize: membershipPlans.groupSize })
      .from(contracts).innerJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
      .where(and(eq(contracts.memberId, memberId), eq(contracts.tenantId, input.tenantId),
        eq(contracts.status, 'ACTIVE'), lte(contracts.startDate, today), usableOn(session.sessionDate),
        or(eq(membershipPlans.includesGroupClasses, true), eq(membershipPlans.planType, 'COUNT_BASED')),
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
    if (!contractId) {
      for (const contract of inSpendOrder(candidates, 1)) {
        if (!await hasBookingCredit(tx, contract)) continue;
        contractId = contract.id;
        break;
      }
    }
    if (!contractId) return { ok: false, status: 400, error: '合約可預約堂數不足' } as const;
  }

  // The expiry job can change membership while this request waits for the session.
  const [active] = await tx.select({ id: members.id }).from(members).where(and(eq(members.id, memberId),
    eq(members.tenantId, input.tenantId), eq(members.status, 'ACTIVE'))).for('share');
  if (!active) return { ok: false, status: 400, error: '會員不存在或狀態無效' } as const;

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
    nonCancellable: input.restoredNonCancellable ?? session.nonCancellable,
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
    ? await promoteWaitlist(tx, { ...session, tenantId: input.tenantId, deductNoShow: bookingSettings.deductNoShow, allowCrossBranchEntry: businessSettings.allowCrossBranchEntry },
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
      status: classSessions.sessionStatus,
      settings: tenants.settings,
      branchId: classSessions.branchId,
      tenantId: branches.tenantId,
      waitlistCount: classSessions.waitlistCount,
    })
    .from(bookings)
    .innerJoin(classSessions, eq(bookings.sessionId, classSessions.id))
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

  const [found] = await tx.select({ bookingStatus: bookings.bookingStatus, nonCancellable: bookings.nonCancellable })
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
  const { bookingSettings: { cancelBeforeHours, deductNoShow, groupClassesEnabled }, businessSettings: { allowCrossBranchEntry } } = readSystemSettings(session.settings);
  if (!input.waiveCancellationDeadline && found.bookingStatus === 'CONFIRMED') {
    if (sessionStart.getTime() <= Date.now()) return { ok: false, status: 400, error: '課程已開始，無法取消預約' } as const;
    if (found.nonCancellable) return { ok: false, status: 400, error: '此課程報名後不可取消' } as const;
    if (sessionStart.getTime() < Date.now() + cancelBeforeHours * 3600_000) {
      return { ok: false, status: 400, error: `本館須於課前 ${cancelBeforeHours} 小時取消正式預約` } as const;
    }
  }
  const currentCount = session.currentCount ?? 0;
  const waitlistCount = session.waitlistCount ?? 0;
  const now = new Date();

  await tx
    .update(bookings)
    .set({ bookingStatus: 'CANCELLED', waitlistPosition: null, cancelledAt: now, cancelReason: input.reason, updatedAt: now })
    .where(eq(bookings.id, bookingId));

  const removedSeat = found.bookingStatus === 'CONFIRMED' ? 1 : 0;
  const { promoted, cancelled } = groupClassesEnabled && session.status === 'SCHEDULED' && sessionStart > now && waitlistCount > 0
    ? await promoteWaitlist(tx, { ...session, deductNoShow, allowCrossBranchEntry }, session.maxCapacity - currentCount + removedSeat, now) : { promoted: [], cancelled: [] };
  await tx.update(classSessions).set({
    currentCount: Math.max(0, currentCount - removedSeat + promoted.length),
    waitlistCount: Math.max(0, waitlistCount - (found.bookingStatus === 'WAITLIST' ? 1 : 0) - promoted.length - cancelled.length),
    updatedAt: now,
  }).where(eq(classSessions.id, session.id));

  return { ok: true, message: '取消成功' } as const;
}

export const correctionReason = z.string().trim().min(1, '請填寫更正原因').max(500, '更正原因最多 500 字').optional();

export function classEndTime(session: { sessionDate: string; startTime: string; endTime: string }) {
  const overnight = session.endTime < session.startTime ? 86_400_000 : 0;
  return Date.parse(`${session.sessionDate}T${session.endTime}+08:00`) + overnight;
}

/** Returns the lesson a booking was charged, as recorded on the booking or its contract logs. */
export async function refundBookingDeduction(tx: DbTransaction, input: { bookingId: string; contractId: string | null; memberId: string;
  tenantId: string; deductedCounts: number | null; sessionDate: string; employeeId?: string | null; now: Date }) {
  const { bookingId, contractId, now } = input;
  const owner = and(eq(contracts.memberId, input.memberId), eq(contracts.tenantId, input.tenantId));
  let refund = input.deductedCounts;
  if (refund === null && contractId) {
    // Only logs explicitly linked to this booking can identify its historical cost.
    const history = await tx.select({ type: contractLogs.logType, amount: contractLogs.daysAffected })
      .from(contractLogs).where(and(eq(contractLogs.contractId, contractId),
        sql`((${contractLogs.logType} = 'CLASS_USED' AND ${contractLogs.reason} IN (${`課程點名 - ${bookingId}`}, ${`未到扣堂 - ${bookingId}`}))
          OR (${contractLogs.logType} = 'CLASS_REFUND' AND ${contractLogs.reason} = ${`點名更正 - ${bookingId}`}))`));
    if (!history.length) {
      // Historical staff sign-ins also flagged unlimited time-based contracts as deducted.
      const [unlimited] = await tx.select({ id: contracts.id }).from(contracts)
        .innerJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
        .where(and(eq(contracts.id, contractId), owner, eq(membershipPlans.planType, 'TIME_BASED'),
          sql`${contracts.remainingCounts} is null`)).for('no key update', { of: contracts });
      if (unlimited) refund = 0;
    } else if (history.every(row => row.amount !== null && row.amount > 0)) {
      refund = history.reduce((n, row) => n + (row.type === 'CLASS_USED' ? row.amount! : -row.amount!), 0);
    }
  }
  if (refund === null || refund < 0 || !contractId) {
    return { ok: false, status: 409, code: 'REFUND_UNAVAILABLE', error: '舊預約缺少實扣堂數，請櫃台核對原始扣堂紀錄並補登實扣堂數後再更正' } as const;
  }
  let remainingCounts: number | null = null;
  if (refund > 0) {
    const [refunded] = await tx.update(contracts)
      .set({ remainingCounts: sql`${contracts.remainingCounts} + ${refund}`, updatedAt: now })
      .where(and(eq(contracts.id, contractId), owner, sql`${contracts.remainingCounts} is not null`,
        sql`${contracts.status} <> 'TRANSFERRED'`))
      .returning({ remainingCounts: contracts.remainingCounts, tenantId: contracts.tenantId });
    if (!refunded) return { ok: false, status: 409, code: 'REFUND_UNAVAILABLE', error: '原合約無法退堂，請櫃台核對' } as const;
    remainingCounts = refunded.remainingCounts;
    await reopenRefundedPack(tx, contractId);
    await tx.insert(contractLogs).values({
      contractId, tenantId: refunded.tenantId, logType: 'CLASS_REFUND', startDate: input.sessionDate,
      endDate: input.sessionDate, daysAffected: refund, reason: `點名更正 - ${bookingId}`, createdByEmployee: input.employeeId,
    });
  }
  return { ok: true, remainingCounts } as const;
}

export async function markBookingAttendance(tx: DbTransaction, bookingId: string, input: {
  attended: boolean;
  /** Required when changing an attendance already recorded, unless the whole class is being cancelled. */
  reason?: string;
  employeeId?: string | null;
  coachId?: string;
  branchIds?: string[];
  cancelSession?: boolean;
  scanningMemberId?: string;
  now?: Date;
}) {
  // Cancellations also lock the session before the booking.
  const [session] = await tx.select({
    id: classSessions.id, sessionDate: classSessions.sessionDate, status: classSessions.sessionStatus,
    startTime: classSessions.startTime, endTime: classSessions.endTime, settings: tenants.settings,
    instructorId: classSessions.instructorId, tenantId: tenants.id,
  }).from(bookings)
    .innerJoin(classSessions, eq(classSessions.id, bookings.sessionId))
    .innerJoin(branches, eq(branches.id, classSessions.branchId))
    .innerJoin(tenants, eq(tenants.id, branches.tenantId))
    .where(and(eq(bookings.id, bookingId), input.branchIds ? inArray(classSessions.branchId, input.branchIds) : undefined))
    .for('no key update', { of: classSessions });
  if (!session) return { ok: false, status: 404, code: 'NOT_FOUND', error: '預約不存在' } as const;
  if (input.coachId && session.instructorId !== input.coachId) {
    return { ok: false, status: 403, code: 'FORBIDDEN', error: '無權操作此課程' } as const;
  }
  const now = input.now ?? new Date();
  const today = localToday(now);
  if (session.status !== 'SCHEDULED' && (input.coachId || session.status !== 'COMPLETED')) {
    return { ok: false, status: 400, error: '此課程已取消或已結束' } as const;
  }
  const [booking] = await tx.select({ status: bookings.bookingStatus, memberId: bookings.memberId, contractId: bookings.contractId, deducted: bookings.countDeducted, deductedCounts: bookings.deductedCounts })
    .from(bookings).where(and(eq(bookings.id, bookingId), eq(bookings.sessionId, session.id))).for('no key update');
  if (input.scanningMemberId && (booking?.memberId !== input.scanningMemberId ||
    !['CONFIRMED', 'ATTENDED'].includes(booking.status ?? ''))) {
    return { ok: false, status: 400, error: '只有本人已確認的預約才能簽到' } as const;
  }
  if (input.attended && booking) {
    // An EXPIRED member may still be marked present, charged to the contract that covered the lesson (checked below):
    // a lesson already under way when they expired (decision 91, also by QR scan) or a past no-show corrected by staff
    // or the session's own coach (the coach check is above).
    const expiredMayAttend = !!booking.contractId && (booking.status === 'CONFIRMED'
      ? Date.parse(`${session.sessionDate}T${session.startTime}+08:00`) <= now.getTime()
      : booking.status === 'NO_SHOW' && !input.scanningMemberId && session.sessionDate < today);
    const [active] = await tx.select({ id: members.id }).from(members).where(and(eq(members.id, booking.memberId),
      eq(members.tenantId, session.tenantId), expiredMayAttend ? inArray(members.status, ['ACTIVE', 'EXPIRED']) : eq(members.status, 'ACTIVE')));
    if (!active) return { ok: false, status: 403, error: '會員狀態無法簽到' } as const;
  }
  const status = input.attended ? 'ATTENDED' : 'NO_SHOW';
  const { attendanceOpenMinutes, attendanceCloseHours, deductNoShow } = readSystemSettings(session.settings).bookingSettings;
  const evaluateCharge = !input.cancelSession && (input.attended || deductNoShow);
  let remainingCounts: number | null = null;
  if (input.coachId && booking?.status === status && (evaluateCharge || !booking.deducted)) {
    return { ok: true, status, sessionDate: session.sessionDate, remainingCounts } as const;
  }
  const correction = (booking?.status === 'ATTENDED' && !input.attended) ||
    (booking?.status === 'NO_SHOW' && (input.attended || (!evaluateCharge && booking.deducted)));
  if (!correction && session.status !== 'SCHEDULED') {
    return { ok: false, status: 400, error: '已結束的課程僅能更正點名' } as const;
  }
  if (!booking || (booking.status !== 'CONFIRMED' && !correction)) return { ok: false, status: 400, error: '只有已確認的預約才能簽到' } as const;

  const owner = and(eq(contracts.memberId, booking.memberId), eq(contracts.tenantId, session.tenantId));
  const opens = Date.parse(`${session.sessionDate}T${session.startTime}+08:00`) - attendanceOpenMinutes * 60_000;
  const closes = classEndTime(session) + attendanceCloseHours * 3600_000;
  if (!input.cancelSession && (now.getTime() < opens || (input.coachId && now.getTime() >= closes))) {
    return { ok: false, status: 400, error: `點名開放時間為開課前 ${attendanceOpenMinutes} 分鐘至課後 ${attendanceCloseHours} 小時，截止後課程會自動結課，如需更正請洽場館管理人員` } as const;
  }
  if (correction && !input.reason && !input.cancelSession) {
    return { ok: false, status: 400, code: 'REASON_REQUIRED', error: '更正點名請填寫原因' } as const;
  }
  const [contract] = booking.contractId && evaluateCharge ? await tx.select({
    remainingCounts: contracts.remainingCounts, tenantId: contracts.tenantId, status: contracts.status,
    startDate: contracts.startDate, endDate: contracts.endDate, planType: membershipPlans.planType,
  }).from(contracts).innerJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
    .where(and(eq(contracts.id, booking.contractId), owner)).for('no key update', { of: contracts }) : [];
  if (evaluateCharge && booking.contractId && !contract) {
    return { ok: false, status: 400, code: 'CHARGE_UNAVAILABLE', error: '原合約不存在或不屬於此會員' } as const;
  }
  const charge = contract?.planType === 'COUNT_BASED';
  if (contract && !booking.deducted && (input.attended || charge)) {
    const coveredDate = contract.startDate <= session.sessionDate && contractUsableOn(contract, session.sessionDate);
    const expiredAfterClass = (booking.status === 'CONFIRMED' || correction)
      && contract.status === 'EXPIRED' && session.sessionDate < today;
    // Taken, then paused before roll call: staff may still mark it. A scan may not, nor a class held during the pause.
    // The time the pause was recorded decides: its first day may be dated back.
    const starts = Date.parse(`${session.sessionDate}T${session.startTime}+08:00`);
    const [pause] = contract.status === 'PAUSED' && input.attended && !input.scanningMemberId && starts <= now.getTime()
      ? await tx.select({ at: max(contractLogs.dateCreated) }).from(contractLogs)
        .where(and(eq(contractLogs.contractId, booking.contractId!), eq(contractLogs.logType, 'PAUSE'))) : [];
    const pausedAfterStart = !!pause?.at && pause.at.getTime() >= starts;
    if (!coveredDate || (contract.status !== 'ACTIVE' && !expiredAfterClass && !pausedAfterStart)) {
      return { ok: false, status: 400, code: 'CHARGE_UNAVAILABLE', error: '合約已失效，無法扣堂' } as const;
    }
  }
  const alreadyCharged = charge && booking.deducted === true;
  let deductedCounts = alreadyCharged ? booking.deductedCounts : 0;
  if (!charge && booking.deducted) {
    const refund = await refundBookingDeduction(tx, { bookingId, contractId: booking.contractId, memberId: booking.memberId,
      tenantId: session.tenantId, deductedCounts: booking.deductedCounts, sessionDate: session.sessionDate, employeeId: input.employeeId, now });
    if (!refund.ok) return refund;
    remainingCounts = refund.remainingCounts;
  }
  if (charge && !alreadyCharged && contract && booking.contractId) {
    const reserved = await reservedClassCounts(tx, booking.contractId, bookingId);
    if (contract.remainingCounts === null || contract.remainingCounts - reserved < 1) return { ok: false, status: 400, code: 'CHARGE_UNAVAILABLE', error: '剩餘次數不足' } as const;
    deductedCounts = 1;
    remainingCounts = contract.remainingCounts - 1;
    await tx.update(contracts).set({ remainingCounts, updatedAt: now }).where(eq(contracts.id, booking.contractId));
    await tx.insert(contractLogs).values({
      contractId: booking.contractId, tenantId: contract.tenantId, logType: 'CLASS_USED', startDate: session.sessionDate, endDate: session.sessionDate,
      daysAffected: 1, reason: `${input.attended ? '課程點名' : '未到扣堂'} - ${bookingId}`, createdByEmployee: input.employeeId,
    });
  }
  const recognizedAmount = input.attended && charge && booking.contractId
    ? (await lessonValue(tx, booking.contractId))?.amount ?? null : null;
  await tx.update(bookings).set({ bookingStatus: status, attendedAt: input.attended ? now : null, recognizedAmount,
    attendanceCorrectionReason: input.cancelSession ? undefined : correction ? input.reason : null,
    attendanceMethod: input.cancelSession ? undefined : input.scanningMemberId ? 'QR' : input.coachId || input.branchIds ? 'MANUAL' : null,
    countDeducted: alreadyCharged || (deductedCounts ?? 0) > 0, deductedCounts, updatedAt: now }).where(eq(bookings.id, bookingId));
  return { ok: true, status, sessionDate: session.sessionDate, remainingCounts } as const;
}

// Both callers hold the session lock and have resolved all confirmed bookings.
export async function completeClassSession(tx: DbTransaction, session: { id: string; sessionDate: string; startTime: string }, tenantId: string, now: Date) {
  const waitlisted = await tx.update(bookings).set({
    bookingStatus: 'CANCELLED', waitlistPosition: null, cancelReason: '課程已結束，候補未遞補',
    cancelledAt: now, updatedAt: now,
  }).where(and(eq(bookings.sessionId, session.id), eq(bookings.bookingStatus, 'WAITLIST')))
    .returning({ id: bookings.id, memberId: bookings.memberId });
  if (waitlisted.length) {
    const localMembers = await tx.select({ id: members.id }).from(members)
      .where(and(eq(members.tenantId, tenantId), inArray(members.id, waitlisted.map(row => row.memberId))));
    const localIds = new Set(localMembers.map(row => row.id));
    const notices = waitlisted.filter(row => localIds.has(row.memberId)).map(booking => ({
      tenantId,
      targetMemberId: booking.memberId,
      notificationType: 'booking_cancelled',
      title: '候補未遞補',
      message: `${session.sessionDate} ${session.startTime.slice(0, 5)} 的課程已結束，您的候補未遞補。`,
      referenceType: 'booking',
      referenceId: booking.id,
    }));
    if (notices.length) await tx.insert(notifications).values(notices);
  }
  await tx.update(classSessions).set({ sessionStatus: 'COMPLETED', waitlistCount: 0, updatedAt: now })
    .where(eq(classSessions.id, session.id));
}

export class CancelAttendanceError extends Error {}

// Reasons a schedule edit or deactivation cancels its unbooked sessions with; such a slot may be generated again.
// Reserved: a manual cancellation must not use them, or its session would be reopened.
export const SCHEDULE_CANCEL_REASONS = ['每週排程已停用', '每週排程已修改'];
export const RESERVED_REASON_ERROR = '此取消原因保留給每週排程使用，請改用其他說明';

export async function cancelClassSession(tx: DbTransaction, session: { id: string; sessionDate: string; startTime: string; instructorId: string | null },
  tenantId: string, employeeId: string | null, reason: string, coachId?: string) {
  const actor = coachId ? '教練' : '場館';
  const charged = await tx.select({ id: bookings.id, contractId: bookings.contractId }).from(bookings).where(and(
    eq(bookings.sessionId, session.id),
    inArray(bookings.bookingStatus, ['ATTENDED', 'NO_SHOW']),
    eq(bookings.countDeducted, true),
  )).orderBy(bookings.contractId, bookings.id);
  await lockBookingContracts(tx, charged.map(b => b.contractId));
  for (const booking of charged) {
    const refund = await markBookingAttendance(tx, booking.id, {
      attended: false, coachId, employeeId, cancelSession: true,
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
      cancelledBy: employeeId,
      updatedAt: now,
    })
    .where(eq(classSessions.id, session.id));

  // Keep class notes and contract logs for audit.
  const affected = await tx
    .update(bookings)
    .set({
      bookingStatus: 'CANCELLED',
      recognizedAmount: null,
      waitlistPosition: null,
      cancelledAt: now,
      cancelReason: `${actor}取消: ${reason}`,
      updatedAt: now,
    })
    .where(
      and(
        eq(bookings.sessionId, session.id),
        inArray(bookings.bookingStatus, ['CONFIRMED', 'WAITLIST', 'ATTENDED', 'NO_SHOW'])
      )
    ).returning({ id: bookings.id, memberId: bookings.memberId });

  if (session.instructorId) await tx.insert(notifications).values({
    tenantId, targetEmployeeId: session.instructorId, notificationType: 'class_cancelled',
    referenceType: 'class_session', referenceId: session.id, title: '團課場次已取消',
    message: session.sessionDate + ' ' + session.startTime.slice(0, 5) + ' 的團課已取消，原因為' + reason,
  });
  if (affected.length) {
    await tx.insert(notifications).values(affected.map(booking => ({
      tenantId,
      targetMemberId: booking.memberId,
      notificationType: 'booking_cancelled',
      title: '課程已取消',
      message: `${session.sessionDate} ${session.startTime.slice(0, 5)} 的課程已由${actor}取消。原因：${reason}`,
      referenceType: 'booking',
      referenceId: booking.id,
    })));
  }
}

export function activeCoach(tenantId: string, branchId: string, coachId: string) {
  return and(eq(employees.id, coachId), canTeachAt(branchId), eq(employees.tenantId, tenantId),
    eq(employees.status, 'ACTIVE'), inArray(jobTitles.code, COACH_JOB_TITLES));
}

export const INVALID_INSTRUCTOR = '請選擇可在本店授課的在職教練';

export async function validInstructor(tx: DbTransaction, tenantId: string, branchId: string, coachId: string) {
  const [locked] = await lockCoach(tx, coachId);
  if (!locked) return false;
  const [coach] = await tx.select({ id: employees.id }).from(employees)
    .innerJoin(jobTitles, eq(jobTitles.id, employees.jobTitleId))
    .where(activeCoach(tenantId, branchId, coachId));
  return !!coach;
}

/** Why this coach cannot take a class in this slot, or null. Locks the coach. */
export async function availableInstructor(tx: DbTransaction, tenantId: string, branchId: string, coachId: string,
  date: string, start: string, end: string, exceptSessionId?: string) {
  if (!await validInstructor(tx, tenantId, branchId, coachId)) return INVALID_INSTRUCTOR;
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

/** Gives a SCHEDULED session (locked by the caller) to another coach and tells everyone; returns why not, or null. */
export async function changeSessionInstructor(tx: DbTransaction, tenantId: string, session: typeof classSessions.$inferSelect, instructorId: string) {
  const error = await availableInstructor(tx, tenantId, session.branchId, instructorId,
    session.sessionDate, session.startTime, session.endTime);
  if (error) return error;
  await tx.update(classSessions).set({ instructorId, updatedAt: new Date() }).where(eq(classSessions.id, session.id));
  const [course] = await tx.select({ name: classes.name, coach: employees.fullName }).from(classes)
    .innerJoin(employees, eq(employees.id, instructorId)).where(eq(classes.id, session.classId));
  const participants = await tx.select({ targetMemberId: bookings.memberId }).from(bookings)
    .where(and(eq(bookings.sessionId, session.id), inArray(bookings.bookingStatus, ['CONFIRMED', 'WAITLIST'])));
  const recipients = [...participants, { targetEmployeeId: instructorId }];
  if (session.instructorId) recipients.push({ targetEmployeeId: session.instructorId });
  await tx.insert(notifications).values(recipients.map(target => ({
    ...target, tenantId, referenceType: 'class_session', referenceId: session.id, notificationType: 'class_instructor_changed',
    title: '團課教練異動', message: `${session.sessionDate} ${session.startTime.slice(0, 5)} 的「${course!.name}」改由 ${course!.coach} 授課。`,
  })));
  return null;
}
