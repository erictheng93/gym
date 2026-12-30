import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { branches, contracts, db, jobTitles, legacyRecords, members, membershipPlans, payments, tenants } from '../src/db/index.js';
import { runContractExpiryCheck } from '../src/cron/contract-expiry.js';
import { IMPORTERS, importLegacy } from '../src/db/legacy/run.js';
import type { Importer } from '../src/db/legacy/types.js';
import { groupSizeOf } from '../src/db/legacy/wording.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { invalidateTenantBranchesCache } from '../src/utils/tenant-cache.js';
import { authRequest, cleanupTestFixtures, createTestFixtures, getAuthToken, TEST_BRANCH_ID, TEST_MEMBER_ID, TEST_TENANT_ID as tenantId } from './helpers.js';
import { createLegacySource, fillSheet, sheetRows, type LegacySourceFixture } from './legacy-source-fixture.js';

const OTHER_TENANT = randomUUID();
let source: LegacySourceFixture, reviewDir: string, seen: Awaited<ReturnType<typeof snapshot>>;
const clean = async () => { await db.delete(payments).where(eq(payments.tenantId, tenantId)); await cleanupTestFixtures(); };
beforeAll(async () => {
  source = await createLegacySource();
  await db.insert(tenants).values({ id: OTHER_TENANT, name: '虛構別館', slug: 'other-' + OTHER_TENANT, email: 'other@test.test' });
});
beforeEach(async () => {
  await clean();
  await createTestFixtures();
  // The second branch gets a new id each time.
  invalidateTenantBranchesCache(tenantId);
  await source.clear();
  reviewDir = await mkdtemp(join(tmpdir(), 'legacy-'));
  await db.insert(jobTitles).values({ name: '教練', code: 'COACH', tenantId });
  await db.insert(branches).values({ name: '虛構二店', code: 'S2', tenantId });
  await source.insert('Branch', { id: 'b1', name: 'Test Branch' }, { id: 'b2', name: '虛構二店' });
  await source.insert('CourseDictionary', { id: 'd1', name: '重量訓練', type: 'PERSONAL' }, { id: 'd2', name: '虛構循環', type: 'GROUP' }, { id: 'd3', name: '皮拉提斯小班（一對三）', type: 'GROUP' });
  // The first run only creates the sheet.
  await run();
  fillSheet(reviewDir, 'branches.csv', { 'Branch:b1': { confirmed_branch: 'TST001' }, 'Branch:b2': { confirmed_branch: 'S2' } });
});
afterAll(async () => {
  await source.drop();
  await clean();
  await db.delete(members).where(eq(members.tenantId, OTHER_TENANT));
  await db.delete(branches).where(eq(branches.tenantId, OTHER_TENANT));
  await db.delete(tenants).where(eq(tenants.id, OTHER_TENANT));
});

// Read inside the transaction, so that dry and refused runs can be checked too.
async function snapshot(tx: Pick<typeof db, 'select'>, target: (table: string, key: string) => string | undefined) {
  const rows = await tx.select({ contract: contracts, plan: membershipPlans }).from(contracts).innerJoin(membershipPlans, eq(membershipPlans.id, contracts.planId)).where(eq(contracts.tenantId, tenantId));
  const people = await tx.select().from(members).where(eq(members.tenantId, tenantId));
  return {
    contract: (table: string, key: string) => { const row = rows.find(r => r.contract.id === target(table, key)); return row && { ...row.contract, plan: row.plan }; },
    member: (key: string) => people.find(m => m.id === target('Customer', key)),
    existing: people.find(m => m.id === TEST_MEMBER_ID)!,
    plans: [...new Map(rows.map(r => [r.plan.id, r.plan])).values()],
  };
}
const probe: Importer = { tables: [], targets: [], run: async ctx => { seen = await snapshot(ctx.tx, ctx.target); } };
const run = (commit = false) => importLegacy({ sourceUrl: source.url, tenantId, sourceSystem: 'old', cutover: '2027-01-01', commit, reviewDir, importers: [...IMPORTERS, probe] });
let nextPhone = 911000100;
async function customer(id: string, values: Record<string, unknown> = {}, branch = 'b1') {
  await source.insert('Customer', { id, name: '虛構學員' + id, phoneNumber: '0' + nextPhone++, ...values });
  await source.insert('_BranchToCustomer', { A: branch, B: id });
}
const pack = (id: string, customerId: string, values: Record<string, unknown> = {}) => source.insert('Package', { id, customerId, totalPrice: 12000, totalSessions: 10, remainingSessions: 0,
  singleSessionValue: 1200, packageType: '重量訓練', status: 'Depleted', purchaseDate: '2026-03-01 17:00:00', ...values });
const membership = (id: string, values: Record<string, unknown> = {}) => source.insert('Membership', { id, type: '1_MONTH', startDate: '2026-12-15 00:00:00', endDate: '2027-01-14 23:59:00', price: 1500, memberName: '虛構會籍' + id, ...values });
const recordOf = async (table: string, key: string) => (await db.select().from(legacyRecords).where(and(eq(legacyRecords.tenantId, tenantId), eq(legacyRecords.sourceTable, table), eq(legacyRecords.sourceKey, key))))[0]!;

it('reads the group size only from what the old system says', () => {
  const personal = new Set(['重量訓練', '體驗課(皮拉提斯)', '一對五課程']);
  expect(['重量訓練', '體驗課（皮拉提斯）', '皮拉提斯小班（一對二）', '小班（一對三）', '小班(一對四)', '虛構循環', 'Personal Training', '一對五課程', '一對'].map(name => groupSizeOf(name, personal)))
    .toEqual([1, 1, 2, 3, 4, undefined, undefined, undefined, undefined]);
});

it('turns packages into contracts that keep their own counts, money and dates', async () => {
  await source.insert('User', { id: 'u1', name: '虛構教練', email: 'coach@old.test' });
  await customer('c1', { totalSessions: 40, remainingSessions: 3 }, 'b2');
  await customer('c2', { totalSessions: 5, remainingSessions: 5 });
  await customer('c3');
  await pack('p1', 'c1', { status: 'Active', remainingSessions: 3, salesCoachId: 'u1', totalPrice: 12000.5 });
  await pack('p2', 'c1', { purchaseDate: '2025-03-01 01:00:00' });
  await pack('p3', 'c1', { status: 'Closed', packageType: '皮拉提斯小班（一對三）', totalPrice: 0 });
  await pack('p4', 'c1', { status: 'Refunded' });
  await pack('p5', 'c2', { totalSessions: 5, status: 'Refunded', remainingSessions: 2 });
  await run();
  fillSheet(reviewDir, 'staff.csv', { 'User:u1': { confirmed_main_branch: 'Test Branch', confirmed_job_title: 'COACH', confirmed_role: 'coach', confirmed_employment_type: 'FULL_TIME', confirmed_hire_date: '2025-01-01' } });
  const report = await run(true);
  expect(report).toMatchObject({ committed: true, reasons: [], tables: { Package: { source: 5, IMPORTED: 5 } } });
  expect(report.notes).toEqual(expect.arrayContaining(['已結束但仍有剩餘堂數，合約的剩餘記為 0（1 筆）：Package:p5 剩 2 堂', '使用中但期限已過的套票，剩餘共 3 堂（1 筆）：Package:p1', '舊系統的學員堂數與套票合計不一致（1 筆）：Customer:c2',
    '套票類別的上課人數：皮拉提斯小班(一對三) 3、重量訓練 1', '套票堂數：來源售出 45、剩餘 5；匯入售出 45、剩餘 3；已結束而歸零 2；暫不匯入售出 0、剩餘 0']));

  const [p1, p2, p3, p4, p5] = ['p1', 'p2', 'p3', 'p4', 'p5'].map(key => seen.contract('Package', key)!);
  const s2 = (await db.select().from(branches).where(and(eq(branches.tenantId, tenantId), eq(branches.code, 'S2'))))[0]!.id;
  // 17:00 UTC is the next day in Taipei; ten sessions last seventy days.
  expect(p1).toMatchObject({ status: 'ACTIVE', soldCounts: 10, remainingCounts: 3, totalAmount: '12000.50', paidAmount: '0.00', paymentStatus: 'UNPAID', signDate: '2026-03-02', startDate: '2026-03-02',
    originalEndDate: '2026-05-11', endDate: '2026-05-11', branchId: s2, createdAt: new Date('2026-03-01T17:00:00Z'),
    plan: { name: '舊制 重量訓練', planType: 'COUNT_BASED', groupSize: 1, classCounts: null, isActive: false, allowPause: true, allowTransfer: true } });
  expect(p1!.salesPersonId).not.toBeNull();
  expect(p2).toMatchObject({ status: 'EXPIRED', contractNo: 'OLD-000001', planId: p1!.planId, salesPersonId: null });
  expect(p3).toMatchObject({ status: 'EXPIRED', totalAmount: '0.00', paymentStatus: 'PAID', plan: { groupSize: 3 } });
  expect(p4).toMatchObject({ status: 'CANCELLED', remainingCounts: 0 });
  expect(p5).toMatchObject({ status: 'CANCELLED', soldCounts: 5, remainingCounts: 0 });
  expect(['c1', 'c2', 'c3'].map(key => seen.member(key)!.status)).toEqual(['ACTIVE', 'EXPIRED', 'INACTIVE']);

  expect((await recordOf('Package', 'p5')).data).toMatchObject({ status: 'Refunded', remainingSessions: 2 });
  // A later change of the plan must not reach contracts already sold.
  const target = (await recordOf('Package', 'p2')).targetId!;
  const [{ planId }] = await db.select().from(contracts).where(eq(contracts.id, target)) as [typeof contracts.$inferSelect];
  await db.update(membershipPlans).set({ classCounts: 20 }).where(eq(membershipPlans.id, planId));
  const shown = await (await authRequest('/api/contracts/' + target, { token: await getAuthToken() })).json();
  expect(shown.data).toMatchObject({ contract: { soldCounts: 10, remainingCounts: 0 }, plan: { classCounts: 20 } });
});

it('imports active packages as active even after their end date, and lists those', async () => {
  for (const id of ['c1', 'c2', 'c3']) await customer(id);
  // Ten sessions end seventy days after the purchase: one day before the cutover, on it, and one day after.
  await pack('p1', 'c1', { status: 'Active', remainingSessions: 4, purchaseDate: '2026-10-21 17:00:00' });
  await pack('p2', 'c2', { status: 'Active', remainingSessions: 5, purchaseDate: '2026-10-22 17:00:00' });
  await pack('p3', 'c2', { status: 'Active', remainingSessions: 6, purchaseDate: '2026-10-23 17:00:00' });
  await pack('p4', 'c3', { status: 'Active', remainingSessions: 10, purchaseDate: '2024-01-01 01:00:00' });
  await pack('p5', 'c3', { remainingSessions: 2, purchaseDate: '2024-01-01 01:00:00' });
  const report = await run(true);
  expect(report).toMatchObject({ committed: true, reasons: [], tables: { Package: { source: 5, IMPORTED: 5 } } });
  expect(report.notes.filter(text => text.startsWith('使用中但期限已過'))).toEqual(['使用中但期限已過的套票，剩餘共 14 堂（2 筆）：Package:p4、Package:p1']);
  const stored = await Promise.all(['p1', 'p2', 'p3', 'p4'].map(async key => (await db.select().from(contracts).where(eq(contracts.id, (await recordOf('Package', key)).targetId!)))[0]!));
  expect(stored.map(c => [c.status, c.remainingCounts, c.originalEndDate, c.endDate])).toEqual([['ACTIVE', 4, '2026-12-31', '2026-12-31'], ['ACTIVE', 5, '2027-01-01', '2027-01-01'],
    ['ACTIVE', 6, '2027-01-02', '2027-01-02'], ['ACTIVE', 10, '2024-03-11', '2024-03-11']]);
  expect((await db.select().from(members).where(inArray(members.id, stored.map(c => c.memberId)))).map(m => m.status)).toEqual(['ACTIVE', 'ACTIVE', 'ACTIVE']);
});

it('keeps an imported package past its end date active through the daily expiry job until its lessons are used', async () => {
  await customer('c1');
  await pack('p1', 'c1', { status: 'Active', remainingSessions: 4, purchaseDate: '2024-01-01 01:00:00' });
  await run(true);
  const { targetId } = await recordOf('Package', 'p1');
  const state = async () => (await db.select({ contract: contracts.status, member: members.status, left: contracts.remainingCounts }).from(contracts)
    .innerJoin(members, eq(members.id, contracts.memberId)).where(eq(contracts.id, targetId!)))[0];
  await runContractExpiryCheck();
  expect(await state()).toEqual({ contract: 'ACTIVE', member: 'ACTIVE', left: 4 });
  await db.update(contracts).set({ remainingCounts: 0 }).where(eq(contracts.id, targetId!));
  await runContractExpiryCheck();
  expect(await state()).toEqual({ contract: 'EXPIRED', member: 'EXPIRED', left: 0 });
});

it('archives every old course type', async () => {
  await source.sql`update "CourseDictionary" set "defaultPrice" = 1500.5, "defaultCoachCut" = 0.4, "isActive" = false, "createdAt" = '2025-01-02 03:04:05', "updatedAt" = '2025-02-03 04:05:06' where id = 'd1'`;
  expect(await run(true)).toMatchObject({ committed: true, reasons: [], tables: { CourseDictionary: { source: 3, IMPORTED: 0, ARCHIVED: 3, REVIEW: 0, EXCLUDED: 0 } } });
  expect(await recordOf('CourseDictionary', 'd1')).toMatchObject({ disposition: 'ARCHIVED', targetTable: null, targetId: null,
    data: { name: '重量訓練', type: 'PERSONAL', defaultPrice: 1500.5, defaultCoachCut: 0.4, isActive: false, createdAt: '2025-01-02 03:04:05', updatedAt: '2025-02-03 04:05:06' } });
});

it('lets an imported active package be paused, and transferred once it is paid', async () => {
  const today = localToday();
  await customer('c1');
  await pack('p1', 'c1', { status: 'Active', remainingSessions: 3, purchaseDate: addDays(today, -10) + ' 01:00:00' });
  expect(await run(true)).toMatchObject({ committed: true, reasons: [] });
  const id = (await recordOf('Package', 'p1')).targetId!, memberId = seen.member('c1')!.id, end = addDays(today, 60);
  const token = await getAuthToken();
  const post = async (path: string, body: unknown) => {
    const res = await authRequest(path, { token, method: 'POST', body: JSON.stringify(body) });
    return { status: res.status, ...await res.json() };
  };
  expect(await post(`/api/contracts/${id}/pause`, { startDate: today, endDate: addDays(today, 7) })).toMatchObject({ status: 200, data: { status: 'PAUSED', endDate: addDays(end, 7) } });
  expect(await post(`/api/contracts/${id}/resume`, {})).toMatchObject({ status: 200, data: { status: 'ACTIVE', endDate: end } });

  const transfer = () => post(`/api/contracts/${id}/transfer`, { toMemberId: TEST_MEMBER_ID });
  // Old payments are not imported, so the whole price still counts as owed.
  expect(await transfer()).toMatchObject({ status: 400, error: '合約尚有 NT$ 12,000 未付清，請先收款再轉讓' });
  expect((await post('/api/payments', { contractId: id, memberId, branchId: TEST_BRANCH_ID, amount: 12000, paymentMethod: 'CASH' })).status).toBe(201);
  expect(await transfer()).toMatchObject({ status: 201, data: { original: { status: 'TRANSFERRED' }, contract: { memberId: TEST_MEMBER_ID, status: 'ACTIVE', endDate: end, remainingCounts: 3, soldCounts: 3 } } });
});

it('never guesses a group size and lists small groups in use', async () => {
  await customer('c1');
  await pack('p1', 'c1', { packageType: 'Personal Training' });
  await pack('p2', 'c1', { packageType: '虛構循環', remainingSessions: 1 });
  await pack('p3', 'c1', { packageType: '皮拉提斯小班（一對二）', status: 'Active' });
  const unanswered = (type: string) => `package-types.csv Package:${type} confirmed_group_size：未填寫`;
  let report = await run(true);
  expect(report).toMatchObject({ reasons: [unanswered('Personal Training'), unanswered('虛構循環')], tables: { Package: { IMPORTED: 1, REVIEW: 2 } } });
  // Counted as held back, not as lost.
  expect(report.notes).toContain('套票堂數：來源售出 30、剩餘 1；匯入售出 10、剩餘 0；已結束而歸零 0；暫不匯入售出 20、剩餘 1');
  expect(report.notes).toContain('使用中的小班套票，請店長確認夥伴（1 筆）：Package:p3');
  fillSheet(reviewDir, 'package-types.csv', { 'Package:Personal Training': { confirmed_group_size: '1' }, 'Package:虛構循環': { confirmed_group_size: '5' } });
  expect((await run(true)).reasons).toEqual(['package-types.csv Package:虛構循環 confirmed_group_size：只能填 1 到 4']);
  fillSheet(reviewDir, 'package-types.csv', { 'Package:虛構循環': { confirmed_group_size: '4' } });
  report = await run();
  expect(report.reasons).toEqual([]);
  expect(Object.fromEntries(seen.plans.filter(plan => !plan.isActive).map(plan => [plan.name, plan.groupSize]))).toEqual({ '舊制 Personal Training': 1, '舊制 虛構循環': 4, '舊制 皮拉提斯小班(一對二)': 2 });
});

it('holds back what it cannot represent', async () => {
  await customer('c1');
  await pack('p1', 'c1', { status: 'Paused' });
  await pack('p2', 'c1', { remainingSessions: 11 });
  await pack('p3', 'c1', { remainingSessions: -1 });
  await pack('p4', 'c1', { totalPrice: 100.005 });
  await pack('p5', 'c1', { totalPrice: -1 });
  await pack('p6', 'nobody');
  await pack('p7', 'c1');
  const report = await run(true);
  expect(report).toMatchObject({ committed: false, tables: { Package: { source: 7, IMPORTED: 1, REVIEW: 6 } } });
  expect(report.reasons).toEqual(['Package:p1 的狀態無法對應', 'Package:p2 的堂數是負數，或剩餘大於售出', 'Package:p3 的堂數是負數，或剩餘大於售出',
    'Package:p4 的金額是負數，或超過兩位小數', 'Package:p5 的金額是負數，或超過兩位小數', '套票的會員沒有匯入：Package:p6']);
});

it('keeps the dates of a membership whatever its type says', async () => {
  await customer('c1', {}, 'b2');
  await customer('c2');
  await membership('m1', { customerId: 'c1', branchId: 'b1', nationalId: 'ID-MARKER', password: 'PASSWORD-MARKER', memberPhone: '0900', address: '虛構路' });
  await membership('m2', { customerId: 'c1', type: '3_MONTHS', startDate: '2026-10-01 00:00:00', endDate: '2027-01-01 23:59:00' });
  await membership('m3', { customerId: 'c2', type: '1_YEAR', startDate: '2026-12-31 00:00:00', endDate: '2026-12-31 23:59:00', price: 0 });
  await membership('m4', { endDate: '2026-12-31 23:59:00' });
  expect(await run(true)).toMatchObject({ committed: true, reasons: [], tables: { Membership: { source: 4, IMPORTED: 3, ARCHIVED: 1 } } });
  const [m1, m2, m3] = ['m1', 'm2', 'm3'].map(key => seen.contract('Membership', key)!);
  expect(m1).toMatchObject({ status: 'ACTIVE', branchId: TEST_BRANCH_ID, startDate: '2026-12-15', originalEndDate: '2027-01-14', endDate: '2027-01-14', soldCounts: null, remainingCounts: null, totalAmount: '1500.00', signDate: null,
    plan: { planType: 'TIME_BASED', durationMonths: 1, isActive: false, allowPause: false, allowTransfer: false } });
  expect(m2).toMatchObject({ status: 'ACTIVE', endDate: '2027-01-01', plan: { durationMonths: 3 } });
  expect(m2!.branchId).not.toBe(TEST_BRANCH_ID);
  expect(m3).toMatchObject({ status: 'EXPIRED', startDate: '2026-12-31', endDate: '2026-12-31', paymentStatus: 'PAID', plan: { durationMonths: 12 } });
  expect(['c1', 'c2'].map(key => seen.member(key)!.status)).toEqual(['ACTIVE', 'EXPIRED']);
  const traced = await recordOf('Membership', 'm1');
  expect(traced.data).toMatchObject({ memberName: '虛構會籍m1', memberPhone: '0900', address: '虛構路' });
  expect(JSON.stringify(traced)).not.toMatch(/MARKER|nationalId|password/);
});

it('asks whose membership it is, and what an unknown type means', async () => {
  const [branch] = await db.insert(branches).values({ name: '虛構別店', code: 'OT' + randomUUID().slice(0, 6), tenantId: OTHER_TENANT }).returning();
  const foreign = 'M9' + randomUUID().slice(0, 5).toUpperCase();
  await db.insert(members).values({ tenantId: OTHER_TENANT, branchId: branch!.id, memberCode: foreign, fullName: '虛構外人', phone: '', joinDate: '2026-01-01' });
  const [{ memberCode }] = await db.select().from(members).where(eq(members.id, TEST_MEMBER_ID)) as [typeof members.$inferSelect];
  await customer('c1');
  await membership('m1');
  await membership('m2', { type: '1 month' });
  await membership('m3', { type: 'expired and unknown', endDate: '2026-01-01 23:59:00' });
  const member = (id: string, why: string) => `memberships.csv Membership:${id} confirmed_member：${why}`;
  const type = (why: string) => 'membership-types.csv Membership:1 month confirmed_months：' + why;
  expect((await run(true)).reasons).toEqual([type('未填寫'), member('m1', '未填寫'), member('m2', '未填寫')]);
  expect(Object.keys(sheetRows(reviewDir, 'memberships.csv'))).toEqual(['Membership:m1', 'Membership:m2']);
  fillSheet(reviewDir, 'membership-types.csv', { 'Membership:1 month': { confirmed_months: '0' } });
  fillSheet(reviewDir, 'memberships.csv', { 'Membership:m1': { confirmed_member: foreign }, 'Membership:m2': { confirmed_member: 'c1' } });
  expect((await run(true)).reasons).toEqual([type('不是有效的月數'), member('m1', '沒有這位會員')]);
  // The code this very run gives the customer: nobody can have meant it.
  const inRun = seen.member('c1')!.memberCode;
  fillSheet(reviewDir, 'membership-types.csv', { 'Membership:1 month': { confirmed_months: '1' } });
  fillSheet(reviewDir, 'memberships.csv', { 'Membership:m1': { confirmed_member: inRun } });
  expect((await run(true)).reasons).toEqual([member('m1', '沒有這位會員')]);
  fillSheet(reviewDir, 'memberships.csv', { 'Membership:m1': { confirmed_member: memberCode.toLowerCase() } });
  expect(await run(true)).toMatchObject({ committed: true, tables: { Membership: { IMPORTED: 2, ARCHIVED: 1 } } });
  expect(seen.contract('Membership', 'm1')!.memberId).toBe(TEST_MEMBER_ID);
  expect(seen.contract('Membership', 'm2')).toMatchObject({ memberId: seen.member('c1')!.id, plan: { durationMonths: 1 } });
});

it('raises a member the gym already had, and never lowers one', async () => {
  const result = async (status: typeof members.$inferSelect.status, endDate: string) => {
    await db.update(members).set({ status }).where(eq(members.id, TEST_MEMBER_ID));
    await source.sql`update "Membership" set "endDate" = ${endDate}::timestamp`;
    await run();
    return seen.existing.status;
  };
  const [{ memberCode }] = await db.select().from(members).where(eq(members.id, TEST_MEMBER_ID)) as [typeof members.$inferSelect];
  await db.update(members).set({ phone: '0955123123' }).where(eq(members.id, TEST_MEMBER_ID));
  await customer('c1', { phoneNumber: '0955123123' });
  await membership('m1', { customerId: 'c1' });
  await run();
  fillSheet(reviewDir, 'existing.csv', { 'Customer:c1': { confirmed_person: memberCode } });
  const valid = '2027-01-01 23:59:00', over = '2026-12-31 23:59:00';
  expect([await result('INACTIVE', valid), await result('EXPIRED', valid), await result('SUSPENDED', valid), await result('BANNED', valid)]).toEqual(['ACTIVE', 'ACTIVE', 'SUSPENDED', 'BANNED']);
  expect([await result('INACTIVE', over), await result('ACTIVE', over)]).toEqual(['INACTIVE', 'ACTIVE']);
});

it('numbers old contracts after the highest one of any gym', async () => {
  const [member] = await db.select().from(members).where(eq(members.id, TEST_MEMBER_ID));
  const [plan] = await db.insert(membershipPlans).values({ name: '虛構', code: 'X', planType: 'TIME_BASED', price: '0', tenantId }).returning();
  await db.insert(contracts).values(['OLD-000041', 'OLD-x'].map(contractNo => ({ contractNo, memberId: member!.id, planId: plan!.id, branchId: member!.branchId, startDate: '2026-01-01', originalEndDate: '2026-02-01', endDate: '2026-02-01', totalAmount: '0', tenantId })));
  await customer('c1');
  await pack('p1', 'c1');
  await pack('p2', 'c1', { purchaseDate: '2026-03-02 17:00:00' });
  expect((await run(true)).committed).toBe(true);
  const ids = [(await recordOf('Package', 'p1')).targetId!, (await recordOf('Package', 'p2')).targetId!];
  expect((await db.select().from(contracts).where(inArray(contracts.id, ids))).map(c => c.contractNo).sort()).toEqual(['OLD-000042', 'OLD-000043']);
});
