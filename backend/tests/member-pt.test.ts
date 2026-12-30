import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { branches, coachAvailability, contracts, db, employees, members, notifications, ptSessions, tenants } from '../src/db/index.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { memberAuthRequest, createCoachTestFixtures, cleanupCoachTestFixtures, TEST_COACH_EMPLOYEE_ID,
  TEST_CONTRACT_ID, TEST_COUNT_PLAN_ID, TEST_BRANCH_ID, TEST_EMPLOYEE_ID, TEST_TENANT_ID, TEST_MEMBER_B_ID, TEST_BRANCH_B_ID,
  TEST_CONTRACT_B_ID, TEST_TENANT_B_ID, TEST_EMPLOYEE_B_ID, TEST_MEMBER_ID } from './helpers.js';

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

let partnerNumber = 100;
async function makePartner(branchId = TEST_BRANCH_ID) {
  const n = ++partnerNumber;
  const tenantId = TEST_TENANT_ID;
  const memberCode = 'PT' + n;
  const id = crypto.randomUUID();
  const contractId = crypto.randomUUID();
  const endDate = addDays(date, 30);
  await db.insert(members).values({ id, memberCode, branchId, tenantId, fullName: '同行學員' + n,
    phone: '0910100' + n, joinDate: localToday(), status: 'ACTIVE' });
  await db.insert(contracts).values({ id: contractId, memberId: id, planId: TEST_COUNT_PLAN_ID, branchId, tenantId,
    startDate: localToday(), endDate, originalEndDate: endDate, status: 'ACTIVE', remainingCounts: 2, soldCounts: 2,
    contractNo: 'PAIR' + n, totalAmount: '1000', paidAmount: '1000', paymentStatus: 'PAID', termsAccepted: true });
  const token = generateMemberTokens({ id, memberCode, branchId, tenantId }).accessToken;
  return { id, contractId, token };
}

const groupPath = (id: string) => '/api/member/pt/groups/' + id;
const join = (id: string, token: string, body: object = {}) =>
  memberAuthRequest(groupPath(id), { method: 'POST', token, body: JSON.stringify(body) });
const groupRows = (id: string) => db.select().from(ptSessions).where(eq(ptSessions.groupId, id));
const slot = { coachId, sessionDate: date, startTime: '09:00' };
async function seedGroup(sessionDate = date) {
  const groupId = crypto.randomUUID();
  await db.insert(ptSessions).values({ ...slot, sessionDate, endTime: '10:00', groupId, groupSize: 2,
    memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID, tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, bookedBy: 'COACH' });
  return groupId;
}

it('books and joins a pair after weekly hours change, reserving only the authenticated member’s own package', async () => {
  const partner = await makePartner();
  const created = await req('/sessions', 'POST', { ...slot, groupSize: 2 });
  expect(created.status).toBe(201);
  const { data: session } = await created.json();
  expect(session).toEqual({ id: expect.any(String), groupId: expect.any(String), groupSize: 2, groupCount: 1 });
  const { groupId, id } = session;
  const preview = await memberAuthRequest(groupPath(groupId), { token: partner.token });
  expect((await preview.json()).data).toEqual({
    coachName: 'Test Coach', branchName: 'Test Branch', sessionDate: date,
    startTime: expect.stringMatching(/^09:00/), endTime: expect.stringMatching(/^10:00/),
    groupSize: 2, groupCount: 1, joined: false,
  });
  const hours = await db.delete(coachAvailability).where(eq(coachAvailability.coachId, coachId)).returning();
  try {
    const joined = await join(groupId.toUpperCase(), partner.token, { contractId: partner.contractId });
    expect(joined.status).toBe(201);
    const { data: seat } = await joined.json();
    expect(seat).toEqual({ id: expect.any(String) });
    expect(await groupRows(groupId)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID, groupSize: 2 }),
      expect.objectContaining({ id: seat.id, memberId: partner.id, contractId: partner.contractId, groupSize: 2 }),
    ]));
    const details = await memberAuthRequest(groupPath(groupId), { token: partner.token });
    expect((await details.json()).data).toMatchObject({ groupCount: 2, joined: true });
    const list = await memberAuthRequest('/api/member/pt/sessions', { token: partner.token });
    const { data } = await list.json();
    expect(data).toMatchObject([{ id: seat.id, groupId, groupSize: 2, groupCount: 2 }]);
    for (const secret of ['Test Member', TEST_MEMBER_ID, TEST_CONTRACT_ID, id]) expect(JSON.stringify(data)).not.toContain(secret);
    const repeat = await join(groupId, partner.token);
    expect(repeat.status).toBe(409);
    expect((await repeat.json()).code).toBe('ALREADY_JOINED');
  } finally {
    await db.insert(coachAvailability).values(hours);
  }
});

it('rejects invalid sizes and client-chosen group IDs on the regular booking route', async () => {
  const { token } = await makePartner();
  for (const fields of [{ groupSize: 0 }, { groupSize: 5 }, { groupSize: 1.5 }, { groupSize: 2, groupId: crypto.randomUUID() }]) {
    const res = await memberAuthRequest('/api/member/pt/sessions', { method: 'POST', token, body: JSON.stringify({ ...slot, ...fields }) });
    expect(res.status).toBe(400);
  }
});

it('limits join attempts across different invite links per member', async () => {
  const { token } = await makePartner();
  for (let i = 0; i < 10; i++) expect((await join(crypto.randomUUID(), token)).status).toBe(404);
  expect((await join(crypto.randomUUID(), token)).status).toBe(429);
});

it('admits only one of two members racing for the last seat', async () => {
  const groupId = await seedGroup();
  const a = await makePartner();
  const b = await makePartner();
  const results = await Promise.all([join(groupId, a.token), join(groupId, b.token)]);
  expect(results.map(r => r.status).sort()).toEqual([201, 409]);
  expect((await results.find(r => r.status === 409)!.json()).code).toBe('GROUP_FULL');
  expect(await groupRows(groupId)).toHaveLength(2);
});

it('cannot use another member’s contract or override the invite capacity, date or member', async () => {
  const groupId = await seedGroup();
  const partner = await makePartner();
  const forged = await join(groupId, partner.token, { memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID });
  expect(forged.status).toBe(400);
  expect((await forged.json()).code).toBe('NO_VALID_CONTRACT');
  const joined = await join(groupId, partner.token, { memberId: TEST_MEMBER_ID, groupSize: 4, sessionDate: addDays(date, 1) });
  expect(joined.status).toBe(201);
  expect(await groupRows(groupId)).toContainEqual(expect.objectContaining({ memberId: partner.id, groupSize: 2, sessionDate: date }));
});

it('hides another tenant’s group from both preview and join', async () => {
  const groupId = crypto.randomUUID();
  await db.insert(ptSessions).values({ groupId, groupSize: 2, tenantId: TEST_TENANT_B_ID, branchId: TEST_BRANCH_B_ID,
    coachId: TEST_EMPLOYEE_B_ID, memberId: TEST_MEMBER_B_ID, contractId: TEST_CONTRACT_B_ID, bookedBy: 'MEMBER',
    sessionDate: date, startTime: '09:00', endTime: '10:00' });
  const { token } = await makePartner();
  for (const res of [await memberAuthRequest(groupPath(groupId), { token }), await join(groupId, token)]) {
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('GROUP_NOT_FOUND');
  }
  expect(await groupRows(groupId)).toHaveLength(1);
});

it('checks membership, branch, conflicts and credits before adding a partner', async () => {
  const groupId = await seedGroup();
  const branchId = crypto.randomUUID();
  await db.insert(branches).values({ id: branchId, tenantId: TEST_TENANT_ID, name: '另一分店', code: 'PT-OB', type: 'BRANCH' });
  const outside = await makePartner(branchId);
  const inactive = await makePartner();
  const empty = await makePartner();
  const busy = await makePartner();
  await db.update(members).set({ status: 'SUSPENDED' }).where(eq(members.id, inactive.id));
  await db.update(contracts).set({ remainingCounts: 0 }).where(eq(contracts.id, empty.contractId));
  await db.insert(ptSessions).values({ ...slot, memberId: busy.id, contractId: busy.contractId, coachId: TEST_EMPLOYEE_ID,
    tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, bookedBy: 'MEMBER', endTime: '10:00' });
  for (const [person, status, code] of [[outside, 400, 'INVALID_COACH'], [inactive, 400, 'MEMBER_INACTIVE'],
    [empty, 400, 'NO_CREDITS'], [busy, 409, 'MEMBER_OVERLAP']] as const) {
    const res = await join(groupId, person.token);
    expect(res.status).toBe(status);
    expect((await res.json()).code).toBe(code);
  }
  expect(await groupRows(groupId)).toHaveLength(1);
});

it('rejects started groups, bookings beyond the member horizon, and fully cancelled groups', async () => {
  const { token } = await makePartner();
  const started = await seedGroup(addDays(localToday(), -1));
  const early = await seedGroup(addDays(localToday(), 15));
  const gone = await seedGroup();
  await db.update(ptSessions).set({ status: 'CANCELLED' }).where(eq(ptSessions.groupId, gone));
  for (const [id, status, code] of [[started, 400, 'GROUP_STARTED'], [early, 400, 'SLOT_UNAVAILABLE'],
    [gone, 404, 'GROUP_NOT_FOUND']] as const) {
    const res = await join(id, token);
    expect(res.status).toBe(status);
    expect((await res.json()).code).toBe(code);
    expect(await groupRows(id)).toHaveLength(1);
  }
  expect((await memberAuthRequest(groupPath(gone), { token })).status).toBe(404);
});
