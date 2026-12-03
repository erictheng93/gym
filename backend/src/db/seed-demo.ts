import { db } from './index.js';
import {
  branches, employees, members, membershipPlans, contracts, payments, campaigns, coupons, couponUsages,
  leads, leadActivities, issueReports, issueStatusLogs, performanceReviews, salaryRecords, classes,
  classSchedules, classSessions, bookings, memberSocialAccounts, memberWeeklyTargets, workoutLogs,
  shiftSchedules, employeeShifts, kpiTemplates,
} from './schema.js';
import { eq } from 'drizzle-orm';

// Deterministic demo data around December 2026 (no Math.random, no "now"). Taipei local times.
const at = (s: string) => new Date(`${s.length === 10 ? `${s}T09:00` : s}:00+08:00`);

export async function seedDemo(tenantId: string) {
  console.log('🎨 建立介面展示用資料 (2026-12)...');
  const [branchRows, empRows, memRows, planRows] = await Promise.all([
    db.select().from(branches).where(eq(branches.tenantId, tenantId)),
    db.select().from(employees).where(eq(employees.tenantId, tenantId)),
    db.select().from(members).where(eq(members.tenantId, tenantId)),
    db.select().from(membershipPlans).where(eq(membershipPlans.tenantId, tenantId)),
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
  await db.insert(members).values(extra.map(([memberCode, fullName, phone, gender], i) => ({
    memberCode, fullName, phone, gender, branchId: hq.id, tenantId, status: 'ACTIVE' as const,
    email: `member${i + 7}@example.com`, joinDate: i < 2 ? '2026-12-01' : '2026-11-10',
  })));
  const m = (n: number) => mem(`MEM${String(n).padStart(3, '0')}`);
  const refreshed = await db.select().from(members).where(eq(members.tenantId, tenantId));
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
    const [row] = await db.insert(campaigns).values({
      tenantId, name: c.name, campaignType: c.type, startDate: c.start, endDate: c.end, budget: c.budget,
      actualCost: c.actual, discountType: c.discount[0], discountValue: c.discount[1], isActive: c.key !== 'autumn',
      targetAudience: '台北市 25-45 歲上班族', createdById: mgrTpe.id, branchId: hq.id,
    }).returning({ id: campaigns.id });
    camp[c.key] = row.id;
  }
  const [couponDouble12] = await db.insert(coupons).values({
    tenantId, campaignId: camp.double12, code: 'DOUBLE12', name: '雙12 九折券', discountType: 'PERCENTAGE', discountValue: '10',
    validFrom: '2026-11-20', validUntil: '2026-12-12', usageLimit: 200, usageLimitPerMember: 1,
  }).returning({ id: coupons.id });
  const [couponFriend] = await db.insert(coupons).values({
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
    const [c] = await db.insert(contracts).values({
      contractNo: `CON${String(++contractSeq).padStart(6, '0')}`, memberId: member.id, planId: p.id, branchId: member.branchId!,
      status: 'ACTIVE', signDate: signed, startDate: signed, originalEndDate: end, endDate: end, totalAmount: total, paidAmount: total,
      paymentStatus: 'PAID', remainingCounts: extraValues.remainingCounts, tenantId, createdAt: at(`${signed}T15:00`), createdBy: front.id,
    }).returning();
    await db.insert(payments).values({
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
  await db.insert(couponUsages).values([
    { couponId: couponDouble12.id, memberId: m(9).id, contractId: cM9.id, discountAmount: '300', usedAt: at('2026-11-28T15:05') },
    { couponId: couponFriend.id, memberId: m(10).id, contractId: cM10.id, discountAmount: '500', usedAt: at('2026-11-15T14:55') },
  ]);
  // count-based contracts for the demo logins (member1 / member2); member3 already has CLASS10 (7 left)
  const cM1 = await newContract('MEM001', 'CLASS20', '2026-10-20', '8800', { remainingCounts: 14 });
  await newContract('MEM002', 'CLASS10', '2026-11-03', '5000', { remainingCounts: 4 });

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
    const [lead] = await db.insert(leads).values({
      fullName: spec.name, phone: spec.phone, source: spec.source as 'AD', branchId: hq.id, assignedToId: spec.owner.id,
      leadStatus: last[1] as 'NEW', campaignId: camp[spec.campaign], interests: ['重量訓練', '瑜珈'],
      expectedBudget: '12000', createdAt: at(spec.path[0][0]), updatedAt: at(last[0]), convertedMemberId: memberId,
      convertedAt: memberId ? at(last[0]) : null,
    }).returning({ id: leads.id });
    await db.update(leads).set({ status: last[1] }).where(eq(leads.id, lead.id));
    const rows: (typeof leadActivities.$inferInsert)[] = [
      { leadId: lead.id, tenantId, activityType: 'ASSIGNMENT', oldValue: null, newValue: spec.owner.fullName, createdBy: mgrTpe.id, createdAt: at(spec.path[0][0]) },
    ];
    for (let i = 1; i < spec.path.length; i++) {
      rows.push({ leadId: lead.id, tenantId, activityType: 'STATUS_CHANGE', oldValue: spec.path[i - 1][1], newValue: spec.path[i][1], createdBy: spec.owner.id, createdAt: at(spec.path[i][0]) });
    }
    for (const [ts, type, content] of spec.notes ?? []) {
      rows.push({ leadId: lead.id, tenantId, activityType: type as 'NOTE', content, createdBy: spec.owner.id, createdAt: at(ts) });
    }
    await db.insert(leadActivities).values(rows);
  }
  // one reassignment on the 3rd lead to show assignment history
  const [reassigned] = await db.select({ id: leads.id }).from(leads).where(eq(leads.phone, '0922-100-001'));
  await db.update(leads).set({ assignedToId: mgrTpe.id }).where(eq(leads.id, reassigned.id));
  await db.insert(leadActivities).values({ leadId: reassigned.id, tenantId, activityType: 'ASSIGNMENT', oldValue: front.fullName, newValue: mgrTpe.fullName, createdBy: boss.id, createdAt: at('2026-12-02T18:45') });

  // ---- classes, sessions, bookings ----
  const classSpecs = [
    { name: '流動瑜珈', category: 'YOGA', coach: coachLin, branch: hq, cap: 20, room: 'Studio A', slots: [[1, '19:00', '20:00'], [3, '19:00', '20:00'], [6, '10:00', '11:00']] },
    { name: '動感單車', category: 'SPINNING', coach: coachChen, branch: hq, cap: 24, room: 'Studio B', slots: [[2, '18:30', '19:30'], [4, '18:30', '19:30'], [5, '18:30', '19:30']] },
    { name: '核心肌力小班', category: 'STRENGTH', coach: coachChen, branch: hq, cap: 3, room: 'Studio C', slots: [[6, '14:00', '15:00']] },
    { name: '皮拉提斯', category: 'PILATES', coach: coachHuang, branch: txg, cap: 12, room: 'Studio A', slots: [[2, '10:00', '11:00'], [4, '10:00', '11:00']] },
  ] as const;
  const sessionByKey = new Map<string, typeof classSessions.$inferSelect>();
  for (const cs of classSpecs) {
    const [cls] = await db.insert(classes).values({
      name: cs.name, category: cs.category, instructorId: cs.coach.id, branchId: cs.branch.id, maxCapacity: cs.cap,
      description: `${cs.name}：由${cs.coach.fullName}教練帶領，適合各程度學員。`, durationMinutes: 60,
    }).returning();
    for (const [dow, start, end] of cs.slots) {
      const [sch] = await db.insert(classSchedules).values({
        classId: cls.id, branchId: cs.branch.id, instructorId: cs.coach.id, dayOfWeek: dow, startTime: start, endTime: end, room: cs.room, maxCapacity: cs.cap,
      }).returning({ id: classSchedules.id });
      for (let d = 0; d < 14; d++) {
        const date = new Date(Date.UTC(2026, 10, 28 + d)); // 2026-11-28 .. 2026-12-11
        if (date.getUTCDay() !== dow) continue;
        const day = date.toISOString().slice(0, 10);
        const [s] = await db.insert(classSessions).values({
          scheduleId: sch.id, classId: cls.id, branchId: cs.branch.id, instructorId: cs.coach.id, sessionDate: day, startTime: start, endTime: end,
          room: cs.room, maxCapacity: cs.cap, sessionStatus: day < '2026-12-03' ? 'COMPLETED' : 'SCHEDULED',
        }).returning();
        sessionByKey.set(`${cs.name}|${day}`, s);
      }
    }
  }
  const sess = (name: string, day: string) => sessionByKey.get(`${name}|${day}`)!;
  const book = async (memberNo: number, s: typeof classSessions.$inferSelect, status: 'CONFIRMED' | 'WAITLIST' | 'ATTENDED', opts: { pos?: number; contractId?: string; at?: string } = {}) =>
    db.insert(bookings).values({
      sessionId: s.id, memberId: m(memberNo).id, bookingStatus: status, waitlistPosition: opts.pos ?? null, contractId: opts.contractId ?? null,
      bookedAt: at(opts.at ?? '2026-11-30T12:00'), attendedAt: status === 'ATTENDED' ? at(`${s.sessionDate}T${s.startTime.slice(0, 5)}`) : null,
    });
  // member1: history + upcoming
  await book(1, sess('動感單車', '2026-12-01'), 'ATTENDED', { contractId: cM1.id });
  await book(1, sess('流動瑜珈', '2026-11-30'), 'ATTENDED', { contractId: cM1.id });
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
  await db.update(classSessions).set({ currentCount: 3, waitlistCount: 2 }).where(eq(classSessions.id, full.id));
  for (const [name, day, n] of [['動感單車', '2026-12-04', 2], ['流動瑜珈', '2026-12-07', 1], ['流動瑜珈', '2026-12-09', 1], ['動感單車', '2026-12-08', 1]] as const) {
    await db.update(classSessions).set({ currentCount: n }).where(eq(classSessions.id, sess(name, day).id));
  }
  await db.update(classSessions).set({ currentCount: 2 }).where(eq(classSessions.id, sess('動感單車', '2026-12-04').id));

  // ---- member issues with status history ----
  const issueSpecs = [
    { type: 'EQUIPMENT', title: '3 號跑步機運轉有異音', content: '3 號跑步機在速度超過 10 km/h 時會有明顯的摩擦聲，擔心影響安全。', steps: [['2026-11-20T09:12', null, 'SUBMITTED', null, null], ['2026-11-20T14:05', 'SUBMITTED', 'IN_PROGRESS', '已通知設備廠商到場檢查。', mgrTpe], ['2026-11-24T10:30', 'IN_PROGRESS', 'RESOLVED', '已更換傳動皮帶並完成測試。', mgrTpe], ['2026-11-25T09:00', 'RESOLVED', 'CLOSED', '會員確認問題已解決。', front]] },
    { type: 'COMPLAINT', title: '更衣室淋浴間熱水不足', content: '週一晚上 20:00 後 B 區淋浴間幾乎沒有熱水，已連續兩週。', steps: [['2026-11-27T21:40', null, 'SUBMITTED', null, null], ['2026-11-28T10:00', 'SUBMITTED', 'IN_PROGRESS', '已請工務檢查熱水器容量。', mgrTpe], ['2026-12-02T16:20', 'IN_PROGRESS', 'RESOLVED', '已調整熱水器排程並加裝循環泵。', mgrTpe]] },
    { type: 'SERVICE', title: '櫃檯對課程取消通知不夠即時', content: '週六瑜珈課臨時取消，到場才知道，希望能提前推播通知。', steps: [['2026-12-01T08:20', null, 'SUBMITTED', null, null], ['2026-12-01T11:00', 'SUBMITTED', 'IN_PROGRESS', '已轉交營運部評估推播流程。', mgrTpe]] },
    { type: 'SUGGESTION', title: '希望增加早晨 6 點的瑜珈課', content: '上班前想來練習，目前最早的瑜珈課是晚上 19:00。', steps: [['2026-12-02T22:05', null, 'SUBMITTED', null, null]] },
  ] as const;
  for (const spec of issueSpecs) {
    const last = spec.steps[spec.steps.length - 1];
    const [issue] = await db.insert(issueReports).values({
      memberId: m(1).id, branchId: hq.id, type: spec.type, title: spec.title, content: spec.content, status: last[2],
      assignedTo: spec.steps.length > 1 ? mgrTpe.id : null, createdAt: at(spec.steps[0][0]), updatedAt: at(last[0]),
      resolution: last[2] === 'RESOLVED' || last[2] === 'CLOSED' ? spec.steps[spec.steps.length - 2][3] ?? last[3] : null,
      resolvedAt: last[2] === 'RESOLVED' || last[2] === 'CLOSED' ? at(spec.steps.find((s) => s[2] === 'RESOLVED')![0]) : null,
    }).returning({ id: issueReports.id });
    await db.insert(issueStatusLogs).values(spec.steps.map(([ts, from, to, note, who]) => ({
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
  await db.insert(kpiTemplates).values({
    name: '教練季度 KPI', jobTitleId: coachChen.jobTitleId, reviewType: 'QUARTERLY', isDefault: true, isActive: true, createdBy: boss.id, tenantId,
    kpis: [{ ...kpiDef[0], target: 85 }, { ...kpiDef[1], target: 60 }, { ...kpiDef[2], target: 4.5 }, { ...kpiDef[3], target: 80 }],
  });
  const targets = [85, 60, 4.5, 80];
  const reviewSpecs: { who: typeof coachChen; reviewer: typeof mgrTpe; period: string; type: 'QUARTERLY' | 'MONTHLY'; status: 'APPROVED' | 'SUBMITTED' | 'DRAFT'; actual: number[]; comments: string }[] = [
    { who: coachChen, reviewer: mgrTpe, period: '2026-Q3', type: 'QUARTERLY', status: 'APPROVED', actual: [91, 52, 4.7, 76], comments: '課堂出席與學員滿意度優於目標，續約率仍有進步空間。' },
    { who: coachLin, reviewer: mgrTpe, period: '2026-Q3', type: 'QUARTERLY', status: 'APPROVED', actual: [88, 64, 4.6, 83], comments: '整體表現穩定，續約率超標。' },
    { who: coachHuang, reviewer: mgrTxg, period: '2026-Q3', type: 'QUARTERLY', status: 'SUBMITTED', actual: [79, 58, 4.4, 70], comments: '新分店仍在成長期，建議增加體驗課曝光。' },
    { who: coachChen, reviewer: mgrTpe, period: '2026-Q4', type: 'QUARTERLY', status: 'DRAFT', actual: [90, 55, 4.8, 40], comments: '' },
  ];
  for (const r of reviewSpecs) {
    const kpiData = kpiDef.map((k, i) => ({ ...k, target: targets[i], actual: r.actual[i], achievement: Math.round((r.actual[i] / targets[i]) * 1000) / 10 }));
    const overall = kpiData.reduce((s, k) => s + Math.min(k.achievement, 120) * k.weight, 0) / 100;
    await db.insert(performanceReviews).values({
      employeeId: r.who.id, reviewerId: r.reviewer.id, reviewPeriod: r.period, reviewType: r.type, kpiData, overallScore: overall.toFixed(2),
      reviewerComments: r.comments, strengths: '教學專業、與學員互動良好', improvements: '加強續約追蹤', status: r.status,
      submittedAt: r.status === 'DRAFT' ? null : at('2026-10-08'), reviewedAt: r.status === 'APPROVED' ? at('2026-10-12') : null,
      approvedBy: r.status === 'APPROVED' ? boss.id : null, approvedAt: r.status === 'APPROVED' ? at('2026-10-15') : null, tenantId,
    });
  }

  // ---- payroll: two periods ----
  const pay = [
    [mgrTpe, 62000, 0, 5000, 0], [mgrTxg, 58000, 0, 3000, 0], [coachChen, 48000, 6, 12600, 2000],
    [coachLin, 46000, 4, 9800, 0], [coachHuang, 45000, 0, 6400, 0], [front, 36000, 8, 0, 1000],
  ] as const;
  for (const period of ['2026-10', '2026-11'] as const) {
    const nov = period === '2026-11';
    for (const [e, base, otHours, commission, bonus] of pay) {
      const overtimePay = Math.round(otHours * (nov ? 1.2 : 1) * (base / 240) * 1.34);
      const comm = nov && commission ? Math.round(commission * 1.15) : commission;
      const deductions = Math.round(base * 0.062);
      const net = base + overtimePay + comm + (nov ? bonus : 0) - deductions;
      await db.insert(salaryRecords).values({
        employeeId: e.id, branchId: e.branchId!, period, baseSalary: String(base), overtimeHours: String(nov ? otHours * 1.2 : otHours),
        overtimePay: String(overtimePay), commission: String(comm), bonus: String(nov ? bonus : 0), deductions: String(deductions), netSalary: String(net),
        workDays: nov ? 21 : 22, leaveDays: { annual: nov ? 1 : 0 }, status: nov ? 'APPROVED' : 'PAID', approvedBy: boss.id,
        approvedAt: at(nov ? '2026-12-02' : '2026-11-03'), paidAt: nov ? null : at('2026-11-05'), tenantId,
      });
    }
  }

  // ---- member app: social bindings, weekly targets, workouts ----
  await db.insert(memberSocialAccounts).values([
    { memberId: m(1).id, provider: 'line', providerUserId: 'U8f3a1c9e2b7d40f5a6c', displayName: '小明', email: 'member1@example.com' },
    { memberId: m(1).id, provider: 'google', providerUserId: '108234571920384756123', displayName: 'Xiao Ming Chao', email: 'member1@example.com' },
    { memberId: m(2).id, provider: 'google', providerUserId: '109876543210987654321', displayName: 'Mei Chien', email: 'member2@example.com' },
  ]);
  await db.insert(memberWeeklyTargets).values([
    { memberId: m(1).id, targetDays: 4, targetMinutes: 180 }, { memberId: m(3).id, targetDays: 5, targetMinutes: 300 },
  ]);
  const workouts: [number, string, number, number][] = [
    [1, '2026-11-23', 60, 420], [1, '2026-11-25', 45, 320], [1, '2026-11-27', 70, 480], [1, '2026-11-29', 50, 360],
    [1, '2026-11-30', 60, 410], [1, '2026-12-02', 45, 330], [1, '2026-12-03', 50, 380], // this week (Mon 11-30): 3 days / 155 min
    [2, '2026-12-01', 40, 280], [3, '2026-11-30', 75, 520], [3, '2026-12-01', 60, 430], [3, '2026-12-02', 55, 390],
  ];
  await db.insert(workoutLogs).values(workouts.map(([n, date, duration, calories]) => ({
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
    const [row] = await db.insert(shiftSchedules).values({
      branchId: sp.branch.id, name: sp.name, startTime: sp.s, endTime: sp.e, breakStart: sp.bs, breakEnd: sp.be,
      isDefault: sp.def, applicableDays: [...sp.days], status: 'published', tenantId,
    }).returning({ id: shiftSchedules.id });
    shiftId[sp.key] = row.id;
  }
  const assignments: [typeof mgrTpe, string][] = [
    [mgrTpe, 'hq-am'], [front, 'hq-am'], [coachChen, 'hq-pm'], [coachLin, 'hq-pm'], [coachChen, 'hq-we'], [front, 'hq-we'],
    [mgrTxg, 'txg-am'], [coachHuang, 'txg-am'],
  ];
  await db.insert(employeeShifts).values(assignments.map(([e, key]) => ({
    employeeId: e.id, shiftScheduleId: shiftId[key], effectiveDate: key === 'hq-we' ? '2026-11-01' : '2026-01-01', tenantId,
  })));

  console.log('  ✅ 展示資料完成 (行銷活動 5、名單 12、課程/預約、問題回報 4、績效 4、薪資 12、班表 4)\n');
}
