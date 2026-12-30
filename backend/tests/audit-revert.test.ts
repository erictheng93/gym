import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { db, auditLogs, branches, contracts, contractLogs, classSessions, members, memberCredentials, leads, leadActivities, payments, bookings } from '../src/db/index.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { whileUncommitted } from './blocked-by.js';
import {
  authRequest, coachRequest, createCoachTestFixtures, cleanupCoachTestFixtures, getAuthToken,
  TEST_SESSION_ID, TEST_CONTRACT_ID as contractId, TEST_MEMBER_ID as memberId, TEST_BRANCH_ID as branchId, TEST_TENANT_ID, TEST_USER_ID
} from './helpers.js';

let token: string;
beforeAll(async () => { await createCoachTestFixtures(); token = await getAuthToken(); });
afterAll(async () => {
  await db.delete(bookings).where(eq(bookings.sessionId, TEST_SESSION_ID));
  await db.delete(payments).where(eq(payments.contractId, contractId));
  await db.delete(contractLogs).where(eq(contractLogs.contractId, contractId));
  await db.delete(leads).where(eq(leads.branchId, branchId));
  await cleanupCoachTestFixtures();
});
const base = '/api/audit-logs/operations/';
const post = (path: string, body: object, marker = randomUUID()) => authRequest(path, {
  token, method: 'POST', headers: { 'User-Agent': marker }, body: JSON.stringify(body),
});
const revert = (id: string, reason = '登錄錯誤') => post(base + id + '/revert', { reason });
async function lastOperation(id: string, action: 'create' | 'update' | 'delete') {
  const rows = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, id), eq(auditLogs.action, action)))
    .orderBy(auditLogs.createdAt);
  return rows.at(-1)!.operationId!;
}
async function markedOperation(marker: string) {
  const [record] = await db.select().from(auditLogs).where(eq(auditLogs.userAgent, marker));
  return record.operationId!;
}

it('allows one concurrent revert and records its actor, operation and reason', async () => {
  const [lead] = await db.insert(leads).values({ branchId, fullName: '舊名' }).returning();
  await db.update(leads).set({ fullName: '新名' }).where(eq(leads.id, lead.id));
  const id = await lastOperation(lead.id, 'update');
  expect((await revert(id, '  ')).status).toBe(400);
  expect((await revert(id, '字'.repeat(501))).status).toBe(400);
  const outcomes = await Promise.all([revert(id), revert(id)]);
  expect(outcomes.map(r => r.status).sort()).toEqual([200, 409]);
  const body = await outcomes.find(r => r.ok)!.json();
  expect(await db.select().from(auditLogs).where(eq(auditLogs.revertsOperationId, id))).toMatchObject([
    { operationId: body.operationId, actorType: 'staff', userId: TEST_USER_ID, metadata: { reason: '登錄錯誤' } }]);
  expect((await db.select().from(leads).where(eq(leads.id, lead.id)))[0].fullName).toBe('舊名');
  expect((await (await authRequest(base + id, { token })).json()).operation).toMatchObject({ reverted: true, revertedBy: body.operationId });
  expect((await (await authRequest(base + body.operationId, { token })).json()).operation).toMatchObject({
    reverted: false, revertedBy: null, revertsOperationId: id, reason: '登錄錯誤', subject: '舊名' });
  const again = await revert(id);
  expect(again.status).toBe(409);
  expect(await again.json()).toMatchObject({ error: '這次操作已被還原' });
  expect((await revert(body.operationId)).status).toBe(400);
});

it('rolls back all inverse writes and reports only conflicting fields', async () => {
  const [a, b] = await db.insert(leads).values([{ branchId, fullName: 'A' }, { branchId, fullName: 'B' }]).returning();
  await db.transaction(async tx => {
    await tx.update(leads).set({ phone: '123', notes: 'one' }).where(eq(leads.id, a.id));
    await tx.update(leads).set({ fullName: 'Changed' }).where(eq(leads.id, b.id));
  });
  const op = await lastOperation(a.id, 'update');
  await db.update(leads).set({ notes: 'two' }).where(eq(leads.id, a.id));
  const res = await revert(op);
  expect(res.status).toBe(409);
  expect((await res.json()).conflicts).toContainEqual({ resourceType: 'leads', resourceId: a.id, fields: ['notes'] });
  expect((await db.select().from(leads).where(eq(leads.id, b.id)))[0].fullName).toBe('Changed');
  expect(await db.select().from(auditLogs).where(eq(auditLogs.revertsOperationId, op))).toHaveLength(0);
});

it('keeps a new row that is edited while its creation is being undone', async () => {
  const [lead] = await db.insert(leads).values({ branchId, fullName: '新名單' }).returning();
  const op = await lastOperation(lead.id, 'create');
  const res = await whileUncommitted(tx => tx.update(leads).set({ notes: '已聯繫' }).where(eq(leads.id, lead.id)), () => revert(op));
  expect(res.status).toBe(409);
  expect((await res.json()).conflicts).toContainEqual({ resourceType: 'leads', resourceId: lead.id, fields: ['notes'] });
  expect((await db.select().from(leads).where(eq(leads.id, lead.id)))[0].notes).toBe('已聯繫');
});

it('kills a reset link sent to the member email being undone', async () => {
  const marker = randomUUID();
  const changed = await authRequest('/api/members/' + memberId, { token, method: 'PATCH', headers: { 'User-Agent': marker }, body: JSON.stringify({ email: `${marker}@gym.test` }) });
  expect(changed.status).toBe(200);
  await db.insert(memberCredentials).values({ memberId, passwordHash: '', passwordResetTokenHash: 'a'.repeat(64), passwordResetExpiresAt: new Date(Date.now() + 3600_000) })
    .onConflictDoUpdate({ target: memberCredentials.memberId, set: { passwordResetTokenHash: 'a'.repeat(64) } });
  expect((await revert(await markedOperation(marker))).status).toBe(200);
  expect((await db.select().from(memberCredentials).where(eq(memberCredentials.memberId, memberId)))[0].passwordResetTokenHash).toBeNull();
});

it('lets an admin restore a coach note without logging either plaintext', async () => {
  const path = `/api/coach/students/${memberId}/notes`;
  const original = '示範筆記：左膝不適';
  const edited = '示範筆記：右肩不適';
  const created = await coachRequest(path, { method: 'POST', body: JSON.stringify({ note_type: 'INJURY', content: original }) });
  expect(created.status).toBe(200);
  const { data: { id } } = await created.json();
  const changed = await coachRequest(`${path}/${id}`, { method: 'PATCH', body: JSON.stringify({ content: edited }) });
  expect(changed.status).toBe(200);
  const [log] = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, id), eq(auditLogs.action, 'update')));
  expect(log).toMatchObject({
    oldValues: { content: expect.stringMatching(/^v1\./) },
    newValues: { content: expect.stringMatching(/^v1\./) },
  });
  expect((await revert(log.operationId!)).status).toBe(200);
  const history = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, id));
  for (const text of [original, edited]) expect(JSON.stringify(history)).not.toContain(text);
  const notes = await coachRequest(path);
  expect((await notes.json()).data).toContainEqual(expect.objectContaining({ id, content: original }));
});

it('restores follow-up history with a deleted lead', async () => {
  const [lead] = await db.insert(leads).values({ branchId, fullName: '已聯繫' }).returning();
  const [activity] = await db.insert(leadActivities).values({ tenantId: TEST_TENANT_ID, leadId: lead.id, activityType: 'CALL', content: '明天回電' }).returning();
  expect((await authRequest('/api/leads/' + lead.id, { token, method: 'DELETE' })).status).toBe(200);
  expect((await revert(await lastOperation(lead.id, 'delete'))).status).toBe(200);
  expect((await db.select().from(leadActivities).where(eq(leadActivities.id, activity.id)))[0]).toEqual(activity);
});

it('reinserts a deleted row through the trigger', async () => {
  const [lead] = await db.insert(leads).values({ branchId, fullName: '刪除前' }).returning();
  await db.delete(leads).where(eq(leads.id, lead.id));
  expect((await revert(await lastOperation(lead.id, 'delete'))).status).toBe(200);
  expect((await db.select().from(leads).where(eq(leads.id, lead.id)))[0]).toEqual(lead);
});

it('voids a manual income without refunding, cancelling the contract or changing bookings', async () => {
  const [originalContract] = await db.select().from(contracts).where(eq(contracts.id, contractId));
  await db.update(contracts).set({ status: 'ACTIVE', paidAmount: '0', paymentStatus: 'UNPAID' }).where(eq(contracts.id, contractId));
  await db.insert(bookings).values({ sessionId: TEST_SESSION_ID, memberId, contractId });
  try {
    const before = await db.select().from(bookings).where(eq(bookings.contractId, contractId));
    const revenue = async () => [
      (await (await authRequest('/api/reports/revenue?branchId=' + branchId, { token })).json()).data.total,
      (await (await authRequest('/api/dashboard/overview?branchId=' + branchId, { token })).json()).data.revenue.thisMonth,
    ];
    const initial = await revenue();
    const marker = randomUUID();
    expect((await post('/api/payments', { contractId, memberId, branchId, amount: 125, paymentType: 'INCOME', paymentMethod: 'CASH' }, marker)).status).toBe(201);
    expect(await revenue()).toEqual(initial.map(total => total + 125));
    expect((await revert(await markedOperation(marker))).status).toBe(200);
    expect(await revenue()).toEqual(initial);
    expect(await db.select().from(payments).where(eq(payments.contractId, contractId))).toMatchObject([{ type: 'INCOME', status: 'VOIDED' }]);
    expect((await db.select().from(contracts).where(eq(contracts.id, contractId)))[0]).toMatchObject({ status: 'ACTIVE', paidAmount: '0.00', paymentStatus: 'UNPAID' });
    expect(await db.select().from(bookings).where(eq(bookings.contractId, contractId))).toEqual(before);
    const summary = await authRequest('/api/payments/summary?branchId=' + branchId, { token });
    expect((await summary.json()).data).toMatchObject({ totalIncome: 0, totalRefund: 0, paymentCount: 0 });
    const csv = await authRequest('/api/payments/export?branchId=' + branchId, { token });
    expect((await csv.text()).trim().split('\n')).toHaveLength(1);
  } finally {
    await db.delete(bookings).where(eq(bookings.sessionId, TEST_SESSION_ID));
    await db.delete(payments).where(eq(payments.contractId, contractId));
    await db.update(contracts).set({ status: originalContract.status, paidAmount: originalContract.paidAmount, paymentStatus: originalContract.paymentStatus }).where(eq(contracts.id, contractId));
  }
});

it('resumes only the current pause and restores its end date with the normal flow', async () => {
  const [original] = await db.select().from(contracts).where(eq(contracts.id, contractId));
  const pause = async () => {
    const marker = randomUUID();
    expect((await post('/api/contracts/' + contractId + '/pause', { startDate: localToday(), endDate: addDays(localToday(), 3) }, marker)).status).toBe(200);
    return markedOperation(marker);
  };
  const first = await pause();
  expect((await post('/api/contracts/' + contractId + '/resume', {})).status).toBe(200);
  expect((await (await authRequest(base + first, { token })).json()).revert.revertible).toBe(false);
  const second = await pause();
  expect((await revert(first)).status).toBe(400);
  expect((await revert(second)).status).toBe(200);
  expect((await db.select().from(contracts).where(eq(contracts.id, contractId)))[0]).toMatchObject({ status: 'ACTIVE', endDate: original.endDate });
  expect((await db.select().from(members).where(eq(members.id, memberId)))[0].status).toBe('ACTIVE');
});

it('rejects role changes and operations that include another tenant', async () => {
  for (const [error, rows] of [['此操作無法自動還原', [{ resourceType: 'users', newValues: { role: 'admin' } }]],
  ['含有其他分店或受限資料的變更', [{ resourceType: 'leads' }, { resourceType: 'leads', tenantId: randomUUID() }]]] as const) {
    const operationId = randomUUID();
    await db.insert(auditLogs).values(rows.map(row => ({
      operationId, tenantId: TEST_TENANT_ID, branchId,
      resourceId: randomUUID(), action: 'update' as const, actorType: 'staff', ...row
    })));
    const response = await revert(operationId);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe(error);
  }
});

it('rejects reinstatement over an existing primary key with a conflict', async () => {
  const [lead] = await db.insert(leads).values({ branchId, fullName: 'Original' }).returning();
  await db.delete(leads).where(eq(leads.id, lead.id));
  const id = await lastOperation(lead.id, 'delete');
  await db.insert(leads).values({ id: lead.id, branchId, fullName: 'Reused' });
  const response = await revert(id);
  expect(response.status).toBe(409);
  expect((await response.json()).conflicts[0].resourceId).toBe(lead.id);
  expect((await db.select().from(leads).where(eq(leads.id, lead.id)))[0].fullName).toBe('Reused');
});

it('keeps a capacity change visible and directs corrections to class editing', async () => {
  const [session] = await db.select().from(classSessions).where(eq(classSessions.id, TEST_SESSION_ID));
  const capacity = session.maxCapacity + 1;
  await db.update(classSessions).set({ maxCapacity: capacity }).where(eq(classSessions.id, session.id));
  try {
    const id = await lastOperation(session.id, 'update');
    const reason = '課堂請從編輯畫面修改，以便檢查預約與名額';
    const detail = await (await authRequest(base + id, { token })).json();
    expect(detail.changes).toMatchObject([{ oldValues: { max_capacity: session.maxCapacity }, newValues: { max_capacity: capacity } }]);
    expect(detail.revert).toMatchObject({ revertible: false, mode: null, reason });
    const response = await revert(id);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: reason });
  } finally {
    await db.update(classSessions).set({ maxCapacity: session.maxCapacity }).where(eq(classSessions.id, session.id));
  }
});

it('restores nothing when a deleted row references a parent that no longer exists', async () => {
  const [gone] = await db.insert(branches).values({ name: 'gone', code: 'gone', tenantId: TEST_TENANT_ID }).returning();
  const ids = (await db.insert(leads).values([{ branchId, fullName: 'kept' }, { branchId: gone.id, fullName: 'orphan' }]).returning()).map(l => l.id);
  await db.delete(leads).where(inArray(leads.id, ids));
  const id = await lastOperation(ids[1], 'delete');
  expect(await lastOperation(ids[0], 'delete')).toBe(id);
  await db.delete(branches).where(eq(branches.id, gone.id));
  expect((await revert(id)).status).toBe(409);
  expect(await db.select().from(leads).where(inArray(leads.id, ids))).toEqual([]);
  expect(await db.select().from(auditLogs).where(eq(auditLogs.revertsOperationId, id))).toHaveLength(0);
});
