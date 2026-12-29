import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { coachAvailability, contracts, db, employees, notifications, ptSessions, tenants } from '../src/db/index.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { memberAuthRequest, createCoachTestFixtures, cleanupCoachTestFixtures, TEST_COACH_EMPLOYEE_ID,
  TEST_CONTRACT_ID, TEST_COUNT_PLAN_ID, TEST_BRANCH_ID, TEST_EMPLOYEE_ID, TEST_TENANT_ID, TEST_MEMBER_B_ID, TEST_BRANCH_B_ID,
  TEST_CONTRACT_B_ID, TEST_TENANT_B_ID, TEST_EMPLOYEE_B_ID } from './helpers.js';

const date = addDays(localToday(), 1);
const coachId = TEST_COACH_EMPLOYEE_ID;
const req = (path: string, method = 'GET', body?: object) => memberAuthRequest('/api/member/pt' + path, {
  method, ...(body && { body: JSON.stringify(body) }),
});
const book = (startTime: string) => req('/sessions', 'POST', { coachId, sessionDate: date, startTime, contractId: TEST_CONTRACT_ID });
beforeAll(async () => {
  await createCoachTestFixtures();
  await db.update(contracts).set({ planId: TEST_COUNT_PLAN_ID, remainingCounts: 2 }).where(eq(contracts.id, TEST_CONTRACT_ID));
  await db.insert(coachAvailability).values([coachId, TEST_EMPLOYEE_ID, TEST_EMPLOYEE_B_ID].map(id => ({
    coachId: id, tenantId: id === TEST_EMPLOYEE_B_ID ? TEST_TENANT_B_ID : TEST_TENANT_ID,
    dayOfWeek: new Date(date).getUTCDay(), startTime: '09:00', endTime: '12:00',
  })));
});
afterEach(async () => {
  await db.delete(notifications).where(eq(notifications.targetEmployeeId, coachId));
  for (const id of [TEST_TENANT_ID, TEST_TENANT_B_ID]) await db.delete(ptSessions).where(eq(ptSessions.tenantId, id));
  await db.update(contracts).set({ planId: TEST_COUNT_PLAN_ID, remainingCounts: 2 }).where(eq(contracts.id, TEST_CONTRACT_ID));
  await db.update(employees).set({ status: 'ACTIVE' }).where(eq(employees.id, coachId));
  await db.update(tenants).set({ settings: {} }).where(eq(tenants.id, TEST_TENANT_ID));
});
afterAll(async () => {
  await db.delete(notifications).where(eq(notifications.targetEmployeeId, coachId));
  for (const id of [TEST_TENANT_ID, TEST_TENANT_B_ID]) await db.delete(ptSessions).where(eq(ptSessions.tenantId, id));
  await cleanupCoachTestFixtures();
});

it('only lists in-branch active coaches with availability and validates the inclusive 14-day range', async () => {
  expect((await (await req('/coaches')).json()).data).toEqual([{ id: coachId, name: expect.any(String) }]);
  const slots = (id: string, to = date) => req('/coaches/' + id + '/slots?from=' + date + '&to=' + to);
  expect((await (await slots(coachId)).json()).data).toEqual(['09:00','09:30','10:00','10:30','11:00'].map(startTime => ({
    date, startTime, branchId: TEST_BRANCH_ID, branchName: 'Test Branch', slotRevision: expect.any(String),
  })));
  expect((await slots(coachId, addDays(date, 14))).status).toBe(400);
  expect((await slots(coachId, addDays(date, -1))).status).toBe(400);
  expect((await slots(TEST_EMPLOYEE_B_ID)).status).toBe(404);
  await db.update(employees).set({ status: 'RESIGNED' }).where(eq(employees.id, coachId));
  expect((await (await req('/coaches')).json()).data).toEqual([]);
  await db.update(employees).set({ status: 'ACTIVE' }).where(eq(employees.id, coachId));
});

it('reserves one credit, rejects a taken slot, enforces cancellation deadline and keeps member sessions private', async () => {
  const created = await book('09:00');
  expect(created.status).toBe(201);
  const { data: session } = await created.json();
  expect((await book('09:00')).status).toBe(409);
  const noCredits = await book('11:00');
  expect(noCredits.status).toBe(400);
  expect((await noCredits.json()).code).toBe('NO_CREDITS');
  const [other] = await db.insert(ptSessions).values({ tenantId: TEST_TENANT_B_ID, branchId: TEST_BRANCH_B_ID, coachId: TEST_EMPLOYEE_B_ID,
    memberId: TEST_MEMBER_B_ID, contractId: TEST_CONTRACT_B_ID, bookedBy: 'MEMBER', sessionDate: date, startTime: '12:00', endTime: '13:00' }).returning();
  expect((await req('/sessions/' + other!.id + '/cancel', 'POST')).status).toBe(404);
  expect((await (await req('/sessions')).json()).data.map((row: { id: string }) => row.id)).toEqual([session.id]);
  await db.update(tenants).set({ settings: { system: { bookingSettings: { cancelBeforeHours: 72 } } } }).where(eq(tenants.id, TEST_TENANT_ID));
  expect((await req('/sessions/' + session.id + '/cancel', 'POST')).status).toBe(400);
  await db.update(tenants).set({ settings: {} }).where(eq(tenants.id, TEST_TENANT_ID));
  expect((await req('/sessions/' + session.id + '/cancel', 'POST')).status).toBe(200);
});

it('limits booking attempts per member', async () => {
  const isolatedToken = generateMemberTokens({
    id: TEST_MEMBER_B_ID, memberCode: 'OM0001', branchId: TEST_BRANCH_B_ID, tenantId: TEST_TENANT_B_ID,
  }).accessToken;
  let status = 0;
  for (let i = 0; i < 11; i++) {
    status = (await memberAuthRequest('/api/member/pt/sessions', {
      method: 'POST', body: JSON.stringify({}), token: isolatedToken,
    })).status;
  }
  expect(status).toBe(429);
});
