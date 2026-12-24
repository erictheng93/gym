import { Hono } from "hono";
import { auditLoginFailure, auditMiddleware, recordAuthentication } from "../src/services/audit-context.js";
import { rateLimiter } from "../src/middleware/rate-limiter.js";
import { randomUUID, createHash } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import app from '../src/app.js';
import { auditLogs, db, leads, memberCredentials, payments, salaryRecords, users } from '../src/db/index.js';
import { createCoachTestFixtures, cleanupCoachTestFixtures, getAuthToken, TEST_BRANCH_ID, TEST_TENANT_ID,
  TEST_MEMBER_ID, TEST_USER_ID, TEST_USER_EMAIL, TEST_USER_PASSWORD, TEST_COACH_EMPLOYEE_ID,
  TEST_COACH_EMAIL, TEST_COACH_PASSWORD, TEST_CONTRACT_ID, TEST_STAFF_USER_ID, TEST_COACH_USER_ID } from './helpers.js';
import { memberJwtService } from '../src/services/member-jwt.js';

const memberPassword = randomUUID();
let memberPasswordHash: string;
beforeAll(async () => {
  await createCoachTestFixtures();
  memberPasswordHash = await hash(memberPassword);
  await db.insert(users).values({ id: TEST_STAFF_USER_ID, email: 'audit-reset@example.test', tenantId: TEST_TENANT_ID, role: 'staff' });
  await db.insert(memberCredentials).values({ memberId: TEST_MEMBER_ID, passwordHash: memberPasswordHash });
  await db.insert(leads).values({ branchId: TEST_BRANCH_ID, fullName: 'export lead' });
  await db.insert(payments).values({ tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, contractId: TEST_CONTRACT_ID, memberId: TEST_MEMBER_ID,
    paymentMethod: 'CASH', amount: '1' });
  await db.insert(salaryRecords).values({ employeeId: TEST_COACH_EMPLOYEE_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
    period: '2026-12', baseSalary: '1', netSalary: '1' });
});
afterAll(async () => {
  await db.delete(leads).where(eq(leads.branchId, TEST_BRANCH_ID));
  await db.delete(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
  await db.delete(salaryRecords).where(eq(salaryRecords.tenantId, TEST_TENANT_ID));
  await db.delete(users).where(eq(users.id, TEST_STAFF_USER_ID));
  await db.delete(memberCredentials).where(eq(memberCredentials.memberId, TEST_MEMBER_ID));
  await cleanupCoachTestFixtures();
});

function post(path: string, body: object, headers: Record<string, string> = {}) {
  return app.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
}
function events(path: string, marker: string) {
  return db.select().from(auditLogs).where(and(eq(auditLogs.userAgent, marker), eq(auditLogs.requestPath, path)));
}

it.each([
  ['staff', '/api/auth', TEST_USER_EMAIL, TEST_USER_PASSWORD, TEST_USER_ID],
  ['member', '/api/member/auth', 'member@test.test', memberPassword, TEST_MEMBER_ID],
  ['coach', '/api/coach/auth', TEST_COACH_EMAIL, TEST_COACH_PASSWORD, TEST_COACH_EMPLOYEE_ID],
])('records %s authentication outcomes', async (role, base, email, password, userId) => {
  const marker = randomUUID();
  const path = base + '/login';
  const unknown = 'missing@example.test';
  expect((await post(path, { email, password: 'IncorrectPassword123', tenantSlug: 'test-gym' }, { 'User-Agent': marker })).status).toBe(401);
  expect((await post(path, { email: unknown, password, tenantSlug: 'test-gym' }, { 'User-Agent': marker })).status).toBe(401);
  const success = await post(path, { email, password, tenantSlug: 'test-gym' }, { 'User-Agent': marker });
  expect(success.status).toBe(200);
  const body = await success.json();
  const headers: Record<string, string> = { 'User-Agent': marker };
  if (role === 'staff') headers.Authorization = 'Bearer ' + body.data.token;
  if (role === 'member') headers['X-Member-Token'] = body.data.accessToken;
  if (role === 'coach') headers['X-Coach-Token'] = body.access_token;
  expect((await post(base + '/logout', {}, headers)).status).toBe(200);
  const records = await events(path, marker);
  expect(records).toHaveLength(3);
  expect(records.find(r => r.action === 'login_failed' && r.resourceId === userId)).toMatchObject({ tenantId: TEST_TENANT_ID, actorType: 'anonymous', userId: null });
  expect(records.find(r => r.action === 'login_failed' && !r.resourceId)).toMatchObject({ tenantId: null, actorType: 'anonymous',
    metadata: { emailHash: createHash('sha256').update(unknown).digest('hex').slice(0, 8) } });
  expect(JSON.stringify(records)).not.toContain(unknown);
  expect(JSON.stringify(records)).not.toContain(password);
  for (const r of [records.find(r => r.action === 'login'), ...(await events(base + '/logout', marker))]) {
    expect(r).toMatchObject({ userId, actorType: role, tenantId: TEST_TENANT_ID, operationId: expect.any(String) });
  }
  expect((await events(base + '/logout', marker)).map(r => r.action)).toEqual(['logout']);
});

it.each(['members', 'contracts', 'payments', 'leads'])('records the actual %s export count and filters', async resource => {
  const marker = randomUUID();
  const path = '/api/' + resource + '/export';
  const res = await app.request(path + '?branchId=' + TEST_BRANCH_ID, {
    headers: { Authorization: 'Bearer ' + await getAuthToken(), 'User-Agent': marker },
  });
  expect(res.status).toBe(200);
  const count = (await res.text()).trim().split(/\r?\n/).length - 1;
  expect(count).toBeGreaterThan(0); // a zero would match a hard-coded count
  expect(await events(path, marker)).toMatchObject([{ action: 'export', resourceType: resource, userId: TEST_USER_ID,
    tenantId: TEST_TENANT_ID, metadata: { filters: { branchId: TEST_BRANCH_ID }, count } }]);
});

it('records an administrator resetting another account in the same operation', async () => {
  const marker = randomUUID();
  const path = '/api/users/' + TEST_STAFF_USER_ID + '/reset-password';
  const res = await post(path, { newPassword: 'Aa1!' + randomUUID() }, { Authorization: 'Bearer ' + await getAuthToken(), 'User-Agent': marker });
  expect(res.status).toBe(200);
  const rows = await events(path, marker);
  const update = rows.find(r => r.action === 'update' && r.resourceType === 'users');
  expect(update).toBeDefined();
  expect(rows.find(r => r.action === 'password_reset')).toMatchObject({ userId: TEST_USER_ID, resourceId: TEST_STAFF_USER_ID, operationId: update!.operationId });
});

it.each(['/api/auth/login', '/api/coach/auth/login', '/api/member/auth/login', '/api/member/otp/verify', '/api/member/oauth/google/callback'])(
  'skips invalid payloads at %s', async path => {
    const marker = randomUUID();
    expect((await post(path, {}, { 'User-Agent': marker })).status).toBe(400);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.userAgent, marker))).toHaveLength(0);
  }
);

it('records the authentication rejection once and skips subsequent limited requests', async () => {
  const app = new Hono();
  app.use('*', auditMiddleware);
  app.post('/login', auditLoginFailure('users'), rateLimiter({ max: 1 }), c => c.text('invalid credentials', 401));
  const marker = randomUUID();
  const send = () => app.request('/login', { method: 'POST', headers: { 'User-Agent': marker } });
  expect((await send()).status).toBe(401);
  expect((await send()).status).toBe(429);
  expect((await send()).status).toBe(429);
  expect(await db.select().from(auditLogs).where(eq(auditLogs.userAgent, marker))).toMatchObject([{ action: 'login_failed' }]);
});

it('preserves authentication results when the audit insert is unavailable', async () => {
  const router = new Hono();
  router.post('/rejected', auditLoginFailure('users'), c => c.text('invalid credentials', 401));
  router.post('/accepted', async c => {
    await recordAuthentication('login', 'users', { id: TEST_USER_ID, tenantId: TEST_TENANT_ID });
    return c.text('ok');
  });
  const write = vi.spyOn(db, 'transaction').mockRejectedValue(new Error('sensitive SQL parameters'));
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect((await router.request('/accepted', { method: 'POST' })).status).toBe(200);
    expect((await router.request('/rejected', { method: 'POST' })).status).toBe(401);
    expect(report).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(report.mock.calls)).not.toContain('sensitive SQL parameters');
  } finally {
    write.mockRestore();
    report.mockRestore();
  }
});

it('records payroll export filters and actual row count', async () => {
  const marker = randomUUID();
  const path = '/api/payroll/export';
  const res = await app.request(path + '?branch_id=' + TEST_BRANCH_ID + '&period=2026-12', {
    headers: { Authorization: 'Bearer ' + await getAuthToken(), 'User-Agent': marker },
  });
  expect(res.status).toBe(200);
  expect(await events(path, marker)).toMatchObject([{ action: 'export', resourceType: 'salary_records', branchId: TEST_BRANCH_ID,
    metadata: { count: 1, filters: { period: '2026-12', branchId: TEST_BRANCH_ID } } }]);
});

it('records a staff password change and a member password reset without the passwords', async () => {
  const marker = randomUUID();
  const current = 'Aa1!' + randomUUID(), next = 'Bb2!' + randomUUID(), reset = 'Cc3!' + randomUUID();
  await db.update(users).set({ passwordHash: await hash(current) }).where(eq(users.id, TEST_STAFF_USER_ID));
  const login = await post('/api/auth/login', { email: 'audit-reset@example.test', password: current }, { 'User-Agent': marker });
  expect(login.status).toBe(200);
  const change = '/api/auth/change-password';
  expect((await post(change, { currentPassword: current, newPassword: next },
    { Authorization: 'Bearer ' + (await login.json()).data.token, 'User-Agent': marker })).status).toBe(200);
  const { token, hash: tokenHash } = memberJwtService.generateRecoveryToken(TEST_MEMBER_ID);
  await db.update(memberCredentials).set({ passwordResetTokenHash: tokenHash, passwordResetExpiresAt: new Date(Date.now() + 60_000) })
    .where(eq(memberCredentials.memberId, TEST_MEMBER_ID));
  const resetPath = '/api/member/auth/reset-password';
  try {
    expect((await post(resetPath, { token, password: reset, confirmPassword: reset }, { 'User-Agent': marker })).status).toBe(200);
    const rows = [...await events(change, marker), ...await events(resetPath, marker)];
    expect(rows.find(r => r.action === 'password_change')).toMatchObject({ actorType: 'staff', userId: TEST_STAFF_USER_ID,
      resourceType: 'users', resourceId: TEST_STAFF_USER_ID, tenantId: TEST_TENANT_ID });
    expect(rows.find(r => r.action === 'password_reset')).toMatchObject({ actorType: 'member', userId: TEST_MEMBER_ID,
      resourceType: 'members', resourceId: TEST_MEMBER_ID, tenantId: TEST_TENANT_ID });
    for (const secret of [current, next, reset, '$argon2']) expect(JSON.stringify(rows)).not.toContain(secret);
  } finally {
    await db.update(memberCredentials)
      .set({ passwordHash: memberPasswordHash, passwordResetTokenHash: null, passwordResetExpiresAt: null })
      .where(eq(memberCredentials.memberId, TEST_MEMBER_ID));
  }
});

it('records a staff sign-in refused with 403 as a failure', async () => {
  const marker = randomUUID();
  expect((await post('/api/auth/login', { email: TEST_COACH_EMAIL, password: TEST_COACH_PASSWORD, tenantSlug: 'test-gym' },
    { 'User-Agent': marker })).status).toBe(403);
  expect(await db.select().from(auditLogs).where(eq(auditLogs.userAgent, marker)))
    .toMatchObject([{ action: 'login_failed', resourceId: TEST_COACH_USER_ID, tenantId: TEST_TENANT_ID }]);
});

it('records one failure for a wrong staff password and none for a following malformed request', async () => {
  const marker = randomUUID(), send = (body: object) => post('/api/auth/login', body, { 'User-Agent': marker });
  expect((await send({ email: TEST_USER_EMAIL, password: 'IncorrectPassword123' })).status).toBe(401);
  expect((await send({ email: TEST_USER_EMAIL })).status).toBe(400);
  expect(await db.select().from(auditLogs).where(eq(auditLogs.userAgent, marker)))
    .toMatchObject([{ action: 'login_failed', resourceId: TEST_USER_ID }]);
});
