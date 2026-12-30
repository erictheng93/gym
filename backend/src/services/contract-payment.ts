import { db, payments, contracts, couponUsages } from '../db/index.js';
import type { PAYMENT_STATUS } from '../db/index.js';
import { eq, and, sql } from 'drizzle-orm';

// =============================================================================
// CONTRACT PAYMENT TOTALS
// =============================================================================
// Shared by POST /api/payments and the payment gateway webhooks so both paths
// compute contracts.paidAmount / contracts.paymentStatus the same way.

export type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

type ContractPaymentStatus = typeof PAYMENT_STATUS[number];

export interface ContractPaymentSummary {
  totalAmount: string | null;
  paidAmount: string;
  paymentStatus: ContractPaymentStatus;
  /** From the locked row, for callers that may activate the contract */
  digitalSignature: string | null;
  contractPdf: string | null;
}

const CONTRACT_TOTAL_AMOUNT_SELECT = {
  totalAmount: contracts.totalAmount,
  transferredFromContractId: contracts.transferredFromContractId,
  digitalSignature: contracts.digitalSignature,
  contractPdf: contracts.contractPdf,
};
const PAYMENT_TOTAL_AMOUNT_SELECT = {
  total: sql<string>`sum(${payments.amount}) filter (where ${payments.type} = 'INCOME')`,
  refunded: sql<string>`sum(abs(${payments.amount})) filter (where ${payments.type} = 'REFUND')`,
};

/** Compare money values in cents to avoid floating point drift */
export function toCents(value: number | string | null | undefined): number {
  return Math.round(Number(value ?? 0) * 100);
}

/**
 * A draft that is cancelled gives its coupon back and returns to the full price, so restoring
 * the draft later cannot keep a discount whose use somebody else has taken since.
 * Caller holds the contract row lock.
 */
export async function releaseDraftCoupon(tx: DbTransaction, contractId: string, tenantId: string) {
  const [released] = await tx.delete(couponUsages).where(eq(couponUsages.contractId, contractId))
    .returning({ id: couponUsages.id, discountAmount: couponUsages.discountAmount });
  if (!released) return;
  // Before decision 105 a redemption was only recorded: without a price change in the same operation there is nothing to add back.
  const [discounted] = await tx.execute(sql`select 1 from audit_logs used join audit_logs priced on priced.operation_id=used.operation_id
    where used.resource_type='coupon_usages' and used.resource_id=${released.id} and used.action='create'
      and priced.resource_type='contracts' and priced.resource_id=${contractId} and priced.old_values ? 'total_amount' limit 1`);
  if (!discounted) return;
  await tx.update(contracts).set({ totalAmount: sql`${contracts.totalAmount} + ${released.discountAmount}::numeric`, reviewDeliveredOn: null })
    .where(eq(contracts.id, contractId));
  await recalculateContractPayment(tx, contractId, tenantId); // a full discount had marked it PAID
}

async function completedLedger(tx: DbTransaction, contractId: string, tenantId: string) {
  const [row] = await tx.select(PAYMENT_TOTAL_AMOUNT_SELECT).from(payments).where(and(
    eq(payments.contractId, contractId), eq(payments.status, 'COMPLETED'), eq(payments.tenantId, tenantId),
  ));
  return { paidCents: toCents(row?.total), refundedCents: toCents(row?.refunded) };
}

/** Caller holds the contract row lock until the refund is recorded. */
export async function refundAmountError(tx: DbTransaction, contractId: string, tenantId: string, amount: number) {
  if (amount <= 0 || Number(amount.toFixed(2)) !== amount) return '退款金額須為正數且最多兩位小數';
  const { paidCents, refundedCents } = await completedLedger(tx, contractId, tenantId);
  const refundableCents = paidCents - refundedCents;
  if (toCents(amount) > refundableCents) {
    return `退款金額不可超過已收金額（可退 NT$ ${(Math.max(refundableCents, 0) / 100).toFixed(2)}）`;
  }
  return null;
}

/**
 * Recalculate and store a contract's paid total and payment status.
 *
 * Must run inside the caller's transaction: the contract row is locked
 * (SELECT ... FOR UPDATE) so concurrent payments on the same contract are
 * serialized and the stored total cannot be overwritten by a stale sum.
 *
 * Paid total = sum of the contract's COMPLETED INCOME payment rows
 * (tenant-scoped). Every payment row is counted exactly once: rows are never
 * added on top of the sum by the caller.
 *
 * Returns null when the contract does not exist (in this tenant).
 */
export async function recalculateContractPayment(
  tx: DbTransaction,
  contractId: string,
  tenantId: string,
): Promise<ContractPaymentSummary | null> {
  const contractCondition = and(eq(contracts.id, contractId), eq(contracts.tenantId, tenantId));
  const [contract] = await tx
    .select(CONTRACT_TOTAL_AMOUNT_SELECT)
    .from(contracts)
    .where(contractCondition)
    .limit(1)
    .for('update');

  if (!contract) return null;

  const { paidCents, refundedCents } = await completedLedger(tx, contractId, tenantId);
  const totalCents = toCents(contract.totalAmount);

  let paymentStatus: ContractPaymentStatus = 'UNPAID';
  // A transferred contract costs nothing and its only receipt is the transfer fee:
  // refunding that fee must not mark it REFUNDED, which cancels the whole contract.
  if (!contract.transferredFromContractId && paidCents > 0 && refundedCents >= paidCents) {
    paymentStatus = 'REFUNDED';
  } else if (paidCents >= totalCents) {
    paymentStatus = 'PAID';
  } else if (paidCents > 0) {
    paymentStatus = 'PARTIAL';
  }

  const paidAmount = (paidCents / 100).toFixed(2);

  await tx
    .update(contracts)
    .set({ paidAmount, paymentStatus, updatedAt: new Date() })
    .where(contractCondition);

  const { totalAmount, digitalSignature, contractPdf } = contract;
  return { totalAmount, paidAmount, paymentStatus, digitalSignature, contractPdf };
}
