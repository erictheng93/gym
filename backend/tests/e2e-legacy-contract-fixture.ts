import { and, eq } from 'drizzle-orm';
import { contracts, db, employees, legacyContractDocuments, members, membershipPlans } from '../src/db/index.js';
import { makeLegacyContractRow } from './legacy-contract-row.js';

export async function createLegacyFixture(managerEmail: string) {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to the seeded E2E database');
  const [manager] = await db.select().from(employees).where(eq(employees.email, managerEmail));
  if (!manager?.tenantId || !manager.branchId) throw new Error('Seeded manager missing');
  const { tenantId, branchId } = manager;
  const [plan] = await db.select().from(membershipPlans)
    .where(and(eq(membershipPlans.tenantId, tenantId), eq(membershipPlans.code, 'CLASS10')));
  if (!plan) throw new Error('Seeded class plan missing');
  const code = 'L' + Date.now();
  const [member] = await db.insert(members).values({
    tenantId, branchId, memberCode: code, fullName: '歷史測試' + code.slice(-7), joinDate: '2020-12-01',
    phone: '08' + code.slice(-8), status: 'ACTIVE',
  }).returning({ id: members.id, name: members.fullName });
  if (!member) throw new Error('Could not create test member');
  const memberId = member.id;
  const rows = await db.insert(contracts).values(['A', 'B'].map(letter => ({
    memberId, branchId, tenantId, contractNo: code + letter, planId: plan.id, status: 'DRAFT' as const,
    startDate: '2021-01-01', endDate: '2021-03-12', originalEndDate: '2021-03-12',
    totalAmount: '1000', remainingCounts: 10, soldCounts: 10,
  }))).returning({ id: contracts.id, contractNo: contracts.contractNo });
  const lines = Array.from({ length: 200 }, (_, i) => `第 ${i + 1} 行　虛構測試原文，僅供畫面測試。`);
  lines[1] = '長字串'.repeat(60);
  const end = '第 201 行　虛構文件結束';
  const doc = makeLegacyContractRow({
    tenantId, memberId, coachEmployeeId: manager.id, content: [...lines, end].join('\n'),
    signature: JSON.stringify([[{ x: -23.75, y: 10 }, { x: 14, y: -12 }, { x: 4, y: 20 }, { x: 42, y: 4 }], [{ x: 53, y: 7 }]]),
  });
  await db.insert(legacyContractDocuments).values(doc);
  return { member, rows, id: doc.id, title: doc.title, end };
}
