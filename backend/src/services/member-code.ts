import { sql } from 'drizzle-orm';
import { members } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';

export async function nextMemberCode(tx: DbTransaction) {
  // ponytail: globally unique member codes serialize creation; use a sequence if the insert rate grows.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('member-code'))`);
  const [row] = await tx.select({
    next: sql<string>`coalesce(max(substring(${members.memberCode} from '^M([0-9]+)$')::bigint), 0) + 1`,
  }).from(members);
  return `M${String(row.next).padStart(6, '0')}`;
}
