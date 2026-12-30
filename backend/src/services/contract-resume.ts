import { and, desc, eq } from 'drizzle-orm';
import { contracts, contractLogs } from '../db/index.js';
import { addDays, localToday } from '../utils/report-dates.js';
import type { DbTransaction } from './contract-payment.js';
import { displayPaymentStatus } from './contract-receivables.js';
import { activateMemberForContract } from './member-status.js';

export const CONTRACT_RETURNING = {
  id: contracts.id,
  contractNo: contracts.contractNo,
  memberId: contracts.memberId,
  planId: contracts.planId,
  branchId: contracts.branchId,
  salesPersonId: contracts.salesPersonId,
  status: contracts.status,
  signDate: contracts.signDate,
  reviewDeliveredOn: contracts.reviewDeliveredOn,
  startDate: contracts.startDate,
  originalEndDate: contracts.originalEndDate,
  endDate: contracts.endDate,
  soldCounts: contracts.soldCounts,
  remainingCounts: contracts.remainingCounts,
  totalAmount: contracts.totalAmount,
  paidAmount: contracts.paidAmount,
  paymentStatus: contracts.paymentStatus,
  displayPaymentStatus,
  digitalSignature: contracts.digitalSignature,
  transferredFromContractId: contracts.transferredFromContractId,
  contractPdf: contracts.contractPdf,
  termsAccepted: contracts.termsAccepted,
  notes: contracts.notes,
  createdBy: contracts.createdBy,
  createdAt: contracts.createdAt,
  updatedAt: contracts.updatedAt,
  tenantId: contracts.tenantId,
};

const CONTRACT_LOCK_SELECT = {
  id: contracts.id,
  templateId: contracts.templateId,
  contractNo: contracts.contractNo,
  branchId: contracts.branchId,
  memberId: contracts.memberId,
  planId: contracts.planId,
  salesPersonId: contracts.salesPersonId,
  status: contracts.status,
  startDate: contracts.startDate,
  originalEndDate: contracts.originalEndDate,
  endDate: contracts.endDate,
  remainingCounts: contracts.remainingCounts,
  totalAmount: contracts.totalAmount,
  paidAmount: contracts.paidAmount,
  digitalSignature: contracts.digitalSignature,
  contractPdf: contracts.contractPdf,
};

/** Locks a tenant's contract row FOR UPDATE; null when it is not this tenant's */
export async function lockContract(tx: DbTransaction, id: string, tenantId: string, branchIds: string[]) {
  const [contract] = await tx
    .select(CONTRACT_LOCK_SELECT)
    .from(contracts)
    .where(and(eq(contracts.id, id), eq(contracts.tenantId, tenantId)))
    .limit(1)
    .for('update');
  return contract && branchIds.includes(contract.branchId) ? contract : null;
}

/** Whole days from a to b (end-exclusive), both YYYY-MM-DD, in UTC */
export function utcDaysBetween(a: string, b: string) {
  return Math.round((Date.parse(b) - Date.parse(a)) / (1000 * 60 * 60 * 24));
}

// Product decision 4 (early resume): pausing extends endDate by the PLANNED pause
// length; resuming trims that back to the days actually paused, so
//   endDate = endDate before the pause + actual paused days.
// Derived from the latest PAUSE log (its startDate and planned daysAffected), so
// any EXTEND made during the pause is kept and repeated pauses accumulate:
//   newEnd = currentEnd - planned + actual,  actual = clamp(today - pauseStart, 0, planned)
// Days are end-exclusive UTC days, as in POST /:id/pause. Resuming on/after the
// planned end gives the full planned extension. Pause logs without dates (legacy)
// leave endDate as it is.
const PAUSE_LOG_SELECT = {
  startDate: contractLogs.startDate,
  endDate: contractLogs.endDate,
  daysAffected: contractLogs.daysAffected,
};

export async function resumeContract(tx: DbTransaction, id: string, tenantId: string, branchIds: string[], employeeId: string | null) {
  const today = localToday();
  const contract = await lockContract(tx, id, tenantId, branchIds);
  if (!contract) {
    return { ok: false, status: 404, error: '合約不存在' } as const;
  }
  if (contract.status !== 'PAUSED') {
    return { ok: false, status: 400, error: '只有暫停狀態的合約可以恢復' } as const;
  }

  const [pauseLog] = await tx
    .select(PAUSE_LOG_SELECT)
    .from(contractLogs)
    .where(and(eq(contractLogs.contractId, id), eq(contractLogs.logType, 'PAUSE')))
    .orderBy(desc(contractLogs.dateCreated), desc(contractLogs.id))
    .limit(1);

  let newEndDate = contract.endDate;
  let actualDays = 0;
  let reason = '恢復合約';
  if (pauseLog?.startDate && pauseLog.endDate) {
    const plannedDays = pauseLog.daysAffected ?? utcDaysBetween(pauseLog.startDate, pauseLog.endDate);
    actualDays = Math.min(Math.max(utcDaysBetween(pauseLog.startDate, today), 0), plannedDays);
    newEndDate = addDays(contract.endDate, actualDays - plannedDays);
    reason = plannedDays === 0 ? '恢復合約：暫停時可退費期限已過，期限不變' : actualDays < plannedDays
      ? `提前恢復：實際暫停 ${actualDays} 天（原預計 ${plannedDays} 天），到期日 ${contract.endDate} → ${newEndDate}`
      : `恢復合約：暫停 ${actualDays} 天`;
  }

  const [updated] = await tx
    .update(contracts)
    .set({ status: 'ACTIVE', endDate: newEndDate, updatedAt: new Date() })
    .where(eq(contracts.id, id))
    .returning(CONTRACT_RETURNING);

  await tx.insert(contractLogs).values({
    contractId: id,
    logType: 'RESUME',
    startDate: today,
    endDate: today,
    daysAffected: actualDays,
    reason,
    createdByEmployee: employeeId,
    branchId: contract.branchId,
    tenantId,
  });

  // Pausing never changes the member, so a suspension or ban made since then stands.
  await activateMemberForContract(tx, contract.memberId);

  return { ok: true as const, contract: updated! };
}
