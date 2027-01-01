import { createHash } from 'node:crypto';
import { canTeachAt, lockCoach, memberBranchIds, teachableBranches } from './branch-memberships.js';
import { recordAuditEvent } from '../services/audit-context.js';
import { and, eq, getTableColumns, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import { branches, classSessions, coachAvailability, coachMemberAssignments, coachTimeOff, contractLogs, contracts, employees,
  jobTitles, members, membershipPlans, notifications, ptSessions, ptSessionSignatures, tenants } from '../db/index.js';
import { addDays, eachDay, isIsoDate, localToday } from '../utils/report-dates.js';
import { hasGroupOverlap, inSpendOrder, isTeachingClass, lockBookingContracts, lockMemberBookings, reservedClassCounts } from './booking-reservations.js';
import { isCoachJobTitle } from './coach-jwt.js';
import { reopenRefundedPack } from './contract-deadline.js';
import type { DbTransaction } from './contract-payment.js';
import { lessonValue } from './lesson-value.js';
import { attendancePayrollError } from './payroll-base.js';
import { encryptField } from './personal-data.js';
import { readSystemSettings } from './system-settings.js';

export const COACH_PT_HORIZON_DAYS = 182;
export type PtSkip = { memberName?: string; date: string; code: string; error: string };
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
export const localTime = (day: string, time: string) => Date.parse(`${day}T${time}+08:00`);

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

  // Read the final roster once per operation. A series can affect the same partner on many dates.
  const groupIds = [...new Set(sorted.flatMap(s => s.groupId ? [s.groupId] : []))];
  const sizes = new Map<string, number>();
  if (groupIds.length && type !== 'pt_schedule_changed') {
    const live = await tx.select().from(ptSessions).where(and(inArray(ptSessions.groupId, groupIds),
      eq(ptSessions.tenantId, sorted[0]!.tenantId), ne(ptSessions.status, 'CANCELLED'))).orderBy(ptSessions.sessionDate, ptSessions.startTime);
    for (const row of live) sizes.set(row.groupId!, (sizes.get(row.groupId!) ?? 0) + 1);
    const changed = new Set(sorted.map(s => s.id));
    const told = new Set<string>();
    for (const row of live) {
      if (changed.has(row.id) || told.has(row.memberId)) continue;
      told.add(row.memberId);
      const count = `目前 ${sizes.get(row.groupId!)}／${row.groupSize} 人`;
      const text = type === 'pt_booked' ? `夥伴已加入，${count}` : `同組有學員取消，${count}，課程照常`;
      await notify(tx, row, 'pt_schedule_changed', '小班課人數異動', `${row.sessionDate} ${row.startTime.slice(0, 5)} ${text}。`, true, false);
    }
  }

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

  if (to.coach || groupIds.length) {
    const memberIds = [...new Set(sorted.map(s => s.memberId))];
    const memberRows = memberIds.length
      ? await tx.select({ id: members.id, fullName: members.fullName }).from(members).where(inArray(members.id, memberIds))
      : [];
    const nameOf = new Map(memberRows.map(m => [m.id, m.fullName]));
    for (const affected of groupBy(s => s.coachId)) {
      const group = [...new Map(affected.map(s => [s.groupId ?? s.id, s])).values()];
      const first = group[0]!;
      const names = [...new Set(affected.map(s => nameOf.get(s.memberId)))].join('、');
      const smallGroup = affected.some(s => s.groupId);
      if (group.length === 1) {
        const at = first.startTime.slice(0, 5);
        if (first.groupId && type !== 'pt_schedule_changed') {
          const count = sizes.get(first.groupId) ?? 0;
          const status = count ? `目前 ${count}／${first.groupSize} 人` : '已無學員';
          const action = type === 'pt_booked' ? '已預約' : '已取消';
          await notify(tx, first, type, type === 'pt_booked' ? '教練課預約成立' : '教練課已取消',
            `${names} ${action} ${first.sessionDate} ${at} 的小班課，${status}。${reason ?? ''}`, false, true);
          continue;
        }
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
      const prefix = smallGroup || new Set(group.map(s => s.memberId)).size === 1 ? `${names} ` : '';
      if (type === 'pt_booked') {
        const msg = slot
          ? `${prefix}已預約${slot} 的教練課，共 ${group.length} 堂（${range}）。`
          : `${prefix}已預約共 ${group.length} 堂教練課（${range}）。`;
        await notify(tx, first, type, '教練課預約成立', msg, false, true);
      } else if (type === 'pt_cancelled') {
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
  await notifyPtGroup(tx, sessions, 'pt_schedule_changed', { member: true, coach: true });
  return sessions.length;
}

// A member confirms the slot they saw, never a client-selected teaching branch.
// Recompute from the effective location so a transfer also invalidates main-branch slots.
export function slotRevision(coachId: string, slot: { date: string; startTime: string; branchId: string }) {
  return createHash('sha256').update([coachId.toLowerCase(), slot.date, slot.startTime, slot.branchId].join('|')).digest('hex');
}

export type PtGroup = { id: string; size: number; mustExist?: boolean };
type Failure = ReturnType<typeof failure>;
type GroupRequest = { tenantId: string; memberId: string; groupId: string };
type Booking = Coach & {
  memberIds: string[]; startTime: string; bookedBy: 'MEMBER' | 'COACH'; branchId?: string;
  contractId?: string; slotRevision?: string; now?: Date; notify?: boolean;
};
export const missingGroup = () => failure(404, 'GROUP_NOT_FOUND', '找不到這堂課，可能已取消');
export const liveGroup = (tenantId: string, groupId: string) => and(eq(ptSessions.tenantId, tenantId),
  eq(ptSessions.groupId, groupId), ne(ptSessions.status, 'CANCELLED'));

export const ptGroupCount = sql<number>`case when ${ptSessions.groupId} is null
  then case when ${ptSessions.status} = 'CANCELLED' then 0 else 1 end
  else (select count(*)::int from ${ptSessions} seat where seat.group_id = ${ptSessions}.group_id
    and seat.tenant_id = ${ptSessions}.tenant_id and seat.status <> 'CANCELLED') end`;

export async function getPtGroup(tx: Reader, { tenantId, memberId, groupId }: GroupRequest) {
  const [group] = await tx.select({
    coachName: employees.fullName, branchName: branches.name, sessionDate: ptSessions.sessionDate,
    startTime: ptSessions.startTime, endTime: ptSessions.endTime, groupSize: ptSessions.groupSize,
    groupCount: sql<number>`count(*)::int`, joined: sql<boolean>`bool_or(${ptSessions.memberId} = ${memberId})`,
  }).from(ptSessions).innerJoin(employees, eq(employees.id, ptSessions.coachId))
    .innerJoin(branches, eq(branches.id, ptSessions.branchId)).where(liveGroup(tenantId, groupId))
    .groupBy(employees.fullName, branches.name, ptSessions.sessionDate, ptSessions.startTime, ptSessions.endTime, ptSessions.groupSize);
  return group;
}

async function lockParticipants(tx: DbTransaction, memberIds: string[], coachId: string) {
  for (const id of [...memberIds].sort()) await lockMemberBookings(tx, id);
  await lockCoach(tx, coachId);
}

async function prepareBooking(tx: DbTransaction, input: Booking, sessionDate?: string, group?: PtGroup) {
  const { tenantId, coachId, memberIds, bookedBy, startTime } = input;
  await lockParticipants(tx, memberIds, coachId);
  // Never decide capacity using the unlocked lookup from the invitation.
  const roster = group ? await tx.select().from(ptSessions).where(and(
    liveGroup(tenantId, group.id), eq(ptSessions.coachId, coachId),
  )).orderBy(ptSessions.id).for('no key update') : [];
  const existing = roster[0];
  if (!existing && group?.mustExist) return missingGroup();
  if (existing) {
    if (existing.sessionDate !== sessionDate || existing.startTime.slice(0, 5) !== startTime
      || (input.branchId && existing.branchId !== input.branchId)) return missingGroup();
    const until = localTime(existing.sessionDate, startTime) - (input.now ?? new Date()).getTime();
    if (until <= 0) return failure(400, 'GROUP_STARTED', '這堂課已開始');
    if (roster.some(s => memberIds.includes(s.memberId))) return failure(409, 'ALREADY_JOINED', '您已在這堂課的名單內');
    if (roster.length + memberIds.length > existing.groupSize) return failure(409, 'GROUP_FULL', '這堂課已額滿');
    if (bookedBy === 'MEMBER') {
      const [tenant] = await tx.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, tenantId));
      const { advanceBookingDays } = readSystemSettings(tenant?.settings).bookingSettings;
      if (until > advanceBookingDays * 86_400_000) return failure(400, 'SLOT_UNAVAILABLE', '該時段無法預約');
    }
  }
  const [coach] = await tx.select({ title: jobTitles.code }).from(employees)
    .innerJoin(jobTitles, eq(jobTitles.id, employees.jobTitleId)).where(and(eq(employees.id, coachId),
      eq(employees.tenantId, tenantId), eq(employees.status, 'ACTIVE')));
  if (!coach || !isCoachJobTitle(coach.title)) return failure(400, 'INVALID_COACH', '教練不存在或未在職');
  const branchId = existing?.branchId ?? input.branchId;
  if (branchId && !(await teachableBranches(tx, tenantId, coachId)).some(b => b.id === branchId)) {
    return failure(400, 'INVALID_BRANCH', '教練目前不可在此分店授課');
  }
  if (bookedBy === 'COACH') {
    const assignments = await tx.select({ id: coachMemberAssignments.memberId }).from(coachMemberAssignments).where(and(
      eq(coachMemberAssignments.tenantId, tenantId), inArray(coachMemberAssignments.memberId, memberIds),
      eq(coachMemberAssignments.coachId, coachId), isNull(coachMemberAssignments.unassignedAt))).for('share');
    if (new Set(assignments.map(a => a.id)).size !== memberIds.length) return failure(404, 'NOT_FOUND', '找不到指派的學員');
  }
  const people = await tx.select({ id: members.id, name: members.fullName }).from(members)
    .where(and(inArray(members.id, memberIds), eq(members.tenantId, tenantId), eq(members.status, 'ACTIVE'))).for('share');
  if (people.length !== memberIds.length) return failure(400, 'MEMBER_INACTIVE', '會員不存在或狀態無效');

  const scope = and(eq(contracts.tenantId, tenantId), inArray(contracts.memberId, memberIds),
    eq(contracts.status, 'ACTIVE'), eq(membershipPlans.planType, 'COUNT_BASED'),
    input.contractId ? or(ne(contracts.memberId, memberIds[0]!), eq(contracts.id, input.contractId)) : undefined);
  const ids = await tx.select({ id: contracts.id }).from(contracts)
    .innerJoin(membershipPlans, eq(membershipPlans.id, contracts.planId)).where(scope);
  const contractIds = ids.map(c => c.id);
  await lockBookingContracts(tx, contractIds);
  // Recheck eligibility after waiting, without taking new locks outside the global order.
  const candidates = await tx.select({ id: contracts.id, memberId: contracts.memberId, remaining: contracts.remainingCounts,
    startDate: contracts.startDate, endDate: contracts.endDate, groupSize: membershipPlans.groupSize }).from(contracts)
    .innerJoin(membershipPlans, eq(membershipPlans.id, contracts.planId)).where(and(scope, inArray(contracts.id, contractIds)));
  return { ok: true as const, existing, candidates, names: new Map(people.map(p => [p.id, p.name])) };
}

type Prepared = Extract<Awaited<ReturnType<typeof prepareBooking>>, { ok: true }>;

class SeatUnavailable extends Error {
  constructor(readonly result: Failure, readonly memberId: string) {
    super(result.error);
  }
}

async function bookDate(tx: DbTransaction, input: Booking, ready: Prepared, sessionDate: string, group?: PtGroup) {
  const { tenantId, coachId, startTime, bookedBy, memberIds } = input;
  const { existing, candidates } = ready;
  // A wait on a contract lock can span the start of the lesson.
  if (existing && localTime(sessionDate, startTime) <= (input.now ?? new Date()).getTime())
    return failure(400, 'GROUP_STARTED', '這堂課已開始');
  const slot = existing ?? (await availableStarts(tx, {
    tenantId, coachId, from: sessionDate, to: sessionDate, now: input.now,
    horizonDays: bookedBy === 'COACH' ? COACH_PT_HORIZON_DAYS : undefined,
  }, true)).find(s => s.startTime === startTime);
  if (!slot) return failure(400, 'SLOT_UNAVAILABLE', '該時段無法預約');
  const branchId = input.branchId ?? slot.branchId;
  if (bookedBy === 'MEMBER' && !(await memberBranchIds(tx, tenantId, memberIds[0]!)).includes(branchId)) {
    return failure(400, 'INVALID_COACH', '只能預約所屬分店的教練');
  }
  if (input.slotRevision && input.slotRevision !== slotRevision(coachId, { date: sessionDate, startTime, branchId: slot.branchId })) {
    return failure(409, 'SLOT_CHANGED', '上課分店已變更，請重新選擇時段');
  }
  const endTime = existing?.endTime.slice(0, 5) ?? clock(minutes(startTime) + 60);
  const occupied = await tx.select({ coachId: ptSessions.coachId, memberId: ptSessions.memberId, groupId: ptSessions.groupId })
    .from(ptSessions).where(and(ne(ptSessions.status, 'CANCELLED'), eq(ptSessions.sessionDate, sessionDate),
      lt(ptSessions.startTime, endTime), gt(ptSessions.endTime, startTime),
      or(eq(ptSessions.coachId, coachId), inArray(ptSessions.memberId, memberIds))));
  if (occupied.some(row => row.coachId === coachId && row.groupId !== group?.id)) return failure(409, 'SLOT_TAKEN', '該時段已被預約');
  const span = [`${sessionDate} ${startTime}`, `${sessionDate} ${endTime}`] as const;
  for (const memberId of memberIds) {
    if (occupied.some(row => row.memberId === memberId))
      throw new SeatUnavailable(failure(409, 'MEMBER_OVERLAP', '學員在此時段已有教練課'), memberId);
    if (await hasGroupOverlap(tx, memberId, ...span))
      throw new SeatUnavailable(failure(409, 'MEMBER_OVERLAP', '學員在此時段已有團課'), memberId);
  }
  if (await isTeachingClass(tx, coachId, ...span)) return failure(409, 'SLOT_TAKEN', '教練在此時段有團課');

  const groupSize = existing?.groupSize ?? group?.size ?? 1;
  const sessions: Session[] = [];
  for (const memberId of memberIds) {
    const plans = candidates.filter(c => c.memberId === memberId && c.startDate <= sessionDate);
    if (!plans.length) throw new SeatUnavailable(failure(400, 'NO_VALID_CONTRACT', '沒有適用於該日的有效計次合約'), memberId);
    let contractId: string | undefined;
    for (const candidate of inSpendOrder(plans, groupSize)) {
      if ((candidate.remaining ?? 0) <= await reservedClassCounts(tx, candidate.id)) continue;
      contractId = candidate.id;
      break;
    }
    if (!contractId) throw new SeatUnavailable(failure(400, 'NO_CREDITS', '剩餘堂數不足'), memberId);
    const [session] = await tx.insert(ptSessions).values({ tenantId, coachId, memberId, sessionDate, startTime, endTime,
      contractId, branchId, bookedBy, groupId: group?.id, groupSize }).returning();
    sessions.push(session!);
  }
  return { ok: true as const, sessions };
}

type SingleBooking = Omit<Booking, 'memberIds'> & { memberId: string; sessionDate: string; group?: PtGroup };

export async function bookPtSession(tx: DbTransaction, input: SingleBooking) {
  const result = await bookSingleDate(tx, { ...input, memberIds: [input.memberId] }, input.sessionDate, input.group);
  return result.ok ? { ok: true as const, session: result.sessions[0]! } : result;
}

async function bookSingleDate(tx: DbTransaction, input: Booking, date: string, group?: PtGroup) {
  const ready = await prepareBooking(tx, input, date, group);
  if (!ready.ok) return ready;
  try {
    const run = (inner: DbTransaction) => bookDate(inner, input, ready, date, group);
    const result = input.memberIds.length > 1 ? await tx.transaction(run) : await run(tx);
    if (result.ok && input.notify !== false) {
      await notifyPtGroup(tx, result.sessions, 'pt_booked', { member: true, coach: input.bookedBy === 'MEMBER' });
    }
    return result;
  } catch (e) {
    if (e instanceof SeatUnavailable) return e.result;
    throw e;
  }
}

export async function joinPtGroup(tx: DbTransaction, input: GroupRequest & { contractId?: string; now?: Date }) {
  const [seed] = await tx.select({ coachId: ptSessions.coachId, sessionDate: ptSessions.sessionDate,
    startTime: ptSessions.startTime, groupSize: ptSessions.groupSize }).from(ptSessions)
    .where(liveGroup(input.tenantId, input.groupId)).limit(1);
  if (!seed) return missingGroup();
  return bookPtSession(tx, { ...input, coachId: seed.coachId, sessionDate: seed.sessionDate, startTime: seed.startTime.slice(0, 5),
    bookedBy: 'MEMBER', group: { id: input.groupId, size: seed.groupSize, mustExist: true } });
}

export function bookPtGroup(tx: DbTransaction, input: Omit<Booking, 'bookedBy'> & {
  sessionDate: string; groupSize: number; groupId?: string;
}) {
  const group = input.groupId || input.groupSize > 1
    ? { id: input.groupId ?? crypto.randomUUID(), size: input.groupSize, mustExist: !!input.groupId } : undefined;
  return bookSingleDate(tx, { ...input, bookedBy: 'COACH' }, input.sessionDate, group);
}

const RECURRING_SKIP_TEXT: Record<string, string> = {
  SLOT_UNAVAILABLE: '教練當天不開放',
  SLOT_TAKEN: '該時段已有課',
  ALREADY_BOOKED: '已經排好了',
  MEMBER_OVERLAP: '學員在此時段已有課',
  NO_VALID_CONTRACT: '當天沒有有效合約',
  NO_CREDITS: '剩餘堂數不足',
};

export async function bookRecurringPt(tx: DbTransaction, input: Coach & {
  memberId: string; startTime: string; dates: string[]; partnerIds?: string[]; groupSize?: number;
  branchId?: string; contractId?: string; now?: Date;
}): Promise<{ ok: true; created: Session[]; skipped: PtSkip[] } | Failure> {
  const { tenantId, coachId, memberId, startTime, groupSize = 1 } = input;
  const booking = { ...input, memberIds: [memberId, ...(input.partnerIds ?? [])], bookedBy: 'COACH' as const };
  const ready = await prepareBooking(tx, booking);
  if (!ready.ok) return ready;
  const created: Session[] = [];
  const seats: Session[] = [];
  const skipped: PtSkip[] = [];
  for (const date of [...input.dates].sort()) {
    const [existing] = await tx.select({ id: ptSessions.id }).from(ptSessions).where(and(
      eq(ptSessions.tenantId, tenantId), eq(ptSessions.coachId, coachId), eq(ptSessions.memberId, memberId),
      eq(ptSessions.sessionDate, date), eq(ptSessions.startTime, startTime), ne(ptSessions.status, 'CANCELLED'),
    )).limit(1);
    if (existing) {
      skipped.push({ date, code: 'ALREADY_BOOKED', error: RECURRING_SKIP_TEXT.ALREADY_BOOKED! });
      continue;
    }
    const group = groupSize > 1 ? { id: crypto.randomUUID(), size: groupSize } : undefined;
    try {
      // A partner can fail after earlier seats have been inserted. Roll back this date only.
      const result = await tx.transaction(inner => bookDate(inner, booking, ready, date, group));
      if (!result.ok) {
        skipped.push({ date, code: result.code, error: RECURRING_SKIP_TEXT[result.code] ?? result.error });
        continue;
      }
      created.push(result.sessions[0]!);
      seats.push(...result.sessions);
    } catch (e) {
      if (!(e instanceof SeatUnavailable)) throw e;
      const { code, error } = e.result;
      const name = group ? ready.names.get(e.memberId) : undefined;
      const reason = RECURRING_SKIP_TEXT[code] ?? error;
      skipped.push({ date, code, ...(name && { memberName: name }), error: name ? `${name}：${reason}` : reason });
    }
  }
  await notifyPtGroup(tx, seats, 'pt_booked', { member: true, coach: false });
  return { ok: true as const, created, skipped };
}

export async function lockedSession(tx: DbTransaction, id: string) {
  const [row] = await tx.select({ session: getTableColumns(ptSessions), settings: tenants.settings }).from(ptSessions)
    .innerJoin(tenants, eq(tenants.id, ptSessions.tenantId)).where(eq(ptSessions.id, id)).for('no key update', { of: ptSessions });
  return row;
}

export async function cancelPtSession(tx: DbTransaction, sessionId: string, input: {
  by: 'MEMBER' | 'COACH' | 'STAFF' | 'SYSTEM'; actorId?: string; reason?: string; enforceDeadline: boolean; now?: Date; notify?: boolean }) {
  if (input.by === 'MEMBER') {
    const [seed] = await tx.select({ memberId: ptSessions.memberId, coachId: ptSessions.coachId, groupId: ptSessions.groupId })
      .from(ptSessions).where(eq(ptSessions.id, sessionId));
    if (!seed || seed.memberId !== input.actorId) return missingSession();
    if (seed.groupId) await lockParticipants(tx, [seed.memberId], seed.coachId);
  }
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
    await notifyPtGroup(tx, [cancelled!], 'pt_cancelled', {
      member: input.by !== 'MEMBER', coach: input.by !== 'COACH',
    }, input.reason);
  }
  return { ok: true as const, session: cancelled! };
}

export async function cancelPtSessions(tx: DbTransaction, sessionId: string, input: {
  by: 'COACH' | 'STAFF'; actorId?: string; tenantId?: string; branchIds?: string[];
  reason?: string; following: boolean; wholeGroup?: boolean; now?: Date;
}): Promise<{ ok: true; session: Session; sessions: Session[] } | ReturnType<typeof failure>> {
  const [seed] = await tx.select().from(ptSessions).where(eq(ptSessions.id, sessionId));
  if (!seed
    || (input.tenantId && seed.tenantId !== input.tenantId)
    || (input.by === 'COACH' && seed.coachId !== input.actorId)
    || (input.by === 'STAFF' && input.branchIds && !input.branchIds.includes(seed.branchId))) {
    return missingSession();
  }
  const whole = input.wholeGroup && seed.groupId;
  const roster = () => tx.select({ id: ptSessions.id, memberId: ptSessions.memberId }).from(ptSessions)
    .where(liveGroup(seed.tenantId, seed.groupId!)).orderBy(ptSessions.id);
  const before = whole ? await roster() : [seed];
  const memberIds = before.map(s => s.memberId);
  await lockParticipants(tx, memberIds, seed.coachId);
  if (whole) {
    const after = await roster();
    if (after.length !== before.length || after.some((s, i) => s.id !== before[i]!.id || s.memberId !== before[i]!.memberId)) {
      return failure(409, 'GROUP_CHANGED', '名單剛有變動，請重新操作');
    }
    if (!after.some(s => s.id === seed.id)) return failure(400, 'INVALID_STATUS', '只有已預約的教練課可以取消');
  }
  const now = input.now ?? new Date();
  if (!input.following && !whole) {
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
    inArray(ptSessions.memberId, memberIds),
    whole ? isNotNull(ptSessions.groupId) : undefined,
    !input.following ? eq(ptSessions.groupId, seed.groupId!) : undefined,
    eq(ptSessions.startTime, seed.startTime),
    gte(ptSessions.sessionDate, seed.sessionDate),
    sql`(${ptSessions.sessionDate} - ${seed.sessionDate}::date) % 7 = 0`,
    input.by === 'STAFF' && input.branchIds ? inArray(ptSessions.branchId, input.branchIds) : undefined,
  )).orderBy(ptSessions.id).for('no key update');

  const selected = locked.find(s => s.id === sessionId);
  if (!selected) return missingSession();
  if (whole && locked.some(s => s.groupId === whole && s.status !== 'CANCELLED' && s.status !== 'BOOKED')) {
    return failure(400, 'INVALID_STATUS', '已有學員點名，無法取消整堂課');
  }
  if (selected.status !== 'BOOKED') return failure(400, 'INVALID_STATUS', '只有已預約的教練課可以取消');
  if (input.following && localTime(selected.sessionDate, selected.startTime) <= now.getTime()) {
    return failure(400, 'SESSION_STARTED', '這堂課已開始，請從下一堂取消之後的同一時段');
  }

  const targets = locked
    .filter(s => s.status === 'BOOKED' && (!input.following || localTime(s.sessionDate, s.startTime) > now.getTime()))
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
  return { ok: true as const, session: cancelled.find(s => s.id === sessionId)!, sessions: cancelled };
}

export async function recordAttendance(tx: DbTransaction, session: Session, attended: boolean, deductNoShow: boolean, now: Date,
  employeeId?: string, method?: 'QR' | 'MANUAL' | 'SIGNATURE', reason?: string, byManager = false) {
  const status = attended ? 'COMPLETED' : 'NO_SHOW';
  if (session.status === status) return { ok: true as const, session };
  if (session.status === 'CANCELLED' || session.attendanceCorrectedAt) return failure(400, 'INVALID_STATUS', '此預約無法再更改點名');
  const correction = session.status !== 'BOOKED';
  if (correction && !reason) return failure(400, 'REASON_REQUIRED', '更正點名請填寫原因');
  const charge = attended || deductNoShow;
  const owner = and(eq(contracts.id, session.contractId), eq(contracts.memberId, session.memberId), eq(contracts.tenantId, session.tenantId));
  // Always lesson, contract, payslip: paying commission also takes the contract before the payroll month.
  const [contract] = await tx.select({ remaining: contracts.remainingCounts, status: contracts.status,
    start: contracts.startDate }).from(contracts).where(owner).for('no key update', { of: contracts });
  if (byManager && contract?.status === 'CANCELLED') {
    return failure(409, 'CONTRACT_CANCELLED', '合約已取消，無法補點名；確定要補點，請先在操作紀錄還原取消或退款');
  }
  if (correction || byManager) {
    const closed = await attendancePayrollError(tx, session.coachId, session.sessionDate);
    if (closed) return failure(409, 'PAYROLL_CLOSED', closed);
  }
  if (session.countDeducted !== charge) {
    // A lesson actually taken is charged even if the contract was paused or ended after booking; a no-show charge needs a contract
    // started by the lesson date that is still ACTIVE or expired after the lesson (decision 54, as group attendance).
    if (!contract || contract.remaining === null || contract.status === 'TRANSFERRED' || (charge && ((!attended
      && ((contract.status !== 'ACTIVE' && !(contract.status === 'EXPIRED' && session.sessionDate < localToday(now)))
        || contract.start > session.sessionDate))
      || contract.remaining <= await reservedClassCounts(tx, session.contractId, undefined, session.id)))) {
      return failure(400, 'CHARGE_UNAVAILABLE', charge ? '合約已失效或剩餘堂數不足' : '原合約無法退堂');
    }
    await tx.update(contracts).set({ remainingCounts: contract.remaining + (charge ? -1 : 1), updatedAt: now }).where(owner);
    if (!charge) await reopenRefundedPack(tx, session.contractId);
    const logReason = charge ? (attended ? '教練課點名' : '教練課未到扣堂') : '教練課點名更正';
    await tx.insert(contractLogs).values({ contractId: session.contractId, tenantId: session.tenantId, branchId: session.branchId,
      startDate: session.sessionDate, endDate: session.sessionDate, daysAffected: 1, logType: charge ? 'CLASS_USED' : 'CLASS_REFUND',
      reason: `${logReason} - ${session.id}`, createdByEmployee: employeeId });
  }
  const recognizedAmount = attended ? (await lessonValue(tx, session.contractId))?.amount ?? null : null;
  const [updated] = await tx.update(ptSessions).set({ status, countDeducted: charge, attendedAt: attended ? now : null,
    recognizedAmount, attendanceCorrectedAt: correction ? now : null, attendanceCorrectionReason: correction || byManager ? reason : null,
    attendanceMethod: method ?? null, updatedAt: now })
    .where(eq(ptSessions.id, session.id)).returning();
  return { ok: true as const, session: updated! };
}

function attendanceClosed({ session, settings }: { session: Session; settings: unknown }, now: Date) {
  const { attendanceOpenMinutes, attendanceCloseHours } = readSystemSettings(settings).bookingSettings;
  return now.getTime() < localTime(session.sessionDate, session.startTime) - attendanceOpenMinutes * 60_000 ||
    now.getTime() >= localTime(session.sessionDate, session.endTime) + attendanceCloseHours * 3600_000;
}

export async function markPtAttendance(tx: DbTransaction, sessionId: string, input: { attended: boolean; reason?: string; coachId: string; now?: Date }) {
  const row = await lockedSession(tx, sessionId);
  if (!row || row.session.coachId !== input.coachId) return missingSession();
  const now = input.now ?? new Date();
  if (attendanceClosed(row, now)) return failure(400, 'ATTENDANCE_CLOSED', '目前不在點名開放時間內');
  return recordAttendance(tx, row.session, input.attended, readSystemSettings(row.settings).bookingSettings.deductNoShow, now, input.coachId, 'MANUAL', input.reason);
}

/** Decision 135: a manager marks for the coach, any time after the lesson starts. The reason is kept without using up the one correction. */
export async function staffMarkPtAttendance(tx: DbTransaction, sessionId: string, input: {
  tenantId: string; branchIds: string[]; attended: boolean; reason: string; employeeId?: string; now?: Date }) {
  const row = await lockedSession(tx, sessionId);
  if (!row || row.session.tenantId !== input.tenantId || !input.branchIds.includes(row.session.branchId)) return missingSession();
  const now = input.now ?? new Date();
  if (now.getTime() < localTime(row.session.sessionDate, row.session.startTime)) return failure(400, 'ATTENDANCE_CLOSED', '課程尚未開始，無法補點名');
  return recordAttendance(tx, row.session, input.attended, readSystemSettings(row.settings).bookingSettings.deductNoShow, now,
    input.employeeId, 'MANUAL', input.reason, true);
}

/** The member proves being there, by scanning or by signing. A lesson already attended stays as it was first recorded. */
async function memberAttends(tx: DbTransaction, row: NonNullable<Awaited<ReturnType<typeof lockedSession>>>, method: 'QR' | 'SIGNATURE',
  reason: string, now: Date) {
  const { session } = row;
  if (session.status === 'CANCELLED') return failure(400, 'INVALID_STATUS', '此教練課已取消');
  if (session.status === 'COMPLETED') return { ok: true as const, session, alreadyAttended: true };
  if (attendanceClosed(row, now)) return failure(400, 'ATTENDANCE_CLOSED', '目前不在點名開放時間內');
  const result = await recordAttendance(tx, session, true, readSystemSettings(row.settings).bookingSettings.deductNoShow, now, session.coachId, method, reason);
  return result.ok ? { ...result, alreadyAttended: false } : result;
}

export async function scanPtAttendance(tx: DbTransaction, sessionId: string, input: { memberId: string; now?: Date }) {
  // The signed QR identifies the lesson. Only lock the scanning member's own seat.
  const [seed] = await tx.select({ tenantId: ptSessions.tenantId, groupId: ptSessions.groupId })
    .from(ptSessions).where(eq(ptSessions.id, sessionId));
  const seat = seed?.groupId
    ? (await tx.select({ id: ptSessions.id }).from(ptSessions).where(and(
      liveGroup(seed.tenantId, seed.groupId), eq(ptSessions.memberId, input.memberId))))[0]
    : { id: sessionId };
  const row = seat && await lockedSession(tx, seat.id);
  if (!row || row.session.memberId !== input.memberId || (seed?.groupId && row.session.status === 'CANCELLED'))
    return failure(404, 'NOT_FOUND', '您沒有預約這堂教練課');
  return memberAttends(tx, row, 'QR', '學員掃描 QR', input.now ?? new Date());
}

/** The member signs on the coach's device. The ink is saved with the attendance or not at all. */
export async function signPtAttendance(tx: DbTransaction, sessionId: string, input: {
  coachId: string; strokes: { x: number; y: number }[][]; now?: Date }) {
  const row = await lockedSession(tx, sessionId);
  if (!row || row.session.coachId !== input.coachId) return missingSession();
  const now = input.now ?? new Date();
  const result = await memberAttends(tx, row, 'SIGNATURE', '學員簽名', now);
  if (result.ok && !result.alreadyAttended) {
    // The stored id, not the one sent: capitals find the same lesson but would lock the ink under another key.
    const { id, tenantId } = row.session;
    await tx.insert(ptSessionSignatures).values({ id, tenantId, signedAt: now,
      signature: encryptField('pt_session_signatures.signature:' + id, JSON.stringify(input.strokes)) });
  }
  return result;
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
