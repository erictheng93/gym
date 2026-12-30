import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { hash } from '@node-rs/argon2';
import { createStaffSession } from '../src/auth/staff-session.js';
import app from '../src/app.js';
import { db, tenants, branches, employees, jobTitles, users, sessions, members, membershipPlans, contracts, contractLogs, files, payments, checkIns, leads, campaigns, coupons, couponUsages, salaryRecords, performanceReviews } from '../src/db/index.js';
import { addDays, localToday } from '../src/utils/report-dates.js';

// War room + member analytics (/api/admin/dashboard|analytics|reports).
// Own tenant W (two branches) with fixed figures, and a foreign tenant X whose
// data must never show up. Days are Taiwan days, as in the routes.

const today = localToday();
const yesterday = addDays(today, -1);
const year = Number(today.slice(0, 4));
const at = (day: string, time: string) => new Date(`${day}T${time}:00+08:00`);

const id = () => randomUUID();
const W = id();
const W1 = id();
const W2 = id();
const X = id();
const X1 = id();
const ADMIN = id();
const COACH = id();
const STAFF = id();
const MANAGER = id();
const MANAGER_EMPLOYEE = id();
const MANAGER_TITLE = id();
const OTHER_EMPLOYEE = id();
const OTHER_REVIEW = id();
const OTHER_SALARY = id();
const PLAN_TIME = id();
const PLAN_COUNT = id();
const PLAN_X = id();
const M1 = id();
const M2 = id();
const M3 = id();
const MX = id();
const C1 = id();
const C2 = id();
const C3 = id();
const C4 = id();
const C5 = id();
const CX = id();
const suffix = W.slice(0, 8);
const PASSWORD = 'WarRoomPass123!';

const tenantIds = [W, X];
const branchIds = [W1, W2, X1];
const userIds = [ADMIN, COACH, STAFF, MANAGER];
const memberIds = [M1, M2, M3, MX];

async function login(email: string) {
  const res = await app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const data = await res.json();
  if (!data.success) throw new Error(`login failed: ${JSON.stringify(data)}`);
  return data.data.token as string;
}

let adminToken: string;
let coachToken: string;
let staffToken: string;
let managerToken: string;

const get = (path: string, token = adminToken) =>
  app.request(path, { headers: { Authorization: `Bearer ${token}` } });
const getJson = async (path: string, token = adminToken) => {
  const res = await get(path, token);
  expect(res.status).toBe(200);
  return res.json();
};

beforeAll(async () => {
  await db.insert(tenants).values([
    { id: W, name: 'War Room Gym', slug: `war-room-${suffix}`, email: `w-${suffix}@test.test` },
    { id: X, name: 'Other Gym', slug: `war-room-x-${suffix}`, email: `x-${suffix}@test.test` },
  ]);
  await db.insert(branches).values([
    { id: W1, name: 'W 台北店', code: 'W1', tenantId: W },
    { id: W2, name: 'W 台中店', code: 'W2', tenantId: W },
    { id: X1, name: 'X 店', code: 'X1', tenantId: X },
  ]);
  const passwordHash = await hash(PASSWORD);
  await db.insert(users).values([
    { id: ADMIN, email: `wr-admin-${suffix}@test.test`, passwordHash, role: 'admin', tenantId: W, isActive: true, emailVerified: true },
    { id: COACH, email: `wr-coach-${suffix}@test.test`, passwordHash, role: 'coach', tenantId: W, isActive: true, emailVerified: true },
    { id: STAFF, email: `wr-staff-${suffix}@test.test`, passwordHash, role: 'staff', tenantId: W, isActive: true, emailVerified: true },
    { id: MANAGER, email: `wr-manager-${suffix}@test.test`, passwordHash, role: 'manager', tenantId: W, isActive: true, emailVerified: true },
  ]);
  await db.insert(jobTitles).values({
    id: MANAGER_TITLE, name: '店長', code: 'MANAGER', tenantId: W,
    permissionsConfig: {
      members: { read: true, create: true, update: true }, contracts: { read: true, create: true, update: true }, payments: { read: true },
      employees: { read: true }, hr: { read: true, update: true }, reports: { read: true }, checkin: { read: true },
    },
  });
  await db.insert(employees).values({
    id: MANAGER_EMPLOYEE, fullName: '測試店長', employeeCode: `mgr-${suffix}`, branchId: W1,
    tenantId: W, jobTitleId: MANAGER_TITLE, employmentType: 'FULL_TIME', hireDate: localToday(), userId: MANAGER,
  });
  await db.update(users).set({ employeeId: MANAGER_EMPLOYEE }).where(eq(users.id, MANAGER));
  await db.insert(employees).values({
    id: OTHER_EMPLOYEE, fullName: '他店員工', employeeCode: `other-${suffix}`, branchId: W2,
    tenantId: W, jobTitleId: MANAGER_TITLE, employmentType: 'FULL_TIME', hireDate: today,
  });
  await db.insert(salaryRecords).values({ id: OTHER_SALARY, employeeId: OTHER_EMPLOYEE,
    branchId: W2, tenantId: W, period: today.slice(0, 7), baseSalary: '30000', netSalary: '30000' });
  await db.insert(performanceReviews).values({ id: OTHER_REVIEW, employeeId: OTHER_EMPLOYEE, tenantId: W, reviewPeriod: today.slice(0, 7) });
  await db.insert(membershipPlans).values([
    { id: PLAN_TIME, name: '月費方案', code: `T${suffix}`, planType: 'TIME_BASED', durationMonths: 1, price: '1000', tenantId: W },
    { id: PLAN_COUNT, name: '堂數方案', code: `C${suffix}`, planType: 'COUNT_BASED', classCounts: 10, price: '2000', tenantId: W },
    { id: PLAN_X, name: 'X 方案', code: `X${suffix}`, planType: 'TIME_BASED', durationMonths: 1, price: '9999', tenantId: X },
  ]);
  await db.insert(members).values([
    { id: M1, fullName: '王小明', phone: '0911000001', memberCode: `W1${suffix}`, branchId: W1, tenantId: W, status: 'ACTIVE', gender: 'MALE', birthday: `${year - 30}-01-01`, joinDate: today },
    { id: M2, fullName: '陳小華', phone: '0911000002', memberCode: `W2${suffix}`, branchId: W1, tenantId: W, status: 'SUSPENDED', gender: 'FEMALE', joinDate: addDays(today, -10) },
    { id: M3, fullName: '林小美', phone: '0911000003', memberCode: `W3${suffix}`, branchId: W2, tenantId: W, status: 'ACTIVE', gender: 'FEMALE', birthday: `${year - 20}-06-15`, joinDate: addDays(today, -40) },
    { id: MX, fullName: '外部會員', phone: '0911000099', memberCode: `WX${suffix}`, branchId: X1, tenantId: X, status: 'ACTIVE', gender: 'MALE', joinDate: today },
  ]);
  const contract = (cid: string, no: string, memberId: string, planId: string, branchId: string, tenantId: string,
    status: 'ACTIVE' | 'EXPIRED', startDate: string, endDate: string, totalAmount: string) => ({
    id: cid, contractNo: `${no}-${suffix}`, memberId, planId, branchId, tenantId, status, startDate,
    originalEndDate: endDate, endDate, totalAmount, paidAmount: totalAmount, paymentStatus: 'PAID' as const, termsAccepted: true,
  });
  await db.insert(contracts).values([
    contract(C1, 'WR1', M1, PLAN_TIME, W1, W, 'ACTIVE', today, addDays(today, 3), '1000'), // URGENT
    contract(C2, 'WR2', M3, PLAN_COUNT, W2, W, 'ACTIVE', addDays(today, -40), addDays(today, 20), '2000'), // SOON
    contract(C3, 'WR3', M2, PLAN_TIME, W1, W, 'EXPIRED', addDays(today, -35), addDays(today, -5), '500'), // churned
    contract(C4, 'WR4', M1, PLAN_TIME, W1, W, 'ACTIVE', today, addDays(today, 60), '1500'), // UPCOMING
    contract(C5, 'WR5', M1, PLAN_TIME, W1, W, 'EXPIRED', addDays(today, -32), addDays(today, -2), '700'), // renewed by C1
    contract(CX, 'WRX', MX, PLAN_X, X1, X, 'ACTIVE', today, addDays(today, 2), '9999'),
  ]);
  const payment = (memberId: string, contractId: string, branchId: string, tenantId: string, amount: string,
    paymentMethod: 'CASH' | 'CREDIT_CARD', paymentDate: Date, extra: Partial<typeof payments.$inferInsert> = {}) =>
    ({ memberId, contractId, branchId, tenantId, amount, paymentMethod, paymentDate, ...extra });
  await db.insert(payments).values([
    payment(M1, C1, W1, W, '1000', 'CASH', at(today, '10:00')),
    payment(M3, C2, W2, W, '500', 'CREDIT_CARD', at(today, '11:00')),
    payment(M1, C1, W1, W, '300', 'CASH', at(today, '12:00'), { status: 'PENDING' }),
    payment(M1, C1, W1, W, '200', 'CASH', at(today, '13:00'), { type: 'REFUND' }),
    payment(M2, C3, W1, W, '800', 'CASH', at(yesterday, '12:00')),
    payment(MX, CX, X1, X, '9999', 'CASH', at(today, '10:00')),
  ]);
  await db.insert(checkIns).values([
    { memberId: M1, branchId: W1, checkInTime: at(today, '07:15'), checkInMethod: 'QR_CODE' },
    { memberId: M3, branchId: W2, checkInTime: at(today, '07:40'), checkInMethod: 'MANUAL' },
    { memberId: M1, branchId: W1, checkInTime: at(today, '18:05'), checkInMethod: 'QR_CODE' },
    { memberId: M2, branchId: W1, checkInTime: at(yesterday, '07:10'), checkInMethod: 'CARD' },
    { memberId: MX, branchId: X1, checkInTime: at(today, '07:00'), checkInMethod: 'QR_CODE' },
  ]);

  adminToken = await login(`wr-admin-${suffix}@test.test`);
  coachToken = (await createStaffSession({ id: COACH, tenantId: null, tokenVersion: 0 }))!.token;
  staffToken = await login(`wr-staff-${suffix}@test.test`);
  managerToken = await login(`wr-manager-${suffix}@test.test`);
});

afterAll(async () => {
  await db.delete(checkIns).where(inArray(checkIns.memberId, memberIds));
  await db.delete(payments).where(inArray(payments.memberId, memberIds));
  await db.delete(contracts).where(inArray(contracts.memberId, memberIds));
  await db.delete(members).where(inArray(members.id, memberIds));
  await db.delete(membershipPlans).where(inArray(membershipPlans.tenantId, tenantIds));
  await db.delete(sessions).where(inArray(sessions.userId, userIds));
  await db.update(users).set({ employeeId: null }).where(eq(users.id, MANAGER));
  await db.delete(employees).where(inArray(employees.id, [MANAGER_EMPLOYEE, OTHER_EMPLOYEE]));
  await db.delete(jobTitles).where(eq(jobTitles.id, MANAGER_TITLE));
  await db.delete(users).where(inArray(users.id, userIds));
  await db.delete(branches).where(inArray(branches.id, branchIds));
  await db.delete(tenants).where(inArray(tenants.id, tenantIds));
});

const ENDPOINTS = [
  '/api/admin/dashboard/kpis',
  '/api/admin/dashboard/live',
  '/api/admin/dashboard/contract-alerts',
  '/api/admin/dashboard/revenue-targets',
  '/api/admin/dashboard/export?type=kpis&format=json',
  '/api/admin/analytics/member-demographics',
  '/api/admin/analytics/contract-analytics',
  '/api/admin/analytics/revenue-breakdown',
  '/api/admin/analytics/checkin-heatmap',
  '/api/admin/reports/member-growth',
];

describe('access', () => {
  it.each(ENDPOINTS)('%s requires a session', async (path) => {
    expect((await app.request(path)).status).toBe(401);
  });

  it.each(ENDPOINTS)('%s is closed to coach and staff', async (path) => {
    expect((await get(path, coachToken)).status).toBe(401);
    expect((await get(path, staffToken)).status).toBe(403);
  });

  it.each(ENDPOINTS)('%s is open to manager and admin', async (path) => {
    expect((await get(path, managerToken)).status).toBe(200);
    expect((await get(path, adminToken)).status).toBe(200);
  });

  it('limits the manager to their own branch across dashboard, members, contracts and payments', async () => {
    const k = await getJson('/api/admin/dashboard/kpis?period=today', managerToken);
    expect(k.revenue.today).toBe(1000);
    expect(k.revenue.by_branch).toHaveLength(1);
    expect((await get(`/api/members/${M3}`, managerToken)).status).toBe(404);
    expect((await get(`/api/contracts/${C2}`, managerToken)).status).toBe(404);
    const patch = await app.request(`/api/members/${M3}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${managerToken}`, 'Content-Type': 'application/json', 'X-Branch-Id': W2 },
      body: JSON.stringify({ fullName: '跨店改名' }),
    });
    expect(patch.status).toBe(404);
    expect((await get('/api/payments', coachToken)).status).toBe(401);
    expect((await get('/api/contracts', coachToken)).status).toBe(401);
  });
});

it('lets the manager read and adjust a local colleague’s pay and protects other branches', async () => {
  const [local] = await db.insert(employees).values({
    fullName: '同店員工', employeeCode: `local-${suffix}`, tenantId: W, branchId: W1,
    jobTitleId: MANAGER_TITLE, employmentType: 'FULL_TIME', hireDate: today, basicSalary: '34000',
  }).returning({ id: employees.id });
  const [pay] = await db.insert(salaryRecords).values({ employeeId: local!.id, tenantId: W,
    branchId: W1, period: today.slice(0, 7), baseSalary: '34000', netSalary: '34000' }).returning({ id: salaryRecords.id });
  try {
    expect(Number((await getJson(`/api/employees/${local!.id}`, managerToken)).data.basicSalary)).toBe(34000);
    expect((await get(`/api/employees/${OTHER_EMPLOYEE}`, managerToken)).status).toBe(404);
    expect((await get(`/api/payroll/salary-records/${pay!.id}`, managerToken)).status).toBe(200);
    expect((await get(`/api/payroll/salary-records/${OTHER_SALARY}`, managerToken)).status).toBe(404);
    const adjust = (id: string) => app.request(`/api/payroll/salary-records/${id}`, { method: 'PATCH',
      headers: { Authorization: `Bearer ${managerToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ bonus: 20 }) });
    expect((await adjust(pay!.id)).status).toBe(200);
    expect((await adjust(OTHER_SALARY)).status).toBe(404);
  } finally {
    await db.delete(salaryRecords).where(eq(salaryRecords.id, pay!.id));
    await db.delete(employees).where(eq(employees.id, local!.id));
  }
});

it('limits marketing leads and campaign results to the employee branch and denies exports', async () => {
  const [own, other] = await db.insert(campaigns).values([W1, W2].map(branchId =>
    ({ branchId, name: branchId, startDate: today, endDate: today, tenantId: W }))).returning({ id: campaigns.id });
  const [first, second] = await db.insert(leads).values([
    { branchId: W1, campaignId: own!.id, assignedToId: OTHER_EMPLOYEE, fullName: 'Local lead' },
    { branchId: W2, campaignId: own!.id, fullName: 'Other branch lead' },
  ]).returning({ id: leads.id });
  const [coupon] = await db.insert(coupons).values({ tenantId: W, code: suffix, name: '共用優惠',
    discountType: 'FIXED', discountValue: '10', validFrom: today, validUntil: today }).returning({ id: coupons.id });
  await db.insert(couponUsages).values([
    { couponId: coupon!.id, contractId: C1, memberId: M1, discountAmount: '10' },
    { couponId: coupon!.id, contractId: C2, memberId: M3, discountAmount: '20' },
  ]);
  await db.update(users).set({ role: 'marketing' }).where(eq(users.id, MANAGER));
  try {
    const headers = { Authorization: `Bearer ${managerToken}`, 'Content-Type': 'application/json', 'X-Branch-Id': W2 };
    expect((await getJson(`/api/leads/${first!.id}`, managerToken)).data.assignedTo).toBeNull();
    expect((await app.request(`/api/leads/${second!.id}`, { method: 'DELETE', headers })).status).toBe(403);
    expect((await app.request(`/api/leads/${first!.id}`, { method: 'PATCH', headers, body: JSON.stringify({ branchId: W2 }) })).status).toBe(403);
    const exportRes = await app.request('/api/leads/export', { headers });
    expect(exportRes.status).toBe(403);
    expect((await get(`/api/campaigns/${other!.id}/results`, managerToken)).status).toBe(404);
    const result = await getJson(`/api/campaigns/${own!.id}/results`, managerToken);
    expect(result.data.leads).toBe(1);
    const list = await getJson('/api/coupons', managerToken);
    expect(list.data.find((c: { id: string }) => c.id === coupon!.id)?.usageCount).toBe(1);
    const detail = await getJson(`/api/coupons/${coupon!.id}`, managerToken);
    expect(detail.data.stats).toEqual({ totalUsage: 1, totalDiscount: 10 });
    expect((await get(`/api/members?branchId=${W2}`, managerToken)).status).toBe(403);
  } finally {
    await db.update(users).set({ role: 'manager' }).where(eq(users.id, MANAGER));
    await db.delete(coupons).where(eq(coupons.id, coupon!.id));
    await db.delete(leads).where(inArray(leads.id, [first!.id, second!.id]));
    await db.delete(campaigns).where(inArray(campaigns.id, [own!.id, other!.id]));
  }
});

it('scopes live counters to the requested tenant branch', async () => {
  expect(await getJson(`/api/admin/dashboard/live?branch_id=${W2}`)).toMatchObject({ today_checkins: 1, today_revenue: 500 });
  expect(await getJson(`/api/admin/dashboard/live?branch_id=${X1}`)).toMatchObject({ today_checkins: 0, today_revenue: 0 });
});

describe('GET /api/admin/dashboard/kpis', () => {
  it("computes today's KPIs from this tenant's data only", async () => {
    const k = await getJson('/api/admin/dashboard/kpis?period=today');

    expect(k.period).toEqual({ type: 'today', start_date: today, end_date: today });
    // COMPLETED INCOME only: the PENDING 300 and the 200 refund are left out, tenant X's 9999 too
    expect(k.revenue.today).toBe(1500);
    expect(k.revenue.period).toBe(1500);
    expect(k.revenue.transactions).toEqual({ today: 2, period: 2 });
    expect(k.revenue.change).toBe(87.5); // vs yesterday's 800
    expect(k.revenue.mtd).toBe(yesterday.slice(0, 7) === today.slice(0, 7) ? 2300 : 1500);
    expect(k.revenue.ytd).toBe(yesterday.slice(0, 4) === today.slice(0, 4) ? 2300 : 1500);
    expect(k.revenue.by_payment_method).toEqual([
      { payment_method: 'CASH', amount: 1000, count: 1 },
      { payment_method: 'CREDIT_CARD', amount: 500, count: 1 },
    ]);
    expect(k.revenue.by_branch).toEqual(expect.arrayContaining([
      { branch_id: W1, branch_name: 'W 台北店', revenue: 1000, transactions: 1 },
      { branch_id: W2, branch_name: 'W 台中店', revenue: 500, transactions: 1 },
    ]));
    expect(k.revenue.by_branch).toHaveLength(2);

    expect(k.members).toMatchObject({
      total: 3, active: 2, new: 1, active_rate: 66.7, by_gender: { male: 1, female: 2 },
      by_age: [{ age_group: '18-24', count: 1 }, { age_group: '25-34', count: 1 }, { age_group: 'UNKNOWN', count: 1 }],
    });
    expect(k.members.by_branch).toEqual(expect.arrayContaining([
      { branch_id: W1, branch_name: 'W 台北店', total: 2, active: 1 },
      { branch_id: W2, branch_name: 'W 台中店', total: 1, active: 1 },
    ]));

    expect(k.contracts).toMatchObject({ active: 3, expiring_7: 1, expiring_30: 2, expiring_90: 3 });
    expect(k.contracts.by_type).toEqual([
      { contract_type: 'TIME_BASED', plan_name: '月費方案', count: 2, total_value: 2500 },
      { contract_type: 'COUNT_BASED', plan_name: '堂數方案', count: 1, total_value: 2000 },
    ]);

    expect(k.operations.today_checkins).toBe(3);
    expect(k.operations.period_checkins).toBe(3);
    expect(k.operations.peak_hour).toBe(7);
    expect(k.operations.hourly_distribution[7]).toBe(2);
    expect(k.operations.hourly_distribution[18]).toBe(1);
    expect(k.operations.by_branch).toEqual(expect.arrayContaining([
      { branch_id: W1, branch_name: 'W 台北店', today_checkins: 2, period_checkins: 2 },
      { branch_id: W2, branch_name: 'W 台中店', today_checkins: 1, period_checkins: 1 },
    ]));
  });

  it('counts the previous days in a longer period', async () => {
    const k = await getJson('/api/admin/dashboard/kpis?period=year');
    const sameYear = yesterday.slice(0, 4) === today.slice(0, 4);
    expect(k.period.start_date).toBe(`${year}-01-01`);
    expect(k.revenue.period).toBe(sameYear ? 2300 : 1500);
    expect(k.operations.period_checkins).toBe(sameYear ? 4 : 3);
    expect(k.operations.today_checkins).toBe(3);
  });

  it('narrows to one branch with branch_id', async () => {
    const k = await getJson(`/api/admin/dashboard/kpis?period=today&branch_id=${W2}`);
    expect(k.revenue.today).toBe(500);
    expect(k.members.total).toBe(1);
    expect(k.contracts.active).toBe(1);
    expect(k.operations.today_checkins).toBe(1);
    expect(k.revenue.by_branch.map((b: { branch_id: string }) => b.branch_id)).toEqual([W2]);
  });

  it("returns empty figures for another tenant's branch", async () => {
    const k = await getJson(`/api/admin/dashboard/kpis?period=today&branch_id=${X1}`);
    expect(k.revenue.today).toBe(0);
    expect(k.members.total).toBe(0);
    expect(k.contracts.active).toBe(0);
    expect(k.operations.today_checkins).toBe(0);
    expect(k.revenue.by_branch).toEqual([]);
  });

  it('rejects an unknown period', async () => {
    expect((await get('/api/admin/dashboard/kpis?period=decade')).status).toBe(400);
  });
});

describe('GET /api/admin/dashboard/contract-alerts', () => {
  it('lists ACTIVE contracts ending within days_ahead, soonest first', async () => {
    const a = await getJson('/api/admin/dashboard/contract-alerts');
    expect(a.summary).toEqual({ total: 2, urgent: 1, soon: 1, upcoming: 0 });
    expect(a.alerts).toEqual([
      expect.objectContaining({ contract_id: C1, days_until_expiry: 3, member_name: '王小明', member_phone: '0911000001', plan_name: '月費方案', plan_type: 'TIME_BASED', branch_name: 'W 台北店', urgency: 'URGENT' }),
      expect.objectContaining({ contract_id: C2, days_until_expiry: 20, urgency: 'SOON' }),
    ]);
    expect(a.grouped.urgent).toHaveLength(1);
    expect(a.grouped.soon).toHaveLength(1);
  });

  it('counts the summary before applying the limit', async () => {
    const a = await getJson('/api/admin/dashboard/contract-alerts?days_ahead=90&limit=1');
    expect(a.summary).toEqual({ total: 3, urgent: 1, soon: 1, upcoming: 1 });
    expect(a.alerts).toHaveLength(1);
  });
});

describe('GET /api/admin/dashboard/export', () => {
  it('downloads the KPIs as JSON', async () => {
    const res = await get('/api/admin/dashboard/export?type=kpis&format=json&days=1');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="kpis-${today}.json"`);
    const body = await res.json();
    expect(body.revenue.period).toBe(1500);
    expect(body.members.total).toBe(3);
  });

  it("exports this tenant's completed payments as CSV", async () => {
    const res = await get('/api/admin/dashboard/export?type=revenue&format=csv&days=1');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    const csv = await res.text();
    const lines = csv.trim().split('\r\n');
    expect(lines).toHaveLength(3); // header + 1000 + 500
    expect(csv).toContain('王小明');
    expect(csv).not.toContain('9999');
    expect(csv).not.toContain('外部會員');
  });

  it('exports check-ins with their local time', async () => {
    const res = await get('/api/admin/dashboard/export?type=checkins&format=json&days=1');
    const body = await res.json();
    expect(body.data.map((r: { time: string }) => r.time)).toEqual(['07:15', '07:40', '18:05']);
  });

  it('rejects an unknown export type', async () => {
    expect((await get('/api/admin/dashboard/export?type=payroll')).status).toBe(400);
  });

  it('exports the calendar period the dashboard shows, not a rolling window', async () => {
    // period=today: only today's payments, even though days (default 30) would add yesterday's 800
    const res = await get('/api/admin/dashboard/export?type=revenue&format=json&period=today');
    const body = await res.json();
    expect(body.start_date).toBe(today);
    expect(body.data.map((r: { amount: number }) => r.amount).sort()).toEqual([1000, 500].sort());
    const kpis = await (await get('/api/admin/dashboard/export?type=kpis&format=json&period=today')).json();
    expect(kpis.period.type).toBe('today');
  });

  it('rejects an unknown period', async () => {
    expect((await get('/api/admin/dashboard/export?type=revenue&period=quarter')).status).toBe(400);
  });
});

describe('GET /api/admin/analytics/*', () => {
  it('member-demographics: status, gender and age of the current members', async () => {
    const { data } = await getJson('/api/admin/analytics/member-demographics?days=30');
    expect(data.status_distribution).toEqual([{ status: 'ACTIVE', count: 2 }, { status: 'SUSPENDED', count: 1 }]);
    expect(data.gender_distribution).toEqual([{ gender: 'FEMALE', count: 2 }, { gender: 'MALE', count: 1 }]);
    expect(data.age_distribution).toEqual([
      { age_group: '18-24', count: 1 }, { age_group: '25-34', count: 1 }, { age_group: 'UNKNOWN', count: 1 },
    ]);
  });

  it('contract-analytics: contracts sold in the window and the renewal rate', async () => {
    const { data } = await getJson('/api/admin/analytics/contract-analytics?days=30');
    expect(data.total_contracts).toBe(5);
    expect(data.total_value).toBe(5700);
    expect(data.type_distribution).toEqual([
      { contract_type: 'TIME_BASED', count: 4, total_value: 3700, percentage: 80 },
      { contract_type: 'COUNT_BASED', count: 1, total_value: 2000, percentage: 20 },
    ]);
    expect(data.plan_stats[0]).toMatchObject({ plan_id: PLAN_TIME, plan_name: '月費方案', contract_count: 4 });
    // C3 and C5 ended in the window; only C5's member signed a later contract
    expect(data.renewal_rate).toBe(50);
  });

  it('revenue-breakdown: completed income by month and method', async () => {
    const { data } = await getJson('/api/admin/analytics/revenue-breakdown?days=30');
    expect(data.total_revenue).toBe(2300);
    expect(data.by_method).toEqual([
      { payment_method: 'CASH', amount: 1800, count: 2 },
      { payment_method: 'CREDIT_CARD', amount: 500, count: 1 },
    ]);
    expect(data.by_month.reduce((s: number, m: { revenue: number }) => s + m.revenue, 0)).toBe(2300);
  });

  it('checkin-heatmap: 7 x 24 counts by local weekday and hour', async () => {
    const { data } = await getJson('/api/admin/analytics/checkin-heatmap?weeks=1');
    const dow = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
    expect(data.heatmap).toHaveLength(7);
    expect(data.heatmap[0]).toHaveLength(24);
    expect(data.heatmap[dow(today)][7]).toBe(2);
    expect(data.heatmap[dow(today)][18]).toBe(1);
    expect(data.heatmap[dow(yesterday)][7]).toBe(1);
    const total = data.heatmap.flat().reduce((s: number, n: number) => s + n, 0);
    expect(total).toBe(4);
  });
});

describe('GET /api/admin/reports/member-growth', () => {
  it('cumulates members per day from the total before the window', async () => {
    const { data } = await getJson('/api/admin/reports/member-growth?days=30');
    expect(data.growth).toHaveLength(30);
    expect(data.growth[0].total).toBe(1); // M3 joined 40 days ago
    expect(data.growth.at(-1)).toEqual({ date: today, newMembers: 1, new_members: 1, total: 3 });
    expect(data.newMembers).toBe(2);
    expect(data.totalMembers).toBe(3);
    expect(data.growthRate).toBe(200);
    // M2's contract expired and M2 holds no other; M1 still has active ones
    expect(data.churnedMembers).toBe(1);
  });

  it('rejects a malformed days value', async () => {
    expect((await get('/api/admin/reports/member-growth?days=abc')).status).toBe(400);
  });
});

it.each([
  [`/api/members/${M3}`, { fullName: '測試更名' }],
  [`/api/contracts/${C2}`, { notes: '修改合約' }],
  [`/api/payroll/salary-records/${OTHER_SALARY}`, { bonus: 10 }],
  [`/api/performance/reviews/${OTHER_REVIEW}`, { score: 10 }],
] as const)('protects same-tenant records from another branch manager at %s', async (path, changes) => {
  const before = await getJson(path);
  const headers = { Authorization: `Bearer ${managerToken}`, 'X-Branch-Id': W2, 'Content-Type': 'application/json' };
  // The manager holds the module permission, so only the branch rule can answer "not found"
  expect((await app.request(path, { headers })).status).toBe(404);
  expect((await app.request(path, { method: 'PATCH', headers, body: JSON.stringify(changes) })).status).toBe(404);
  expect(await getJson(path)).toEqual(before);
});

it.each([
  ['POST', '/api/members', { branchId: W2, fullName: '分店測試', phone: '0921123123' }],
  ['PATCH', `/api/members/${M1}`, { branchId: W2 }],
  ['POST', '/api/contracts', { branchId: W2, memberId: M1, planId: PLAN_TIME, totalAmount: 1000, startDate: today }],
] as const)('rejects a manager assigning another branch on %s %s', async (method, path, data) => {
  const headers = { Authorization: `Bearer ${managerToken}`, 'X-Branch-Id': W2, 'Content-Type': 'application/json' };
  const response = await app.request(path, { method, headers, body: JSON.stringify(data) });
  expect([response.status, (await response.json()).error]).toEqual([403, '無法存取此分店']);
});

it('applies the manager branch to documents, reports, exports and contract history', async () => {
  const headers = { Authorization: `Bearer ${managerToken}`, 'X-Branch-Id': W2 };
  const request = (path: string) => app.request('/api/' + path, { headers });
  const [foreignPayment] = await db.select({ id: payments.id }).from(payments).where(eq(payments.contractId, C2));
  const [log] = await db.insert(contractLogs).values({ contractId: C2, logType: 'EXTEND', branchId: W2, tenantId: W }).returning();
  try {
    for (const path of [
      `pdf/contracts/${C2}/pdf`, `pdf/invoices/${foreignPayment.id}/pdf`,
      `contract-logs/${log.id}`, `contract-logs/contract/${C2}`,
    ]) expect((await request(path)).status, path).toBe(404);
    for (const path of [
      `reports/revenue?branch_id=${W2}`, `reports/revenue/export?branchId=${W2}`,
      `contracts/export?branchId=${W2}`, `members/export?branchId=${W2}`,
    ]) expect((await request(path)).status, path).toBe(403);
    for (const path of ['reports/contract-expiry', 'reports/contract-expiry/export', 'members/export', 'contracts/export']) {
      const response = await request(path);
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body, path).toContain('王小明');
      expect(body, path).not.toContain('林小美');
    }
    expect((await (await request('contract-logs')).json()).data.map((r: { id: string }) => r.id)).not.toContain(log.id);

    await db.update(members).set({ branchId: W2 }).where(eq(members.id, M1));
    expect((await request(`pdf/contracts/${C1}/pdf`)).status).toBe(404);
    for (const path of ['reports/contract-expiry', 'reports/contract-expiry/export', 'contracts/export', `contracts/${C1}`, 'payments', 'payments/export',
      'admin/dashboard/contract-alerts', 'admin/dashboard/export?type=revenue&format=json']) {
      const response = await request(path);
      expect(response.status).toBe(200);
      expect(await response.text(), path).not.toContain('王小明');
    }
    // Decision 64: the visited branch's check-in list names a member whose own branch is another
    expect(await (await request('check-ins')).text()).toContain('王小明');
    expect(await (await request('dashboard/recent-activities')).text()).toContain('王小明');
  } finally {
    await db.update(members).set({ branchId: W1 }).where(eq(members.id, M1));
    await db.delete(contractLogs).where(eq(contractLogs.id, log.id));
  }
});

it('scopes file lists, storage totals, downloads and mutations to the owning branch', async () => {
  const ids = [id(), id(), id()];
  await db.insert(files).values([W1, W2, null].map((branchId, i) => ({
    id: ids[i], branchId, tenantId: W, filename: 'branch-test', storageKey: ids[i]!, size: 4,
  })));
  const headers = { Authorization: `Bearer ${managerToken}`, 'X-Branch-Id': W2, 'Content-Type': 'application/json' };
  try {
    const listed = await (await app.request('/api/files', { headers })).json();
    expect(listed.data.map((f: { id: string }) => f.id)).toEqual([ids[0]]);
    expect((await getJson('/api/files/stats', managerToken)).data.totalSizeBytes).toBe(4);
    for (const fileId of ids.slice(1)) {
      const path = `/api/files/${fileId}`;
      expect((await get(path)).status).toBe(200);
      expect((await app.request(path, { headers })).status).toBe(404);
      expect((await app.request(path + '/download', { headers })).status).toBe(404);
      expect((await app.request(path, { headers, method: 'PATCH', body: JSON.stringify({ title: 'changed' }) })).status).toBe(404);
      expect((await app.request(path, { headers, method: 'DELETE' })).status).toBe(404);
    }
  } finally {
    await db.delete(files).where(inArray(files.id, ids));
  }
});

it.each([{ targetMemberId: M3 }, { targetEmployeeId: OTHER_EMPLOYEE }, { targetMemberId: MX }])(
  'rejects notification recipients outside the sending branch', async target => {
    const response = await app.request('/api/notifications', {
      method: 'POST', headers: { Authorization: `Bearer ${managerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ branchId: W1, notificationType: 'system', title: '更新', message: '測試', ...target }),
    });
    expect(response.status).toBe(404);
  },
);

it('names a visiting member from another branch to the receiving branch (decision 64)', async () => {
  const [visit] = await db.insert(checkIns)
    .values({ memberId: M3, branchId: W1, checkInTime: at(today, '20:00'), checkInMethod: 'MANUAL' }).returning();
  try {
    const activities = await getJson('/api/dashboard/recent-activities', managerToken);
    expect(activities.data.map((a: { description: string }) => a.description)).toContain('林小美 入場 - W 台北店');
    const exported = await getJson('/api/admin/dashboard/export?type=checkins&format=json&days=1', managerToken);
    expect(exported.data.find((r: { time: string }) => r.time === '20:00')).toMatchObject({ memberName: '林小美' });
  } finally {
    await db.delete(checkIns).where(eq(checkIns.id, visit.id));
  }
});
