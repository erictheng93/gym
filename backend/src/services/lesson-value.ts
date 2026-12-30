import { sql } from 'drizzle-orm';
import { toCents, type DbTransaction } from './contract-payment.js';

const money = (cents: number) => (cents / 100).toFixed(2);

/**
 * What one attended lesson is worth, or null when the contract was not sold by the lesson.
 * The caller holds the contract lock and has already charged this lesson.
 */
export async function lessonValue(tx: DbTransaction, contractId: string): Promise<{ unitPrice: string; amount: string } | null> {
  // A received contract costs 0; the price per lesson is the one agreed when the lessons were first sold.
  const [sold] = await tx.execute<{ root: string; total: string; counts: number | null; remaining: number | null }>(sql`
    with recursive up as (
      select id, transferred_from_contract_id as parent, total_amount, sold_counts from contracts where id = ${contractId}
      union all
      select c.id, c.transferred_from_contract_id, c.total_amount, c.sold_counts from contracts c join up on c.id = up.parent
    )
    select id as root, total_amount as total, sold_counts as counts,
      (select remaining_counts from contracts where id = ${contractId}) as remaining
    from up where parent is null`);
  if (!sold?.counts) return null;
  const total = toCents(sold.total);
  const unit = Math.floor(total / sold.counts);
  const remainder = total - unit * sold.counts;
  let amount = unit;
  if (remainder && sold.remaining === 0) {
    const [given] = await tx.execute(sql`
      with recursive chain as (
        select ${sold.root}::uuid as id
        union all
        select c.id from contracts c join chain on c.transferred_from_contract_id = chain.id
      )
      select 1 from (select contract_id, recognized_amount from pt_sessions union all select contract_id, recognized_amount from bookings) lesson
      where contract_id in (select id from chain) and recognized_amount > ${money(unit)}::numeric limit 1`);
    if (!given) amount += remainder;
  }
  return { unitPrice: money(unit), amount: money(amount) };
}
