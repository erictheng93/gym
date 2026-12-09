import { randomInt } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { db, bookings, classes, classSessions, contractLogs, contracts, employees, members, membershipPlans } from '../src/db/index.js';
import { addDays, localToday } from '../src/utils/report-dates.js';

export async function createCoachRollCallFixture(email: string) {
  const suffix = crypto.randomUUID().slice(0, 8);
  const sessionDate = localToday();
  const fixture = await db.transaction(async tx => {
    const [coach] = await tx.select().from(employees).where(eq(employees.email, email));
    if (!coach?.tenantId) throw new Error(`Seeded coach not found: ${email}`);
    const { branchId, tenantId, id: instructorId } = coach;
    const [plan] = await tx.insert(membershipPlans).values({
      name: `點名方案 ${suffix}`, code: `P${suffix}`, planType: 'COUNT_BASED', classCounts: 5,
      price: '2500', tenantId, branchId,
    }).returning();
    const roster = await tx.insert(members).values(['學員甲', '學員乙'].map((name, i) => ({
      fullName: `${name} ${suffix}`, phone: `09${randomInt(10_000_000, 100_000_000)}`, memberCode: `T${suffix}${i}`, branchId, tenantId, joinDate: sessionDate,
    }))).returning();
    const passes = await tx.insert(contracts).values(roster.map((member, i) => ({
      contractNo: `PT${suffix}${i}`, memberId: member.id, branchId, tenantId, planId: plan.id,
      startDate: sessionDate, endDate: addDays(sessionDate, 30), originalEndDate: addDays(sessionDate, 30),
      status: 'ACTIVE' as const, totalAmount: '2500', paidAmount: '2500', paymentStatus: 'PAID' as const, remainingCounts: 5,
    }))).returning();
    const [group, empty] = await tx.insert(classes).values([
      { name: `團體肌力 ${suffix}`, branchId, instructorId, countDeduction: 2 },
      { name: `伸展課 ${suffix}`, branchId, instructorId },
    ]).returning();
    const [session, emptySession] = await tx.insert(classSessions).values([
      { classId: group.id, branchId, instructorId, sessionDate, startTime: '00:00', endTime: '23:59',
        maxCapacity: 4, currentCount: 2, sessionStatus: 'SCHEDULED' },
      { classId: empty.id, branchId, instructorId, sessionDate, startTime: '11:00', endTime: '12:00',
        maxCapacity: 4, sessionStatus: 'SCHEDULED' },
    ]).returning();
    const reservations = await tx.insert(bookings).values(passes.map(pass => ({
      sessionId: session.id, memberId: pass.memberId, contractId: pass.id, bookingStatus: 'CONFIRMED' as const,
    }))).returning();
    return { group, empty, roster, passes, plan, session, emptySession, reservations };
  });

  return {
    ...fixture,
    cleanup: () => db.transaction(async tx => {
      const { session, emptySession, group, empty, passes, roster, plan } = fixture;
      await tx.delete(bookings).where(eq(bookings.sessionId, session.id));
      await tx.delete(classSessions).where(inArray(classSessions.id, [session.id, emptySession.id]));
      await tx.delete(classes).where(inArray(classes.id, [group.id, empty.id]));
      await tx.delete(contractLogs).where(inArray(contractLogs.contractId, passes.map(row => row.id)));
      await tx.delete(contracts).where(inArray(contracts.id, passes.map(row => row.id)));
      await tx.delete(members).where(inArray(members.id, roster.map(row => row.id)));
      await tx.delete(membershipPlans).where(eq(membershipPlans.id, plan.id));
    }),
  };
}
