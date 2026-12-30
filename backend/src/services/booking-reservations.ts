import { and, desc, eq, inArray, max, ne, sql } from 'drizzle-orm';
import { bookings, classSessions, contracts, ptSessions } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';

// Decision 50: overlap checks over [start, end), both 'YYYY-MM-DD HH:MM' Taipei wall-clock; class sessions may cross midnight.
const scheduledClassDuring = (start: string, end: string) => and(eq(classSessions.sessionStatus, 'SCHEDULED'),
  sql`(${classSessions.sessionDate} + ${classSessions.startTime}) < ${end}::timestamp`,
  sql`(${classSessions.sessionDate} + ${classSessions.endTime}
    + CASE WHEN ${classSessions.endTime} < ${classSessions.startTime} THEN interval '1 day' ELSE interval '0' END) > ${start}::timestamp`);

export async function hasGroupOverlap(tx: Pick<DbTransaction, 'select'>, memberId: string, start: string, end: string) {
  const [row] = await tx.select({ id: bookings.id }).from(bookings).innerJoin(classSessions, eq(classSessions.id, bookings.sessionId))
    .where(and(eq(bookings.memberId, memberId), inArray(bookings.bookingStatus, ['CONFIRMED', 'WAITLIST', 'ATTENDED']),
      scheduledClassDuring(start, end))).limit(1);
  return !!row;
}

export async function isTeachingClass(tx: Pick<DbTransaction, 'select'>, coachId: string, start: string, end: string, exceptSessionId?: string) {
  const [row] = await tx.select({ id: classSessions.id }).from(classSessions)
    .where(and(eq(classSessions.instructorId, coachId), scheduledClassDuring(start, end),
      exceptSessionId ? ne(classSessions.id, exceptSessionId) : undefined)).limit(1);
  return !!row;
}

export async function hasPtOverlap(tx: Pick<DbTransaction, 'select'>, memberId: string, start: string, end: string) {
  const [row] = await tx.select({ id: ptSessions.id }).from(ptSessions).where(and(eq(ptSessions.memberId, memberId),
    // Checking in early marks the lesson COMPLETED; it still occupies its slot.
    inArray(ptSessions.status, ['BOOKED', 'COMPLETED']), sql`(${ptSessions.sessionDate} + ${ptSessions.startTime}) < ${end}::timestamp`,
    sql`(${ptSessions.sessionDate} + ${ptSessions.endTime}) > ${start}::timestamp`)).limit(1);
  return !!row;
}

export function lockMemberBookings(tx: DbTransaction, memberId: string) {
  return tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'member-bookings:' + memberId.toLowerCase()}, 0))`);
}

// Locks, in promotion's order, the contracts an operation is about to charge or refund one at a time.
export async function lockBookingContracts(tx: DbTransaction, contractIds: (string | null)[]) {
  const ids = contractIds.filter(id => id !== null);
  if (ids.length) await tx.select({ id: contracts.id }).from(contracts).where(inArray(contracts.id, ids))
    .orderBy(desc(contracts.endDate), contracts.id).for('no key update');
}

// Keep the database lock order independent of which package a lesson spends first.
export function inSpendOrder<T extends { id: string; endDate: string; groupSize: number }>(rows: T[], lessonSize: number): T[] {
  return rows.sort((a, b) => Number(b.groupSize === lessonSize) - Number(a.groupSize === lessonSize)
    || a.endDate.localeCompare(b.endDate) || a.id.localeCompare(b.id));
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

export async function lastReservedDate(tx: Pick<DbTransaction, 'select'>, contractId: string): Promise<string | null> {
  const [[pt], [group]] = await Promise.all([
    tx.select({ date: max(ptSessions.sessionDate) }).from(ptSessions)
      .where(and(eq(ptSessions.contractId, contractId), eq(ptSessions.status, 'BOOKED'))),
    tx.select({ date: max(classSessions.sessionDate) }).from(bookings)
      .innerJoin(classSessions, eq(classSessions.id, bookings.sessionId))
      .where(and(eq(bookings.contractId, contractId), eq(classSessions.sessionStatus, 'SCHEDULED'),
        eq(bookings.bookingStatus, 'CONFIRMED'))),
  ]);
  if (pt?.date && group?.date) return pt.date > group.date ? pt.date : group.date;
  return pt?.date ?? group?.date ?? null;
}
