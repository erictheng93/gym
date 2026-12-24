import { and, eq, lte, sql } from 'drizzle-orm';
import { db, tenants, ptSessions } from '../db/index.js';
import { runAsSystem } from '../services/audit-context.js';
import { closeOverduePtSession } from '../services/personal-training.js';
import { readSystemSettings } from '../services/system-settings.js';
import { localToday } from '../utils/report-dates.js';
import { errorForLog } from '../utils/error-log.js';

export async function closeOverduePtSessions(now = new Date()) {
  const gyms = await db.select({ id: tenants.id, settings: tenants.settings }).from(tenants);
  for (const gym of gyms) {
    const { attendanceCloseHours } = readSystemSettings(gym.settings).bookingSettings;
    const due = await db.select({ id: ptSessions.id }).from(ptSessions)
      .where(and(eq(ptSessions.tenantId, gym.id), eq(ptSessions.status, 'BOOKED'), lte(ptSessions.sessionDate, localToday(now)),
        sql`((${ptSessions.sessionDate} + ${ptSessions.endTime}) AT TIME ZONE 'Asia/Taipei')
          + ${attendanceCloseHours} * interval '1 hour' <= ${now.toISOString()}::timestamptz`))
      .orderBy(ptSessions.sessionDate, ptSessions.endTime, ptSessions.id);
    // One operation per lesson, so each can be undone on its own and a failing one does not hold up the rest.
    for (const row of due) {
      await runAsSystem('cron:pt-attendance', () => db.transaction(tx => closeOverduePtSession(tx, row.id, now)))
        .catch(error => console.error('[Cron] pt-attendance failed for lesson', row.id, errorForLog(error)));
    }
  }
}
