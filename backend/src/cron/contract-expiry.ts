import { cancelFutureGroupBookings } from '../services/booking.js';
import { db, contracts, contractLogs, members } from '../db/index.js';
import { eq, and, sql, inArray, notExists } from 'drizzle-orm';
import { localToday } from '../utils/report-dates.js';
export async function runContractExpiryCheck() {
  console.log('[ContractExpiry] Starting contract expiry check...');

  try {
    const today = localToday();
    await db.transaction(async tx => {
      const affectedMembers = await tx.execute<{ member_id: string }>(sql`
        WITH expired AS (
          UPDATE ${contracts} SET status = 'EXPIRED', updated_at = now()
          WHERE status = 'ACTIVE' AND end_date < ${today}::date
          RETURNING id, member_id, tenant_id, branch_id, end_date
        ), logged AS (
          INSERT INTO ${contractLogs} (contract_id, tenant_id, branch_id, end_date, log_type, reason)
          SELECT id, tenant_id, branch_id, end_date, 'EXPIRE', '合約到期' FROM expired
        )
        SELECT DISTINCT member_id FROM expired ORDER BY member_id
      `);
      // Lock members before checking their other contracts, including concurrent renewals.
      for (let offset = 0; offset < affectedMembers.length; offset += 1000) {
        const ids = affectedMembers.slice(offset, offset + 1000).map(row => row.member_id);
        await tx.select({ id: members.id }).from(members).where(inArray(members.id, ids)).orderBy(members.id).for('update');
        const expired = await tx.update(members).set({ status: 'EXPIRED', updatedAt: new Date() }).where(and(
          inArray(members.id, ids), eq(members.status, 'ACTIVE'),
          notExists(tx.select({ id: contracts.id }).from(contracts)
            .where(and(eq(contracts.memberId, members.id), inArray(contracts.status, ['ACTIVE', 'PAUSED']))))
        )).returning({ memberId: members.id, tenantId: members.tenantId });
        for (const { tenantId, memberId } of expired) {
          if (tenantId) await cancelFutureGroupBookings(tx, { tenantId, memberId });
        }
      }
    })
    console.log('[ContractExpiry] Contract expiry check completed');
  } catch (error) {
    console.error('[ContractExpiry] Error running contract expiry check:', error);
  }
}
