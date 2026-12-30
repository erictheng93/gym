import { and, eq } from 'drizzle-orm';
import { contracts, db, employees, members, membershipPlans } from '../src/db/index.js';
import { addDays, localToday } from '../src/utils/report-dates.js';

/** An active, unpaid contract of a new member in the manager's branch. */
export async function createUnpaidContract(managerEmail: string, totalAmount: string) {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to the seeded E2E database');
  const [manager] = await db.select().from(employees).where(eq(employees.email, managerEmail));
  if (!manager?.tenantId || !manager.branchId) throw new Error('Seeded manager missing');
  const { tenantId, branchId } = manager;
  const [plan] = await db.select().from(membershipPlans)
    .where(and(eq(membershipPlans.tenantId, tenantId), eq(membershipPlans.code, 'CLASS10')));
  if (!plan) throw new Error('Seeded class plan missing');
  const today = localToday(), endDate = addDays(today, 90), code = 'R' + Date.now();
  const [member] = await db.insert(members).values({
    tenantId, branchId, memberCode: code, fullName: '分期測試' + code.slice(-7), joinDate: today, phone: '08' + code.slice(-8), status: 'ACTIVE',
  }).returning({ id: members.id, name: members.fullName });
  const [contract] = await db.insert(contracts).values({
    memberId: member!.id, branchId, tenantId, contractNo: code, planId: plan.id, status: 'ACTIVE',
    startDate: today, endDate, originalEndDate: endDate, totalAmount, remainingCounts: 10, soldCounts: 10,
  }).returning({ id: contracts.id, contractNo: contracts.contractNo });
  return { member: member!, contract: contract!, yesterday: addDays(today, -1), nextMonth: addDays(today, 30) };
}
