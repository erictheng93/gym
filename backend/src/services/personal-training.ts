import { createHash } from 'node:crypto';
import { canTeachAt, lockCoach, memberBranchIds, teachableBranches } from './branch-memberships.js';
import { recordAuditEvent } from '../services/audit-context.js';
import { and, desc, eq, getTableColumns, gt, gte, inArray, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import { branches, classSessions, coachAvailability, coachMemberAssignments, coachTimeOff, contractLogs, contracts, employees,
  jobTitles, members, membershipPlans, notifications, ptSessions, tenants } from '../db/index.js';
import { addDays, eachDay, isIsoDate, localToday } from '../utils/report-dates.js';
import { hasGroupOverlap, isTeachingClass, lockBookingContracts, lockMemberBookings, reservedClassCounts } from './booking-reservations.js';
import { isCoachJobTitle } from './coach-jwt.js';
import type { DbTransaction } from './contract-payment.js';
import { readSystemSettings } from './system-settings.js';

export const COACH_PT_HORIZON_DAYS = 182;
export type PtSkip = { date: string; code: string; error: string };
type Session = typeof ptSessions.$inferSelect;
type Coach = { tenantId: string; coachId: string };
type Reader = Pick<DbTransaction, 'select'>;
type SlotRange = Coach & { from: string; to: string; now?: Date; horizonDays?: number };
const WEEKDAY_NAMES = ['日', '一', '二', '三', '四', '五', '六'];
const shortDate = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
const failure = (status: 400 | 404 | 409, code: string, error: string) => ({ ok: false as const, status, code, error });
const missingSession = () => failure(404, 'NOT_FOUND', '教練課預約不存在');
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const localTime = (day: string, time: string) => Date.parse(`${day}T${time}+08:00`);

export const teachingBranch = sql<string>`coalesce(${coachAvailability.teachingBranchId}, ${employees.branchId})`;

// Settings include retained hours after revocation. Only bookable slots need current teaching rights.
export function weeklyHours(tx: Reader, tenantId: string, coachId: string, bookableOnly = false) {
  return tx.select({ dayOfWeek: coachAvailability.dayOfWeek, startTime: coachAvailability.startTime,
    endTime: coachAvailability.endTime, branchId: branches.id, branchName: branches.name })
    .from(coachAvailability).innerJoin(employees, eq(employees.id, coachAvailability.coachId))
    .innerJoin(branches, and(eq(branches.id, teachingBranch), eq(branches.tenantId, tenantId)))
    .where(and(eq(coachAvailability.coachId, coachId), eq(coachAvailability.tenantId, tenantId),
      eq(employees.tenantId, tenantId), bookableOnly ? canTeachAt(branches.id) : undefined))
    .orderBy(coachAvailability.dayOfWeek, coachAvailability.startTime);
}

async function availableStarts(tx: Reader, { coachId, tenantId, from, to, now = new Date(), horizonDays }: SlotRange, omitBookings: boolean) {
  if (!isIsoDate(from) || !isIsoDate(to)) return [];
  const [tenant] = horizonDays === undefined
    ? await tx.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, tenantId))
    : [undefined];
  const advanceBookingDays = horizonDays ?? readSystemSettings(tenant?.settings).bookingSettings.advanceBookingDays;
  const today = localToday(now);
  const horizon = addDays(today, advanceBookingDays);
  from = from < today ? today : from;
  to = to > horizon ? horizon : to;
  if (from > to) return [];

  const weekly = await weeklyHours(tx, tenantId, coachId, true);
  const daysOff = await tx.select({ date: coachTimeOff.offDate }).from(coachTimeOff).where(and(
    eq(coachTimeOff.coachId, coachId), eq(coachTimeOff.tenantId, tenantId), gte(coachTimeOff.offDate, from), lte(coachTimeOff.offDate, to)));
  const busy = omitBookings ? [] : await tx.select({ date: ptSessions.sessionDate, start: ptSessions.startTime, end: ptSessions.endTime })
    .from(ptSessions).where(and(eq(ptSessions.coachId, coachId), eq(ptSessions.tenantId, tenantId), ne(ptSessions.status, 'CANCELLED'),
      gte(ptSessions.sessionDate, from), lte(ptSessions.sessionDate, to)));
  // Group classes the coach teaches, as 'YYYY-MM-DD HH:MM' spans; one from the day before may cross midnight.
  const stamp = (at: unknown) => sql<string>`to_char(${at}, 'YYYY-MM-DD HH24:MI')`;
  const teaching = omitBookings ? [] : await tx.select({ start: stamp(sql`${classSessions.sessionDate} + ${classSessions.startTime}`),
    end: stamp(sql`${classSessions.sessionDate} + ${classSessions.endTime}
      + CASE WHEN ${classSessions.endTime} < ${classSessions.startTime} THEN interval '1 day' ELSE interval '0' END`) })
    .from(classSessions).where(and(eq(classSessions.instructorId, coachId), eq(classSessions.sessionStatus, 'SCHEDULED'),
      gte(classSessions.sessionDate, addDays(from, -1)), lte(classSessions.sessionDate, to)));
  const slots: { date: string; startTime: string; branchId: string; branchName: string }[] = [];
  for (const date of eachDay(from, to)) {
    if (daysOff.some(off => off.date === date)) continue;
    const dayOfWeek = new Date(date).getUTCDay();
    const occupied = busy.filter(b => b.date === date);
    for (const period of weekly.filter(p => p.dayOfWeek === dayOfWeek)) {
      for (let start = minutes(period.startTime); start + 60 <= minutes(period.endTime); start += 30) {
        const startTime = clock(start);
        const until = localTime(date, startTime) - now.getTime();
        if (until <= 0 || (horizonDays === undefined && until > advanceBookingDays * 86_400_000)) continue;
        if (occupied.some(b => start < minutes(b.end) && minutes(b.start) < start + 60)) continue;
        if (teaching.some(c => c.start < `${date} ${clock(start + 60)}` && `${date} ${startTime}` < c.end)) continue;
        slots.push({ date, startTime, branchId: period.branchId, branchName: period.branchName });
      }
    }
  }
  return slots;
}

export function openSlots(tx: Reader, input: SlotRange) {
  return availableStarts(tx, input, false);
}

async function notify(tx: DbTransaction, session: Session, type: 'pt_booked' | 'pt_cancelled' | 'pt_schedule_changed', title: string,
  message: string, member: boolean, coach: boolean) {
  const common = { tenantId: session.tenantId, branchId: session.branchId, notificationType: type,
    referenceType: 'pt_session', referenceId: session.id, title, message };
  await tx.insert(notifications).values([
    ...(member ? [{ ...common, targetMemberId: session.memberId }] : []),
    ...(coach ? [{ ...common, targetEmployeeId: session.coachId }] : []),
  ]);
}

export async function notifyPtGroup(tx: DbTransaction, sessions: Session[],
  type: 'pt_booked' | 'pt_cancelled' | 'pt_schedule_changed', to: { member: boolean; coach: boolean }, reason?: string): Promise<void> {
  if (!sessions.length) return;
  const sorted = [...sessions].sort((a, b) => a.sessionDate.localeCompare(b.sessionDate) || a.startTime.localeCompare(b.startTime));
  const groupBy = (keyOf: (s: Session) => string) => {
    const map = new Map<string, Session[]>();
    for (const s of sorted) {
      const k = keyOf(s);
      const list = map.get(k);
      if (list) list.push(s);
      else map.set(k, [s]);
    }
    return [...map.values()];
  };
  const sameSlotOf = (group: Session[]) => {
    const first = group[0]!;
    const dow = new Date(first.sessionDate).getUTCDay();
    const at = first.startTime.slice(0, 5);
    return group.every(s => new Date(s.sessionDate).getUTCDay() === dow && s.startTime.slice(0, 5) === at)
      ? `每週${WEEKDAY_NAMES[dow]} ${at}` : null;
  };
  const rangeOf = (group: Session[]) => `${shortDate(group[0]!.sessionDate)} 至 ${shortDate(group[group.length - 1]!.sessionDate)}`;

  if (to.member) {
    for (const group of groupBy(s => s.memberId)) {
      const first = group[0]!;
      if (group.length === 1) {
        const at = first.startTime.slice(0, 5);
        if (type === 'pt_booked') {
          const prefix = first.bookedBy === 'COACH' ? '教練已為您安排' : '已預約';
          await notify(tx, first, type, '教練課預約成立', `${prefix} ${first.sessionDate} ${at} 的教練課。`, true, false);
        } else if (type === 'pt_cancelled') {
          await notify(tx, first, type, '教練課已取消', `${first.sessionDate} ${at} 的教練課已取消。${reason ?? ''}`, true, false);
        } else {
          await notify(tx, first, type, '教練課時段異動',
            `教練已調整 ${first.sessionDate} 的可約時間，您 ${at} 的教練課仍保留；如需更改請聯絡教練或取消預約。`, true, false);
        }
        continue;
      }
      const slot = sameSlotOf(group);
      const range = rangeOf(group);
      if (type === 'pt_booked') {
        const msg = slot
          ? `教練已為您安排${slot} 的教練課，共 ${group.length} 堂（${range}）。`
          : `教練已為您安排共 ${group.length} 堂教練課（${range}）。`;
        await notify(tx, first, type, '教練課預約成立', msg, true, false);
      } else if (type === 'pt_cancelled') {
        const msg = slot
          ? `${slot} 的教練課已取消，共 ${group.length} 堂（${range}）。${reason ?? ''}`
          : `共 ${group.length} 堂教練課已取消（${range}）。${reason ?? ''}`;
        await notify(tx, first, type, '教練課已取消', msg, true, false);
      } else {
        await notify(tx, first, type, '教練課時段異動',
          `教練已調整可約時間，您有 ${group.length} 堂教練課仍保留（${range}）。`, true, false);
      }
    }
  }

  if (to.coach) {
    const memberIds = [...new Set(sorted.map(s => s.memberId))];
    const memberRows = memberIds.length
      ? await tx.select({ id: members.id, fullName: members.fullName }).from(members).where(inArray(members.id, memberIds))
      : [];
    const nameOf = new Map(memberRows.map(m => [m.id, m.fullName]));
    for (const group of groupBy(s => s.coachId)) {
      const first = group[0]!;
      if (group.length === 1) {
        const at = first.startTime.slice(0, 5);
        if (type === 'pt_booked') {
          await notify(tx, first, type, '教練課預約成立', `已預約 ${first.sessionDate} ${at} 的教練課。`, false, true);
        } else if (type === 'pt_cancelled') {
          await notify(tx, first, type, '教練課已取消', `${first.sessionDate} ${at} 的教練課已取消。${reason ?? ''}`, false, true);
        } else {
          await notify(tx, first, type, '教練課時段異動', `${first.sessionDate} ${at} 的教練課仍保留，如不上課請取消預約。`, false, true);
        }
        continue;
      }
      const slot = sameSlotOf(group);
      const range = rangeOf(group);
      const singleMember = new Set(group.map(s => s.memberId)).size === 1 ? nameOf.get(first.memberId) : undefined;
      if (type === 'pt_booked') {
        const prefix = singleMember ? `${singleMember} ` : '';
        const msg = slot
          ? `${prefix}已預約${slot} 的教練課，共 ${group.length} 堂（${range}）。`
          : `${prefix}已預約共 ${group.length} 堂教練課（${range}）。`;
        await notify(tx, first, type, '教練課預約成立', msg, false, true);
      } else if (type === 'pt_cancelled') {
        const prefix = singleMember ? `${singleMember} ` : '';
        const msg = slot
          ? `${prefix}${slot} 的教練課已取消，共 ${group.length} 堂（${range}）。${reason ?? ''}`
          : `${prefix}共 ${group.length} 堂教練課已取消（${range}）。${reason ?? ''}`;
        await notify(tx, first, type, '教練課已取消', msg, false, true);
      } else {
        await notify(tx, first, type, '教練課時段異動',
          `您有 ${group.length} 堂教練課仍保留（${range}），如不上課請取消預約。`, false, true);
      }
    }
  }
}

// Bookings outside changed hours are kept; both sides are told so the coach can cancel deliberately.
export async function notifyPtScheduleChanged(tx: DbTransaction, sessions: Session[]) {
  for (const s of sessions) {
    const at = s.startTime.slice(0, 5);
    await notify(tx, s, 'pt_schedule_changed', '教練課時段異動',
      `教練已調整 ${s.sessionDate} 的可約時間，您 ${at} 的教練課仍保留；如需更改請聯絡教練或取消預約。`, true, false);
    await notify(tx, s, 'pt_schedule_changed', '教練課時段異動', `${s.sessionDate} ${at} 的教練課仍保留，如不上課請取消預約。`, false, true);
  }
  return sessions.length;
}

// A member confirms the slot they saw, never a client-selected teaching branch.
// Recompute from the effective location so a transfer also invalidates main-branch slots.
export function slotRevision(coachId: string, slot: { date: string; startTime: string; branchId: string }) {
  return createHash('sha256').update([coachId.toLowerCase(), slot.date, slot.startTime, slot.branchId].join('|')).digest('hex');
}

export async function bookPtSession(tx: DbTransaction, input: Coach & { memberId: string; sessionDate: string; startTime: string;
  branchId?: string; slotRevision?: string; contractId?: string; bookedBy: 'MEMBER' | 'COACH'; now?: Date; notify?: boolean }) {
  const { tenantId, coachId, memberId, sessionDate, startTime, bookedBy } = input;
  await lockMemberBookings(tx, memberId);
  // Availability edits take the same employee lock; adjacent half-hour starts can overlap.
  await lockCoach(tx, coachId);
  const [coach] = await tx.select({ title: jobTitles.code }).from(employees)
    .innerJoin(jobTitles, eq(jobTitles.id, employees.jobTitleId)).where(and(eq(employees.id, coachId),
      eq(employees.tenantId, tenantId), eq(employees.status, 'ACTIVE')));
  if (!coach || !isCoachJobTitle(coach.title)) return failure(400, 'INVALID_COACH', '教練不存在或未在職');
  if (input.branchId && !(await teachableBranches(tx, tenantId, coachId)).some(b => b.id === input.branchId)) {
    return failure(400, 'INVALID_BRANCH', '教練目前不可在此分店授課');
  }
  if (bookedBy === 'COACH') {
    const [assignment] = await tx.select({ id: coachMemberAssignments.id }).from(coachMemberAssignments).where(and(
      eq(coachMemberAssignments.tenantId, tenantId), eq(coachMemberAssignments.memberId, memberId),
      eq(coachMemberAssignments.coachId, coachId), isNull(coachMemberAssignments.unassignedAt))).for('share');
    if (!assignment) return failure(404, 'NOT_FOUND', '找不到指派的學員');
  }
  const [member] = await tx.select({ id: members.id }).from(members)
    .where(and(eq(members.id, memberId), eq(members.tenantId, tenantId), eq(members.status, 'ACTIVE'))).for('share');
  if (!member) return failure(400, 'MEMBER_INACTIVE', '會員不存在或狀態無效');
  const starts = await availableStarts(tx, {
    tenantId, coachId, from: sessionDate, to: sessionDate, now: input.now,
    horizonDays: bookedBy === 'COACH' ? COACH_PT_HORIZON_DAYS : undefined,
  }, true);
  const slot = starts.find(s => s.startTime === startTime);
  if (!slot) return failure(400, 'SLOT_UNAVAILABLE', '該時段無法預約');
  const branchId = input.branchId ?? slot.branchId;
  if (bookedBy === 'MEMBER' && !(await memberBranchIds(tx, tenantId, memberId)).includes(branchId)) {
    return failure(400, 'INVALID_COACH', '只能預約所屬分店的教練');
  }
  if (input.slotRevision && input.slotRevision !== slotRevision(coachId, slot)) {
    return failure(409, 'SLOT_CHANGED', '上課分店已變更，請重新選擇時段');
  }
  const endTime = clock(minutes(startTime) + 60);
  const occupied = await tx.select({ coachId: ptSessions.coachId, memberId: ptSessions.memberId }).from(ptSessions)
    .where(and(ne(ptSessions.status, 'CANCELLED'), eq(ptSessions.sessionDate, sessionDate), lt(ptSessions.startTime, endTime),
      gt(ptSessions.endTime, startTime), or(eq(ptSessions.coachId, coachId), eq(ptSessions.memberId, memberId))));
  if (occupied.some(row => row.coachId === coachId)) return failure(409, 'SLOT_TAKEN', '該時段已被預約');
  if (occupied.length) return failure(409, 'MEMBER_OVERLAP', '學員在此時段已有教練課');
  const span = [`${sessionDate} ${startTime}`, `${sessionDate} ${endTime}`] as const;
  if (await hasGroupOverlap(tx, memberId, ...span)) return failure(409, 'MEMBER_OVERLAP', '學員在此時段已有團課');
  if (await isTeachingClass(tx, coachId, ...span)) return failure(409, 'SLOT_TAKEN', '教練在此時段有團課');

  // Match the lock order used by waitlist promotion and refunds, then spend the earliest available expiry.
  const candidates = await tx.select({ id: contracts.id, remaining: contracts.remainingCounts }).from(contracts)
    .innerJoin(membershipPlans, eq(membershipPlans.id, contracts.planId)).where(and(eq(contracts.tenantId, tenantId),
      eq(contracts.memberId, memberId), eq(contracts.status, 'ACTIVE'), eq(membershipPlans.planType, 'COUNT_BASED'),
      lte(contracts.startDate, sessionDate), gte(contracts.endDate, sessionDate), input.contractId ? eq(contracts.id, input.contractId) : undefined))
    .orderBy(desc(contracts.endDate), contracts.id).for('no key update', { of: contracts });
  if (!candidates.length) return failure(400, 'NO_VALID_CONTRACT', '沒有適用於該日的有效計次合約');
  for (const candidate of candidates.reverse()) {
    if ((candidate.remaining ?? 0) <= await reservedClassCounts(tx, candidate.id)) continue;
    const [session] = await tx.insert(ptSessions).values({ tenantId, coachId, memberId, sessionDate, startTime, endTime,
      contractId: candidate.id, branchId, bookedBy }).returning();
    if (input.notify !== false) {
      const message = bookedBy === 'COACH' ? '教練已為您安排' : '已預約';
      await notify(tx, session!, 'pt_booked', '教練課預約成立', `${message} ${sessionDate} ${startTime} 的教練課。`, true, bookedBy === 'MEMBER');
    }
    return { ok: true as const, session: session! };
  }
  return failure(400, 'NO_CREDITS', '剩餘堂數不足');
}

const RECURRING_FATAL_CODES = new Set(['NOT_FOUND', 'MEMBER_INACTIVE', 'INVALID_COACH', 'INVALID_BRANCH']);
const RECURRING_SKIP_TEXT: Record<string, string> = {
  SLOT_UNAVAILABLE: '教練當天不開放',
  SLOT_TAKEN: '該時段已有課',
  ALREADY_BOOKED: '已經排好了',
  MEMBER_OVERLAP: '學員在此時段已有課',
  NO_VALID_CONTRACT: '當天沒有有效合約',
  NO_CREDITS: '剩餘堂數不足',
};

export async function bookRecurringPt(tx: DbTransaction, input: {
  tenantId: string; coachId: string; memberId: string; startTime: string; dates: string[];
  branchId?: string; contractId?: string; now?: Date;
}): Promise<{ ok: true; created: Session[]; skipped: PtSkip[] } | ReturnType<typeof failure>> {
  const { tenantId, coachId, memberId, startTime, branchId, contractId, now } = input;
  await lockMemberBookings(tx, memberId);
  await lockCoach(tx, coachId);
  const memberContracts = await tx.select({ id: contracts.id }).from(contracts)
    .innerJoin(membershipPlans, eq(membershipPlans.id, contracts.planId))
    .where(and(
      eq(contracts.tenantId, tenantId),
      eq(contracts.memberId, memberId),
      eq(contracts.status, 'ACTIVE'),
      eq(membershipPlans.planType, 'COUNT_BASED'),
      contractId ? eq(contracts.id, contractId) : undefined,
    ));
  await lockBookingContracts(tx, memberContracts.map(c => c.id));

  // Validate fatal preconditions up front so they abort even if dates already have bookings.
  const [coach] = await tx.select({ title: jobTitles.code }).from(employees)
    .innerJoin(jobTitles, eq(jobTitles.id, employees.jobTitleId)).where(and(eq(employees.id, coachId),
      eq(employees.tenantId, tenantId), eq(employees.status, 'ACTIVE')));
  if (!coach || !isCoachJobTitle(coach.title)) return failure(400, 'INVALID_COACH', '教練不存在或未在職');
  if (branchId && !(await teachableBranches(tx, tenantId, coachId)).some(b => b.id === branchId)) {
    return failure(400, 'INVALID_BRANCH', '教練目前不可在此分店授課');
  }
  const [assignment] = await tx.select({ id: coachMemberAssignments.id }).from(coachMemberAssignments).where(and(
    eq(coachMemberAssignments.tenantId, tenantId), eq(coachMemberAssignments.memberId, memberId),
    eq(coachMemberAssignments.coachId, coachId), isNull(coachMemberAssignments.unassignedAt))).for('share');
  if (!assignment) return failure(404, 'NOT_FOUND', '找不到指派的學員');
  const [member] = await tx.select({ id: members.id }).from(members)
    .where(and(eq(members.id, memberId), eq(members.tenantId, tenantId), eq(members.status, 'ACTIVE'))).for('share');
  if (!member) return failure(400, 'MEMBER_INACTIVE', '會員不存在或狀態無效');

  const sortedDates = [...input.dates].sort();
  const created: Session[] = [];
  const skipped: PtSkip[] = [];
  for (const date of sortedDates) {
    const [existing] = await tx.select({ id: ptSessions.id }).from(ptSessions).where(and(
      eq(ptSessions.tenantId, tenantId),
      eq(ptSessions.coachId, coachId),
      eq(ptSessions.memberId, memberId),
      eq(ptSessions.sessionDate, date),
      eq(ptSessions.startTime, startTime),
      ne(ptSessions.status, 'CANCELLED'),
    )).limit(1);
    if (existing) {
      skipped.push({ date, code: 'ALREADY_BOOKED', error: RECURRING_SKIP_TEXT.ALREADY_BOOKED! });
      continue;
    }
    const result = await bookPtSession(tx, {
      tenantId, coachId, memberId, sessionDate: date, startTime, branchId, contractId,
      bookedBy: 'COACH', now, notify: false,
    });
    if (result.ok) {
      created.push(result.session);
    } else if (RECURRING_FATAL_CODES.has(result.code)) {
      return result;
    } else {
      skipped.push({ date, code: result.code, error: RECURRING_SKIP_TEXT[result.code] ?? result.error });
    }
  }
  if (created.length) {
    await notifyPtGroup(tx, created, 'pt_booked', { member: true, coach: false });
  }
  return { ok: true as const, created, skipped };
}

export async function lockedSession(tx: DbTransaction, id: string) {
  const [row] = await tx.select({ session: getTableColumns(ptSessions), settings: tenants.settings }).from(ptSessions)
    .innerJoin(tenants, eq(tenants.id, ptSessions.tenantId)).where(eq(ptSessions.id, id)).for('no key update', { of: ptSessions });
  return row;
}

export async function cancelPtSession(tx: DbTransaction, sessionId: string, input: {
  by: 'MEMBER' | 'COACH' | 'STAFF' | 'SYSTEM'; actorId?: string; reason?: string; enforceDeadline: boolean; now?: Date; notify?: boolean }) {
  const row = await lockedSession(tx, sessionId);
  if (!row || (input.by === 'MEMBER' && row.session.memberId !== input.actorId)
      || (input.by === 'COACH' && row.session.coachId !== input.actorId)) return missingSession();
  const { session } = row;
  if (session.status !== 'BOOKED') return failure(400, 'INVALID_STATUS', '只有已預約的教練課可以取消');
  const now = input.now ?? new Date();
  const { cancelBeforeHours } = readSystemSettings(row.settings).bookingSettings;
  if (input.enforceDeadline && localTime(session.sessionDate, session.startTime) - now.getTime() < cancelBeforeHours * 3600_000)
    return failure(400, 'CANCEL_DEADLINE', '已超過可取消的時間');
  const [cancelled] = await tx.update(ptSessions).set({ status: 'CANCELLED', cancelledAt: now, cancelledByType: input.by,
    cancelReason: input.reason, updatedAt: now }).where(eq(ptSessions.id, sessionId)).returning();
  if (input.notify !== false) {
    await notify(tx, session, 'pt_cancelled', '教練課已取消',
      `${session.sessionDate} ${session.startTime.slice(0, 5)} 的教練課已取消。${input.reason ?? ''}`, input.by !== 'MEMBER', input.by !== 'COACH');
  }
  return { ok: true as const, session: cancelled! };
}

export async function cancelPtSessions(tx: DbTransaction, sessionId: string, input: {
  by: 'COACH' | 'STAFF'; actorId?: string; tenantId?: string; branchIds?: string[];
  reason?: string; following: boolean; now?: Date;
}): Promise<{ ok: true; session: Session; sessions: Session[] } | ReturnType<typeof failure>> {
  const [seed] = await tx.select().from(ptSessions).where(eq(ptSessions.id, sessionId));
  if (!seed
    || (input.tenantId && seed.tenantId !== input.tenantId)
    || (input.by === 'COACH' && seed.coachId !== input.actorId)
    || (input.by === 'STAFF' && input.branchIds && !input.branchIds.includes(seed.branchId))) {
    return missingSession();
  }
  await lockMemberBookings(tx, seed.memberId);
  const now = input.now ?? new Date();
  if (!input.following) {
    const res = await cancelPtSession(tx, sessionId, {
      by: input.by, actorId: input.actorId, reason: input.reason, enforceDeadline: false, now,
    });
    if (!res.ok) return res;
    return { ok: true as const, session: res.session, sessions: [res.session] };
  }

  // Lock all matching sessions in id order before touching any single row so concurrent bulk cancels never deadlock.
  const locked = await tx.select().from(ptSessions).where(and(
    eq(ptSessions.tenantId, seed.tenantId),
    eq(ptSessions.coachId, seed.coachId),
    eq(ptSessions.memberId, seed.memberId),
    eq(ptSessions.startTime, seed.startTime),
    gte(ptSessions.sessionDate, seed.sessionDate),
    sql`(${ptSessions.sessionDate} - ${seed.sessionDate}::date) % 7 = 0`,
    input.by === 'STAFF' && input.branchIds ? inArray(ptSessions.branchId, input.branchIds) : undefined,
  )).orderBy(ptSessions.id).for('no key update');

  const selected = locked.find(s => s.id === sessionId);
  if (!selected) return missingSession();
  if (selected.status !== 'BOOKED') return failure(400, 'INVALID_STATUS', '只有已預約的教練課可以取消');
  if (localTime(selected.sessionDate, selected.startTime) <= now.getTime()) {
    return failure(400, 'SESSION_STARTED', '這堂課已開始，請從下一堂取消之後的同一時段');
  }

  const targets = locked
    .filter(s => s.status === 'BOOKED' && localTime(s.sessionDate, s.startTime) > now.getTime())
    .sort((a, b) => a.sessionDate.localeCompare(b.sessionDate));

  const cancelled: Session[] = [];
  for (const target of targets) {
    const res = await cancelPtSession(tx, target.id, {
      by: input.by, actorId: input.actorId, reason: input.reason, enforceDeadline: false, now, notify: false,
    });
    if (!res.ok) return res;
    cancelled.push(res.session);
  }
  await notifyPtGroup(tx, cancelled, 'pt_cancelled', { member: true, coach: input.by === 'STAFF' }, input.reason);
  return { ok: true as const, session: cancelled[0]!, sessions: cancelled };
}

export async function recordAttendance(tx: DbTransaction, session: Session, attended: boolean, deductNoShow: boolean, now: Date,
  coachId?: string, method?: 'QR' | 'MANUAL') {
  const status = attended ? 'COMPLETED' : 'NO_SHOW';
  if (session.status === status) return { ok: true as const, session };
  if (session.status === 'CANCELLED' || session.attendanceCorrectedAt) return failure(400, 'INVALID_STATUS', '此預約無法再更改點名');
  const charge = attended || deductNoShow;
  if (session.countDeducted !== charge) {
    const owner = and(eq(contracts.id, session.contractId), eq(contracts.memberId, session.memberId), eq(contracts.tenantId, session.tenantId));
    // A lesson actually taken is charged even if the contract was paused or ended after booking; a no-show charge needs a contract
    // covering the lesson date that is still ACTIVE or expired after the lesson (decision 54, as group attendance).
    const [contract] = await tx.select({ remaining: contracts.remainingCounts, status: contracts.status,
      start: contracts.startDate, end: contracts.endDate }).from(contracts).where(owner).for('no key update', { of: contracts });
    if (!contract || contract.remaining === null || contract.status === 'TRANSFERRED' || (charge && ((!attended
      && ((contract.status !== 'ACTIVE' && !(contract.status === 'EXPIRED' && session.sessionDate < localToday(now)))
        || contract.start > session.sessionDate || contract.end < session.sessionDate))
      || contract.remaining <= await reservedClassCounts(tx, session.contractId, undefined, session.id)))) {
      return failure(400, 'CHARGE_UNAVAILABLE', charge ? '合約已失效或剩餘堂數不足' : '原合約無法退堂');
    }
    await tx.update(contracts).set({ remainingCounts: contract.remaining + (charge ? -1 : 1), updatedAt: now }).where(owner);
    const reason = charge ? (attended ? '教練課點名' : '教練課未到扣堂') : '教練課點名更正';
    await tx.insert(contractLogs).values({ contractId: session.contractId, tenantId: session.tenantId, branchId: session.branchId,
      startDate: session.sessionDate, endDate: session.sessionDate, daysAffected: 1, logType: charge ? 'CLASS_USED' : 'CLASS_REFUND',
      reason: `${reason} - ${session.id}`, createdByEmployee: coachId });
  }
  const [updated] = await tx.update(ptSessions).set({ status, countDeducted: charge, attendedAt: attended ? now : null,
    attendanceCorrectedAt: session.status === 'BOOKED' ? null : now, attendanceMethod: method ?? null, updatedAt: now })
    .where(eq(ptSessions.id, session.id)).returning();
  return { ok: true as const, session: updated! };
}

function attendanceClosed({ session, settings }: { session: Session; settings: unknown }, now: Date) {
  const { attendanceOpenMinutes, attendanceCloseHours } = readSystemSettings(settings).bookingSettings;
  return now.getTime() < localTime(session.sessionDate, session.startTime) - attendanceOpenMinutes * 60_000 ||
    now.getTime() >= localTime(session.sessionDate, session.endTime) + attendanceCloseHours * 3600_000;
}

export async function markPtAttendance(tx: DbTransaction, sessionId: string, input: { attended: boolean; coachId: string; now?: Date }) {
  const row = await lockedSession(tx, sessionId);
  if (!row || row.session.coachId !== input.coachId) return missingSession();
  const now = input.now ?? new Date();
  if (attendanceClosed(row, now)) return failure(400, 'ATTENDANCE_CLOSED', '目前不在點名開放時間內');
  return recordAttendance(tx, row.session, input.attended, readSystemSettings(row.settings).bookingSettings.deductNoShow, now, input.coachId, 'MANUAL');
}

export async function scanPtAttendance(tx: DbTransaction, sessionId: string, input: { memberId: string; now?: Date }) {
  const row = await lockedSession(tx, sessionId);
  if (!row || row.session.memberId !== input.memberId) return failure(404, 'NOT_FOUND', '您沒有預約這堂教練課');
  const { session } = row;
  if (session.status === 'CANCELLED') return failure(400, 'INVALID_STATUS', '此教練課已取消');
  if (session.status === 'COMPLETED') return { ok: true as const, session, alreadyAttended: true };
  const now = input.now ?? new Date();
  if (attendanceClosed(row, now)) return failure(400, 'ATTENDANCE_CLOSED', '目前不在點名開放時間內');
  const result = await recordAttendance(tx, session, true, readSystemSettings(row.settings).bookingSettings.deductNoShow, now, session.coachId, 'QR');
  return result.ok ? { ...result, alreadyAttended: false } : result;
}

export async function closeOverduePtSession(tx: DbTransaction, id: string, now: Date) {
  const row = await lockedSession(tx, id);
  if (!row || row.session.status !== 'BOOKED') return;
  const { session } = row;
  const { attendanceCloseHours, deductNoShow } = readSystemSettings(row.settings).bookingSettings;
  if (now.getTime() < localTime(session.sessionDate, session.endTime) + attendanceCloseHours * 3600_000) return;
  const result = await recordAttendance(tx, session, false, deductNoShow, now);
  if (result.ok) return;
  if (result.code !== 'CHARGE_UNAVAILABLE') throw new Error(result.error);
  await tx.update(ptSessions).set({ status: 'NO_SHOW', updatedAt: now }).where(eq(ptSessions.id, id));
  await recordAuditEvent(tx, { tenantId: session.tenantId, branchId: session.branchId, action: 'attendance_review', resourceType: 'pt_sessions',
    resourceId: id, category: 'attendance', severity: 'warning', description: `自動標記未到，堂數需人工核對：${result.error}`,
    metadata: { contractId: session.contractId } });
}
