import { and, eq, inArray, notInArray } from 'drizzle-orm';
import { members, contracts } from '../db/schema.js';
import { cancelFutureGroupBookings } from './booking.js';
import type { DbTransaction } from './contract-payment.js';

// Statuses only a manager lifts by hand (decision 46): a contract never clears them (decisions 59, 66)
export const MANUALLY_LIFTED_STATUSES = ['SUSPENDED', 'BANNED'] as const;

/** A contract became ACTIVE: the member becomes ACTIVE too (INACTIVE/EXPIRED -> ACTIVE), unless suspended or banned. */
export function activateMemberForContract(tx: DbTransaction, memberId: string) {
  return tx.update(members)
    .set({ status: 'ACTIVE', updatedAt: new Date() })
    .where(and(eq(members.id, memberId), notInArray(members.status, [...MANUALLY_LIFTED_STATUSES])));
}

// Decisions 65, 66: every new member (direct or from a lead) waits for a first activated contract
export const NEW_MEMBER_STATUS = 'INACTIVE' as const;
export const MANUAL_ACTIVATION_ERROR = '會員須有啟用中的合約才能設為有效';

export async function expireMemberIfNoContract(tx: DbTransaction, memberId: string) {
  // Serialize final cancellations on different contracts before checking what remains.
  const [member] = await tx.select({ tenantId: members.tenantId }).from(members)
    .where(eq(members.id, memberId)).for('update');
  if (!member) return;
  const [remaining] = await tx.select({ id: contracts.id }).from(contracts)
    .where(and(eq(contracts.memberId, memberId), inArray(contracts.status, ['ACTIVE', 'PAUSED']))).limit(1);
  if (remaining) return;
  await tx.update(members).set({ status: 'EXPIRED', updatedAt: new Date() })
    .where(and(eq(members.id, memberId), notInArray(members.status, [...MANUALLY_LIFTED_STATUSES])));
  if (member.tenantId) await cancelFutureGroupBookings(tx, { tenantId: member.tenantId, memberId }, '已無有效合約');
}
