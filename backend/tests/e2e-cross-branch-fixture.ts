import { randomInt, randomUUID } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { eq, inArray, or } from 'drizzle-orm';
import { branches, coachAvailability, coachMemberAssignments, contractLogs, contracts, db, employeeBranches, employees,
  memberBranches, memberCredentials, members, membershipPlans, notifications, ptSessions, users } from '../src/db/index.js';
import { addDays, localToday, REPORT_TIME_ZONE } from '../src/utils/report-dates.js';

function currentHour() {
  const now = new Date();
  const hour = new Intl.DateTimeFormat('en-GB', { timeZone: REPORT_TIME_ZONE, hour: '2-digit', hourCycle: 'h23' }).format(now);
  return { sessionDate: localToday(now), startTime: hour + ':00', endTime: (Number(hour) + 1) + ':00' };
}

export async function createCrossBranchFixture(seedEmail: string, withPartner = false, memberName = '方小安') {
  const key = randomUUID().slice(0, 8);
  const today = localToday();
  const tomorrow = addDays(today, 1);
  const endDate = addDays(today, 30);
  const dayOfWeek = new Date(tomorrow).getUTCDay();
  const password = randomUUID();
  const passwordHash = await hash(password);
  const coach = { email: `coach-${key}@example.test`, password };
  const member = { email: `member-${key}@example.test`, password };
  const fixture = await db.transaction(async tx => {
    const [seed] = await tx.select({ branchId: employees.branchId, tenantId: employees.tenantId, jobTitleId: employees.jobTitleId })
      .from(employees).where(eq(employees.email, seedEmail));
    if (!seed?.tenantId) throw new Error('Missing seed coach');
    const { tenantId, branchId, jobTitleId } = seed;
    const [branch] = await tx.insert(branches).values({ tenantId, name: '晴川分店', code: 'B' + key }).returning();
    const [user] = await tx.insert(users).values({ tenantId, email: coach.email, role: 'staff', passwordHash, emailVerified: true }).returning();
    const [trainer] = await tx.insert(employees).values({ tenantId, branchId, jobTitleId, employeeCode: 'C' + key,
      fullName: '林晴教練', email: coach.email, userId: user.id, employmentType: 'FULL_TIME', hireDate: today }).returning();
    const coachId = trainer.id;
    await tx.update(users).set({ employeeId: coachId }).where(eq(users.id, user.id));
    await tx.insert(employeeBranches).values({ tenantId, employeeId: coachId, otherBranchId: branch.id, canTeach: true });
    const [plan] = await tx.insert(membershipPlans).values({ tenantId, branchId, name: '五堂教練課', code: 'P' + key,
      planType: 'COUNT_BASED', classCounts: 5, price: '2500' }).returning();
    async function enroll(code: string, fullName: string, email: string) {
      const [student] = await tx.insert(members).values({ tenantId, branchId, memberCode: code, fullName,
        phone: '09' + randomInt(10_000_000, 100_000_000), email, joinDate: today, status: 'ACTIVE' }).returning();
      const memberId = student.id;
      await tx.insert(memberCredentials).values({ memberId, passwordHash });
      await tx.insert(memberBranches).values({ tenantId, memberId, otherBranchId: branch.id });
      await tx.insert(coachMemberAssignments).values({ tenantId, coachId, memberId });
      const [pass] = await tx.insert(contracts).values({ tenantId, branchId, planId: plan.id, memberId, contractNo: 'PT' + code,
        startDate: today, endDate, originalEndDate: endDate, status: 'ACTIVE', totalAmount: '2500', paidAmount: '2500',
        paymentStatus: 'PAID', soldCounts: 5, remainingCounts: 5 }).returning();
      return { memberId, contractId: pass!.id, phone: student!.phone, email, password, fullName };
    }
    const lead = await enroll('M' + key, memberName, member.email);
    const partner = withPartner ? await enroll('N' + key, '林小晴', 'partner-' + key + '@example.test') : null;
    return { tenantId, homeBranchId: branchId, branch, coachId, memberId: lead.memberId, userId: user.id, planId: plan.id, contractId: lead.contractId, partner };
  });
  const { tenantId, homeBranchId, branch, coachId, memberId, userId, planId, contractId, partner } = fixture;
  const memberIds = partner ? [memberId, partner.memberId] : [memberId];
  const contractIds = partner ? [contractId, partner.contractId] : [contractId];
  return {
    coach, member, partner, coachId, memberId, contractId, contractNo: 'PTM' + key, homeBranchId, branch, dayOfWeek, tomorrow, endDate,
    bookForPause: async () => {
      await db.update(membershipPlans).set({ allowPause: true }).where(eq(membershipPlans.id, planId));
      await db.insert(ptSessions).values([0, 7, 14, 21, 28].map(days => ({
        tenantId, branchId: branch.id, coachId, memberId, contractId, sessionDate: addDays(tomorrow, days),
        startTime: '09:00', endTime: '10:00', bookedBy: 'COACH' as const,
      })));
    },
    addHours: () => db.insert(coachAvailability).values({ tenantId, coachId, dayOfWeek, teachingBranchId: branch.id, startTime: '09:00', endTime: '10:00' }),
    bookedDates: async (passId = contractId) => (await db.select({ date: ptSessions.sessionDate, status: ptSessions.status })
      .from(ptSessions).where(eq(ptSessions.contractId, passId)))
      .filter(r => r.status === 'BOOKED').map(r => r.date).sort(),
    moveToCurrentHour: () => db.update(ptSessions).set(currentHour()).where(eq(ptSessions.contractId, contractId)),
    bookNow: async (branchId = branch.id) => (await db.insert(ptSessions).values({ tenantId, branchId, coachId, memberId, contractId,
      ...currentHour(), bookedBy: 'COACH' }).returning())[0]!.id,
    result: async () => (await db.select({ branchId: ptSessions.branchId, status: ptSessions.status, remaining: contracts.remainingCounts })
      .from(ptSessions).innerJoin(contracts, eq(contracts.id, ptSessions.contractId)).where(eq(ptSessions.contractId, contractId)))[0],
    cleanup: () => db.transaction(async tx => {
      await tx.delete(notifications).where(or(eq(notifications.targetEmployeeId, coachId), inArray(notifications.targetMemberId, memberIds)));
      await tx.delete(ptSessions).where(inArray(ptSessions.contractId, contractIds));
      await tx.delete(contractLogs).where(inArray(contractLogs.contractId, contractIds));
      await tx.delete(contracts).where(inArray(contracts.id, contractIds));
      await tx.delete(membershipPlans).where(eq(membershipPlans.id, planId));
      await tx.delete(members).where(inArray(members.id, memberIds));
      await tx.update(users).set({ employeeId: null }).where(eq(users.id, userId));
      await tx.delete(employees).where(eq(employees.id, coachId));
      await tx.delete(users).where(eq(users.id, userId));
      await tx.delete(branches).where(eq(branches.id, branch.id));
    }),
  };
}
