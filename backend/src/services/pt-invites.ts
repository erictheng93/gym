import { and, eq, ne, sql } from 'drizzle-orm';
import { inQuietHours, memberPreferences } from '../api-contracts/member-notifications.js';
import { employees, members, notifications, ptSessions } from '../db/index.js';
import { lockMemberBookings } from './booking-reservations.js';
import { lockCoach, memberBranchIds } from './branch-memberships.js';
import type { DbTransaction } from './contract-payment.js';
import { normalizeMemberPhone } from './member-phone.js';
import { liveGroup, missingGroup } from './personal-training.js';
import { getSystemSettings } from './system-settings.js';

type Member = { tenantId: string; memberId: string; now?: Date };
export type MemberNotice = { memberId: string; title: string; message: string; url: string };

export function pushAllowed(preferences: unknown, now: Date): boolean {
  const prefs = memberPreferences(preferences);
  return prefs.channels.push && prefs.types.booking_confirmation && !inQuietHours(prefs, now);
}

const invitations = (tenantId: string, memberId: string) => and(
  eq(notifications.tenantId, tenantId), eq(notifications.targetMemberId, memberId),
  eq(notifications.notificationType, 'pt_invited'), eq(notifications.referenceType, 'pt_group'));

export async function invitePartner(tx: DbTransaction, input: Member & { groupId: string; phone: string }) {
  const { tenantId, memberId, groupId } = input;
  const group = liveGroup(tenantId, groupId);
  const [seed] = await tx.select({ coachId: ptSessions.coachId }).from(ptSessions)
    .where(and(group, eq(ptSessions.memberId, memberId)));
  if (!seed) return missingGroup();

  const match = and(eq(members.tenantId, tenantId), eq(members.status, 'ACTIVE'),
    eq(members.normalizedPhone, normalizeMemberPhone(input.phone)));
  const [target] = await tx.select({ id: members.id }).from(members).where(match);
  // Serialize duplicate invitations and joins, then recheck the sender and capacity.
  if (target) await lockMemberBookings(tx, target.id);
  await lockCoach(tx, seed.coachId);
  const roster = await tx.select({ memberId: ptSessions.memberId, name: members.fullName, branchId: ptSessions.branchId,
    date: ptSessions.sessionDate, time: ptSessions.startTime, size: ptSessions.groupSize }).from(ptSessions)
    .innerJoin(members, eq(members.id, ptSessions.memberId)).where(group);
  const sender = roster.find(s => s.memberId === memberId);
  if (!sender) return missingGroup();
  const now = input.now ?? new Date();
  const expiresAt = new Date(sender.date + 'T' + sender.time + '+08:00');
  if (expiresAt <= now) return { ok: false, status: 400, code: 'GROUP_STARTED', error: '這堂課已開始' } as const;
  if (roster.length >= sender.size) return { ok: false, status: 409, code: 'GROUP_FULL', error: '這堂課已額滿' } as const;

  const skipped = { ok: true, notice: null } as const;
  if (!target || roster.some(s => s.memberId === target.id)) return skipped;
  const [recipient] = await tx.select({ prefs: members.notificationPreferences }).from(members)
    .where(and(match, eq(members.id, target.id))).for('share');
  if (!recipient || !(await memberBranchIds(tx, tenantId, target.id)).includes(sender.branchId)) return skipped;
  const [sent] = await tx.select({ id: notifications.id }).from(notifications)
    .where(and(invitations(tenantId, target.id), eq(notifications.referenceId, groupId))).limit(1);
  if (sent) return skipped;

  const name = Array.from(sender.name.trim());
  const masked = name.length < 2 ? '○' : name[0] + '○' + (name.length > 2 ? name.at(-1) : '');
  const title = '小班課邀請';
  const message = masked + ' 邀請您加入 ' + sender.date + ' ' + sender.time.slice(0, 5) + ' 的小班課。';
  await tx.insert(notifications).values({ tenantId, branchId: sender.branchId, targetMemberId: target.id,
    notificationType: 'pt_invited', referenceType: 'pt_group', referenceId: groupId, expiresAt, title, message });
  if (!pushAllowed(recipient.prefs, now) || !(await getSystemSettings(tenantId, tx)).notificationSettings.pushEnabled) return skipped;
  const notice: MemberNotice = { memberId: target.id, title, message, url: '/bookings?join=' + groupId };
  return { ok: true, notice } as const;
}

export function openInvites(tx: Pick<DbTransaction, 'select'>, { tenantId, memberId, now = new Date() }: Member) {
  return tx.select({ groupId: ptSessions.groupId, coachName: employees.fullName,
    sessionDate: ptSessions.sessionDate, startTime: ptSessions.startTime }).from(notifications)
    .innerJoin(ptSessions, eq(ptSessions.groupId, notifications.referenceId))
    .innerJoin(employees, eq(employees.id, ptSessions.coachId))
    .where(and(invitations(tenantId, memberId), eq(ptSessions.tenantId, tenantId), ne(ptSessions.status, 'CANCELLED'),
      sql`(${ptSessions.sessionDate} + ${ptSessions.startTime}) at time zone 'Asia/Taipei' > ${now.toISOString()}::timestamptz`))
    .groupBy(ptSessions.groupId, employees.fullName, ptSessions.sessionDate, ptSessions.startTime, ptSessions.groupSize)
    .having(sql`count(*) < ${ptSessions.groupSize} and not bool_or(${ptSessions.memberId} = ${memberId})`)
    .orderBy(ptSessions.sessionDate, ptSessions.startTime);
}
