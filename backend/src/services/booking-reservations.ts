import { and, eq, ne, sql } from 'drizzle-orm';
import { bookings, classSessions, contracts, ptSessions } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';

export function lockMemberBookings(tx: DbTransaction, memberId: string) {
  return tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'member-bookings:' + memberId.toLowerCase()}, 0))`);
}

export function reservedClassCountsQuery(tx: Pick<DbTransaction, 'select'>, contractId: string | typeof contracts.id,
  excludingBookingId?: string, excludingPtSessionId?: string) {
  const reservedPt = tx.select({ count: sql<number>`count(*)` }).from(ptSessions)
    .where(and(eq(ptSessions.contractId, contractId), eq(ptSessions.status, 'BOOKED'),
      excludingPtSessionId ? ne(ptSessions.id, excludingPtSessionId) : undefined));
  return tx.select({ total: sql<number>`count(*) + (${reservedPt})`.mapWith(Number) })
    .from(bookings).innerJoin(classSessions, eq(classSessions.id, bookings.sessionId))
    .where(and(eq(bookings.contractId, contractId), eq(classSessions.sessionStatus, 'SCHEDULED'),
      eq(bookings.bookingStatus, 'CONFIRMED'), excludingBookingId ? ne(bookings.id, excludingBookingId) : undefined));
}

export async function reservedClassCounts(tx: Pick<DbTransaction, 'select'>, contractId: string,
  excludingBookingId?: string, excludingPtSessionId?: string) {
  const [row] = await reservedClassCountsQuery(tx, contractId, excludingBookingId, excludingPtSessionId);
  return row!.total;
}
