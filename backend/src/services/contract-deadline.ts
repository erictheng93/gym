import { and, eq, gte, lt, notInArray, or, sql } from 'drizzle-orm';
import { contracts, db, membershipPlans } from '../db/index.js';
import { activateMemberForContract } from './member-status.js';
import type { DbTransaction } from './contract-payment.js';

// Decision 133: the end date of a class pack is the last day it can be refunded. Its lessons can be taken until none are left;
// a membership by the month still ends on that day. Callers check status, start date and remaining lessons themselves.

export const contractUsableOn = (contract: { endDate: string; planType: string | null }, date: string) =>
  contract.planType === 'COUNT_BASED' || contract.endDate >= date;

/** The same rule in SQL; the query must join membership_plans. */
export const usableOn = (date: string) => or(eq(membershipPlans.planType, 'COUNT_BASED'), gte(contracts.endDate, date));

/** Nothing left to use after `today`'s start: what the expiry job closes. */
export const lapsed = (today: string) => and(lt(contracts.endDate, today), or(sql`coalesce(${contracts.remainingCounts}, 0) <= 0`,
  notInArray(contracts.planId, db.select({ id: membershipPlans.id }).from(membershipPlans).where(eq(membershipPlans.planType, 'COUNT_BASED')))));

/**
 * Whether `date` is past the last day this contract could be refunded; never for a membership. Caller holds the contract row lock.
 * No operation may bring a deadline already past back to the future: that would give the refund back.
 */
export async function pastRefundDeadline(tx: DbTransaction, contractId: string, date: string) {
  const [late] = await tx.select({ id: contracts.id }).from(contracts).innerJoin(membershipPlans, eq(membershipPlans.id, contracts.planId))
    .where(and(eq(contracts.id, contractId), eq(membershipPlans.planType, 'COUNT_BASED'), lt(contracts.endDate, date)));
  return !!late;
}

/** A correction gave a lesson back to a pack that had expired on its last one: without this nobody could use it. */
export async function reopenRefundedPack(tx: DbTransaction, contractId: string) {
  const [reopened] = await tx.update(contracts).set({ status: 'ACTIVE', updatedAt: new Date() })
    .where(and(eq(contracts.id, contractId), eq(contracts.status, 'EXPIRED'))).returning({ memberId: contracts.memberId });
  if (reopened) await activateMemberForContract(tx, reopened.memberId);
}
