import { eq } from 'drizzle-orm';
import { db, bookings, classes, classSessions, employees } from '../src/db/index.js';
import { addDays, localToday } from '../src/utils/report-dates.js';

export async function createStaffBookingSession(coachEmail: string) {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to the seeded E2E database');
  const [coach] = await db.select().from(employees).where(eq(employees.email, coachEmail));
  if (!coach) throw new Error('Seeded instructor unavailable');
  const { course, session } = await db.transaction(async tx => {
    const [course] = await tx.insert(classes).values({
      branchId: coach.branchId, instructorId: coach.id, name: '櫃台預約 ' + crypto.randomUUID().slice(0, 8),
    }).returning();
    const [session] = await tx.insert(classSessions).values({
      classId: course.id, branchId: coach.branchId, instructorId: coach.id,
      sessionDate: addDays(localToday(), 2), startTime: '12:00', endTime: '13:00', maxCapacity: 4,
    }).returning();
    return { course, session };
  });
  return {
    course, session,
    cleanup: () => db.transaction(async tx => {
      await tx.delete(bookings).where(eq(bookings.sessionId, session.id));
      await tx.delete(classSessions).where(eq(classSessions.id, session.id));
      await tx.delete(classes).where(eq(classes.id, course.id));
    }),
  };
}
