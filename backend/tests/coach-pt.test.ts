import { beforeAll, beforeEach, afterAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, ptSessions, contracts, contractLogs, notifications, tenants } from '../src/db/index.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { coachRequest, createCoachTestFixtures, cleanupCoachTestFixtures, getCoachToken, getAuthToken,
  createAuthClient, TEST_TENANT_ID, TEST_BRANCH_ID, TEST_COACH_EMPLOYEE_ID, TEST_EMPLOYEE_ID,
  TEST_MEMBER_ID, TEST_MEMBER_B_ID, TEST_CONTRACT_ID, TEST_COUNT_PLAN_ID } from './helpers.js';

let token: string;
const date = addDays(localToday(), 1);
const weekly = [{ dayOfWeek: new Date(date).getUTCDay(), startTime: '08:00', endTime: '11:30' }];
const req = (path: string, method = 'GET', data?: unknown) => coachRequest('/api/coach/pt' + path, {
  token, method, ...(data !== undefined && { body: JSON.stringify(data) }),
});
beforeAll(async () => {
  await createCoachTestFixtures();
  token = await getCoachToken();
});
beforeEach(async () => {
  await db.update(contracts).set({ remainingCounts: 6, planId: TEST_COUNT_PLAN_ID }).where(eq(contracts.id, TEST_CONTRACT_ID));
});
afterAll(async () => {
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
  await db.delete(contractLogs).where(eq(contractLogs.contractId, TEST_CONTRACT_ID));
  await cleanupCoachTestFixtures();
});

it('replaces weekly hours atomically, rejects overlaps and off-grid intervals, and toggles a day off', async () => {
  expect((await req('/availability', 'PUT', { weekly })).status).toBe(200);
  for (const invalid of [[...weekly, ...weekly], [{ ...weekly[0], startTime: '08:15' }], [{ ...weekly[0], endTime: '08:30' }]]) {
    expect((await req('/availability', 'PUT', { weekly: invalid })).status).toBe(400);
  }
  expect((await req('/time-off', 'POST', { date })).status).toBe(200);
  expect((await (await req('/availability')).json()).data).toEqual({
    weekly: [{ ...weekly[0], branchId: TEST_BRANCH_ID, branchName: 'Test Branch' }], timeOff: [date],
    branches: [{ id: TEST_BRANCH_ID, name: 'Test Branch' }],
  });
  expect((await (await req('/slots?from=' + date + '&to=' + date)).json()).data).toEqual([]);
  expect((await req('/time-off/' + date, 'DELETE')).status).toBe(200);
  expect((await (await req('/slots?from=' + date + '&to=' + date)).json()).data).toContainEqual({
    date, startTime: '08:00', branchId: TEST_BRANCH_ID, branchName: 'Test Branch',
  });
});

it('books for an assigned student with notice, charges only at attendance, and protects other coaches', async () => {
  expect((await req('/availability', 'PUT', { weekly })).status).toBe(200);
  const booking = { sessionDate: date, startTime: '08:00', memberId: TEST_MEMBER_ID };
  expect((await req('/sessions', 'POST', { ...booking, memberId: TEST_MEMBER_B_ID })).status).toBe(404);
  const res = await req('/sessions', 'POST', booking);
  expect(res.status).toBe(201);
  const { data } = await res.json();
  const balance = async () => (await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID)))[0]!.remainingCounts;
  expect(await balance()).toBe(6);
  expect(await db.select().from(notifications).where(eq(notifications.referenceId, data.id)))
    .toContainEqual(expect.objectContaining({ targetMemberId: TEST_MEMBER_ID, notificationType: 'pt_booked' }));
  const sessions = await (await req('/sessions?from=' + date + '&to=' + date)).json();
  expect(sessions.data).toContainEqual(expect.objectContaining({ id: data.id, memberName: 'Test Member' }));
  const clock = new Date();
  const hour = Number(clock.toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei' }).slice(0, 2));
  const atHour = (h: number) => String(h).padStart(2, '0') + ':00';
  await db.update(ptSessions).set({ sessionDate: localToday(clock), startTime: atHour(hour), endTime: atHour(hour + 1) }).where(eq(ptSessions.id, data.id));
  expect((await req('/sessions/' + data.id + '/attendance', 'POST', { attended: true })).status).toBe(200);
  expect(await balance()).toBe(5);
  const cancelBooking = await req('/sessions', 'POST', { ...booking, startTime: '10:00' });
  expect(cancelBooking.status).toBe(201);
  const cancelId = (await cancelBooking.json()).data.id;
  expect((await req('/sessions/' + cancelId + '/cancel', 'POST', { reason: '改期' })).status).toBe(200);
  expect((await db.select().from(ptSessions).where(eq(ptSessions.id, cancelId)))[0])
    .toMatchObject({ status: 'CANCELLED', cancelledByType: 'COACH', cancelReason: '改期' });
  expect(await balance()).toBe(5);
  const [other] = await db.insert(ptSessions).values({ ...booking, tenantId: TEST_TENANT_ID,
    branchId: TEST_BRANCH_ID, coachId: TEST_EMPLOYEE_ID, contractId: TEST_CONTRACT_ID, bookedBy: 'MEMBER', endTime: '09:00' }).returning();
  expect((await req('/sessions/' + other!.id + '/attendance', 'POST', { attended: true })).status).toBe(404);
  expect((await req('/sessions/' + other!.id + '/cancel', 'POST', {})).status).toBe(404);
  expect((await db.select().from(ptSessions).where(eq(ptSessions.id, other!.id)))[0]!.status).toBe('BOOKED');
  expect(await balance()).toBe(5);
});

it('closes overdue bookings once and rejects staff-only authentication', async () => {
  const staff = createAuthClient(await getAuthToken());
  expect((await staff.get('/api/coach/pt/availability')).status).toBe(401);
  const [overdue] = await db.insert(ptSessions).values({ tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID,
    coachId: TEST_COACH_EMPLOYEE_ID, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID,
    sessionDate: addDays(localToday(), -2), startTime: '09:00', endTime: '10:00', bookedBy: 'COACH' }).returning();
  const balance = async () => (await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID)))[0]!.remainingCounts!;
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, TEST_TENANT_ID));
  await db.update(tenants).set({ settings: { system: { bookingSettings: { deductNoShow: true } } } }).where(eq(tenants.id, TEST_TENANT_ID));
  await db.update(contracts).set({ startDate: addDays(localToday(), -10) }).where(eq(contracts.id, TEST_CONTRACT_ID));
  try {
    const before = await balance();
    const { closeOverduePtSessions } = await import('../src/cron/pt-attendance.js');
    await Promise.all([closeOverduePtSessions(), closeOverduePtSessions()]);
    await closeOverduePtSessions();
    expect((await db.select().from(ptSessions).where(eq(ptSessions.id, overdue!.id)))[0]!.status).toBe('NO_SHOW');
    expect(await balance()).toBe(before - 1);
  } finally {
    await db.update(tenants).set({ settings: tenant!.settings }).where(eq(tenants.id, TEST_TENANT_ID));
  }
});

it.each(['/sessions', '/sessions/recurring'])('rejects an invalid roster on %s before booking anyone', async path => {
  const schedule = path === '/sessions' ? { sessionDate: date } : { dates: [date, addDays(date, 7)] };
  for (const roster of [
    { groupSize: 0 }, { groupSize: 2.5 },
    { partnerIds: [TEST_MEMBER_B_ID] },
    { groupSize: 3, partnerIds: [TEST_MEMBER_B_ID, TEST_MEMBER_B_ID.toUpperCase()] },
    { groupSize: 4, partnerIds: ['invalid'] },
  ]) {
    const response = await req(path, 'POST', { ...schedule, startTime: '09:00', memberId: TEST_MEMBER_ID, ...roster });
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe('VALIDATION_ERROR');
  }
});

it('shows the lesson capacity, current headcount and package size separately for staff', async () => {
  expect((await req('/availability', 'PUT', { weekly })).status).toBe(200);
  const sessionDate = addDays(date, 14);
  const response = await req('/sessions', 'POST', { memberId: TEST_MEMBER_ID, sessionDate, startTime: '09:00', groupSize: 4 });
  expect(response.status).toBe(201);
  const { data } = await response.json();
  expect(data).toMatchObject({ memberId: TEST_MEMBER_ID, groupId: expect.any(String), groupSize: 4, groupCount: 1 });
  const query = '?from=' + sessionDate + '&to=' + sessionDate;
  const group = { id: data.id, groupId: data.groupId, groupSize: 4, groupCount: 1 };
  expect((await (await req('/sessions' + query)).json()).data).toMatchObject([group]);
  const staff = createAuthClient(await getAuthToken());
  expect(await (await staff.get('/api/pt-sessions' + query)).json()).toMatchObject({
    data: [{ ...group, planGroupSize: 1 }], pagination: { total: 1 },
  });
});
