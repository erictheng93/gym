import { randomUUID } from 'node:crypto';
import { encryptField } from '../services/personal-data.js';
import type { DbTransaction } from '../services/contract-payment.js';
import {
  branches, employees, members, membershipPlans, contracts, payments, campaigns, coupons, couponUsages,
  leads, leadActivities, issueReports, issueStatusLogs, performanceReviews, salaryRecords, classes,
  classSchedules, classSessions, bookings, memberSocialAccounts, memberWeeklyTargets, workoutLogs,
  shiftSchedules, employeeShifts, kpiTemplates, checkIns, attendances, leaveBalances, leaveRequests, leaveApprovalLogs,
  makeupRequests, makeupApprovalLogs, promotionRecords, revenueTargets, contractLogs, memberGoals, bodyMeasurements,
  notifications, classReviews, coachMemberAssignments, coachNotes, classRecords, lessonPlans, teachingMaterials, jobTitles,
} from './schema.js';
import { eq, sql } from 'drizzle-orm';

// Deterministic demo data around December 2026 (no Math.random, no "now"). Taipei local times.
const at = (s: string) => new Date(`${s.length === 10 ? `${s}T09:00` : s}:00+08:00`);

export async function seedDemo(tx: DbTransaction, tenantId: string, templateFor: (planType: string) => string) {
  console.log('🎨 建立介面展示用資料 (2026-12)...');
  const [branchRows, empRows, memRows, planRows] = await Promise.all([
    tx.select().from(branches).where(eq(branches.tenantId, tenantId)),
    tx.select().from(employees).where(eq(employees.tenantId, tenantId)),
    tx.select().from(members).where(eq(members.tenantId, tenantId)),
    tx.select().from(membershipPlans).where(eq(membershipPlans.tenantId, tenantId)),
  ]);
  const hq = branchRows.find((b) => b.code === 'TPE-HQ')!;
  const txg = branchRows.find((b) => b.code === 'TXG-01')!;
  const emp = (code: string) => empRows.find((e) => e.employeeCode === code)!;
  const mem = (code: string) => memRows.find((m) => m.memberCode === code)!;
  const plan = (code: string) => planRows.find((p) => p.code === code)!;
  const [boss, mgrTpe, mgrTxg, coachChen, coachLin, coachHuang, front] =
    ['EMP001', 'EMP002', 'EMP003', 'EMP004', 'EMP005', 'EMP006', 'EMP007'].map(emp);

  // ---- extra members (lead conversions, coupon users, waitlist) ----
  const extra = [
    ['MEM007', '許家豪', '0911-007-007', 'MALE'], ['MEM008', '蔡宜庭', '0911-008-008', 'FEMALE'],
    ['MEM009', '曾柏翰', '0911-009-009', 'MALE'], ['MEM010', '游淑芬', '0911-010-010', 'FEMALE'],
    ['MEM011', '洪承恩', '0911-011-011', 'MALE'], ['MEM012', '謝雅雯', '0911-012-012', 'FEMALE'],
    ['MEM013', '賴冠宇', '0911-013-013', 'MALE'],
  ] as const;
  await tx.insert(members).values(extra.map(([memberCode, fullName, phone, gender], i) => ({
    memberCode, fullName, phone, gender, branchId: hq.id, tenantId, status: 'ACTIVE' as const,
    email: `member${i + 7}@example.com`, joinDate: i < 2 ? '2026-12-01' : '2026-11-10',
  })));
  const m = (n: number) => mem(`MEM${String(n).padStart(3, '0')}`);
  const refreshed = await tx.select().from(members).where(eq(members.tenantId, tenantId));
  memRows.splice(0, memRows.length, ...refreshed);

  // ---- campaigns + coupons ----
  const campaignSpecs = [
    { key: 'double12', name: '雙12週年慶', type: 'SEASONAL', start: '2026-11-20', end: '2026-12-12', budget: '20000', actual: '16500', discount: ['PERCENTAGE', '10'] },
    { key: 'friend', name: '好友推薦禮', type: 'REFERRAL', start: '2026-10-01', end: '2026-12-31', budget: '12000', actual: '9800', discount: ['FIXED', '500'] },
    { key: 'autumn', name: '秋季體驗營', type: 'EVENT', start: '2026-09-15', end: '2026-10-31', budget: '30000', actual: '32000', discount: ['FREE_TRIAL', null] },
    { key: 'social', name: '社群廣告 IG/FB', type: 'PROMOTION', start: '2026-11-01', end: '2026-11-30', budget: '25000', actual: '24000', discount: ['PERCENTAGE', '5'] },
    { key: 'newyear', name: '新春早鳥方案', type: 'SEASONAL', start: '2026-12-20', end: '2027-02-10', budget: '100000', actual: null, discount: ['PERCENTAGE', '15'] },
  ] as const;
  const camp: Record<string, string> = {};
  for (const c of campaignSpecs) {
    const [row] = await tx.insert(campaigns).values({
      tenantId, name: c.name, campaignType: c.type, startDate: c.start, endDate: c.end, budget: c.budget,
      actualCost: c.actual, discountType: c.discount[0], discountValue: c.discount[1], isActive: c.key !== 'autumn',
      targetAudience: '台北市 25-45 歲上班族', createdById: mgrTpe.id, branchId: hq.id,
    }).returning({ id: campaigns.id });
    camp[c.key] = row.id;
  }
  const [couponDouble12] = await tx.insert(coupons).values({
    tenantId, campaignId: camp.double12, code: 'DOUBLE12', name: '雙12 九折券', discountType: 'PERCENTAGE', discountValue: '10',
    validFrom: '2026-11-20', validUntil: '2026-12-12', usageLimit: 200, usageLimitPerMember: 1,
  }).returning({ id: coupons.id });
  const [couponFriend] = await tx.insert(coupons).values({
    tenantId, campaignId: camp.friend, code: 'FRIEND500', name: '好友推薦折 $500', discountType: 'FIXED', discountValue: '500',
    validFrom: '2026-10-01', validUntil: '2026-12-31', usageLimit: 100, usageLimitPerMember: 1,
  }).returning({ id: coupons.id });

  // ---- contracts + payments attributed to campaigns ----
  let contractSeq = 100;
  const newContract = async (memberCode: string, planCode: string, signed: string, total: string, extraValues: { remainingCounts?: number; endDate?: string } = {}) => {
    const p = plan(planCode);
    const member = mem(memberCode);
    const d = new Date(`${signed}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + (p.durationMonths ?? 0));
    const end = extraValues.endDate ?? (p.planType === 'COUNT_BASED' ? '2027-06-30' : d.toISOString().slice(0, 10));
    const [c] = await tx.insert(contracts).values({
      contractNo: `CON${String(++contractSeq).padStart(6, '0')}`, memberId: member.id, planId: p.id, branchId: member.branchId!,
      templateId: templateFor(p.planType), status: 'ACTIVE', signDate: signed, startDate: signed, originalEndDate: end, endDate: end, totalAmount: total, paidAmount: total,
      soldCounts: p.planType === 'COUNT_BASED' ? p.classCounts : null,
      paymentStatus: 'PAID', remainingCounts: extraValues.remainingCounts, tenantId, createdAt: at(`${signed}T15:00`), createdBy: front.id,
    }).returning();
    await tx.insert(payments).values({
      contractId: c.id, memberId: member.id, branchId: member.branchId!, amount: total, paymentMethod: 'CREDIT_CARD',
      paymentDate: at(`${signed}T15:10`), type: 'INCOME', status: 'COMPLETED', tenantId, createdBy: front.id,
    });
    return c;
  };
  // lead conversions (contract created after conversion)
  await newContract('MEM007', 'YEARLY', '2026-12-01', '12000');
  await newContract('MEM008', 'QUARTERLY', '2026-12-02', '3999');
  await newContract('MEM011', 'CLASS10', '2026-11-12', '5000', { remainingCounts: 8 });
  await newContract('MEM012', 'CLASS20', '2026-10-05', '8800', { remainingCounts: 11 });
  await newContract('MEM013', 'MONTHLY', '2026-10-08', '1500');
  // coupon redemptions
  const cM9 = await newContract('MEM009', 'MONTHLY', '2026-11-28', '1200');
  const cM10 = await newContract('MEM010', 'YEARLY', '2026-11-15', '11500');
  await tx.insert(couponUsages).values([
    { couponId: couponDouble12.id, memberId: m(9).id, contractId: cM9.id, discountAmount: '300', usedAt: at('2026-11-28T15:05') },
    { couponId: couponFriend.id, memberId: m(10).id, contractId: cM10.id, discountAmount: '500', usedAt: at('2026-11-15T14:55') },
  ]);
  // count-based contracts for the demo logins (member1 / member2); member3 already has CLASS10 (7 left)
  const cM1 = await newContract('MEM001', 'CLASS20', '2026-10-20', '8800', { remainingCounts: 14 });
  await newContract('MEM002', 'CLASS10', '2026-11-03', '5000', { remainingCounts: 4 });

  // ---- trend data: 6 months of payments, members across branches/statuses/ages/join dates ----
  const [tnn, khh] = ['TNN-01', 'KHH-01'].map((code) => branchRows.find((b) => b.code === code)!);
  // birthdays + join dates for the base members (MEM005 / MEM010 / MEM013 stay empty on purpose)
  const baseProfiles: [number, string | null, string?][] = [
    [1, '1990-05-12', '2026-01-12'], [2, '1996-09-03', '2026-02-20'], [3, '1983-02-18', '2026-03-15'], [4, '1975-11-27', '2026-04-18'],
    [5, null, '2026-05-22'], [6, '2001-07-08', '2026-06-10'], [7, '1988-03-30'], [8, '1999-12-05'], [9, '1970-06-21'],
    [10, null], [11, '1993-10-14'], [12, '1980-08-09'], [13, null],
  ];
  for (const [n, birthday, join] of baseProfiles) {
    await tx.update(members).set({ birthday, ...(join ? { joinDate: join, createdAt: at(join) } : {}) }).where(eq(members.id, m(n).id));
  }
  const addMonths = (d: string, k: number) => {
    const t = new Date(`${d}T00:00:00Z`);
    t.setUTCMonth(t.getUTCMonth() + k);
    return t.toISOString().slice(0, 10);
  };
  type TrendSpec = { n: number; name: string; g: 'MALE' | 'FEMALE'; branch: typeof hq; birthday: string; join: string; status: 'ACTIVE' | 'EXPIRED' | 'SUSPENDED';
    plan: string; sign: string; cstatus?: 'EXPIRED' | 'PAUSED'; payments?: number; end?: string; refund?: [string, string] };
  const trend: TrendSpec[] = [
    { n: 101, name: '林柏宏', g: 'MALE', branch: hq, birthday: '1991-03-14', join: '2026-01-09', status: 'ACTIVE', plan: 'MONTHLY', sign: '2026-06-05' },
    { n: 102, name: '陳怡君', g: 'FEMALE', branch: hq, birthday: '1985-07-22', join: '2026-02-14', status: 'ACTIVE', plan: 'QUARTERLY', sign: '2026-06-12' },
    { n: 103, name: '王聖凱', g: 'MALE', branch: hq, birthday: '1978-11-02', join: '2026-03-08', status: 'ACTIVE', plan: 'YEARLY', sign: '2026-07-18' },
    { n: 104, name: '黃鈺婷', g: 'FEMALE', branch: hq, birthday: '2001-05-30', join: '2026-04-20', status: 'ACTIVE', plan: 'MONTHLY', sign: '2026-08-09' },
    { n: 105, name: '劉冠廷', g: 'MALE', branch: hq, birthday: '1999-09-09', join: '2026-05-17', status: 'ACTIVE', plan: 'CLASS10', sign: '2026-09-14' },
    { n: 106, name: '吳姿穎', g: 'FEMALE', branch: hq, birthday: '1972-01-25', join: '2026-01-22', status: 'EXPIRED', plan: 'MONTHLY', sign: '2026-06-20', cstatus: 'EXPIRED', payments: 3 },
    { n: 107, name: '蕭俊傑', g: 'MALE', branch: hq, birthday: '1968-12-11', join: '2026-02-03', status: 'SUSPENDED', plan: 'MONTHLY', sign: '2026-07-02', cstatus: 'PAUSED', payments: 4, end: '2027-01-02', refund: ['2026-11-10', '1500'] },
    { n: 108, name: '鄭雅文', g: 'FEMALE', branch: txg, birthday: '1989-04-04', join: '2026-03-21', status: 'ACTIVE', plan: 'MONTHLY', sign: '2026-06-15' },
    { n: 109, name: '周柏睿', g: 'MALE', branch: txg, birthday: '1996-08-18', join: '2026-04-02', status: 'ACTIVE', plan: 'QUARTERLY', sign: '2026-07-07', refund: ['2026-08-05', '1000'] },
    { n: 110, name: '江佳穎', g: 'FEMALE', branch: txg, birthday: '1983-02-27', join: '2026-05-09', status: 'ACTIVE', plan: 'YEARLY', sign: '2026-08-25' },
    { n: 111, name: '何承翰', g: 'MALE', branch: txg, birthday: '2004-06-06', join: '2026-06-13', status: 'ACTIVE', plan: 'CLASS20', sign: '2026-10-10' },
    { n: 112, name: '施怡安', g: 'FEMALE', branch: txg, birthday: '1975-10-15', join: '2026-02-26', status: 'EXPIRED', plan: 'QUARTERLY', sign: '2026-06-02', cstatus: 'EXPIRED', payments: 1 },
    { n: 113, name: '葉建志', g: 'MALE', branch: tnn, birthday: '1980-09-03', join: '2026-04-11', status: 'ACTIVE', plan: 'MONTHLY', sign: '2026-07-21' },
    { n: 114, name: '盧欣怡', g: 'FEMALE', branch: tnn, birthday: '1993-12-20', join: '2026-06-28', status: 'ACTIVE', plan: 'CLASS10', sign: '2026-09-29' },
    { n: 115, name: '曾國華', g: 'MALE', branch: tnn, birthday: '1962-05-08', join: '2026-07-15', status: 'ACTIVE', plan: 'YEARLY', sign: '2026-10-16' },
    { n: 116, name: '簡子晴', g: 'FEMALE', branch: khh, birthday: '1997-03-03', join: '2026-08-12', status: 'ACTIVE', plan: 'MONTHLY', sign: '2026-11-04' },
    { n: 117, name: '溫士豪', g: 'MALE', branch: khh, birthday: '1988-06-16', join: '2026-09-03', status: 'SUSPENDED', plan: 'CLASS10', sign: '2026-09-20', cstatus: 'PAUSED' },
    { n: 118, name: '呂美華', g: 'FEMALE', branch: khh, birthday: '1970-10-30', join: '2026-10-21', status: 'ACTIVE', plan: 'QUARTERLY', sign: '2026-11-18' },
  ];
  const payMethods = ['CREDIT_CARD', 'CASH', 'LINE_PAY', 'BANK_TRANSFER', 'DEBIT_CARD'] as const;
  let receiptSeq = 0;
  for (const t of trend) {
    const [member] = await tx.insert(members).values({
      memberCode: `MEM${t.n}`, fullName: t.name, phone: `0988-${String(t.n).padStart(3, '0')}-${String(t.n).padStart(3, '0')}`, email: `member${t.n}@example.com`,
      gender: t.g, birthday: t.birthday, branchId: t.branch.id, status: t.status, joinDate: t.join, createdAt: at(t.join), tenantId,
    }).returning();
    const p = plan(t.plan);
    const step = p.planType === 'TIME_BASED' && (p.durationMonths ?? 0) <= 3 ? (p.durationMonths ?? 1) : 0; // 0 = single payment
    const dates = [t.sign];
    for (let k = 1; step && (t.payments ? k < t.payments : addMonths(t.sign, k * step) <= '2026-12-03'); k++) dates.push(addMonths(t.sign, k * step));
    const total = Number(p.price) * dates.length;
    const end = t.end ?? (p.planType === 'COUNT_BASED' ? addMonths(t.sign, 9) : addMonths(t.sign, (step || p.durationMonths!) * dates.length));
    const [c] = await tx.insert(contracts).values({
      contractNo: `CON${String(++contractSeq).padStart(6, '0')}`, memberId: member.id, planId: p.id, branchId: t.branch.id, status: t.cstatus ?? 'ACTIVE',
      templateId: templateFor(p.planType), signDate: t.sign, startDate: t.sign, originalEndDate: end, endDate: end, totalAmount: String(total), paidAmount: String(total), paymentStatus: 'PAID',
      soldCounts: p.planType === 'COUNT_BASED' ? p.classCounts : null,
      remainingCounts: p.planType === 'COUNT_BASED' ? Math.floor((p.classCounts ?? 10) * 0.6) : undefined, tenantId, createdAt: at(`${t.sign}T15:00`), createdBy: front.id,
    }).returning();
    const rows: { amount: string; type: 'INCOME' | 'REFUND'; date: string }[] = dates.map((d) => ({ amount: p.price!, type: 'INCOME', date: d }));
    if (t.refund) rows.push({ amount: t.refund[1], type: 'REFUND', date: t.refund[0] });
    await tx.insert(payments).values(rows.map((r, i) => ({
      contractId: c.id, memberId: member.id, branchId: t.branch.id, amount: r.amount, type: r.type, status: 'COMPLETED' as const,
      paymentMethod: payMethods[(t.n + i) % payMethods.length], paymentDate: at(`${r.date}T${String(10 + ((t.n + i) % 8)).padStart(2, '0')}:20`),
      receiptNo: `RC${r.date.replaceAll('-', '')}-${String(++receiptSeq).padStart(3, '0')}`, notes: r.type === 'REFUND' ? '部分退費' : null, tenantId, createdBy: front.id,
    })));
  }
  const refreshedAll = await tx.select().from(members).where(eq(members.tenantId, tenantId));
  memRows.splice(0, memRows.length, ...refreshedAll);

  // ---- leads with timelines ----
  type Step = [string, string]; // [timestamp, stage]
  const leadSpecs: { name: string; phone: string; source: 'WEB' | string; campaign: string; owner: typeof mgrTpe; path: Step[]; member?: number; notes?: [string, string, string][] }[] = [
    { name: '許家豪', phone: '0911-007-007', source: 'SOCIAL_MEDIA', campaign: 'double12', owner: front, path: [['2026-11-22T10:00', 'NEW'], ['2026-11-23T14:20', 'CONTACTED'], ['2026-11-27T11:00', 'TRIAL'], ['2026-12-01T14:00', 'CONVERTED']], member: 7, notes: [['2026-11-27T11:30', 'NOTE', '體驗課後對年繳方案有興趣，詢問分期。']] },
    { name: '蔡宜庭', phone: '0911-008-008', source: 'WEBSITE', campaign: 'double12', owner: front, path: [['2026-11-25T09:30', 'NEW'], ['2026-11-26T16:00', 'CONTACTED'], ['2026-12-02T13:00', 'CONVERTED']], member: 8, notes: [['2026-11-26T16:10', 'CALL', '電話聯繫，預約週末參觀。']] },
    { name: '連佩珊', phone: '0922-100-001', source: 'SOCIAL_MEDIA', campaign: 'double12', owner: front, path: [['2026-11-28T20:15', 'NEW'], ['2026-11-30T10:40', 'CONTACTED'], ['2026-12-02T18:00', 'TRIAL']], notes: [['2026-12-02T18:30', 'VISIT', '已到店體驗，教練陳建宏帶領。']] },
    { name: '羅志偉', phone: '0922-100-002', source: 'AD', campaign: 'double12', owner: mgrTpe, path: [['2026-12-01T08:50', 'NEW'], ['2026-12-02T11:00', 'CONTACTED']] },
    { name: '康雅惠', phone: '0922-100-003', source: 'AD', campaign: 'double12', owner: mgrTpe, path: [['2026-11-24T21:00', 'NEW'], ['2026-11-25T10:00', 'CONTACTED'], ['2026-11-30T09:00', 'LOST']], notes: [['2026-11-30T09:05', 'NOTE', '預算考量，暫不考慮。']] },
    { name: '洪承恩', phone: '0911-011-011', source: 'REFERRAL', campaign: 'friend', owner: mgrTpe, path: [['2026-11-05T13:00', 'NEW'], ['2026-11-08T15:00', 'QUALIFIED'], ['2026-11-12T12:00', 'CONVERTED']], member: 11, notes: [['2026-11-08T15:10', 'NOTE', '由會員趙小明推薦，想先買 10 堂課程包。']] },
    { name: '謝雅雯', phone: '0911-012-012', source: 'EVENT', campaign: 'autumn', owner: mgrTpe, path: [['2026-09-20T10:00', 'NEW'], ['2026-09-28T14:00', 'TRIAL'], ['2026-10-05T11:00', 'CONVERTED']], member: 12 },
    { name: '賴冠宇', phone: '0911-013-013', source: 'EVENT', campaign: 'autumn', owner: mgrTpe, path: [['2026-09-22T10:30', 'NEW'], ['2026-10-08T10:00', 'CONVERTED']], member: 13 },
    { name: '鍾宇軒', phone: '0933-200-001', source: 'EVENT', campaign: 'autumn', owner: mgrTpe, path: [['2026-09-25T09:00', 'NEW'], ['2026-10-02T15:00', 'CONTACTED'], ['2026-10-20T10:00', 'LOST']] },
    { name: '龔思穎', phone: '0933-200-002', source: 'SOCIAL_MEDIA', campaign: 'social', owner: front, path: [['2026-11-06T22:00', 'NEW'], ['2026-11-10T10:00', 'CONTACTED'], ['2026-11-18T10:00', 'NEGOTIATION']], notes: [['2026-11-18T10:20', 'NOTE', '覺得月費偏高，想等新春方案。']] },
    { name: '范姜凱', phone: '0933-200-003', source: 'SOCIAL_MEDIA', campaign: 'social', owner: front, path: [['2026-11-12T19:00', 'NEW']] },
    { name: '傅怡君', phone: '0933-200-004', source: 'SOCIAL_MEDIA', campaign: 'social', owner: front, path: [['2026-11-15T12:00', 'NEW'], ['2026-11-16T14:00', 'CONTACTED'], ['2026-11-29T09:00', 'LOST']] },
  ];
  for (const spec of leadSpecs) {
    const last = spec.path[spec.path.length - 1];
    const memberId = spec.member ? m(spec.member).id : null;
    const [lead] = await tx.insert(leads).values({
      fullName: spec.name, phone: spec.phone, source: spec.source as 'AD', branchId: hq.id, assignedToId: spec.owner.id,
      leadStatus: last[1] as 'NEW', campaignId: camp[spec.campaign], interests: ['重量訓練', '瑜珈'],
      expectedBudget: '12000', createdAt: at(spec.path[0][0]), updatedAt: at(last[0]), convertedMemberId: memberId,
      convertedAt: memberId ? at(last[0]) : null,
    }).returning({ id: leads.id });
    await tx.update(leads).set({ status: last[1] }).where(eq(leads.id, lead.id));
    const rows: (typeof leadActivities.$inferInsert)[] = [
      { leadId: lead.id, tenantId, activityType: 'ASSIGNMENT', oldValue: null, newValue: spec.owner.fullName, createdBy: mgrTpe.id, createdAt: at(spec.path[0][0]) },
    ];
    for (let i = 1; i < spec.path.length; i++) {
      rows.push({ leadId: lead.id, tenantId, activityType: 'STATUS_CHANGE', oldValue: spec.path[i - 1][1], newValue: spec.path[i][1], createdBy: spec.owner.id, createdAt: at(spec.path[i][0]) });
    }
    for (const [ts, type, content] of spec.notes ?? []) {
      rows.push({ leadId: lead.id, tenantId, activityType: type as 'NOTE', content, createdBy: spec.owner.id, createdAt: at(ts) });
    }
    await tx.insert(leadActivities).values(rows);
  }
  // one reassignment on the 3rd lead to show assignment history
  const [reassigned] = await tx.select({ id: leads.id }).from(leads).where(eq(leads.phone, '0922-100-001'));
  await tx.update(leads).set({ assignedToId: mgrTpe.id }).where(eq(leads.id, reassigned.id));
  await tx.insert(leadActivities).values({ leadId: reassigned.id, tenantId, activityType: 'ASSIGNMENT', oldValue: front.fullName, newValue: mgrTpe.fullName, createdBy: boss.id, createdAt: at('2026-12-02T18:45') });

  // ---- classes, sessions, bookings ----
  const classSpecs = [
    { name: '流動瑜珈', category: 'YOGA', coach: coachLin, branch: hq, cap: 20, room: 'Studio A', slots: [[1, '19:00', '20:00'], [3, '19:00', '20:00'], [6, '10:00', '11:00']] },
    { name: '動感單車', category: 'SPINNING', coach: coachChen, branch: hq, cap: 24, room: 'Studio B', slots: [[2, '18:30', '19:30'], [4, '18:30', '19:30'], [5, '18:30', '19:30']] },
    { name: '核心肌力小班', category: 'STRENGTH', coach: coachChen, branch: hq, cap: 3, room: 'Studio C', slots: [[6, '14:00', '15:00']] },
    { name: '皮拉提斯', category: 'PILATES', coach: coachHuang, branch: txg, cap: 12, room: 'Studio A', slots: [[2, '10:00', '11:00'], [4, '10:00', '11:00']] },
  ] as const;
  const sessionByKey = new Map<string, typeof classSessions.$inferSelect>();
  for (const cs of classSpecs) {
    const [cls] = await tx.insert(classes).values({
      name: cs.name, category: cs.category, instructorId: cs.coach.id, branchId: cs.branch.id, maxCapacity: cs.cap,
      description: `${cs.name}：由${cs.coach.fullName}教練帶領，適合各程度學員。`, durationMinutes: 60,
    }).returning();
    for (const [dow, start, end] of cs.slots) {
      const [sch] = await tx.insert(classSchedules).values({
        classId: cls.id, branchId: cs.branch.id, instructorId: cs.coach.id, dayOfWeek: dow, startTime: start, endTime: end, room: cs.room, maxCapacity: cs.cap,
      }).returning({ id: classSchedules.id });
      for (let d = 0; d < 33; d++) {
        const date = new Date(Date.UTC(2026, 10, 9 + d)); // 2026-11-09 .. 2026-12-11
        if (date.getUTCDay() !== dow) continue;
        const day = date.toISOString().slice(0, 10);
        const [s] = await tx.insert(classSessions).values({
          scheduleId: sch.id, classId: cls.id, branchId: cs.branch.id, instructorId: cs.coach.id, sessionDate: day, startTime: start, endTime: end,
          room: cs.room, maxCapacity: cs.cap, sessionStatus: day < '2026-12-03' ? 'COMPLETED' : 'SCHEDULED',
        }).returning();
        sessionByKey.set(`${cs.name}|${day}`, s);
      }
    }
  }
  const sess = (name: string, day: string) => sessionByKey.get(`${name}|${day}`)!;
  const book = async (memberNo: number, s: typeof classSessions.$inferSelect, status: 'CONFIRMED' | 'WAITLIST' | 'ATTENDED', opts: { pos?: number; contractId?: string; at?: string } = {}) =>
    tx.insert(bookings).values({
      sessionId: s.id, memberId: m(memberNo).id, bookingStatus: status, waitlistPosition: opts.pos ?? null, contractId: opts.contractId ?? null,
      bookedAt: at(opts.at ?? '2026-11-30T12:00'), attendedAt: status === 'ATTENDED' ? at(`${s.sessionDate}T${s.startTime.slice(0, 5)}`) : null,
    }).returning();
  // member1: history + upcoming
  const bk = new Map<string, typeof bookings.$inferSelect>(); // `${member no}|${class}|${day}` -> attended booking
  const [b1] = await book(1, sess('動感單車', '2026-12-01'), 'ATTENDED', { contractId: cM1.id });
  bk.set('1|動感單車|2026-12-01', b1);
  const [b2] = await book(1, sess('流動瑜珈', '2026-11-30'), 'ATTENDED', { contractId: cM1.id });
  bk.set('1|流動瑜珈|2026-11-30', b2);
  await book(1, sess('動感單車', '2026-12-04'), 'CONFIRMED', { contractId: cM1.id });
  await book(1, sess('流動瑜珈', '2026-12-07'), 'CONFIRMED', { contractId: cM1.id });
  // member2 upcoming, member3 upcoming
  await book(2, sess('動感單車', '2026-12-04'), 'CONFIRMED');
  await book(2, sess('流動瑜珈', '2026-12-09'), 'CONFIRMED');
  await book(3, sess('動感單車', '2026-12-08'), 'CONFIRMED');
  // full small class on 2026-12-05 (Sat) with waitlist: member1 is #2 on the waitlist
  const full = sess('核心肌力小班', '2026-12-05');
  await book(2, full, 'CONFIRMED', { at: '2026-11-29T10:00' });
  await book(3, full, 'CONFIRMED', { at: '2026-11-29T11:00' });
  await book(4, full, 'CONFIRMED', { at: '2026-11-29T12:00' });
  await book(6, full, 'WAITLIST', { pos: 1, at: '2026-12-01T09:00' });
  await book(1, full, 'WAITLIST', { pos: 2, at: '2026-12-02T20:00', contractId: cM1.id });
  await tx.update(classSessions).set({ currentCount: 3, waitlistCount: 2 }).where(eq(classSessions.id, full.id));
  for (const [name, day, n] of [['動感單車', '2026-12-04', 2], ['流動瑜珈', '2026-12-07', 1], ['流動瑜珈', '2026-12-09', 1], ['動感單車', '2026-12-08', 1]] as const) {
    await tx.update(classSessions).set({ currentCount: n }).where(eq(classSessions.id, sess(name, day).id));
  }
  await tx.update(classSessions).set({ currentCount: 2 }).where(eq(classSessions.id, sess('動感單車', '2026-12-04').id));

  // ---- member issues with status history ----
  const issueSpecs = [
    { type: 'EQUIPMENT', title: '3 號跑步機運轉有異音', content: '3 號跑步機在速度超過 10 km/h 時會有明顯的摩擦聲，擔心影響安全。', steps: [['2026-11-20T09:12', null, 'SUBMITTED', null, null], ['2026-11-20T14:05', 'SUBMITTED', 'IN_PROGRESS', '已通知設備廠商到場檢查。', mgrTpe], ['2026-11-24T10:30', 'IN_PROGRESS', 'RESOLVED', '已更換傳動皮帶並完成測試。', mgrTpe], ['2026-11-25T09:00', 'RESOLVED', 'CLOSED', '會員確認問題已解決。', front]] },
    { type: 'COMPLAINT', title: '更衣室淋浴間熱水不足', content: '週一晚上 20:00 後 B 區淋浴間幾乎沒有熱水，已連續兩週。', steps: [['2026-11-27T21:40', null, 'SUBMITTED', null, null], ['2026-11-28T10:00', 'SUBMITTED', 'IN_PROGRESS', '已請工務檢查熱水器容量。', mgrTpe], ['2026-12-02T16:20', 'IN_PROGRESS', 'RESOLVED', '已調整熱水器排程並加裝循環泵。', mgrTpe]] },
    { type: 'SERVICE', title: '櫃檯對課程取消通知不夠即時', content: '週六瑜珈課臨時取消，到場才知道，希望能提前推播通知。', steps: [['2026-12-01T08:20', null, 'SUBMITTED', null, null], ['2026-12-01T11:00', 'SUBMITTED', 'IN_PROGRESS', '已轉交營運部評估推播流程。', mgrTpe]] },
    { type: 'SUGGESTION', title: '希望增加早晨 6 點的瑜珈課', content: '上班前想來練習，目前最早的瑜珈課是晚上 19:00。', steps: [['2026-12-02T22:05', null, 'SUBMITTED', null, null]] },
  ] as const;
  for (const spec of issueSpecs) {
    const last = spec.steps[spec.steps.length - 1];
    const [issue] = await tx.insert(issueReports).values({
      memberId: m(1).id, branchId: hq.id, type: spec.type, title: spec.title, content: spec.content, status: last[2],
      assignedTo: spec.steps.length > 1 ? mgrTpe.id : null, createdAt: at(spec.steps[0][0]), updatedAt: at(last[0]),
      resolution: last[2] === 'RESOLVED' || last[2] === 'CLOSED' ? spec.steps[spec.steps.length - 2][3] ?? last[3] : null,
      resolvedAt: last[2] === 'RESOLVED' || last[2] === 'CLOSED' ? at(spec.steps.find((s) => s[2] === 'RESOLVED')![0]) : null,
    }).returning({ id: issueReports.id });
    await tx.insert(issueStatusLogs).values(spec.steps.map(([ts, from, to, note, who]) => ({
      issueId: issue.id, fromStatus: from, toStatus: to, note: note ?? (to === 'SUBMITTED' ? '問題已提交' : null), changedBy: who ? who.id : null, createdAt: at(ts),
    })));
  }

  // ---- performance reviews (per-KPI actual vs target) ----
  const kpiDef = [
    { id: 'attendance', name: '課程出席率', weight: 30, unit: '%' },
    { id: 'renewal', name: '學員續約率', weight: 30, unit: '%' },
    { id: 'satisfaction', name: '學員滿意度', weight: 20, unit: '分' },
    { id: 'pt_sessions', name: '私教堂數', weight: 20, unit: '堂' },
  ];
  await tx.insert(kpiTemplates).values({
    name: '教練季度 KPI', jobTitleId: coachChen.jobTitleId, reviewType: 'QUARTERLY', isDefault: true, isActive: true, createdBy: boss.id, tenantId,
    kpis: [{ ...kpiDef[0], target: 85 }, { ...kpiDef[1], target: 60 }, { ...kpiDef[2], target: 4.5 }, { ...kpiDef[3], target: 80 }],
  });
  const targets = [85, 60, 4.5, 80];
  const reviewSpecs: { who: typeof coachChen; reviewer: typeof mgrTpe; period: string; type: 'QUARTERLY' | 'MONTHLY'; status: 'APPROVED' | 'REVIEWED' | 'SUBMITTED' | 'DRAFT'; actual: number[]; comments: string }[] = [
    { who: coachChen, reviewer: mgrTpe, period: '2026-Q3', type: 'QUARTERLY', status: 'APPROVED', actual: [91, 52, 4.7, 76], comments: '課堂出席與學員滿意度優於目標，續約率仍有進步空間。' },
    { who: coachLin, reviewer: mgrTpe, period: '2026-Q3', type: 'QUARTERLY', status: 'APPROVED', actual: [88, 64, 4.6, 83], comments: '整體表現穩定，續約率超標。' },
    { who: coachHuang, reviewer: mgrTxg, period: '2026-Q3', type: 'QUARTERLY', status: 'SUBMITTED', actual: [79, 58, 4.4, 70], comments: '新分店仍在成長期，建議增加體驗課曝光。' },
    { who: coachChen, reviewer: mgrTpe, period: '2026-Q4', type: 'QUARTERLY', status: 'DRAFT', actual: [90, 55, 4.8, 40], comments: '' },
    // current month (reviewPeriod is matched as an exact string; monthly = YYYY-MM)
    { who: coachChen, reviewer: mgrTpe, period: '2026-12', type: 'MONTHLY', status: 'APPROVED', actual: [93, 58, 4.8, 72], comments: '本月出席率亮眼，續約追蹤持續改善。' },
    { who: coachLin, reviewer: mgrTpe, period: '2026-12', type: 'MONTHLY', status: 'SUBMITTED', actual: [86, 66, 4.5, 78], comments: '續約率維持高檔，私教堂數略低於目標。' },
    { who: coachHuang, reviewer: mgrTxg, period: '2026-12', type: 'MONTHLY', status: 'REVIEWED', actual: [82, 55, 4.3, 66], comments: '出席率逐月提升，繼續加強體驗課轉換。' },
    { who: front, reviewer: mgrTpe, period: '2026-12', type: 'MONTHLY', status: 'DRAFT', actual: [88, 52, 4.4, 60], comments: '' },
  ];
  for (const r of reviewSpecs) {
    const kpiData = kpiDef.map((k, i) => ({ ...k, target: targets[i], actual: r.actual[i], achievement: Math.round((r.actual[i] / targets[i]) * 1000) / 10 }));
    const overall = Math.min(100, kpiData.reduce((s, k) => s + Math.min(k.achievement, 120) * k.weight, 0) / 100);
    await tx.insert(performanceReviews).values({
      employeeId: r.who.id, reviewerId: r.reviewer.id, reviewPeriod: r.period, reviewType: r.type, kpiData, overallScore: overall.toFixed(2),
      reviewerComments: r.comments, status: r.status,
      submittedAt: r.status === 'DRAFT' ? null : at(r.period === '2026-12' ? '2026-12-02' : '2026-10-08'), reviewedAt: r.status === 'APPROVED' || r.status === 'REVIEWED' ? at(r.period === '2026-12' ? '2026-12-03' : '2026-10-12') : null,
      approvedBy: r.status === 'APPROVED' ? boss.id : null, approvedAt: r.status === 'APPROVED' ? at(r.period === '2026-12' ? '2026-12-03' : '2026-10-15') : null, tenantId,
    });
  }

  // ---- payroll: two periods ----
  const pay = [
    [mgrTpe, 62000, 0, 5000, 0], [mgrTxg, 58000, 0, 3000, 0], [coachChen, 45000, 6, 12600, 2000],
    [coachLin, 42000, 4, 9800, 0], [coachHuang, 40000, 0, 6400, 0], [front, 30000, 8, 0, 1000],
  ] as const;
  await tx.update(employees).set({ basicSalary: '90000' }).where(eq(employees.id, boss.id));
  for (const [e, base] of pay) await tx.update(employees).set({ basicSalary: String(base) }).where(eq(employees.id, e.id));
  // current period: pending, not yet approved
  for (const [e, base, otHours, commission] of pay) {
    const overtimePay = Math.round(otHours * (base / 240) * 1.34);
    const deductions = Math.round(base * 0.062);
    await tx.insert(salaryRecords).values({
      employeeId: e.id, branchId: e.branchId!, period: '2026-12', baseSalary: String(base), overtimeHours: String(otHours), overtimePay: String(overtimePay),
      commission: String(commission), bonus: '0', deductions: String(deductions), netSalary: String(base + overtimePay + commission - deductions),
      workDays: 2, leaveDays: {}, status: 'PENDING', tenantId,
    });
  }
  for (const period of ['2026-10', '2026-11'] as const) {
    const nov = period === '2026-11';
    for (const [e, base, otHours, commission, bonus] of pay) {
      const overtimePay = Math.round(otHours * (nov ? 1.2 : 1) * (base / 240) * 1.34);
      const comm = nov && commission ? Math.round(commission * 1.15) : commission;
      const deductions = Math.round(base * 0.062);
      const net = base + overtimePay + comm + (nov ? bonus : 0) - deductions;
      await tx.insert(salaryRecords).values({
        employeeId: e.id, branchId: e.branchId!, period, baseSalary: String(base), overtimeHours: String(nov ? otHours * 1.2 : otHours),
        overtimePay: String(overtimePay), commission: String(comm), bonus: String(nov ? bonus : 0), deductions: String(deductions), netSalary: String(net),
        workDays: nov ? 21 : 22, leaveDays: { annual: nov ? 1 : 0 }, status: nov ? 'APPROVED' : 'PAID', approvedBy: boss.id,
        approvedAt: at(nov ? '2026-12-02' : '2026-11-03'), paidAt: nov ? null : at('2026-11-05'), tenantId,
      });
    }
  }

  // ---- member app: social bindings, weekly targets, workouts ----
  await tx.insert(memberSocialAccounts).values([
    { memberId: m(1).id, provider: 'line', providerUserId: 'U8f3a1c9e2b7d40f5a6c', displayName: '小明', email: 'member1@example.com' },
    { memberId: m(1).id, provider: 'google', providerUserId: '108234571920384756123', displayName: 'Xiao Ming Chao', email: 'member1@example.com' },
    { memberId: m(2).id, provider: 'google', providerUserId: '109876543210987654321', displayName: 'Mei Chien', email: 'member2@example.com' },
  ]);
  await tx.insert(memberWeeklyTargets).values([
    { memberId: m(1).id, targetDays: 4, targetMinutes: 180 }, { memberId: m(3).id, targetDays: 5, targetMinutes: 300 },
  ]);
  const workouts: [number, string, number, number][] = [
    [1, '2026-11-23', 60, 420], [1, '2026-11-25', 45, 320], [1, '2026-11-27', 70, 480], [1, '2026-11-29', 50, 360],
    [1, '2026-11-30', 60, 410], [1, '2026-12-02', 45, 330], [1, '2026-12-03', 50, 380], // this week (Mon 11-30): 3 days / 155 min
    [2, '2026-12-01', 40, 280], [3, '2026-11-30', 75, 520], [3, '2026-12-01', 60, 430], [3, '2026-12-02', 55, 390],
  ];
  await tx.insert(workoutLogs).values(workouts.map(([n, date, duration, calories]) => ({
    memberId: m(n).id, date, duration, calories, exercises: [{ name: '深蹲', sets: 4, reps: 10, weight: 60 }, { name: '划船機', duration: 15 }],
  })));

  // ---- HR shift templates + assignments ----
  const shiftSpecs = [
    { key: 'hq-am', branch: hq, name: '早班', s: '08:00', e: '16:00', bs: '12:00', be: '13:00', days: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'], def: true },
    { key: 'hq-pm', branch: hq, name: '晚班', s: '14:00', e: '22:00', bs: '18:00', be: '18:30', days: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'], def: false },
    { key: 'hq-we', branch: hq, name: '週末班', s: '09:00', e: '17:00', bs: '12:30', be: '13:30', days: ['SATURDAY', 'SUNDAY'], def: false },
    { key: 'txg-am', branch: txg, name: '早班', s: '08:30', e: '16:30', bs: '12:00', be: '13:00', days: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'], def: true },
  ] as const;
  const shiftId: Record<string, string> = {};
  for (const sp of shiftSpecs) {
    const [row] = await tx.insert(shiftSchedules).values({
      branchId: sp.branch.id, name: sp.name, startTime: sp.s, endTime: sp.e, breakStart: sp.bs, breakEnd: sp.be,
      isDefault: sp.def, applicableDays: [...sp.days], status: 'published', tenantId,
    }).returning({ id: shiftSchedules.id });
    shiftId[sp.key] = row.id;
  }
  const assignments: [typeof mgrTpe, string][] = [
    [mgrTpe, 'hq-am'], [front, 'hq-am'], [coachChen, 'hq-pm'], [coachLin, 'hq-pm'], [coachChen, 'hq-we'], [front, 'hq-we'],
    [mgrTxg, 'txg-am'], [coachHuang, 'txg-am'],
  ];
  await tx.insert(employeeShifts).values(assignments.map(([e, key]) => ({
    employeeId: e.id, shiftScheduleId: shiftId[key], effectiveDate: key === 'hq-we' ? '2026-11-01' : '2026-01-01', tenantId,
  })));

  // ======================================================================================
  // Extra demo data so every page has content (all deterministic, Taipei local times)
  // ======================================================================================
  const minutesAt = (day: string, min: number) => new Date(at(`${day}T00:00`).getTime() + min * 60000);
  const hm = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

  // ---- coach students, past class history, class records, reviews ----
  const history: [string, string, number[]][] = [
    // [class, day, member numbers] taught by coach.chen (cycling Tue/Thu/Fri, core Sat) and coach.lin (yoga)
    ['動感單車', '2026-11-10', [1, 2, 13]], ['動感單車', '2026-11-12', [3, 13, 1]], ['動感單車', '2026-11-13', [1, 2, 3]],
    ['動感單車', '2026-11-17', [1, 13, 2]], ['動感單車', '2026-11-19', [3, 1]], ['動感單車', '2026-11-20', [2, 13, 3]],
    ['動感單車', '2026-11-24', [1, 2, 13, 3]], ['動感單車', '2026-11-26', [1, 3]], ['動感單車', '2026-11-27', [2, 13, 1]],
    ['動感單車', '2026-12-01', [2, 3]],
    ['核心肌力小班', '2026-11-14', [2, 3, 13]], ['核心肌力小班', '2026-11-21', [1, 3, 13]], ['核心肌力小班', '2026-11-28', [1, 2, 3]],
    ['流動瑜珈', '2026-11-16', [6, 10]], ['流動瑜珈', '2026-11-18', [11, 12]], ['流動瑜珈', '2026-11-21', [6, 11, 12]],
    ['流動瑜珈', '2026-11-23', [6, 12]], ['流動瑜珈', '2026-11-25', [10, 11]], ['流動瑜珈', '2026-11-28', [11, 12]],
    ['流動瑜珈', '2026-11-30', [6, 10]], ['流動瑜珈', '2026-12-02', [6, 8, 10, 12]],
  ];
  for (const [name, day, nos] of history) {
    for (const n of nos) {
      if (bk.has(`${n}|${name}|${day}`)) continue;
      const s = sess(name, day);
      const [row] = await book(n, s, 'ATTENDED', { at: `${addDays(day, -3)}T12:00` });
      bk.set(`${n}|${name}|${day}`, row);
    }
  }
  // today's and this week's roster for coach.chen
  for (const n of [2, 3, 7, 9]) await book(n, sess('動感單車', '2026-12-03'), 'CONFIRMED', { at: '2026-12-01T10:00' });
  await book(7, sess('動感單車', '2026-12-04'), 'CONFIRMED', { at: '2026-12-02T10:00' });
  await book(1, sess('動感單車', '2026-12-03'), 'CONFIRMED', { at: '2026-12-02T09:00', contractId: cM1.id });
  await tx.update(classSessions).set({
    currentCount: sql`(select count(*) from bookings b where b.session_id = ${classSessions.id} and b.booking_status in ('CONFIRMED','ATTENDED'))`,
  });

  const exerciseNotes = ['動作穩定，核心控制良好', '下背略代償，已提醒收緊核心', '心率恢復良好，可再提高阻力', '狀態佳，完成全部組數', '精神略差，降低強度完成'];
  const exerciseSets = [
    { exercises: [{ name: '深蹲', sets: 4, reps: '10', weight: '40kg' }, { name: '羅馬尼亞硬舉', sets: 3, reps: '10', weight: '35kg' }] },
    { exercises: [{ name: '間歇騎乘', sets: 8, reps: '30秒衝刺/30秒休息', weight: '阻力 8' }] },
    { exercises: [{ name: '平板支撐', sets: 3, reps: '45秒', weight: '自體重' }, { name: '死蟲式', sets: 3, reps: '12', weight: '自體重' }] },
  ];
  let ri = 0;
  for (const [key, b] of bk) {
    const [n, name, day] = key.split('|');
    const s = sess(name, day);
    if (s.instructorId !== coachChen.id) continue;
    const i = ri++;
    const id = randomUUID();
    await tx.insert(classRecords).values({
      id, bookingId: b.id, coachId: coachChen.id, classDate: day,
      warmupContent: '動態伸展 5 分鐘、關節活動',
      mainContent: exerciseSets[i % exerciseSets.length],
      cooldownContent: '靜態伸展 5 分鐘、呼吸放鬆',
      memberCondition: encryptField('class_records.member_condition:' + id, ['良好', '稍感疲勞', '精神佳', '肩頸緊繃'][i % 4]),
      coachNotes: encryptField('class_records.coach_notes:' + id, `${m(Number(n)).fullName}：${exerciseNotes[i % exerciseNotes.length]}`),
      nextPlan: ['下次增加重量 5%', '加強核心穩定', '維持目前強度', '加入單腳動作'][i % 4],
      createdAt: at(`${day}T${s.endTime.slice(0, 5)}`),
    });
  }

  const classReviewSpecs: [string, number, string, string?][] = [
    ['1|流動瑜珈|2026-11-30', 5, '老師講解很細緻，課後全身都放鬆了，下週還會再來。', '謝謝肯定！期待下週再見。'],
    ['1|動感單車|2026-12-01', 5, '音樂節奏很棒，教練帶得很有動力。'],
    ['2|動感單車|2026-12-01', 4, '強度適中，但場地冷氣有點冷。', '已通知場務調整空調溫度，謝謝您的建議。'],
    ['3|動感單車|2026-11-26', 5, '陳教練很專業，會隨時提醒姿勢。'],
    ['13|動感單車|2026-11-27', 4, '很有挑戰性，結束後很有成就感。'],
    ['1|核心肌力小班|2026-11-28', 5, '小班制很有照顧到，每個動作都有被糾正。'],
    ['3|核心肌力小班|2026-11-21', 4, '核心訓練很扎實，希望可以增加一點進階動作。'],
    ['6|流動瑜珈|2026-12-02', 5, '晚上上完課睡得特別好！'],
    ['10|流動瑜珈|2026-11-30', 3, '課程內容不錯，但音樂有點大聲。', '感謝回饋，我們會調整音量。'],
    ['12|流動瑜珈|2026-11-28', 5, '新手也能跟上，老師很有耐心。'],
    ['11|流動瑜珈|2026-11-25', 4, '伸展很到位，建議課程可再延長 10 分鐘。'],
  ];
  for (const [key, rating, comment, reply] of classReviewSpecs) {
    const [n, name, day] = key.split('|');
    const s = sess(name, day);
    const reviewedAt = at(`${addDays(day, 0)}T${String(Number(s.endTime.slice(0, 2)) + 1).padStart(2, '0')}:00`);
    await tx.insert(classReviews).values({
      memberId: m(Number(n)).id, classId: s.classId, sessionId: s.id, bookingId: bk.get(key)!.id, coachId: s.instructorId,
      rating, comment, isAnonymous: n === '10', isPublic: true, status: 'published', createdAt: reviewedAt, updatedAt: reviewedAt,
      staffResponse: reply ?? null, staffResponseAt: reply ? new Date(reviewedAt.getTime() + 20 * 3600000) : null, tenantId,
    });
  }

  const chenStudents = [1, 2, 3, 7, 9, 13];
  const linStudents = [6, 8, 10, 11, 12, 4];
  await tx.insert(coachMemberAssignments).values([
    ...chenStudents.map((n, i) => ({ coachId: coachChen.id, memberId: m(n).id, role: (i === 5 ? 'SECONDARY' : 'PRIMARY') as 'PRIMARY', assignedAt: at(`2026-${i < 3 ? '10-05' : '11-20'}`), notes: i < 3 ? '長期學員' : '新學員', tenantId })),
    ...linStudents.map((n, i) => ({ coachId: coachLin.id, memberId: m(n).id, role: (i === 5 ? 'SECONDARY' : 'PRIMARY') as 'PRIMARY', assignedAt: at(`2026-${i < 3 ? '09-15' : '11-12'}`), notes: null, tenantId })),
  ]);
  const noteSpecs: [typeof coachChen, number, 'PROGRESS' | 'INJURY' | 'PREFERENCE' | 'GOAL' | 'OTHER', string, string, boolean][] = [
    [coachChen, 1, 'PROGRESS', '2026-12-01T20:30', '深蹲重量從 50kg 提升到 60kg，動作穩定，本月體脂下降約 1%。', false],
    [coachChen, 1, 'GOAL', '2026-11-05T19:00', '目標 2027 春節前減重至 72kg，並維持每週至少 3 次訓練。', false],
    [coachChen, 1, 'INJURY', '2026-10-28T20:00', '右肩曾有舊傷，肩上推舉改用啞鈴並控制範圍。', true],
    [coachChen, 2, 'PREFERENCE', '2026-11-20T19:45', '偏好早上時段，喜歡搭配節奏明快的音樂，不喜歡大重量硬舉。', false],
    [coachChen, 2, 'PROGRESS', '2026-11-27T19:40', '單車心肺耐力明顯進步，可完成 8 組間歇。', false],
    [coachChen, 3, 'INJURY', '2026-11-12T19:50', '左膝內側不適，近兩週避免深蹲到底與跳躍動作，持續觀察。', true],
    [coachChen, 7, 'GOAL', '2026-12-02T10:30', '新學員，目標增肌 3kg，已安排每週兩次重量訓練。', false],
    [coachChen, 13, 'OTHER', '2026-11-21T15:30', '工作出差頻繁，時段需彈性調整，建議提供居家訓練菜單。', false],
    [coachLin, 6, 'PROGRESS', '2026-12-02T20:10', '柔軟度明顯進步，前彎指尖已可觸地。', false],
    [coachLin, 10, 'PREFERENCE', '2026-11-30T20:15', '偏好安靜、慢節奏的流動練習，對音量敏感。', false],
    [coachLin, 12, 'OTHER', '2026-11-28T11:15', '瑜珈初學者，需示範替代動作與使用瑜珈磚。', false],
  ];
  await tx.insert(coachNotes).values(noteSpecs.map(([coach, n, noteType, ts, content, isPrivate]) => {
    const id = randomUUID();
    return {
      id, coachId: coach.id, memberId: m(n).id, noteType, isPrivate, createdAt: at(ts), updatedAt: at(ts), tenantId,
      content: encryptField('coach_notes.content:' + id, content),
    };
  }));

  // ---- teaching materials + lesson plans (coach.chen) ----
  const materialSpecs = [
    { name: '槓鈴背蹲舉', category: '下肢訓練', difficulty: 'INTERMEDIATE', muscle: ['股四頭肌', '臀大肌', '核心'], equipment: ['槓鈴', '深蹲架'], desc: '下肢力量訓練的基礎動作，能同時訓練股四頭肌、臀大肌與核心穩定。',
      steps: ['雙腳與肩同寬站立，槓鈴置於上背斜方肌', '核心收緊、胸口挺起，臀部向後坐下', '下蹲至大腿與地面平行', '腳跟發力站起，臀部同時向前收緊'], tips: ['全程保持背部中立', '膝蓋方向與腳尖一致', '吸氣下蹲、吐氣站起'], mistakes: ['膝蓋內夾', '腳跟離地', '下背過度拱起'] },
    { name: '啞鈴臥推', category: '上肢推', difficulty: 'BEGINNER', muscle: ['胸大肌', '三頭肌', '前三角肌'], equipment: ['啞鈴', '平板椅'], desc: '適合初學者建立胸部推力與肩帶穩定的動作。',
      steps: ['仰臥平板椅，雙腳踩穩地面', '雙手持啞鈴置於胸側，手肘約 45 度', '呼氣向上推起至手臂接近伸直', '吸氣緩慢下放至胸側'], tips: ['肩胛骨向後下收緊', '下放速度比推起慢一倍'], mistakes: ['手肘打開成 90 度', '聳肩', '推起時鎖死手肘'] },
    { name: '槓鈴划船', category: '上肢拉', difficulty: 'INTERMEDIATE', muscle: ['背闊肌', '菱形肌', '二頭肌'], equipment: ['槓鈴'], desc: '強化背部厚度與姿勢的複合拉動作。',
      steps: ['雙腳與肩同寬，髖部後推使上身前傾約 45 度', '雙手正握槓鈴，手臂自然下垂', '將槓鈴拉向下腹部，肩胛向後夾緊', '緩慢放下回到起始位置'], tips: ['背部保持平直', '以手肘帶動而非手腕'], mistakes: ['借力甩動身體', '拉到胸口而非腹部'] },
    { name: '羅馬尼亞硬舉', category: '下肢訓練', difficulty: 'INTERMEDIATE', muscle: ['腿後肌', '臀大肌', '下背'], equipment: ['槓鈴'], desc: '以髖關節鉸鏈為主的後側鏈訓練。',
      steps: ['站姿握槓，膝蓋微彎固定', '髖部向後推，槓鈴貼近大腿下滑', '感受腿後肌拉伸後停止', '臀部發力將髖部向前推回站姿'], tips: ['槓鈴始終貼近身體', '視線朝向前下方'], mistakes: ['彎腰代替髖鉸鏈', '膝蓋過度彎曲成深蹲'] },
    { name: '平板支撐', category: '核心訓練', difficulty: 'BEGINNER', muscle: ['腹橫肌', '腹直肌', '豎脊肌'], equipment: ['瑜珈墊'], desc: '訓練核心等長收縮與全身穩定。',
      steps: ['前臂撐地，手肘位於肩膀正下方', '腳尖著地，身體從頭到腳成一直線', '收緊腹部與臀部並維持呼吸', '維持目標時間後緩慢放下'], tips: ['想像肚臍往脊椎收', '從 20 秒開始逐步增加'], mistakes: ['臀部翹太高', '腰部塌陷', '憋氣'] },
    { name: '壺鈴擺盪', category: '全身訓練', difficulty: 'ADVANCED', muscle: ['臀大肌', '腿後肌', '核心', '肩部'], equipment: ['壺鈴'], desc: '爆發力與心肺兼具的全身性動作。',
      steps: ['雙腳略寬於肩，壺鈴置於前方地面', '髖部後推拿起壺鈴向後擺', '髖部爆發前推，壺鈴擺至胸口高度', '讓壺鈴自然落下並順勢進入下一次'], tips: ['力量來自髖部而非手臂', '頂端臀部與核心同時收緊'], mistakes: ['用手臂抬起壺鈴', '下蹲式擺盪', '擺至頭頂'] },
    { name: '登山者', category: '有氧訓練', difficulty: 'BEGINNER', muscle: ['核心', '髖屈肌', '肩部'], equipment: ['瑜珈墊'], desc: '提升心率並訓練核心與肩部穩定的有氧動作。',
      steps: ['伏地挺身預備姿勢，手在肩膀正下方', '交替將膝蓋快速拉向胸口', '保持髖部與肩同高', '依節奏持續 30 秒'], tips: ['保持呼吸節奏', '速度不夠時先放慢確保姿勢'], mistakes: ['臀部抬太高', '手掌離肩過遠'] },
    { name: '啞鈴肩上推舉', category: '上肢推', difficulty: 'INTERMEDIATE', muscle: ['三角肌', '三頭肌', '上斜方肌'], equipment: ['啞鈴', '椅子'], desc: '建立肩部力量與穩定的基礎推舉動作。',
      steps: ['坐姿背靠椅背，雙手持啞鈴置於肩側', '呼氣向上推至手臂接近伸直', '啞鈴略向內靠攏但不碰撞', '吸氣緩慢回到肩側'], tips: ['核心收緊避免腰椎過度反弓', '肩部不適時降低重量'], mistakes: ['聳肩', '腰部後仰借力'] },
  ] as const;
  const materialRows = await tx.insert(teachingMaterials).values(materialSpecs.map((x, i) => ({
    type: 'EXERCISE' as const, category: x.category, name: x.name, description: x.desc, muscleGroups: [...x.muscle], equipment: [...x.equipment],
    difficulty: x.difficulty, instructions: [...x.steps], tips: [...x.tips], commonMistakes: [...x.mistakes], isActive: true,
    createdBy: coachChen.id, tenantId, createdAt: at(`2026-1${i < 4 ? 0 : 1}-${String(5 + i).padStart(2, '0')}`),
  }))).returning({ id: teachingMaterials.id, name: teachingMaterials.name });
  const mat = (name: string) => materialRows.find((r) => r.name === name)!.id;
  const ex = (name: string, extra: { sets?: number; reps?: string; weight?: string; duration?: string; rest?: string; notes?: string; lib?: string } = {}) => {
    const { lib, ...rest } = extra;
    return { id: `ex-${name}`, name, ...rest, ...(lib ? { material_id: mat(lib) } : {}) };
  };
  const todayCycling = sess('動感單車', '2026-12-03');
  await tx.insert(lessonPlans).values([
    { coachId: coachChen.id, title: '週四晚間動感單車：間歇衝刺', objectives: ['提升最大攝氧量', '建立間歇節奏感'], difficulty: 'INTERMEDIATE', durationMinutes: 60, sessionId: todayCycling.id, isTemplate: false,
      warmupExercises: [ex('輕鬆騎乘', { duration: '5分鐘', notes: '阻力 3，轉速 80-90' }), ex('動態伸展', { duration: '3分鐘' })],
      mainExercises: [ex('間歇衝刺', { sets: 8, reps: '30秒衝刺', rest: '30秒', notes: '阻力 8，轉速 100+' }), ex('爬坡騎乘', { sets: 3, duration: '3分鐘', rest: '1分鐘', notes: '阻力 7' })],
      cooldownExercises: [ex('緩和騎乘', { duration: '5分鐘' }), ex('腿部靜態伸展', { duration: '5分鐘' })], notes: '留意新學員的座椅高度調整。' },
    { coachId: coachChen.id, title: '下肢力量基礎課', objectives: ['建立深蹲技術', '增強下肢力量'], difficulty: 'BEGINNER', durationMinutes: 60, isTemplate: false,
      warmupExercises: [ex('動態伸展', { duration: '5分鐘' }), ex('徒手深蹲', { sets: 2, reps: '12' })],
      mainExercises: [ex('槓鈴背蹲舉', { sets: 4, reps: '8-10', weight: '體重 0.5 倍', rest: '90秒', lib: '槓鈴背蹲舉' }), ex('羅馬尼亞硬舉', { sets: 3, reps: '10', rest: '90秒', lib: '羅馬尼亞硬舉' })],
      cooldownExercises: [ex('股四頭肌伸展', { duration: '3分鐘' }), ex('腿後肌伸展', { duration: '3分鐘' })] },
    { coachId: coachChen.id, title: '週六核心肌力小班', objectives: ['強化核心穩定', '改善姿勢'], difficulty: 'INTERMEDIATE', durationMinutes: 60, isTemplate: false,
      sessionId: sess('核心肌力小班', '2026-12-05').id,
      warmupExercises: [ex('貓牛式', { duration: '3分鐘' }), ex('登山者', { sets: 2, duration: '30秒', lib: '登山者' })],
      mainExercises: [ex('平板支撐', { sets: 3, duration: '45秒', rest: '30秒', lib: '平板支撐' }), ex('死蟲式', { sets: 3, reps: '12', rest: '30秒' }), ex('壺鈴擺盪', { sets: 4, reps: '15', weight: '12kg', rest: '45秒', lib: '壺鈴擺盪' })],
      cooldownExercises: [ex('兒童式', { duration: '3分鐘' })] },
    { coachId: coachChen.id, title: '上肢推拉模板', objectives: ['平衡胸背肌力', '提升上肢肌耐力'], difficulty: 'INTERMEDIATE', durationMinutes: 75, isTemplate: true, templateCategory: '力量訓練',
      warmupExercises: [ex('肩關節活動', { duration: '5分鐘' }), ex('彈力帶外旋', { sets: 2, reps: '15' })],
      mainExercises: [ex('啞鈴臥推', { sets: 4, reps: '8-12', rest: '90秒', lib: '啞鈴臥推' }), ex('槓鈴划船', { sets: 4, reps: '8-12', rest: '90秒', lib: '槓鈴划船' }), ex('啞鈴肩上推舉', { sets: 3, reps: '10', rest: '60秒', lib: '啞鈴肩上推舉' })],
      cooldownExercises: [ex('胸肌伸展', { duration: '2分鐘' }), ex('背闊肌伸展', { duration: '2分鐘' })], notes: '可依學員程度調整重量與組數。' },
  ].map((p) => ({ ...p, tenantId, createdAt: at('2026-11-20T10:00'), updatedAt: at('2026-11-28T10:00') })));

  // ---- check-ins: ~64 over the last 30 days (member1 has 14, several today) ----
  const contractRows = await tx.select({ id: contracts.id, memberId: contracts.memberId, no: contracts.contractNo }).from(contracts).where(eq(contracts.tenantId, tenantId));
  const contractOf = (n: number) => contractRows.filter((c) => c.memberId === m(n).id).sort((a, b) => a.no.localeCompare(b.no)).pop()?.id ?? null;
  const ciSpecs: [number, string, string][] = [];
  for (const [d, t] of [['2026-12-03', '18:05'], ['2026-12-02', '19:10'], ['2026-11-30', '18:40'], ['2026-11-29', '10:20'], ['2026-11-27', '19:00'], ['2026-11-25', '07:15'], ['2026-11-23', '18:50'],
    ['2026-11-21', '14:10'], ['2026-11-18', '19:30'], ['2026-11-16', '18:20'], ['2026-11-13', '18:45'], ['2026-11-11', '12:30'], ['2026-11-09', '19:05'], ['2026-11-06', '18:55']]) ciSpecs.push([1, d, t]);
  for (const [n, t] of [[2, '06:50'], [3, '07:35'], [6, '08:10'], [7, '12:20'], [9, '13:05'], [4, '07:55']] as const) ciSpecs.push([n, '2026-12-03', t]);
  const hours = ['06:45', '07:30', '08:15', '12:10', '12:45', '18:00', '18:30', '19:15', '19:45', '20:30', '21:10'];
  const pool = [2, 3, 6, 13, 12, 11, 10, 5, 4]; // MEM007-009 joined in Dec, so they only check in today
  let seed = 20261203; // tiny LCG for reproducible spread
  const rnd = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let i = 0; i < 44; i++) {
    const dayOffset = 1 + (i * 7 + rnd(3)) % 29; // 1..29 days before today
    const n = pool[(i + rnd(2)) % pool.length];
    const day = addDays('2026-12-03', -dayOffset);
    ciSpecs.push([n, day, hours[rnd(hours.length)]]);
  }
  const methods = ['QR_CODE', 'QR_CODE', 'CARD', 'MANUAL'] as const;
  await tx.insert(checkIns).values(ciSpecs.map(([n, day, time], i) => {
    const member = m(n);
    const manual = methods[i % 4] === 'MANUAL';
    return {
      memberId: member.id, branchId: member.branchId!, contractId: contractOf(n), checkInTime: at(`${day}T${time}`),
      checkInType: (i % 9 === 4 ? 'CLASS' : 'ENTRY') as 'ENTRY', checkInMethod: methods[i % 4], processedById: manual ? front.id : null,
      locationDevice: manual ? '櫃檯平板' : `閘門 ${(i % 2) + 1}`, dateCreated: at(`${day}T${time}`),
    };
  }));

  // ---- HR: leave balances / requests / approval logs ----
  const hrStaff = [mgrTpe, mgrTxg, coachChen, coachLin, coachHuang, front];
  const leaveSpecs: { who: typeof front; type: 'ANNUAL' | 'SICK' | 'PERSONAL'; start: string; end: string; days: number; half?: 'AM' | 'PM'; status: 'PENDING' | 'APPROVED' | 'REJECTED'; submitted: string; reason: string; note?: string }[] = [
    { who: front, type: 'ANNUAL', start: '2026-11-25', end: '2026-11-26', days: 2, status: 'APPROVED', submitted: '2026-11-18T10:00', reason: '返鄉探親', note: '已安排人力支援，核准。' },
    { who: coachLin, type: 'SICK', start: '2026-11-30', end: '2026-11-30', days: 1, status: 'APPROVED', submitted: '2026-11-29T21:30', reason: '感冒發燒，已就醫', note: '請好好休息。' },
    { who: coachHuang, type: 'PERSONAL', start: '2026-12-07', end: '2026-12-08', days: 2, status: 'PENDING', submitted: '2026-12-02T09:15', reason: '處理搬家事宜' },
    { who: coachChen, type: 'ANNUAL', start: '2026-12-14', end: '2026-12-16', days: 3, status: 'PENDING', submitted: '2026-12-01T18:40', reason: '出國旅遊' },
    { who: mgrTxg, type: 'ANNUAL', start: '2026-12-24', end: '2026-12-25', days: 2, status: 'APPROVED', submitted: '2026-11-20T14:00', reason: '聖誕連假', note: '核准。' },
    { who: front, type: 'PERSONAL', start: '2026-12-10', end: '2026-12-10', days: 1, status: 'REJECTED', submitted: '2026-12-01T12:00', reason: '私人事務', note: '當日櫃檯僅一人值班，請改期。' },
    { who: coachLin, type: 'ANNUAL', start: '2026-12-28', end: '2026-12-28', days: 0.5, half: 'AM', status: 'PENDING', submitted: '2026-12-03T08:30', reason: '帶小孩回診' },
    { who: mgrTpe, type: 'SICK', start: '2026-11-18', end: '2026-11-18', days: 1, status: 'APPROVED', submitted: '2026-11-18T07:30', reason: '腸胃炎', note: '同意。' },
  ];
  const baseUsed: Record<string, [number, number, number]> = { EMP002: [3, 0, 1], EMP003: [5, 1, 0], EMP004: [2, 0, 0], EMP005: [4, 1, 1], EMP006: [1, 0, 2], EMP007: [6, 2, 0] }; // [annual, sick, personal] used before this demo
  const totals = { ANNUAL: 14, SICK: 30, PERSONAL: 14 } as const;
  const types = ['ANNUAL', 'SICK', 'PERSONAL'] as const;
  await tx.insert(leaveBalances).values(hrStaff.flatMap((e) => types.map((t, ti) => {
    const mine = leaveSpecs.filter((l) => l.who.id === e.id && l.type === t);
    const used = baseUsed[e.employeeCode][ti] + mine.filter((l) => l.status === 'APPROVED').reduce((a, l) => a + l.days, 0);
    const pending = mine.filter((l) => l.status === 'PENDING').reduce((a, l) => a + l.days, 0);
    return {
      employeeId: e.id, year: 2026, leaveType: t, totalDays: String(totals[t]), usedDays: String(used), pendingDays: String(pending),
      carriedOverDays: t === 'ANNUAL' && e.employeeCode !== 'EMP007' ? '2' : '0',
    };
  })));
  for (const l of leaveSpecs) {
    const approver = l.who.branchId === hq.id && l.who.id !== mgrTpe.id ? mgrTpe : l.who.branchId === txg.id && l.who.id !== mgrTxg.id ? mgrTxg : boss;
    const decidedAt = at(`${addDays(l.submitted.slice(0, 10), 1)}T10:00`);
    const done = l.status !== 'PENDING';
    const [row] = await tx.insert(leaveRequests).values({
      employeeId: l.who.id, leaveType: l.type, startDate: at(`${l.start}T00:00`), endDate: at(`${l.end}T00:00`), leaveStatus: l.status,
      approverId: done ? approver.id : null, balanceAllocations: [{ year: 2026, days: l.days }], daysRequested: String(l.days),
      isHalfDay: !!l.half, halfDayType: l.half ?? null, submittedAt: at(l.submitted), createdAt: at(l.submitted), updatedAt: done ? decidedAt : at(l.submitted),
      approvedAt: done ? decidedAt : null, approvalNotes: done ? l.note : null, reason: l.reason,
    }).returning({ id: leaveRequests.id });
    await tx.insert(leaveApprovalLogs).values([
      { requestId: row.id, actionBy: l.who.id, action: 'SUBMIT', previousStatus: null, newStatus: 'PENDING', createdAt: at(l.submitted) },
      ...(done ? [{ requestId: row.id, actionBy: approver.id, action: l.status === 'APPROVED' ? 'APPROVE' : 'REJECT', previousStatus: 'PENDING', newStatus: l.status, notes: l.note, createdAt: decidedAt }] : []),
    ]);
  }

  // ---- HR: makeup requests ----
  const makeupSpecs: { who: typeof front; day: string; type: 'CHECK_IN' | 'CHECK_OUT' | 'BOTH'; inT?: string; outT?: string; status: 'PENDING' | 'APPROVED' | 'REJECTED'; reason: string; note?: string }[] = [
    { who: coachChen, day: '2026-11-24', type: 'CHECK_IN', inT: '13:58', status: 'PENDING', reason: '手機沒電，忘記上班打卡' },
    { who: front, day: '2026-11-27', type: 'CHECK_OUT', outT: '16:05', status: 'APPROVED', reason: '下班時打卡機當機', note: '已與當日值班同仁確認。' },
    { who: coachHuang, day: '2026-11-25', type: 'BOTH', inT: '08:30', outT: '16:30', status: 'APPROVED', reason: '外出支援活動，全日未打卡', note: '核准，附活動簽到單。' },
    { who: mgrTpe, day: '2026-12-01', type: 'CHECK_IN', inT: '08:00', status: 'REJECTED', reason: '忘記打卡', note: '系統已有當日打卡紀錄，無需補卡。' },
    { who: coachLin, day: '2026-12-02', type: 'CHECK_OUT', outT: '22:05', status: 'PENDING', reason: '課後與學員討論，離開時忘記打卡' },
  ];
  for (const k of makeupSpecs) {
    const approver = k.who.branchId === txg.id ? mgrTxg : mgrTpe;
    const submitted = at(`${addDays(k.day, 1)}T09:30`);
    const done = k.status !== 'PENDING';
    const decidedAt = at(`${addDays(k.day, 2)}T11:00`);
    const [row] = await tx.insert(makeupRequests).values({
      employeeId: k.who.id, branchId: k.who.branchId!, targetDate: k.day, makeupType: k.type, requestedCheckIn: k.inT ?? null, requestedCheckOut: k.outT ?? null,
      reason: k.reason, requestStatus: k.status, approverId: done ? approver.id : null, approvalNotes: done ? k.note : null, approvedAt: done ? decidedAt : null,
      submittedAt: submitted, createdAt: submitted, updatedAt: done ? decidedAt : submitted, status: 'ACTIVE',
    }).returning({ id: makeupRequests.id });
    await tx.insert(makeupApprovalLogs).values([
      { requestId: row.id, actionBy: k.who.id, action: 'SUBMIT', previousStatus: null, newStatus: 'PENDING', createdAt: submitted },
      ...(done ? [{ requestId: row.id, actionBy: approver.id, action: k.status === 'APPROVED' ? 'APPROVE' : 'REJECT', previousStatus: 'PENDING', newStatus: k.status, notes: k.note, createdAt: decidedAt }] : []),
    ]);
  }

  // ---- HR: attendances for 2026-11-20 .. 2026-12-03 (weekdays) ----
  const shifts: Record<string, [string, string]> = {
    EMP002: ['08:00', '16:00'], EMP003: ['08:30', '16:30'], EMP004: ['14:00', '22:00'], EMP005: ['14:00', '22:00'], EMP006: ['08:30', '16:30'], EMP007: ['08:00', '16:00'],
  };
  const skip = new Set(['EMP007|2026-11-25', 'EMP007|2026-11-26', 'EMP005|2026-11-30', 'EMP004|2026-11-24']); // approved leave / missing punch
  const forced: Record<string, [string, string | null]> = { 'EMP007|2026-11-27': ['07:56', '16:05'], 'EMP006|2026-11-25': ['08:30', '16:30'], 'EMP005|2026-12-02': ['13:50', null] };
  const jitter = [-8, -3, 0, -5, 2, -10, -1, 4, -6, 1];
  const attRows: (typeof attendances.$inferInsert)[] = [];
  hrStaff.forEach((e, ei) => {
    let di = 0;
    for (let k = 0; k <= 13; k++) {
      const day = addDays('2026-11-20', k);
      const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
      if (dow === 0 || dow === 6) continue;
      const key = `${e.employeeCode}|${day}`;
      di++;
      if (skip.has(key)) continue;
      const [s, f] = shifts[e.employeeCode];
      let inMin = hm(s) + jitter[(di + ei * 3) % jitter.length];
      let outMin: number | null = hm(f) + ((di * 5 + ei) % 4) * 6;
      if ((di * 3 + ei) % 11 === 0) inMin = hm(s) + 25 + ei; // late
      if ((di + ei * 2) % 13 === 5) outMin = hm(f) - 40; // early leave
      if (day === '2026-12-03') { // today: no check-out yet, one late arrival
        outMin = null;
        inMin = e.employeeCode === 'EMP005' ? hm(s) + 32 : hm(s) - 6 + ei;
      }
      if (forced[key]) { inMin = hm(forced[key][0]); outMin = forced[key][1] ? hm(forced[key][1]!) : null; }
      attRows.push({
        employeeId: e.id, branchId: e.branchId, checkIn: minutesAt(day, inMin), checkOut: outMin === null ? null : minutesAt(day, outMin),
        workHours: outMin === null ? null : (Math.round(((outMin - inMin) / 60 - 1) * 100) / 100).toFixed(2),
        locationIp: `192.168.${e.branchId === hq.id ? 1 : 2}.${20 + ei}`, createdAt: minutesAt(day, inMin),
      });
    }
  });
  await tx.insert(attendances).values(attRows);

  // ---- HR: promotion records ----
  const title = async (code: string) => (await tx.select().from(jobTitles).where(eq(jobTitles.code, code)))[0]!;
  const [tCoach, tSenior, tAmgr, tFront] = [await title('COACH'), await title('SRCOACH'), await title('AMGR'), await title('FRONT')];
  await tx.insert(promotionRecords).values([
    { employeeId: coachChen.id, type: 'PROMOTION', fromJobTitleId: tCoach.id, toJobTitleId: tSenior.id, effectiveDate: '2026-07-01', newBaseSalary: '50000', reason: '連續兩季 KPI 達標，晉升資深教練。', createdBy: boss.id, createdAt: at('2026-06-20T10:00'), tenantId },
    { employeeId: coachLin.id, type: 'PROMOTION', fromJobTitleId: tCoach.id, toJobTitleId: tSenior.id, effectiveDate: '2026-10-01', newBaseSalary: '50000', reason: '學員續約率與滿意度表現優異。', createdBy: boss.id, createdAt: at('2026-09-18T10:00'), tenantId },
    { employeeId: coachHuang.id, type: 'TRANSFER', fromBranchId: hq.id, toBranchId: txg.id, fromJobTitleId: tCoach.id, toJobTitleId: tCoach.id, effectiveDate: '2026-09-01', newBaseSalary: '45000', reason: '台中店新增課程，調派支援開課。', createdBy: boss.id, createdAt: at('2026-08-15T10:00'), tenantId },
    { employeeId: front.id, type: 'PROMOTION', fromJobTitleId: tFront.id, toJobTitleId: tAmgr.id, effectiveDate: '2027-01-01', newBaseSalary: '42000', reason: '年度考核優良，2027 起晉升副店長。', createdBy: mgrTpe.id, createdAt: at('2026-12-01T15:00'), tenantId },
  ]);
  // Seeded employees already hold their past promotions: the cron must leave those alone
  await tx.execute(sql`update promotion_records set applied_at = now() where tenant_id = ${tenantId}
    and effective_date <= (now() at time zone 'Asia/Taipei')::date`);

  // ---- revenue targets: previous + current month per branch ----
  const targetAmounts: Record<string, [number, number]> = { 'TPE-HQ': [420000, 450000], 'TXG-01': [200000, 220000], 'TNN-01': [140000, 150000], 'KHH-01': [170000, 180000], 'PIF-01': [95000, 100000] };
  await tx.insert(revenueTargets).values(branchRows.flatMap((b) => (['2026-11-01', '2026-12-01'] as const).map((month, i) => ({
    tenantId, branchId: b.id, month, targetAmount: String(targetAmounts[b.code ?? ''][i]), createdBy: boss.userId,
  }))));

  // ---- contract lifecycle logs ----
  const byNo = async (no: string) => (await tx.select().from(contracts).where(eq(contracts.contractNo, no)))[0]!;
  const [k1, k107, k108, k105] = [await byNo('CON000001'), await byNo('CON000107'), await byNo('CON000108'), await byNo('CON000105')];
  await tx.update(contracts).set({ endDate: addDays(k107.endDate, 7) }).where(eq(contracts.id, k107.id)); // paused 7 days -> end date extended
  const log = (c: typeof k1, logType: typeof contractLogs.$inferInsert['logType'], start: string, end: string, days: number, reason: string, by: typeof front, ts: string, extra: Partial<typeof contractLogs.$inferInsert> = {}) =>
    ({ contractId: c.id, logType, startDate: start, endDate: end, daysAffected: days, reason, createdByEmployee: by.id, branchId: c.branchId, tenantId, dateCreated: at(ts), ...extra });
  await tx.insert(contractLogs).values([
    log(k107, 'PAUSE', '2026-11-25', '2026-12-02', 7, '出差一週，申請暫停合約', front, '2026-11-24T16:20'),
    log(k107, 'RESUME', '2026-12-02', '2026-12-02', 7, '恢復合約', front, '2026-12-02T09:10'),
    log(k1, 'EXTEND', '2026-11-10', '2026-11-24', 14, '場館設備整修，補償延長 14 天', mgrTpe, '2026-11-10T11:00'),
    log(k1, 'PAUSE', '2026-11-26', '2026-11-27', 1, '身體不適短暫暫停', front, '2026-11-26T10:00'),
    log(k1, 'RESUME', '2026-11-27', '2026-11-27', 1, '恢復合約', front, '2026-11-27T18:30'),
    log(k108, 'CLASS_USED', '2026-12-01', '2026-12-01', 1, '動感單車 12/01 出席扣 1 堂', coachChen, '2026-12-01T19:35'),
    log(k105, 'RENEWAL', '2026-11-08', '2026-12-08', 30, '月費方案續約', front, '2026-11-08T14:00'),
  ]);

  // ---- member1: goals, body measurements, notifications ----
  const body: [string, number, number, number, 'MANUAL' | 'INBODY'][] = [
    ['2026-08-20', 82.5, 24.8, 33.9, 'INBODY'], ['2026-09-10', 81.8, 24.1, 34.1, 'MANUAL'], ['2026-09-30', 80.9, 23.5, 34.4, 'INBODY'],
    ['2026-10-20', 79.6, 22.6, 34.7, 'INBODY'], ['2026-11-05', 78.8, 22.0, 34.9, 'MANUAL'], ['2026-11-15', 78.1, 21.5, 35.0, 'INBODY'],
    ['2026-11-25', 77.4, 21.0, 35.2, 'MANUAL'], ['2026-12-02', 76.8, 20.6, 35.4, 'INBODY'],
  ];
  await tx.insert(bodyMeasurements).values(body.map(([date, weight, bodyFat, muscleMass, source]) => ({
    memberId: m(1).id, date, weight, bodyFat, muscleMass, bmi: Math.round((weight / (1.75 * 1.75)) * 10) / 10, source, createdAt: at(`${date}T20:00`),
  })));
  await tx.insert(memberGoals).values([
    { memberId: m(1).id, goalType: 'WEIGHT_LOSS', targetValue: { value: 72, unit: 'kg', initial: 82.5 }, currentValue: { value: 76.8, unit: 'kg' }, startDate: '2026-08-20', targetDate: '2027-02-10', status: 'IN_PROGRESS', notes: '春節前減重至 72kg', createdAt: at('2026-08-20T20:00'), updatedAt: at('2026-12-02T20:00') },
    { memberId: m(1).id, goalType: 'MUSCLE_GAIN', targetValue: { value: 37, unit: 'kg' }, currentValue: { value: 35.4, unit: 'kg' }, startDate: '2026-09-01', targetDate: '2027-03-31', status: 'IN_PROGRESS', notes: '骨骼肌量提升至 37kg', createdAt: at('2026-09-01T20:00'), updatedAt: at('2026-12-02T20:00') },
    { memberId: m(1).id, goalType: 'HEALTH', targetValue: { value: 12, unit: '次/月' }, currentValue: { value: 12, unit: '次/月' }, startDate: '2026-10-01', targetDate: '2026-10-31', status: 'ACHIEVED', notes: '十月每週至少運動 3 次', createdAt: at('2026-10-01T20:00'), updatedAt: at('2026-10-31T21:00') },
  ]);
  const notifSpecs: [string, string, string, string, 'LOW' | 'NORMAL' | 'HIGH', boolean, string?, string?][] = [
    ['2026-12-03T08:00', 'booking_reminder', '今晚課程提醒', '您預約的「動感單車」將於今天 18:30 開始，請提前 10 分鐘到場。', 'HIGH', false],
    ['2026-12-02T20:00', 'waitlist', '候補登記成功', '您已候補 12/05（六）14:00「核心肌力小班」，目前順位第 2 位。', 'NORMAL', false],
    ['2026-12-02T12:00', 'promotions', '雙12 週年慶開跑', '即日起至 12/12，使用優惠碼 DOUBLE12 享續約九折。', 'LOW', false],
    ['2026-12-01T10:05', 'payment_confirmation', '付款成功', '您的課程包付款 NT$8,800 已完成，感謝您的支持。', 'NORMAL', true, '2026-12-01T11:00'],
    ['2026-11-30T09:00', 'booking_confirmation', '預約成功', '您已預約 12/04（五）18:30「動感單車」，教練：陳建宏。', 'NORMAL', true, '2026-11-30T09:30'],
    ['2026-11-27T16:00', 'class_cancelled', '課程異動通知', '11/28 10:00「流動瑜珈」教室調整為 Studio A，時間不變。', 'HIGH', true, '2026-11-27T18:00'],
    ['2026-11-20T09:00', 'contract_expiry', '合約提醒', '您的課程包剩餘 14 堂，請於 2027/06/30 前使用完畢。', 'NORMAL', true, '2026-11-20T12:00'],
    ['2026-11-10T10:00', 'system', '歡迎使用 Gym Nexus', '完成個人目標設定，讓教練更了解您的需求。', 'LOW', true, '2026-11-10T10:30'],
  ];
  await tx.insert(notifications).values(notifSpecs.map(([ts, type, title, message, priority, read, readTs]) => ({
    notificationType: type, type, title, message, priority, isRead: read, readStatus: read, readAt: readTs ? at(readTs) : null,
    targetMemberId: m(1).id, recipientType: 'MEMBER', recipientId: m(1).id, branchId: hq.id, tenantId, createdAt: at(ts), status: 'active',
  })));

  console.log('  ✅ 展示資料完成 (行銷活動 5、名單 12、課程/預約、問題回報 4、績效 4、薪資 12、班表 4，另含入場、出勤、請假、教練課務等)\n');
}
