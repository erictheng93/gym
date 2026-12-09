import { readFileSync } from 'node:fs';
import { beforeAll, afterAll, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db, users, files, branches, jobTitles, payments, members, classSessions } from '../src/db/index.js';
import { closeBrowser } from '../src/services/pdf.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import { fileService } from '../src/services/files.js';
import { localToday } from '../src/utils/report-dates.js';
import {
  createTestFixtures, cleanupTestFixtures, createAuthClient, getAuthToken, memberAuthRequest,
  TEST_TENANT_ID, TEST_USER_ID, TEST_BRANCH_ID, TEST_MEMBER_ID, TEST_MEMBER_B_ID, TEST_EMPLOYEE_B_ID,
  TEST_JOB_TITLE_ID, TEST_PLAN_ID, TEST_SESSION_ID, TEST_CONTRACT_ID, TEST_CLASS_ID, TEST_EMPLOYEE_ID,
} from './helpers.js';

vi.hoisted(() => { vi.stubEnv('R2_ACCESS_KEY_ID', '') });

const oldFront = {
  members: { create: true, read: true, update: true }, contracts: { read: true },
  payments: { create: true, read: true }, checkin: { create: true, read: true, update: true },
};
const oldManager = {
  ...oldFront, contracts: oldFront.members, payments: oldFront.members, plans: { read: true },
  employees: oldFront.members, branches: { read: true, update: true }, hr: oldFront.members, reports: { read: true },
};
const oldViceManager = {
  ...oldManager, payments: oldFront.payments, employees: { read: true }, branches: { read: true }, hr: { read: true },
};
let api: ReturnType<typeof createAuthClient>;
let policies: Record<string, object>;

beforeAll(async () => {
  await createTestFixtures();
  api = createAuthClient(await getAuthToken());
  // Exercise the upgrade on temporary rows without changing other tenants' policies.
  const migration = readFileSync(new URL('../../drizzle/migrations/0014_front_desk_and_manager_permissions.sql', import.meta.url), 'utf8');
  policies = await db.transaction(async tx => {
    await tx.execute(sql`CREATE TEMP TABLE job_titles (code text, permissions_config jsonb) ON COMMIT DROP`);
    await tx.execute(sql`INSERT INTO job_titles VALUES ('FRONT', ${JSON.stringify(oldFront)}::jsonb), ('MGR', ${JSON.stringify(oldManager)}::jsonb), ('AMGR', ${JSON.stringify(oldViceManager)}::jsonb)`);
    await tx.execute(sql.raw(migration));
    const rows = await tx.execute<{code: string; permissions_config: object}>(sql`SELECT * FROM job_titles`);
    return Object.fromEntries(rows.map(row => [row.code, row.permissions_config]));
  });
});
afterAll(async () => {
  await closeBrowser();
  vi.unstubAllEnvs();
  await db.delete(files).where(eq(files.tenantId, TEST_TENANT_ID));
  await db.delete(payments).where(eq(payments.tenantId, TEST_TENANT_ID));
  await cleanupTestFixtures();
});

async function useRole(role: 'staff' | 'manager' | 'vice_manager' | 'admin', title = 'FRONT') {
  await db.update(users).set({ role }).where(eq(users.id, TEST_USER_ID));
  await db.update(jobTitles).set({ code: title, permissionsConfig: policies[title] }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
}

it('front desk loads the form options, creates a member, signs and activates a contract, and collects its price', async () => {
  await useRole('staff');
  for (const path of ['branches', 'membership-plans', 'employees']) {
    const response = await api.get('/api/' + path);
    expect(response.status, path).toBe(200);
    const { data } = await response.json();
    expect(data.length, path).toBeGreaterThan(0);
    if (path === 'branches') {
      expect(data.map((branch: { id: string }) => branch.id)).toEqual([TEST_BRANCH_ID]);
      expect(data[0]).not.toHaveProperty('settings');
    }
    if (path === 'employees') {
      expect(data[0]).toMatchObject({ id: expect.any(String), fullName: expect.any(String), branchId: TEST_BRANCH_ID });
      for (const field of ['phone', 'email', 'basicSalary', 'customPermissions']) expect(data[0]).not.toHaveProperty(field);
    }
  }
  for (const path of ['tenant', 'tenant/quota']) expect((await api.get('/api/' + path)).status).toBe(200);
  const info = (await (await api.get('/api/tenant')).json()).data;
  expect(info.id).toBe(TEST_TENANT_ID);
  for (const field of ['settings', 'nextBillingDate', 'billingCycle']) expect(info).not.toHaveProperty(field);
  expect((await api.get('/api/employees/' + TEST_EMPLOYEE_B_ID)).status).toBe(403);
  const member = await api.post('/api/members', { fullName: '櫃檯測試會員', phone: '0981333222', branchId: TEST_BRANCH_ID });
  expect(member.status).toBe(201);
  const memberId = (await member.json()).data.id;
  const contract = await api.post('/api/contracts', {
    memberId, branchId: TEST_BRANCH_ID, planId: TEST_PLAN_ID, startDate: localToday(), totalAmount: 1000,
  });
  expect(contract.status).toBe(201);
  const contractId = (await contract.json()).data.id;
  const path = '/api/contracts/' + contractId;
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  expect((await api.post(path + '/signature', { image, representativeImage: image })).status).toBe(200);
  const signed = (await (await api.get(path)).json()).data.contract;
  const [file] = await db.select().from(files).where(eq(files.id, signed.contractPdf));
  expect(file?.storageKey).toMatch(/^db:/);
  const archive = await fileService.getContent(signed.contractPdf, TEST_TENANT_ID);
  expect(archive?.data.toString('latin1')).toMatch(/^%PDF-[\s\S]+%%EOF\s*$/);
  expect(archive?.data.toString('latin1')).toMatch(/\/Subtype\s*\/Image/);
  const memberToken = generateMemberTokens({ id: memberId, memberCode: 'FRONT', tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID }).accessToken;
  const memberPath = '/api/member/contracts/' + contractId + '/pdf';
  const pdf = await memberAuthRequest(memberPath, {token: memberToken});
  expect(pdf.status).toBe(200);
  expect(Buffer.from(await pdf.arrayBuffer())).toEqual(archive!.data);
  expect((await memberAuthRequest(memberPath)).status).toBe(404);
  expect((await api.post(path + '/activate', {})).status).toBe(200);
  expect((await api.post('/api/payments', { memberId, branchId: TEST_BRANCH_ID, contractId, amount: 1000, paymentMethod: 'CASH' })).status).toBe(201);
  expect((await (await api.get(path)).json()).data.contract.paymentStatus).toBe('PAID');
  expect((await api.post(path + '/extend', {})).status).toBe(403);
});

it.each([['staff', 'FRONT'], ['manager', 'MGR'], ['vice_manager', 'AMGR']] as const)('%s can view classes, book and cancel', async (role, title) => {
  await useRole(role, title);
  for (const path of ['classes', 'bookings']) expect((await api.get('/api/' + path)).status).toBe(200);
  const result = await api.post('/api/bookings', { sessionId: TEST_SESSION_ID, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID });
  expect(result.status).toBe(201);
  const path = '/api/bookings/' + (await result.json()).data.id;
  expect((await api.post(path + '/cancel', { reason: '行程調整' })).status).toBe(200);
  expect((await (await api.get(path)).json()).data.bookingStatus).toBe('CANCELLED');
  // Decision 43: only the store manager may write classes, so its empty body reaches validation.
  expect((await api.post('/api/classes', {})).status).toBe(role === 'manager' ? 400 : 403);
});

it.each([['staff', 'FRONT', 403, '00:00'], ['manager', 'MGR', 200, '00:01'], ['vice_manager', 'AMGR', 200, '00:02']] as const)(
  '%s has the expected access to class attendance records', async (role, title, expected, startTime) => {
    await useRole(role, title);
    const [session] = await db.insert(classSessions).values({ classId: TEST_CLASS_ID, instructorId: TEST_EMPLOYEE_ID,
      branchId: TEST_BRANCH_ID, sessionDate: localToday(new Date(Date.now() + 86400000)), startTime, endTime: '23:59', maxCapacity: 2,
    }).returning({ id: classSessions.id });
    const booking = await api.post('/api/bookings', { sessionId: session!.id, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID });
    expect(booking.status).toBe(201);
    const path = '/api/bookings/' + (await booking.json()).data.id;
    await db.update(classSessions).set({ sessionDate: localToday() }).where(eq(classSessions.id, session!.id));
    expect((await api.post(path + '/attend', { attended: true })).status).toBe(expected);
    expect((await (await api.get(path)).json()).data.bookingStatus).toBe(expected === 200 ? 'ATTENDED' : 'CONFIRMED');
  });

it('store manager creates and edits plans and classes although the manager title only reads them', async () => {
  await useRole('manager', 'MGR');
  const plan = await api.post('/api/membership-plans', { name: '店長方案', code: 'MGR-PLAN', planType: 'TIME_BASED', durationMonths: 1, price: 1000 });
  expect(plan.status).toBe(201);
  expect((await api.patch('/api/membership-plans/' + (await plan.json()).data.id, { price: 900 })).status).toBe(200);
  const created = await api.post('/api/classes', { name: '店長課程', branchId: TEST_BRANCH_ID });
  expect(created.status).toBe(201);
  expect((await api.patch('/api/classes/' + (await created.json()).data.id, { maxCapacity: 12 })).status).toBe(200);
  await useRole('vice_manager', 'AMGR');
  expect((await api.post('/api/membership-plans', { name: '副店長方案', code: 'AMGR-PLAN', planType: 'TIME_BASED', durationMonths: 1, price: 1000 })).status).toBe(403);
});

it('only authorized senders can notify recipients in the selected branch and tenant', async () => {
  const send = (target: object) => api.post('/api/notifications', {
    branchId: TEST_BRANCH_ID, title: '課程通知', message: '場館公告', notificationType: 'system', ...target,
  });
  await useRole('staff');
  expect((await send({ targetMemberId: TEST_MEMBER_ID })).status).toBe(403);
  await useRole('manager', 'MGR');
  const notice = await send({ targetMemberId: TEST_MEMBER_ID });
  expect(notice.status).toBe(201);
  expect((await notice.json()).data.tenantId).toBe(TEST_TENANT_ID);
  const [other] = await db.insert(branches).values({ code: 'P0B', name: '其他分店', type: 'BRANCH', tenantId: TEST_TENANT_ID }).returning();
  await db.update(members).set({ branchId: other!.id }).where(eq(members.id, TEST_MEMBER_ID));
  expect((await send({ targetMemberId: TEST_MEMBER_ID })).status).toBe(404);
  expect((await send({ branchId: other!.id, targetMemberId: TEST_MEMBER_ID })).status).toBe(400);
  await useRole('admin');
  expect((await send({ targetMemberId: TEST_MEMBER_B_ID })).status).toBe(404);
  expect((await send({ targetEmployeeId: TEST_EMPLOYEE_B_ID })).status).toBe(404);
});
