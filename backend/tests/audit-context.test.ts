import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { attendances, auditLogs, branches, classSessions, contracts, contractLogs, db, issueReports, payments } from '../src/db/index.js';
import { authRequest, coachRequest, memberAuthRequest, createCoachTestFixtures, cleanupCoachTestFixtures, TEST_BRANCH_ID,
  TEST_CLASS_ID, TEST_COACH_EMPLOYEE_ID, TEST_CONTRACT_ID, TEST_EMPLOYEE_ID, TEST_MEMBER_ID, TEST_TENANT_ID, TEST_USER_ID } from './helpers.js';
import { addDays, localToday } from '../src/utils/report-dates.js';

import { closeOverdueClasses } from '../src/cron/class-attendance.js';
import { auditContext, auditMiddleware, runAsSystem } from '../src/services/audit-context.js';

beforeAll(createCoachTestFixtures);
afterAll(async () => {
  await db.delete(issueReports).where(eq(issueReports.memberId, TEST_MEMBER_ID));
  await db.delete(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
  await cleanupCoachTestFixtures();
});

it.each(['member', 'coach'] as const)('recognizes the exact %s API root and caps the user agent', async role => {
  const app = new Hono<{ Variables: Record<'member' | 'coach', { id: string; tenantId: string }> }>();
  app.use('*', auditMiddleware);
  const id = randomUUID();
  app.get('/api/' + role, c => {
    c.set(role, { id, tenantId: TEST_TENANT_ID });
    return c.json(auditContext());
  });
  const response = await app.request('/api/' + role, { headers: { 'User-Agent': 'a'.repeat(600) } });
  expect(await response.json()).toMatchObject({ actorType: role, userId: id, tenantId: TEST_TENANT_ID,
    userAgent: 'a'.repeat(512), ...(role === 'coach' && { employeeId: id }) });
});

it('attributes the pause log to the contract branch and resolves absent branch columns from parents', async () => {
  const response = await authRequest(`/api/contracts/${TEST_CONTRACT_ID}/pause`, {
    method: 'POST', body: JSON.stringify({ startDate: localToday(), endDate: addDays(localToday(), 2) }),
  });
  expect(response.status).toBe(200);
  const [pause] = await db.select().from(contractLogs).where(and(eq(contractLogs.contractId, TEST_CONTRACT_ID), eq(contractLogs.logType, 'PAUSE')));
  const [record] = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, pause!.id));
  expect(record?.branchId).toBe(TEST_BRANCH_ID);

  await db.transaction(async tx => {
    const id = randomUUID();
    await tx.insert(attendances).values({ id, employeeId: TEST_EMPLOYEE_ID });
    await tx.update(contractLogs).set({ branchId: null }).where(eq(contractLogs.id, pause!.id));
    const [attendance] = await tx.select().from(auditLogs).where(eq(auditLogs.resourceId, id));
    const [log] = await tx.select().from(auditLogs).where(and(eq(auditLogs.resourceId, pause!.id), eq(auditLogs.action, 'update')));
    for (const row of [attendance, log]) expect(row).toMatchObject({ branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID });
    await tx.delete(attendances).where(eq(attendances.id, id));
  });
});

it('records a staff member edit with the trusted client IP, method, path and changed fields', async () => {
  const path = `/api/members/${TEST_MEMBER_ID}`, agent = randomUUID();
  vi.stubEnv('TRUST_PROXY', '1');
  try {
    expect((await authRequest(path, { method: 'PATCH', headers: {
      'X-Forwarded-For': '192.0.2.1, 198.51.100.4', 'User-Agent': agent,
    }, body: JSON.stringify({ fullName: 'Audit Member' }) })).status).toBe(200);
  } finally {
    vi.unstubAllEnvs();
  }
  const rows = await db.select().from(auditLogs).where(eq(auditLogs.userAgent, agent));
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ action: 'update', actorType: 'staff', employeeId: TEST_EMPLOYEE_ID,
    userId: TEST_USER_ID, requestPath: path, requestMethod: 'PATCH', ipAddress: '198.51.100.4',
    newValues: { full_name: 'Audit Member' }, oldValues: { full_name: 'Test Member' } });
});

it('identifies member and coach writes through their authenticated endpoints', async () => {
  const memberAgent = randomUUID(), coachAgent = randomUUID();
  expect((await memberAuthRequest('/api/member/issues', { method: 'POST', headers: { 'User-Agent': memberAgent },
    body: JSON.stringify({ branchId: TEST_BRANCH_ID, type: 'EQUIPMENT', title: '器材故障',
      content: '跑步機顯示器故障需要維修，請協助安排檢查。' }) })).status).toBe(201);
  expect((await coachRequest('/api/coach/pt/time-off', {
    method: 'POST', headers: { 'User-Agent': coachAgent }, body: JSON.stringify({ date: '2027-01-15' }),
  })).status).toBe(200);
  for (const [agent, type, id] of [[memberAgent, 'member', TEST_MEMBER_ID], [coachAgent, 'coach', TEST_COACH_EMPLOYEE_ID]] as const) {
    const rows = await db.select().from(auditLogs).where(eq(auditLogs.userAgent, agent));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row).toMatchObject({ actorType: type, userId: id, tenantId: TEST_TENANT_ID });
  }
});

it('attributes a scheduled class closure to its system job', async () => {
  const [session] = await db.insert(classSessions).values({ classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID,
    sessionDate: '2020-01-01', startTime: '10:00', endTime: '11:00', maxCapacity: 10 }).returning();
  await runAsSystem('cron:class-attendance', () => closeOverdueClasses(new Date('2020-01-02T00:00:00Z')));
  const [row] = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, session!.id), eq(auditLogs.action, 'update')));
  expect(row).toMatchObject({ actorType: 'system', ipAddress: null, requestPath: null, metadata: { source: 'cron:class-attendance' } });
});

it('groups a payment and its contract recalculation under the staff request', async () => {
  await db.update(contracts).set({ status: 'ACTIVE', paidAmount: '0', paymentStatus: 'UNPAID' }).where(eq(contracts.id, TEST_CONTRACT_ID));
  const agent = randomUUID();
  expect((await authRequest('/api/payments', { method: 'POST', headers: { 'User-Agent': agent },
    body: JSON.stringify({ contractId: TEST_CONTRACT_ID, memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID,
      amount: 10, paymentMethod: 'CASH', paymentType: 'INCOME' }) })).status).toBe(201);
  const rows = await db.select().from(auditLogs).where(eq(auditLogs.userAgent, agent));
  expect(rows.map(row => row.resourceType)).toEqual(expect.arrayContaining(['contracts', 'payments']));
  expect(new Set(rows.map(row => row.operationId)).size).toBe(1);
});

it('isolates concurrent requests and shares their operation ID across transactions and savepoints', async () => {
  const app = new Hono();
  app.use('*', auditMiddleware);
  app.post('/', async c => {
    const id = randomUUID();
    await db.transaction(tx => tx.insert(branches).values({ id, code: 'audit', name: 'anonymous' }));
    await db.transaction(tx => tx.transaction(inner => inner.delete(branches).where(eq(branches.id, id))));
    return c.text(id);
  });
  const ids = await Promise.all([app.request('/', { method: 'POST' }), app.request('/', { method: 'POST' })]);
  const operations = new Set();
  for (const res of ids) {
    expect(res.status).toBe(200);
    const rows = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, await res.text()));
    expect(rows).toHaveLength(2);
    expect(rows[0]?.actorType).toBe('anonymous');
    expect(rows[1]?.operationId).toBe(rows[0]?.operationId);
    operations.add(rows[0]?.operationId);
  }
  expect(operations.size).toBe(2);
});

it('keeps the request operation when a webhook takes over attribution', async () => {
  const app = new Hono();
  app.use('*', auditMiddleware);
  app.post('/webhook', async c => {
    const id = randomUUID();
    await db.transaction(tx => tx.insert(branches).values({ id, code: 'audit', name: 'webhook' }));
    await runAsSystem('webhook:stripe', () => db.transaction(tx => tx.delete(branches).where(eq(branches.id, id))));
    return c.text(id);
  });
  const res = await app.request('/webhook', { method: 'POST' });
  expect(res.status).toBe(200);
  const rows = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, await res.text()));
  const created = rows.find(row => row.action === 'create');
  expect(created?.actorType).toBe('anonymous');
  expect(rows.find(row => row.action === 'delete')).toMatchObject({ operationId: created!.operationId,
    requestPath: '/webhook', actorType: 'system', metadata: { source: 'webhook:stripe' } });
});

it('reports the audited table when a request writes through an unscoped database alias', async () => {
  const app = new Hono();
  app.use('*', auditMiddleware);
  const id = randomUUID();
  const write = (connection: typeof db) => connection.insert(branches).values({ id, name: 'audit', code: 'audit' });
  app.post('/', async c => { await write(db); return c.json({ ok: true }); });
  try {
    const response = await app.request('/', { method: 'POST' });
    expect(response.status).toBe(500);
    expect(await response.text()).toContain('branches');
  } finally {
    await db.delete(branches).where(eq(branches.id, id));
  }
});
