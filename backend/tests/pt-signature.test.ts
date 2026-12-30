import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { and, eq, like, sql } from 'drizzle-orm';
import { auditLogs, branches, contractLogs, contracts, db, employees, members, ptSessions, ptSessionSignatures, users } from '../src/db/index.js';
import { generateCoachTokens } from '../src/services/coach-jwt.js';
import { assertPersonalDataKey, decryptField, encryptField } from '../src/services/personal-data.js';
import { markPtAttendance, scanPtAttendance, signPtAttendance } from '../src/services/personal-training.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { clearTenantCache } from '../src/utils/tenant-cache.js';
import { authRequest, cleanupCoachTestFixtures, coachRequest, createCoachTestFixtures, getAuthToken, getCoachToken, memberAuthRequest,
  TEST_BRANCH_ID as branchId, TEST_COACH_EMPLOYEE_ID as coachId, TEST_COACH_JOB_TITLE_ID, TEST_CONTRACT_ID as contractId, TEST_COUNT_PLAN_ID,
  TEST_EMPLOYEE_ID as employeeId, TEST_MEMBER_ID as memberId, TEST_TENANT_B_ID, TEST_TENANT_ID as tenantId, TEST_USER_ID as userId } from './helpers.js';

const today = localToday(), day = addDays(today, -1);
const at = new Date(day + 'T12:00:00+08:00');
const strokes = [[{ x: 1234.5, y: 77 }, { x: 1300, y: 98.25 }], [{ x: 40, y: 50 }]];
const secondCoach = crypto.randomUUID(), secondUser = crypto.randomUUID(), partner = crypto.randomUUID(), partnerContract = crypto.randomUUID();
const farBranch = crypto.randomUUID();
let token: string, coachToken: string, otherCoach: string;

/** Today from midnight to midnight, so the API's own clock is always inside the roll call window. */
const live = { sessionDate: today, startTime: '00:00', endTime: '23:59' };
async function lesson(patch: Partial<typeof ptSessions.$inferInsert> = {}) {
  const [row] = await db.insert(ptSessions).values({ tenantId, branchId, coachId, memberId, contractId, sessionDate: day,
    startTime: '10:00', endTime: '11:00', bookedBy: 'COACH', ...patch }).returning();
  return row!.id;
}
const sign = (id: string, now = at) => db.transaction(tx => signPtAttendance(tx, id, { coachId, strokes, now }));
const mark = (id: string, attended: boolean, reason?: string) => db.transaction(tx => markPtAttendance(tx, id, { coachId, attended, reason, now: at }));
const post = (id: string, body: unknown = { strokes }, as = coachToken) =>
  coachRequest(`/api/coach/pt/sessions/${id}/signature`, { token: as, method: 'POST', body: JSON.stringify(body) });
const read = (id: string) => authRequest(`/api/pt-sessions/${id}/signature`, { token });
const lessonRow = async (id: string) => (await db.select().from(ptSessions).where(eq(ptSessions.id, id)))[0]!;
const ink = async (id: string) => (await db.select().from(ptSessionSignatures).where(eq(ptSessionSignatures.id, id)))[0];
const left = async (id = contractId) => (await db.select().from(contracts).where(eq(contracts.id, id)))[0]!.remainingCounts;
const charges = async () => (await db.select().from(contractLogs).where(eq(contractLogs.contractId, contractId))).map(row => row.logType);
const role = (role: 'admin' | 'manager' | 'staff' | 'vice_manager') => db.update(users).set({ role }).where(eq(users.id, userId));

beforeAll(async () => {
  await createCoachTestFixtures();
  token = await getAuthToken();
  coachToken = await getCoachToken();
  await db.insert(users).values({ id: secondUser, email: 'sig002@example.test', role: 'staff', tenantId, isActive: true });
  await db.insert(employees).values({ id: secondCoach, userId: secondUser, fullName: '代課教練', employeeCode: 'SIG002', jobTitleId: TEST_COACH_JOB_TITLE_ID,
    branchId, tenantId, status: 'ACTIVE', employmentType: 'FULL_TIME', hireDate: today });
  otherCoach = generateCoachTokens({ id: secondCoach, employeeCode: 'SIG002', branchId, tenantId, jobTitle: 'COACH' }).accessToken;
  await db.insert(branches).values({ id: farBranch, name: '虛構二店', code: 'SIG-FAR', tenantId });
  const [first] = await db.select().from(contracts).where(eq(contracts.id, contractId));
  const plan = { planId: TEST_COUNT_PLAN_ID, totalAmount: '3000', soldCounts: 10, startDate: addDays(today, -30), endDate: addDays(today, 60) };
  await db.update(contracts).set(plan).where(eq(contracts.id, contractId));
  await db.insert(members).values({ id: partner, memberCode: 'SIG-P', fullName: '夥伴', phone: '', branchId, tenantId, joinDate: day, status: 'ACTIVE' });
  await db.insert(contracts).values({ ...first!, ...plan, id: partnerContract, memberId: partner, contractNo: 'C-SIG-P', remainingCounts: 3 });
});
beforeEach(async () => {
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, tenantId));
  await db.delete(contractLogs).where(eq(contractLogs.contractId, contractId));
  await db.update(contracts).set({ remainingCounts: 3, status: 'ACTIVE' }).where(eq(contracts.id, contractId));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await role('admin');
  await db.update(employees).set({ branchId }).where(eq(employees.id, employeeId));
  clearTenantCache();
});
afterAll(async () => {
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, tenantId));
  await db.delete(contracts).where(eq(contracts.id, partnerContract));
  await db.delete(members).where(eq(members.id, partner));
  await db.delete(employees).where(eq(employees.id, secondCoach));
  await db.delete(users).where(eq(users.id, secondUser));
  await db.delete(branches).where(eq(branches.id, farBranch));
  await cleanupCoachTestFixtures();
});

it('completes the lesson and charges one credit on the signature, not on entering the gym', async () => {
  const id = await lesson(live);
  expect((await authRequest('/api/check-ins', { method: 'POST', token, body: JSON.stringify({ memberId, branchId }) })).status).toBe(201);
  expect(await left()).toBe(3);
  const response = await post(id);
  expect(response.status).toBe(200);
  const { data } = await response.json();
  expect(data).toMatchObject({ id, status: 'COMPLETED', attendanceMethod: 'SIGNATURE', alreadyAttended: false });
  expect(data).not.toHaveProperty('recognizedAmount'); // coaches do not see what a lesson is worth
  expect(await lessonRow(id)).toMatchObject({ status: 'COMPLETED', countDeducted: true, attendanceMethod: 'SIGNATURE', recognizedAmount: '300.00' });
  expect(await left()).toBe(2);
  expect(await charges()).toEqual(['CLASS_USED']);
});

it('can be signed until 24 hours after the lesson', async () => {
  const id = await lesson();
  expect(await sign(id, new Date(day + 'T09:29:00+08:00'))).toMatchObject({ code: 'ATTENDANCE_CLOSED' });
  expect(await sign(id, new Date(today + 'T12:00:00+08:00'))).toMatchObject({ code: 'ATTENDANCE_CLOSED' });
  expect(await ink(id)).toBeUndefined();
  expect(await sign(id, new Date(today + 'T10:00:00+08:00'))).toMatchObject({ ok: true, alreadyAttended: false });
});

it('refuses a blank, oversized or malformed signature and anyone but the lesson’s own coach, changing nothing', async () => {
  const id = await lesson(live);
  const point = { x: 1, y: 1 };
  const bad = [undefined, [], [[]], [[point]], [[point, point], [point]], [[point, { x: -1, y: 2 }]], [[point, { x: 4097, y: 2 }]],
    [[point, { x: '2', y: 2 }]], [[point, { x: null, y: 2 }]], [[point, { x: 2, y: 2, time: 5 }]],
    Array.from({ length: 201 }, (_, x) => [{ x, y: 1 }]), [Array.from({ length: 5001 }, (_, x) => ({ x: x % 4000, y: 1 }))]];
  const errors = vi.spyOn(console, 'error');
  for (const strokes of bad) {
    const response = await post(id, { strokes });
    expect(response.status, JSON.stringify(strokes)?.slice(0, 80)).toBe(400);
    const body = await response.json();
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(body.error).toMatch(/^(簽名空白，請重新簽名|簽名過長，請清除後重簽|欄位格式有誤，請檢查輸入資料)$/); // never the input
  }
  expect(errors).not.toHaveBeenCalled();
  expect((await post(id, undefined, otherCoach)).status).toBe(404);
  expect((await post(id, undefined, token)).status).toBe(401);
  expect((await memberAuthRequest(`/api/coach/pt/sessions/${id}/signature`, { method: 'POST', body: JSON.stringify({ strokes }) })).status).toBe(401);
  expect(await lessonRow(id)).toMatchObject({ status: 'BOOKED', countDeducted: false, recognizedAmount: null });
  const cancelled = await lesson({ ...live, status: 'CANCELLED' });
  expect((await post(cancelled)).status).toBe(400);
  expect(await db.select().from(ptSessionSignatures).where(eq(ptSessionSignatures.tenantId, tenantId))).toEqual([]);
  expect(await left()).toBe(3);
  expect(await charges()).toEqual([]);
});

it('accepts the largest signature allowed', async () => {
  const id = await lesson(live);
  const full = Array.from({ length: 200 }, (_, i) => Array.from({ length: 25 }, (_, x) => ({ x: 4096 - x, y: i })));
  expect((await post(id, { strokes: full })).status).toBe(200);
});

it('undoes the whole roll call when the ink cannot be saved, and a retry charges once', async () => {
  const id = await lesson(live);
  // A row already holding this lesson's key makes the insert fail after the credit was taken.
  await db.insert(ptSessionSignatures).values({ id, tenantId, signedAt: at, signature: encryptField('pt_session_signatures.signature:' + id, '[]') });
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect((await post(id)).status).toBe(500);
  expect(JSON.stringify(errors.mock.calls)).not.toContain('1234.5');
  expect(await lessonRow(id)).toMatchObject({ status: 'BOOKED', recognizedAmount: null });
  expect([await left(), await charges()]).toEqual([3, []]);
  await db.delete(ptSessionSignatures).where(eq(ptSessionSignatures.id, id));
  expect((await post(id)).status).toBe(200);
  expect([await left(), await charges()]).toEqual([2, ['CLASS_USED']]);
});

it('answers a repeated signature with success and keeps the first ink', async () => {
  const id = await lesson(live);
  await post(id);
  const first = await ink(id);
  const again = await post(id, { strokes: [[{ x: 1, y: 1 }, { x: 9, y: 9 }]] });
  expect(again.status).toBe(200);
  expect((await again.json()).data).toMatchObject({ alreadyAttended: true, attendanceMethod: 'SIGNATURE' });
  expect(await ink(id)).toEqual(first);
  expect(await left()).toBe(2);
  await mark(id, true);
  expect((await lessonRow(id)).attendanceMethod).toBe('SIGNATURE');
});

it('keeps the earlier QR check-in and no ink when the signature comes second', async () => {
  const id = await lesson(live);
  await db.transaction(tx => scanPtAttendance(tx, id, { memberId }));
  expect((await (await post(id)).json()).data).toMatchObject({ alreadyAttended: true, attendanceMethod: 'QR' });
  expect(await ink(id)).toBeUndefined();
  expect(await left()).toBe(2);
});

it.each(['QR', 'MANUAL', 'SIGNATURE'] as const)('charges once when a signature races %s', async rival => {
  for (let round = 0; round < 5; round++) {
    await db.update(contracts).set({ remainingCounts: 3 }).where(eq(contracts.id, contractId));
    await db.delete(contractLogs).where(eq(contractLogs.contractId, contractId));
    const id = await lesson({ startTime: `1${round}:00`, endTime: `1${round}:59`, sessionDate: day });
    const now = new Date(day + 'T16:00:00+08:00');
    const other = () => rival === 'QR' ? db.transaction(tx => scanPtAttendance(tx, id, { memberId, now }))
      : rival === 'MANUAL' ? db.transaction(tx => markPtAttendance(tx, id, { coachId, attended: true, now })) : sign(id, now);
    const results = await Promise.all(round % 2 ? [sign(id, now), other()] : [other(), sign(id, now)]);
    expect(results).toMatchObject([{ ok: true }, { ok: true }]);
    const row = await lessonRow(id);
    expect(row.recognizedAmount).toBe('300.00');
    expect(!!await ink(id)).toBe(row.attendanceMethod === 'SIGNATURE');
    expect([await left(), await charges()]).toEqual([2, ['CLASS_USED']]);
  }
});

it('keeps no ink when there is no credit to charge', async () => {
  await db.update(contracts).set({ remainingCounts: 0 }).where(eq(contracts.id, contractId));
  const id = await lesson(live);
  const response = await post(id);
  expect(response.status).toBe(400);
  expect((await response.json()).code).toBe('CHARGE_UNAVAILABLE');
  expect(await ink(id)).toBeUndefined();
  expect((await lessonRow(id)).status).toBe('BOOKED');
});

it('signs one seat of a small group and leaves the partner booked', async () => {
  const group = { ...live, groupId: crypto.randomUUID(), groupSize: 2 };
  const id = await lesson(group);
  const other = await lesson({ ...group, memberId: partner, contractId: partnerContract });
  expect((await post(id)).status).toBe(200);
  expect((await lessonRow(other)).status).toBe('BOOKED');
  expect([await left(), await left(partnerContract)]).toEqual([2, 3]);
});

it('turns a no-show into attendance once, with the signature as the reason', async () => {
  const id = await lesson();
  await mark(id, false);
  expect(await sign(id)).toMatchObject({ ok: true, session: { status: 'COMPLETED', attendanceCorrectionReason: '學員簽名' } });
  expect(await ink(id)).toBeDefined();
  const corrected = await lesson({ startTime: '08:00', endTime: '09:00' });
  await mark(corrected, true);
  await mark(corrected, false, '點錯');
  expect(await sign(corrected)).toMatchObject({ code: 'INVALID_STATUS' });
  expect(await ink(corrected)).toBeUndefined();
});

it('returns the credit but keeps the ink when the attendance is corrected or reverted', async () => {
  const id = await lesson();
  await sign(id);
  const saved = await ink(id);
  expect(await mark(id, false, '簽錯人')).toMatchObject({ ok: true });
  expect(await lessonRow(id)).toMatchObject({ status: 'NO_SHOW', recognizedAmount: null });
  expect([await left(), await ink(id)]).toEqual([3, saved]);

  const second = await lesson(live);
  await post(second);
  const [log] = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, second), eq(auditLogs.requestPath, `/api/coach/pt/sessions/${second}/signature`))).limit(1);
  const revert = await authRequest(`/api/audit-logs/operations/${log!.operationId}/revert`, { token, method: 'POST', body: JSON.stringify({ reason: '測試還原' }) });
  expect(await revert.json()).toMatchObject({ effects: [expect.stringContaining('更正為未到，退回 1 堂'), expect.anything()] });
  expect(await lessonRow(second)).toMatchObject({ status: 'NO_SHOW', recognizedAmount: null });
  expect(await left()).toBe(3);
  expect(await ink(second)).toBeDefined();
});

it('shows a signature to managers of the branch only, logging each look', async () => {
  const id = await lesson(live);
  expect((await read(id)).status).toBe(404); // not signed yet
  await post(id);
  const looks = () => db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, id), eq(auditLogs.action, 'read')));
  for (const denied of ['staff', 'vice_manager'] as const) {
    await role(denied);
    expect((await read(id)).status).toBe(403);
  }
  expect((await coachRequest(`/api/pt-sessions/${id}/signature`, { token: coachToken })).status).toBe(401);
  await role('manager');
  await db.update(employees).set({ branchId: farBranch }).where(eq(employees.id, employeeId));
  clearTenantCache();
  expect((await read(id)).status).toBe(404);
  await db.update(employees).set({ branchId }).where(eq(employees.id, employeeId));
  clearTenantCache();
  const elsewhere = await lesson({ ...live, status: 'COMPLETED', startTime: '01:00' });
  await db.insert(ptSessionSignatures).values({ id: elsewhere, tenantId, signedAt: at,
    signature: encryptField('pt_session_signatures.signature:' + elsewhere, JSON.stringify(strokes)) });
  await db.update(ptSessions).set({ tenantId: TEST_TENANT_B_ID }).where(eq(ptSessions.id, elsewhere));
  expect((await read(elsewhere)).status).toBe(404);
  await db.delete(ptSessions).where(eq(ptSessions.id, elsewhere));
  expect(await looks()).toEqual([]);

  const response = await read(id);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect((await response.json()).data).toEqual({ strokes, signedAt: (await ink(id))!.signedAt.toISOString() });
  expect(await looks()).toMatchObject([{ resourceType: 'pt_session_signatures', userId, branchId, tenantId, metadata: { memberId } }]);
  const list = async () => (await (await authRequest('/api/pt-sessions?from=' + today, { token })).json()).data;
  expect(await list()).toMatchObject([{ id, attendanceMethod: 'SIGNATURE', hasSignature: true }]);
  await db.delete(ptSessionSignatures).where(eq(ptSessionSignatures.id, id));
  expect(await list()).toMatchObject([{ id, hasSignature: false }]);
});

it('can read the ink back when the lesson id was sent in capitals', async () => {
  const id = await lesson(live);
  expect((await post(id.toUpperCase())).status).toBe(200);
  await assertPersonalDataKey();
  for (const sent of [id, id.toUpperCase()]) {
    const response = await read(sent);
    expect(response.status).toBe(200);
    expect((await response.json()).data.strokes).toEqual(strokes);
  }
  const looks = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType, 'pt_session_signatures'), eq(auditLogs.action, 'read'), eq(auditLogs.resourceId, id)));
  expect(looks).toHaveLength(2);
});

it('stores the ink encrypted, keeps it out of the audit log and the server log, and samples it at startup', async () => {
  const output = [vi.spyOn(console, 'log'), vi.spyOn(console, 'error'), vi.spyOn(console, 'warn')];
  const id = await lesson(live);
  await post(id);
  const row = (await ink(id))!;
  expect(row.signature).toMatch(/^v1\./);
  expect(JSON.parse(decryptField('pt_session_signatures.signature:' + id, row.signature))).toEqual(strokes);
  const logs = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, id));
  const created = logs.find(log => log.resourceType === 'pt_session_signatures');
  expect(created).toMatchObject({ action: 'create', branchId, tenantId });
  expect(JSON.stringify(logs)).not.toContain('1234.5');
  expect(JSON.stringify(logs)).not.toContain(row.signature);
  expect(JSON.stringify(output.map(spy => spy.mock.calls))).not.toContain('1234.5');
  expect(await db.select().from(auditLogs).where(like(sql`${auditLogs.newValues}::text`, '%1234.5%'))).toEqual([]);
  await expect(db.insert(ptSessionSignatures).values({ id: await lesson({ ...live, startTime: '02:00' }), tenantId, signedAt: at, signature: JSON.stringify(strokes) }))
    .rejects.toMatchObject({ cause: { constraint_name: 'pt_session_signatures_encrypted' } });
  await assertPersonalDataKey();
  await db.update(ptSessionSignatures).set({ signature: encryptField('another:' + id, 'x') }).where(eq(ptSessionSignatures.id, id));
  await expect(assertPersonalDataKey()).rejects.toThrow('pt_session_signatures.signature');
});
