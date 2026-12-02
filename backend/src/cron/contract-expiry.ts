import { db, contracts, contractLogs, members, branches, notifications } from '../db/index.js';
import { eq, and, sql, inArray, notExists } from 'drizzle-orm';
import { addDays, localToday } from '../utils/report-dates.js';
import { emailService } from '../services/email.js';

const CRON_EXPIRING_CONTRACT_JOIN_SELECT = {
  contract: {
    id: contracts.id,
    contractNo: contracts.contractNo,
    endDate: contracts.endDate,
  },
  member: {
    id: members.id,
    fullName: members.fullName,
    email: members.email,
    phone: members.phone,
  },
  branch: {
    id: branches.id,
    name: branches.name,
    tenantId: branches.tenantId,
  },
};

const CRON_NOTIFICATION_REF_SELECT = {
  referenceId: notifications.referenceId,
};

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
        await tx.update(members).set({ status: 'EXPIRED', updatedAt: new Date() }).where(and(
          inArray(members.id, ids), eq(members.status, 'ACTIVE'),
          notExists(tx.select({ id: contracts.id }).from(contracts)
            .where(and(eq(contracts.memberId, members.id), inArray(contracts.status, ['ACTIVE', 'PAUSED']))))
        ));
      }
    })
    for (const days of [7, 3, 1]) await checkExpiringContracts(today, days);
    console.log('[ContractExpiry] Contract expiry check completed');
  } catch (error) {
    console.error('[ContractExpiry] Error running contract expiry check:', error);
  }
}

async function checkExpiringContracts(today: string, daysAhead: number) {
  const targetDateStr = addDays(today, daysAhead);

  const expiringContracts = await db
    .select(CRON_EXPIRING_CONTRACT_JOIN_SELECT)
    .from(contracts)
    .innerJoin(members, eq(contracts.memberId, members.id))
    .innerJoin(branches, eq(contracts.branchId, branches.id))
    .where(
      and(
        eq(contracts.status, 'ACTIVE'),
        eq(contracts.endDate, targetDateStr)
      )
    );

  console.log(`[ContractExpiry] Found ${expiringContracts.length} contracts expiring in ${daysAhead} day(s)`);

  if (expiringContracts.length === 0) return;

  const contractIds = expiringContracts.map(c => c.contract.id);

  // Batch query all existing notifications for these contracts in 1 query
  const existingNotifications = await db
    .select(CRON_NOTIFICATION_REF_SELECT)
    .from(notifications)
    .where(
      and(
        inArray(notifications.referenceId, contractIds),
        eq(notifications.notificationType, `expiring_${daysAhead}d`)
      )
    );

  const notifiedContractIds = new Set(existingNotifications.map(n => n.referenceId).filter(Boolean));

  for (const { contract, member, branch } of expiringContracts) {
    try {
      if (notifiedContractIds.has(contract.id)) {
        continue;
      }

      await db.insert(notifications).values({
        notificationType: `expiring_${daysAhead}d`,
        title: `會籍即將到期 - ${daysAhead} 天`,
        message: `會員 ${member.fullName} 的合約 ${contract.contractNo} 將於 ${contract.endDate} 到期`,
        referenceType: 'contract_expiration',
        referenceId: contract.id,
        branchId: branch.id,
      });

      if (member.email) {
        await emailService.sendContractExpiry(
          member.email,
          member.fullName,
          contract.contractNo || '',
          contract.endDate || '',
          daysAhead
        );
      }

      console.log(`[ContractExpiry] Notified ${member.fullName} about contract expiring in ${daysAhead} day(s)`);
    } catch (error) {
      console.error(`[ContractExpiry] Failed to notify for contract ${contract.id}:`, error);
    }
  }
}
