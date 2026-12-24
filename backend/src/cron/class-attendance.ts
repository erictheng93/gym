import { recordAuditEvent, runAsSystem } from '../services/audit-context.js';
import { and, eq, lte, sql } from 'drizzle-orm';
import { db, bookings, branches, classSessions, tenants } from '../db/index.js';
import { classEndTime, completeClassSession, lockBookingContracts, markBookingAttendance } from '../services/booking.js';
import { readSystemSettings } from '../services/system-settings.js';
import { localToday } from '../utils/report-dates.js';
import { errorForLog } from '../utils/error-log.js';

export async function closeOverdueClasses(now = new Date()) {
  const gyms = await db.select({ id: tenants.id, settings: tenants.settings }).from(tenants);
  for (const gym of gyms) {
    const { attendanceCloseHours } = readSystemSettings(gym.settings).bookingSettings;
    const due = await db.select({ id: classSessions.id }).from(classSessions)
      .innerJoin(branches, eq(branches.id, classSessions.branchId))
      .where(and(eq(branches.tenantId, gym.id), eq(classSessions.sessionStatus, 'SCHEDULED'),
        lte(classSessions.sessionDate, localToday(now)),
        sql`((${classSessions.sessionDate} + ${classSessions.endTime}) AT TIME ZONE 'Asia/Taipei')
          + case when ${classSessions.endTime} < ${classSessions.startTime} then interval '1 day' else interval '0' end
          + ${attendanceCloseHours} * interval '1 hour' <= ${now.toISOString()}::timestamptz`))
      .orderBy(classSessions.sessionDate, classSessions.endTime, classSessions.id);
    for (const { id } of due) {
      // One operation per class, so each can be undone on its own and a failing one does not hold up the rest.
      await runAsSystem('cron:class-attendance', () => db.transaction(async tx => {
        const [session] = await tx.select({
          id: classSessions.id, sessionDate: classSessions.sessionDate, startTime: classSessions.startTime,
          endTime: classSessions.endTime, branchId: branches.id, settings: tenants.settings,
        }).from(classSessions).innerJoin(branches, eq(branches.id, classSessions.branchId))
          .innerJoin(tenants, eq(tenants.id, branches.tenantId))
          .where(and(eq(classSessions.id, id), eq(tenants.id, gym.id), eq(classSessions.sessionStatus, 'SCHEDULED')))
          .for('no key update', { of: classSessions });
        if (!session) return;
        const deadline = classEndTime(session) +
          readSystemSettings(session.settings).bookingSettings.attendanceCloseHours * 3600_000;
        if (now.getTime() < deadline) return;

        const pending = await tx.select({ id: bookings.id, contractId: bookings.contractId }).from(bookings)
          .where(and(eq(bookings.sessionId, id), eq(bookings.bookingStatus, 'CONFIRMED')))
          .orderBy(bookings.contractId, bookings.id);
        await lockBookingContracts(tx, pending.map(b => b.contractId));
        for (const booking of pending) {
          const result = await markBookingAttendance(tx, booking.id, { attended: false, now });
          if (result.ok) continue;
          if (result.code !== 'CHARGE_UNAVAILABLE' && result.code !== 'REFUND_UNAVAILABLE') throw new Error(result.error);
          // Legacy insufficient/invalid balances cannot be charged. Preserve the reason for staff reconciliation.
          await tx.update(bookings).set({ bookingStatus: 'NO_SHOW', attendedAt: null, updatedAt: now })
            .where(eq(bookings.id, booking.id));
          await recordAuditEvent(tx, { tenantId: gym.id, branchId: session.branchId, action: 'attendance_review',
            resourceType: 'bookings', resourceId: booking.id, category: 'attendance', severity: 'warning',
            description: `自動標記未到，堂數需人工核對：${result.error}`, metadata: { sessionId: id, contractId: booking.contractId } });
        }
        await completeClassSession(tx, session, gym.id, now);
      })).catch(error => console.error('[Cron] class-attendance failed for class', id, errorForLog(error)));
    }
  }
}
