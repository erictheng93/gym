import { asc, eq, sql } from 'drizzle-orm';
import { contractReceivables, type db, type PAYMENT_STATUS } from '../db/index.js';
import { toCents, type DbTransaction } from './contract-payment.js';

// Which instalment a payment settled is never stored: it follows from the contract's paid total, earliest due date first.
// Voiding a payment or writing an instalment off therefore needs no re-allocation.

type Instalment = Pick<typeof contractReceivables.$inferSelect, 'id' | 'dueDate' | 'amount' | 'writtenOffAmount'>;
export type ReceivableState = {
  /** null, with no due date, for the balance that no instalment covers */
  id: string | null; dueDate: string | null;
  amount: string; paid: string; writtenOff: string; outstanding: string; overdue: boolean;
};

const amountOf = (cents: number) => (cents / 100).toFixed(2);

/** `rows` in (due date, id) order, as `instalmentsOf` returns them. */
export function receivableStates(contract: { totalAmount: string | null; paidAmount: string | null; status: string }, rows: Instalment[], today: string): ReceivableState[] {
  const running = contract.status === 'ACTIVE' || contract.status === 'PAUSED';
  if (!rows.length && !running) return [];
  let left = toCents(contract.paidAmount);
  const settle = (id: string | null, dueDate: string | null, amount: number, writtenOff: number): ReceivableState => {
    const paid = Math.min(left, amount - writtenOff);
    left -= paid;
    const outstanding = amount - writtenOff - paid;
    return { id, dueDate, amount: amountOf(amount), paid: amountOf(paid), writtenOff: amountOf(writtenOff), outstanding: amountOf(outstanding),
      overdue: running && outstanding > 0 && !!dueDate && dueDate < today };
  };
  // What had been received before the schedule was made; a gap appears when such a receipt is voided.
  const unscheduled = settle(null, null, toCents(contract.totalAmount) - rows.reduce((sum, row) => sum + toCents(row.amount), 0), 0);
  const scheduled = rows.map(row => settle(row.id, row.dueDate, toCents(row.amount), toCents(row.writtenOffAmount)));
  return toCents(unscheduled.outstanding) > 0 ? [unscheduled, ...scheduled] : scheduled;
}

export function instalmentsOf(tx: DbTransaction | typeof db, contractId: string) {
  return tx.select().from(contractReceivables).where(eq(contractReceivables.contractId, contractId))
    .orderBy(asc(contractReceivables.dueDate), asc(contractReceivables.id));
}

/** The most the contract can ever take: its price less what was written off. */
export const collectibleCents = (totalAmount: string | null, rows: Pick<Instalment, 'writtenOffAmount'>[]) =>
  toCents(totalAmount) - rows.reduce((cents, row) => cents + toCents(row.writtenOffAmount), 0);

/**
 * What staff and members are shown: a contract whose balance was written off is settled, though it was never paid in full.
 * Raw names, because Drizzle drops the table from columns in single-table queries and RETURNING, where `id` would mean the instalment's.
 */
export const displayPaymentStatus = sql<typeof PAYMENT_STATUS[number] | 'SETTLED'>`case
  when contracts.payment_status <> 'REFUNDED' and contracts.total_amount <= contracts.paid_amount
    + (select nullif(sum(r.written_off_amount), 0) from contract_receivables r where r.contract_id = contracts.id)
  then 'SETTLED' else contracts.payment_status end`;

/** An instalment with money against it, received or written off: the schedule as a whole is then fixed. */
export const isTouched = (state: ReceivableState) => state.id !== null && (toCents(state.paid) > 0 || toCents(state.writtenOff) > 0);
