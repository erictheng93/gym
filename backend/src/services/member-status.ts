import { and, eq, notInArray } from 'drizzle-orm';
import { members } from '../db/schema.js';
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
export const MANUAL_ACTIVATION_ERROR = '會員在合約啟用後才會生效，無法手動設為有效';

/** Only lifting a suspension or ban is a manual move to ACTIVE; INACTIVE/EXPIRED become ACTIVE through a contract. */
export function isManualActivationBlocked(from: string, to: string | undefined) {
  return to === 'ACTIVE' && from !== 'ACTIVE' && !(MANUALLY_LIFTED_STATUSES as readonly string[]).includes(from);
}
