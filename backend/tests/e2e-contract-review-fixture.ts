import { and, eq, isNull } from 'drizzle-orm';
import { contracts, db } from '../src/db/index.js';
import { REVIEW_DAYS } from '../src/services/contract-review.js';
import { addDays, localToday } from '../src/utils/report-dates.js';

/** Simulate the wait without moving dates needed by check-in and booking scenarios. */
export async function backdateReview(contractId: string) {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to the seeded E2E database');
  const deliveredOn = addDays(localToday(), -(REVIEW_DAYS + 1));
  const [draft] = await db.update(contracts).set({ reviewDeliveredOn: deliveredOn })
    .where(and(eq(contracts.id, contractId), eq(contracts.status, 'DRAFT'), isNull(contracts.digitalSignature)))
    .returning({ id: contracts.id });
  if (!draft) throw new Error('Unsigned E2E draft unavailable');
  return deliveredOn;
}
