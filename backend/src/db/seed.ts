import 'dotenv/config';
import { realpathSync } from 'node:fs';
import { runAsSystem } from '../services/audit-context.js';
import { errorForLog } from '../utils/error-log.js';
import { normalizeMemberPhone } from '../utils/phone.js';
import { localToday } from '../utils/report-dates.js';
import { db } from './index.js';
import { tenants, branches, jobTitles, users, employees, members, memberCredentials, membershipPlans, contractTemplates, contracts, payments, PLAN_TYPE } from './schema.js';
import { hash } from '@node-rs/argon2';
import { eq } from 'drizzle-orm';
import { seedDemo } from './seed-demo.js';
import { recalculateContractPayment, type DbTransaction } from '../services/contract-payment.js';

const ARGON2_OPTIONS = {
  memoryCost: 19456,
  timeCost: 2,
  outputLen: 32,
  parallelism: 1,
};

// Job-title defaults in the shape the admin app reads: { module: { create, read, update, delete } }
const ACTIONS = { c: 'create', r: 'read', u: 'update', d: 'delete' } as const;
function perms(spec: Record<string, string>) {
  return Object.fromEntries(Object.entries(spec).map(([mod, letters]) =>
    [mod, Object.fromEntries([...letters].map((l) => [ACTIONS[l as keyof typeof ACTIONS], true]))]));
}

export const jobTitleData = [
  { name: '總經理', code: 'GM', level: 100, permissions: perms({ members: 'crud', contracts: 'crud', payments: 'crud', plans: 'crud', employees: 'crud', branches: 'crud', checkin: 'crud', hr: 'crud', reports: 'r', settings: 'ru' }) },
  { name: '店長', code: 'MGR', level: 80, permissions: perms({ classes: 'r', bookings: 'cru', members: 'cru', contracts: 'cru', payments: 'cru', plans: 'r', employees: 'cru', branches: 'ru', checkin: 'cru', hr: 'cru', reports: 'r' }) },
  { name: '副店長', code: 'AMGR', level: 70, permissions: perms({ classes: 'r', bookings: 'cru', members: 'cru', contracts: 'cru', payments: 'cr', plans: 'r', employees: 'r', branches: 'r', checkin: 'cru', hr: 'r', reports: 'r' }) },
  { name: '教練主管', code: 'CMGR', level: 60, permissions: perms({ members: 'ru', contracts: 'r', employees: 'r', checkin: 'cr', hr: 'r' }) },
  { name: '資深教練', code: 'SRCOACH', level: 50, permissions: perms({ members: 'ru', contracts: 'r', checkin: 'cr' }) },
  { name: '教練', code: 'COACH', level: 40, permissions: perms({ members: 'r', checkin: 'cr' }) },
  { name: '櫃檯人員', code: 'FRONT', level: 30, permissions: perms({ branches: 'r', plans: 'r', employees: 'r', classes: 'r', bookings: 'cru', members: 'cru', contracts: 'cr', payments: 'cr', checkin: 'cru' }) },
  { name: '清潔人員', code: 'CLEAN', level: 10, permissions: perms({ checkin: 'r' }) },
];

async function seed(tx: DbTransaction) {
  // Demo data with well-known passwords (admin/admin, platform/platform123): never on a live database
  if (process.env.NODE_ENV === 'production') {
    throw new Error('拒絕在 production 執行種子資料：它會建立密碼公開的示範帳號');
  }
  console.log('🌱 開始建立種子資料...\n');

  // 1. 建立租戶
  console.log('📦 建立租戶...');
  const [tenant] = await tx.insert(tenants).values({
    name: 'Gym Nexus 健身中心',
    slug: 'gym-nexus',
    email: 'contact@gymnexus.tw',
    phone: '02-2345-6789',
    planType: 'professional',
    tenantStatus: 'active',
    settings: {
      timezone: 'Asia/Taipei',
      currency: 'TWD',
      language: 'zh-TW',
    },
  }).returning();
  console.log(`  ✅ 租戶已建立: ${tenant.name} (${tenant.id})\n`);

  // 2. 建立分店 (台北總店 + 4間分店)
  console.log('🏢 建立分店...');
  const branchData = [
    { name: 'Gym Nexus 台北總店', code: 'TPE-HQ', type: 'HEADQUARTER' as const, address: '台北市信義區信義路五段7號', phone: '02-2345-6789' },
    { name: 'Gym Nexus 台中店', code: 'TXG-01', type: 'BRANCH' as const, address: '台中市西屯區台灣大道三段251號', phone: '04-2345-6789' },
    { name: 'Gym Nexus 台南店', code: 'TNN-01', type: 'BRANCH' as const, address: '台南市中西區中山路88號', phone: '06-234-5678' },
    { name: 'Gym Nexus 高雄店', code: 'KHH-01', type: 'BRANCH' as const, address: '高雄市前鎮區中山二路260號', phone: '07-234-5678' },
    { name: 'Gym Nexus 屏東店', code: 'PIF-01', type: 'BRANCH' as const, address: '屏東縣屏東市自由路527號', phone: '08-765-4321' },
  ];

  const createdBranches = await tx.insert(branches).values(
    branchData.map(b => ({
      ...b,
      tenantId: tenant.id,
      settings: {
        openingHours: {
          weekday: '06:00-23:00',
          weekend: '08:00-22:00',
        },
      },
    }))
  ).returning();

  createdBranches.forEach(b => {
    console.log(`  ✅ ${b.name} (${b.type})`);
  });
  console.log();

  const taipeiHQ = createdBranches[0];
  const taichungBranch = createdBranches[1];

  // 3. 建立職稱
  console.log('👔 建立職稱...');
  const createdJobTitles = await tx.insert(jobTitles).values(
    jobTitleData.map(j => ({
      name: j.name,
      code: j.code,
      level: j.level,
      permissionsConfig: j.permissions,
      tenantId: tenant.id,
    }))
  ).returning();

  createdJobTitles.forEach(j => {
    console.log(`  ✅ ${j.name} (Level: ${j.level})`);
  });
  console.log();

  const gmTitle = createdJobTitles.find(j => j.name === '總經理')!;
  const managerTitle = createdJobTitles.find(j => j.name === '店長')!;
  const coachTitle = createdJobTitles.find(j => j.name === '教練')!;
  const frontDeskTitle = createdJobTitles.find(j => j.name === '櫃檯人員')!;

  // 4. 建立管理員帳號
  console.log('👤 建立管理員帳號...');
  const adminPasswordHash = await hash('admin', ARGON2_OPTIONS);

  const [adminUser] = await tx.insert(users).values({
    email: 'admin@gym.com',
    passwordHash: adminPasswordHash,
    role: 'admin',
    tenantId: tenant.id,
    isActive: true,
    emailVerified: true,
  }).returning();
  console.log(`  ✅ 管理員帳號: admin@gym.com / admin`);

  // Platform operator: only super_admin may manage tenants (/api/admin/tenants)
  await tx.insert(users).values({
    email: 'platform@gym.com',
    passwordHash: await hash('platform123', ARGON2_OPTIONS),
    role: 'super_admin',
    tenantId: null,
    isActive: true,
    emailVerified: true,
  });
  console.log(`  ✅ 平台管理員帳號: platform@gym.com / platform123\n`);

  // 5. 建立員工
  console.log('👥 建立員工...');
  const employeeData = [
    { fullName: '王大明', email: 'admin@gym.com', phone: '0912-345-678', branch: taipeiHQ, jobTitle: gmTitle, userId: adminUser.id, code: 'EMP001' },
    { fullName: '李美玲', email: 'manager.taipei@gym.com', phone: '0923-456-789', branch: taipeiHQ, jobTitle: managerTitle, code: 'EMP002' },
    { fullName: '張志豪', email: 'manager.taichung@gym.com', phone: '0934-567-890', branch: taichungBranch, jobTitle: managerTitle, code: 'EMP003' },
    { fullName: '陳建宏', email: 'coach.chen@gym.com', phone: '0945-678-901', branch: taipeiHQ, jobTitle: coachTitle, code: 'EMP004' },
    { fullName: '林小華', email: 'coach.lin@gym.com', phone: '0956-789-012', branch: taipeiHQ, jobTitle: coachTitle, code: 'EMP005' },
    { fullName: '黃雅婷', email: 'coach.huang@gym.com', phone: '0967-890-123', branch: taichungBranch, jobTitle: coachTitle, code: 'EMP006' },
    { fullName: '吳佳琪', email: 'frontdesk@gym.com', phone: '0978-901-234', branch: taipeiHQ, jobTitle: frontDeskTitle, code: 'EMP007' },
  ];

  // 為店長和教練建立登入帳號
  const managerPasswordHash = await hash('manager123', ARGON2_OPTIONS);
  const coachPasswordHash = await hash('coach123', ARGON2_OPTIONS);
  const staffPasswordHash = await hash('staff123', ARGON2_OPTIONS);

  for (const emp of employeeData) {
    let userId = emp.userId;
    const jobLevel = emp.jobTitle.level ?? 0;

    // 如果不是管理員，建立新的 user 帳號
    // Front desk (level 30) gets its own staff123 login: front desk and managers are separate accounts (decision 62)
    if (!userId && jobLevel >= 30) {
      let passwordHash = staffPasswordHash;
      if (jobLevel >= 80) passwordHash = managerPasswordHash;
      else if (jobLevel >= 40) passwordHash = coachPasswordHash;

      const [newUser] = await tx.insert(users).values({
        email: emp.email,
        passwordHash,
        role: jobLevel >= 80 ? 'manager' : 'staff',
        tenantId: tenant.id,
        isActive: true,
        emailVerified: true,
      }).returning();
      userId = newUser.id;
    }

    const [newEmployee] = await tx.insert(employees).values({
      employeeCode: emp.code,
      fullName: emp.fullName,
      email: emp.email,
      phone: emp.phone,
      branchId: emp.branch.id,
      jobTitleId: emp.jobTitle.id,
      userId: userId,
      status: 'ACTIVE',
      employmentType: 'FULL_TIME',
      hireDate: '2024-01-01',
      tenantId: tenant.id,
    }).returning({ id: employees.id });

    // Link both ways: approvals, attendance and "my" HR data read users.employee_id
    if (userId) {
      await tx.update(users).set({ employeeId: newEmployee.id }).where(eq(users.id, userId));
    }

    console.log(`  ✅ ${emp.fullName} - ${emp.jobTitle.name} @ ${emp.branch.name}`);
  }
  console.log();

  // 6. 建立會員
  console.log('🏋️ 建立會員...');
  const memberPasswordHash = await hash('member123', ARGON2_OPTIONS);

  const memberData = [
    { fullName: '趙小明', email: 'member1@example.com', phone: '0911-111-111', gender: 'MALE' as const, branch: taipeiHQ, code: 'MEM001' },
    { fullName: '錢美美', email: 'member2@example.com', phone: '0922-222-222', gender: 'FEMALE' as const, branch: taipeiHQ, code: 'MEM002' },
    { fullName: '孫大強', email: 'member3@example.com', phone: '0933-333-333', gender: 'MALE' as const, branch: taipeiHQ, code: 'MEM003' },
    { fullName: '周小芳', email: 'member4@example.com', phone: '0944-444-444', gender: 'FEMALE' as const, branch: taichungBranch, code: 'MEM004' },
    { fullName: '吳健身', email: 'member5@example.com', phone: '0955-555-555', gender: 'MALE' as const, branch: taichungBranch, code: 'MEM005' },
    { fullName: '鄭美麗', email: 'admin@gym.com', phone: '0966-666-666', gender: 'FEMALE' as const, branch: taipeiHQ, code: 'MEM006' },
  ];

  for (const mem of memberData) {
    const [member] = await tx.insert(members).values({
      memberCode: mem.code,
      fullName: mem.fullName,
      email: mem.email,
      phone: normalizeMemberPhone(mem.phone),
      gender: mem.gender,
      branchId: mem.branch.id,
      status: 'ACTIVE',
      joinDate: '2024-06-01',
      tenantId: tenant.id,
    }).returning();

    // 建立會員登入憑證
    await tx.insert(memberCredentials).values({
      memberId: member.id,
      passwordHash: memberPasswordHash,
    });

    console.log(`  ✅ ${mem.fullName} (${mem.email}) @ ${mem.branch.name}`);
  }
  console.log();

  // 7. 建立會籍方案
  console.log('📋 建立會籍方案...');
  const planData = [
    { name: '月費會員', code: 'MONTHLY', planType: 'TIME_BASED' as const, durationMonths: 1, price: '1500', description: '每月自動續約' },
    { name: '季費會員', code: 'QUARTERLY', planType: 'TIME_BASED' as const, durationMonths: 3, price: '3999', description: '一次購買三個月' },
    { name: '年費會員', code: 'YEARLY', planType: 'TIME_BASED' as const, durationMonths: 12, price: '12000', description: '年繳優惠方案' },
    { name: '10堂課程包', code: 'CLASS10', planType: 'COUNT_BASED' as const, classCounts: 10, price: '5000', description: '10堂教練課程' },
    { name: '20堂課程包', code: 'CLASS20', planType: 'COUNT_BASED' as const, classCounts: 20, price: '8800', description: '20堂教練課程，優惠價' },
  ];

  const createdPlans = await tx.insert(membershipPlans).values(
    planData.map(p => ({
      name: p.name,
      code: p.code,
      planType: p.planType,
      durationMonths: p.durationMonths,
      classCounts: p.classCounts,
      price: p.price,
      description: p.description,
      isActive: true,
      tenantId: tenant.id,
    }))
  ).returning();

  createdPlans.forEach(p => {
    console.log(`  ✅ ${p.name} - $${p.price}`);
  });
  console.log();

  const monthlyPlan = createdPlans.find(p => p.code === 'MONTHLY')!;
  const yearlyPlan = createdPlans.find(p => p.code === 'YEARLY')!;
  const class10Plan = createdPlans.find(p => p.code === 'CLASS10')!;

  // 8. 建立合約
  console.log('📝 建立合約...');

  // 取得已建立的會員
  const existingMembers = await tx.select().from(members);

  const today = new Date();
  const oneMonthAgo = new Date(today);
  oneMonthAgo.setMonth(oneMonthAgo.getMonth() - 1);
  const threeMonthsAgo = new Date(today);
  threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);
  const oneYearFromNow = new Date(today);
  oneYearFromNow.setFullYear(oneYearFromNow.getFullYear() + 1);
  const oneMonthFromNow = new Date(today);
  oneMonthFromNow.setMonth(oneMonthFromNow.getMonth() + 1);
  const sixMonthsFromNow = new Date(today);
  sixMonthsFromNow.setMonth(sixMonthsFromNow.getMonth() + 6);

  const contractData = [
    { member: existingMembers[0], plan: yearlyPlan, startDate: threeMonthsAgo, endDate: oneYearFromNow, status: 'ACTIVE' as const },
    { member: existingMembers[1], plan: monthlyPlan, startDate: oneMonthAgo, endDate: oneMonthFromNow, status: 'ACTIVE' as const },
    { member: existingMembers[2], plan: class10Plan, startDate: oneMonthAgo, endDate: sixMonthsFromNow, status: 'ACTIVE' as const, remainingCounts: 7 },
    { member: existingMembers[3], plan: yearlyPlan, startDate: threeMonthsAgo, endDate: oneYearFromNow, status: 'ACTIVE' as const },
  ];

  const templates = await tx.insert(contractTemplates).values(PLAN_TYPE.map(planType => ({
    tenantId: tenant.id, planType, version: 1, name: '示範條款，不可用於正式簽約',
    body: '示範條款，不可用於正式簽約。\n{{會員姓名}} 於 {{簽約日}} 選擇 {{分店名稱}} 的 {{方案名稱}}，金額 {{總金額}}。',
  }))).returning();
  const templateFor = (planType: string) => templates.find(t => t.planType === planType)!.id;
  const createdContracts = [];
  for (let i = 0; i < contractData.length; i++) {
    const c = contractData[i];
    const contractNo = `CON${String(i + 1).padStart(6, '0')}`;
    const endDateStr = localToday(c.endDate);
    const [contract] = await tx.insert(contracts).values({
      contractNo,
      memberId: c.member.id,
      planId: c.plan.id,
      templateId: templateFor(c.plan.planType),
      branchId: c.member.branchId!,
      status: c.status,
      startDate: localToday(c.startDate),
      originalEndDate: endDateStr,
      endDate: endDateStr,
      totalAmount: c.plan.price!,
      paidAmount: c.plan.price!,
      soldCounts: c.plan.planType === 'COUNT_BASED' ? c.plan.classCounts : null,
      remainingCounts: c.remainingCounts,
      tenantId: tenant.id,
    }).returning();
    createdContracts.push(contract);
    console.log(`  ✅ ${contractNo} - ${c.member.fullName} (${c.plan.name})`);
  }
  console.log();

  // 9. 建立付款記錄
  console.log('💰 建立付款記錄...');

  const paymentData = [
    { contract: createdContracts[0], amount: '12000', date: threeMonthsAgo, method: 'CREDIT_CARD' as const },
    { contract: createdContracts[1], amount: '1500', date: oneMonthAgo, method: 'CASH' as const },
    { contract: createdContracts[2], amount: '5000', date: oneMonthAgo, method: 'BANK_TRANSFER' as const },
    { contract: createdContracts[3], amount: '12000', date: threeMonthsAgo, method: 'CREDIT_CARD' as const },
    // 本月的額外收入
    { contract: createdContracts[1], amount: '1500', date: today, method: 'CASH' as const },
  ];

  for (let i = 0; i < paymentData.length; i++) {
    const p = paymentData[i];
    await tx.insert(payments).values({
      memberId: p.contract.memberId,
      contractId: p.contract.id,
      branchId: p.contract.branchId,
      amount: p.amount,
      type: 'INCOME',
      paymentMethod: p.method,
      paymentDate: p.date,
      tenantId: tenant.id,
    });
    console.log(`  ✅ $${p.amount} - ${p.method}`);
  }
  console.log();

  await seedDemo(tx, tenant.id, templateFor);

  // Seed inserts payments directly; derive each contract's paid amount and status the way the app does
  const allContracts = await tx.select({ id: contracts.id }).from(contracts).where(eq(contracts.tenantId, tenant.id));
  for (const c of allContracts) await recalculateContractPayment(tx, c.id, tenant.id);

  // 總結
  console.log('═'.repeat(50));
  console.log('🎉 種子資料建立完成！\n');
  console.log('📊 資料統計：');
  console.log('─'.repeat(50));
  console.log(`  👥 會員: ${existingMembers.length} 人 (全部 ACTIVE)`);
  console.log(`  📝 合約: ${createdContracts.length} 份 (全部 ACTIVE)`);
  console.log(`  💰 付款: ${paymentData.length} 筆`);
  console.log(`  📋 方案: ${createdPlans.length} 種`);
  console.log();
  console.log('📋 登入帳號一覽：');
  console.log('─'.repeat(50));
  console.log('【Admin Web - 管理後台】');
  console.log('  👑 總經理: admin@gym.com / admin');
  console.log('  🛰  平台管理員（租戶管理）: platform@gym.com / platform123');
  console.log('  🏪 台北店長: manager.taipei@gym.com / manager123');
  console.log('  🏪 台中店長: manager.taichung@gym.com / manager123');
  console.log('  💪 教練: coach.chen@gym.com / coach123');
  console.log('  🛎️ 櫃檯: frontdesk@gym.com / staff123');
  console.log();
  console.log('【Member App - 會員 App】');
  console.log('  🏋️ 會員: member1@example.com / member123');
  console.log('  🏋️ 會員: admin@gym.com / member123');
  console.log();
  console.log('【Coach App - 教練 App】');
  console.log('  💪 教練: coach.chen@gym.com / coach123');
  console.log('  💪 教練: coach.lin@gym.com / coach123');
  console.log('═'.repeat(50));
}

if (process.argv[1] && import.meta.filename === realpathSync(process.argv[1])) {
  runAsSystem('seed', () => db.transaction(seed))
    .then(() => {
      console.log('\n✅ Seed 完成');
      process.exit(0);
    })
    .catch((error) => {
      console.error('\n❌ Seed 失敗:', errorForLog(error));
      process.exit(1);
    });
}
