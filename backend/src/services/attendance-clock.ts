import { isIP } from 'node:net';
import { and, desc, eq, gte, isNull, sql } from 'drizzle-orm';
import { attendances } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';

// Clock-in and clock-out shared by staff (/api/attendances) and coaches (/api/coach/attendance).
// No distance check: GPS is recorded only (decision 23).

type Gps = { latitude: number; longitude: number };
type Failure = { ok: false; status: 400 | 404 | 409; error: string };
type Success = { ok: true; record: typeof attendances.$inferSelect };

const gpsText = (gps?: Gps) => gps ? `${gps.latitude},${gps.longitude}` : null;
const validIp = (ip: string | null) => ip && isIP(ip) ? ip : null;
// A record left open for more than a day (forgot to check out) does not block a new one.
export const isOpenRecord = () =>
  and(isNull(attendances.checkOut), gte(attendances.checkIn, new Date(Date.now() - 24 * 60 * 60 * 1000)));

export async function clockIn(tx: DbTransaction, input: {
  employeeId: string; branchId: string | null; ip: string | null; gps?: Gps;
}): Promise<Success | Failure> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('attendance-clock'), hashtext(${input.employeeId}))`);
  const [open] = await tx.select({ id: attendances.id }).from(attendances)
    .where(and(eq(attendances.employeeId, input.employeeId), isOpenRecord()))
    .limit(1);
  if (open) return { ok: false, status: 409, error: '此員工已打卡上班，尚未打卡下班' };

  const [record] = await tx.insert(attendances).values({
    employeeId: input.employeeId,
    branchId: input.branchId,
    checkIn: new Date(),
    locationIp: validIp(input.ip),
    locationGps: gpsText(input.gps),
  }).returning();
  return { ok: true, record: record! };
}

/** Clocks out the given open record, or without attendanceId the employee's latest one open within 24h. */
export async function clockOut(tx: DbTransaction, input: {
  employeeId: string; ip: string | null; gps?: Gps; attendanceId?: string;
}): Promise<Success | Failure> {
  const [existing] = await tx.select().from(attendances)
    .where(and(eq(attendances.employeeId, input.employeeId),
      input.attendanceId ? eq(attendances.id, input.attendanceId) : isOpenRecord()))
    .orderBy(desc(attendances.checkIn))
    .limit(1);
  if (!existing) return { ok: false, status: 404, error: '找不到尚未下班的打卡記錄' };
  if (existing.checkOut !== null) return { ok: false, status: 409, error: '此筆考勤已打卡下班' };

  const checkOut = new Date();
  let workHours: string | undefined;
  if (existing.checkIn) {
    const hours = Math.round(((checkOut.getTime() - existing.checkIn.getTime()) / (1000 * 60 * 60)) * 100) / 100;
    if (hours < 0 || hours > 24) return { ok: false, status: 400, error: '工時超出單日範圍，請申請補打卡' };
    workHours = hours.toString();
  }

  const [record] = await tx.update(attendances)
    .set({ checkOut, checkoutIp: validIp(input.ip), checkoutGps: gpsText(input.gps), workHours })
    .where(and(eq(attendances.id, existing.id), isNull(attendances.checkOut)))
    .returning();
  if (!record) return { ok: false, status: 409, error: '考勤記錄已變更' };
  return { ok: true, record };
}
