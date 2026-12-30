import { db, contracts, contractLogs } from '../db/index.js';
import { and, eq } from 'drizzle-orm';
import { localToday } from '../utils/report-dates.js';
import { prepareContractBookings, cancelContractBookings } from '../services/booking.js';
import { lapsed } from '../services/contract-deadline.js';
import { lockMemberBookings } from '../services/booking-reservations.js';
import { expireMemberIfNoContract } from '../services/member-status.js';

export async function runContractExpiryCheck() {
  const due = and(eq(contracts.status, 'ACTIVE'), lapsed(localToday()));
  const owners = await db.selectDistinct({ memberId: contracts.memberId }).from(contracts).where(due);
  for (const { memberId } of owners) {
    try {
      await db.transaction(async tx => {
        await lockMemberBookings(tx, memberId);
        // Recheck after taking the lock. A renewal or a concurrent run may have won.
        const targets = await tx.select({ contractId: contracts.id, tenantId: contracts.tenantId }).from(contracts)
          .where(and(due, eq(contracts.memberId, memberId))).orderBy(contracts.id);
        for (const target of targets) await prepareContractBookings(tx, { ...target, memberId });
        const expired = await tx.update(contracts).set({ status: 'EXPIRED', updatedAt: new Date() })
          .where(and(due, eq(contracts.memberId, memberId))).returning({
            contractId: contracts.id, tenantId: contracts.tenantId, branchId: contracts.branchId, endDate: contracts.endDate,
          });
        if (!expired.length) return;
        await tx.insert(contractLogs).values(expired.map(row => ({ ...row, logType: 'EXPIRE' as const, reason: '合約到期' })));
        for (const row of expired) await cancelContractBookings(tx, { ...row, memberId }, '合約到期', false);
        await expireMemberIfNoContract(tx, memberId);
      });
    } catch (error) {
      console.error('[ContractExpiry] Could not expire contracts for member', memberId, error);
    }
  }
}
