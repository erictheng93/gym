import { generateMemberTokens } from '../src/services/member-jwt.js';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, contractLogs, contracts, members, ptSessions } from '../src/db/index.js';
import { signCheckInQrToken, signPtQrToken, verifyCheckInQrToken, verifyPtQrToken } from '../src/services/checkin-qr.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { coachRequest, createCoachTestFixtures, cleanupCoachTestFixtures, getCoachToken, memberAuthRequest, TEST_BRANCH_ID,
  TEST_COACH_EMPLOYEE_ID, TEST_CONTRACT_ID, TEST_COUNT_PLAN_ID, TEST_EMPLOYEE_ID, TEST_MEMBER_B_ID, TEST_MEMBER_ID,
  TEST_TENANT_B_ID, TEST_TENANT_ID } from './helpers.js';

let token: string;
const hour = Number(new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei' }).slice(0, 2));
const atHour = (h: number) => String(h).padStart(2, '0') + ':00';
const base = { tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_COACH_EMPLOYEE_ID, memberId: TEST_MEMBER_ID,
  contractId: TEST_CONTRACT_ID, bookedBy: 'COACH' as const };
const now = { sessionDate: localToday(), startTime: atHour(hour), endTime: atHour(hour + 1) };
async function session(patch: Partial<typeof ptSessions.$inferInsert> = {}) {
  const [row] = await db.insert(ptSessions).values({ ...base, ...now, ...patch }).returning();
  return row!.id;
}
const read = async (id: string) => (await db.select().from(ptSessions).where(eq(ptSessions.id, id)))[0]!;
const balance = async () => (await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID)))[0]!.remainingCounts;
const qr = (id: string) => coachRequest(`/api/coach/pt/sessions/${id}/qr-token`, { token });
const scan = (qrToken: string) => memberAuthRequest('/api/member/pt/attend', { method: 'POST', body: JSON.stringify({ token: qrToken }) });
const ptToken = (sessionId: string, tenantId = TEST_TENANT_ID, at?: number) => signPtQrToken({ sessionId, tenantId }, at).token;

beforeAll(async () => {
  await createCoachTestFixtures();
  token = await getCoachToken();
  await db.update(contracts).set({ planId: TEST_COUNT_PLAN_ID, remainingCounts: 5 }).where(eq(contracts.id, TEST_CONTRACT_ID));
});
beforeEach(() => db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID)));
afterAll(async () => {
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
  await db.delete(contractLogs).where(eq(contractLogs.contractId, TEST_CONTRACT_ID));
  await cleanupCoachTestFixtures();
});

it('issues a token only to the session coach while it is booked', async () => {
  const id = await session();
  const res = await qr(id);
  expect(res.status).toBe(200);
  const { data } = await res.json();
  expect(data).toMatchObject({ token: expect.any(String), ttlSeconds: 30 });
  expect(verifyPtQrToken(data.token)).toMatchObject({ ok: true, payload: { t: 'pt', sid: id, tid: TEST_TENANT_ID } });
  const other = await session({ coachId: TEST_EMPLOYEE_ID, startTime: atHour(0), endTime: atHour(1), sessionDate: addDays(localToday(), 3) });
  expect((await qr(other)).status).toBe(404);
  const cancelled = await session({ status: 'CANCELLED', sessionDate: addDays(localToday(), 4) });
  expect((await qr(cancelled)).status).toBe(400);
});

it('keeps check-in and PT tokens apart', () => {
  expect(verifyPtQrToken(signCheckInQrToken({ memberId: TEST_MEMBER_ID, tenantId: TEST_TENANT_ID }).token)).toEqual({ ok: false, code: 'INVALID_QR' });
  expect(verifyCheckInQrToken(ptToken(crypto.randomUUID()))).toEqual({ ok: false, code: 'INVALID_QR' });
});

it('completes a scanned session once, marked QR, and charges one credit', async () => {
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
  const id = await session();
  const before = await balance();
  const first = await scan(ptToken(id));
  expect(first.status).toBe(200);
  expect((await first.json()).data).toMatchObject({ status: 'COMPLETED', alreadyAttended: false,
    session: { coachName: expect.any(String), sessionDate: now.sessionDate, startTime: now.startTime }, remainingCounts: before! - 1 });
  expect(await read(id)).toMatchObject({ status: 'COMPLETED', attendanceMethod: 'QR', countDeducted: true });
  const second = await scan(ptToken(id));
  expect((await second.json()).data).toMatchObject({ alreadyAttended: true, remainingCounts: before! - 1 });
  expect(await balance()).toBe(before! - 1);
});

it('rejects expired, foreign-tenant, invalid and other-member tokens', async () => {
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
  const id = await session();
  const expired = await scan(ptToken(id, TEST_TENANT_ID, Date.now() - 31_000));
  expect(expired.status).toBe(400);
  expect(await expired.json()).toMatchObject({ code: 'QR_EXPIRED', error: 'QR 已過期，請重新掃描' });
  expect(await (await scan(ptToken(id, TEST_TENANT_B_ID))).json()).toMatchObject({ code: 'QR_WRONG_TENANT' });
  expect(await (await scan('garbage.token')).json()).toMatchObject({ code: 'INVALID_QR' });
  const others = await session({ memberId: TEST_MEMBER_B_ID, coachId: TEST_EMPLOYEE_ID });
  const res = await scan(ptToken(others));
  expect(res.status).toBe(404);
  expect((await res.json()).error).toBe('您沒有預約這堂教練課');
  expect((await read(id)).status).toBe('BOOKED');
});

it('refuses a scan before the attendance window opens or after cancellation', async () => {
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
  const later = await session({ sessionDate: addDays(localToday(), 2) });
  const before = await balance();
  const early = await scan(ptToken(later));
  expect(early.status).toBe(400);
  expect(await early.json()).toMatchObject({ code: 'ATTENDANCE_CLOSED' });
  expect(await read(later)).toMatchObject({ status: 'BOOKED', attendanceMethod: null, countDeducted: false });
  expect(await balance()).toBe(before);
  const cancelled = await session({ status: 'CANCELLED' });
  expect(await (await scan(ptToken(cancelled))).json()).toMatchObject({ error: '此教練課已取消' });
});

it('marks coach attendance as MANUAL and returns the method to the coach', async () => {
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
  const id = await session();
  expect((await coachRequest(`/api/coach/pt/sessions/${id}/attendance`, { token, method: 'POST', body: JSON.stringify({ attended: true }) })).status).toBe(200);
  expect((await read(id)).attendanceMethod).toBe('MANUAL');
  const list = await (await coachRequest(`/api/coach/pt/sessions?from=${now.sessionDate}&to=${now.sessionDate}`, { token })).json();
  expect(list.data).toContainEqual(expect.objectContaining({ id, attendanceMethod: 'MANUAL' }));
});

it('uses the same QR for both partners, charging only their own active seat once', async () => {
  const group = { groupId: crypto.randomUUID(), groupSize: 2 };
  const id = await session(group);
  const memberId = crypto.randomUUID();
  const contractId = crypto.randomUUID();
  const { branchId, tenantId } = base;
  const memberCode = 'QR2';
  await db.insert(members).values({ id: memberId, tenantId, branchId, memberCode, fullName: '夥伴', phone: '0912120002', joinDate: now.sessionDate });
  const endDate = addDays(now.sessionDate, 7);
  await db.insert(contracts).values({ id: contractId, tenantId, branchId, memberId, contractNo: memberCode, status: 'ACTIVE',
    planId: TEST_COUNT_PLAN_ID, remainingCounts: 2, soldCounts: 2, totalAmount: '900', startDate: now.sessionDate, endDate, originalEndDate: endDate });
  const partner = generateMemberTokens({ id: memberId, memberCode, branchId, tenantId }).accessToken;
  const shared = (await (await qr(id)).json()).data.token;
  const attend = () => memberAuthRequest('/api/member/pt/attend', { method: 'POST', token: partner, body: JSON.stringify({ token: shared }) });
  const before = await balance();
  expect((await attend()).status).toBe(404);
  await session({ ...group, memberId, contractId, status: 'CANCELLED' });
  expect((await attend()).status).toBe(404);
  expect(await balance()).toBe(before);
  const other = await session({ ...group, memberId, contractId });
  expect((await scan(shared)).status).toBe(200);
  expect((await attend()).status).toBe(200);
  expect((await (await attend()).json()).data).toMatchObject({ remainingCounts: 1, alreadyAttended: true });
  expect(await balance()).toBe(before! - 1);
  for (const seat of [id, other]) {
    expect(await read(seat)).toMatchObject({ status: 'COMPLETED', attendanceMethod: 'QR', countDeducted: true });
  }
});
