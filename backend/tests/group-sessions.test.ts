import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { bookings, classSessions, contracts, db, members, notifications, coachTimeOff } from '../src/db/index.js';
import { localToday, addDays } from '../src/utils/report-dates.js';
import { createCoachTestFixtures, cleanupCoachTestFixtures, authRequest, coachRequest, getCoachToken, memberAuthRequest, getAuthToken,
  TEST_MEMBER_ID, TEST_TENANT_ID, TEST_EMPLOYEE_ID, TEST_COUNT_PLAN_ID, TEST_CONTRACT_ID, TEST_BRANCH_ID, TEST_COACH_CLASS_ID, TEST_COACH_EMPLOYEE_ID, TEST_COACH_SESSION_ID, TEST_BOOKING_ID } from './helpers.js';

let token: string;
beforeAll(async () => { await createCoachTestFixtures(); token = await getAuthToken(); });
afterAll(cleanupCoachTestFixtures);
const sessions = '/api/classes/' + TEST_COACH_CLASS_ID + '/sessions';
const write = (path: string, data: object, method = 'POST') => authRequest(path, { token, method, body: JSON.stringify(data) });

it('generates recurring dates once and manages individual sessions', async () => {
  const sessionDate = addDays(localToday(), 1);
  const times = { startTime: '13:00', endTime: '14:00' };
  expect((await write('/api/classes/schedules', { classId: TEST_COACH_CLASS_ID, branchId: TEST_BRANCH_ID,
    dayOfWeek: new Date(sessionDate).getUTCDay(), ...times })).status).toBe(201);
  await db.insert(coachTimeOff).values({ tenantId: TEST_TENANT_ID, coachId: TEST_COACH_EMPLOYEE_ID, offDate: sessionDate });
  const batch = await (await write(sessions, { weeks: 2 })).json();
  expect(batch.data).toHaveLength(1);
  expect(batch.skipped).toMatchObject([{ sessionDate, reason: expect.stringContaining('排休') }]);
  expect((await write(sessions, { sessionDate, ...times })).status).toBe(409);
  await db.delete(coachTimeOff).where(eq(coachTimeOff.coachId, TEST_COACH_EMPLOYEE_ID));
  expect((await (await write(sessions, { weeks: 2 })).json()).data).toHaveLength(1);
  expect((await (await write(sessions, { weeks: 2 })).json()).data).toHaveLength(0);
  expect((await write(sessions, { sessionDate, ...times })).status).toBe(409);
  const single = await write(sessions, { sessionDate, startTime: '14:00', endTime: '15:00' });
  expect(single.status).toBe(201);
  const path = sessions + '/' + (await single.json()).data[0].id;
  const id = path.split('/').at(-1)!;
  await db.update(classSessions).set({ instructorId: TEST_EMPLOYEE_ID }).where(eq(classSessions.id, id));
  await db.insert(bookings).values({ memberId: TEST_MEMBER_ID, sessionId: id, bookingStatus: 'CONFIRMED' });
  await db.insert(coachTimeOff).values({ tenantId: TEST_TENANT_ID, coachId: TEST_COACH_EMPLOYEE_ID, offDate: sessionDate });
  expect((await write(path, { instructorId: TEST_COACH_EMPLOYEE_ID }, 'PATCH')).status).toBe(409);
  await db.delete(coachTimeOff).where(eq(coachTimeOff.coachId, TEST_COACH_EMPLOYEE_ID));
  expect((await write(path, { instructorId: TEST_COACH_EMPLOYEE_ID }, 'PATCH')).status).toBe(200);
  expect((await db.select().from(classSessions).where(eq(classSessions.id, id)))[0].instructorId).toBe(TEST_COACH_EMPLOYEE_ID);
  const notices = () => db.select().from(notifications).where(eq(notifications.referenceId, id));
  expect((await notices()).map(n => n.targetEmployeeId ?? n.targetMemberId).sort())
    .toEqual([TEST_EMPLOYEE_ID, TEST_COACH_EMPLOYEE_ID, TEST_MEMBER_ID].sort());
  expect((await write(path, { reason: '休館' }, 'PATCH')).status).toBe(200);
  expect(await notices()).toContainEqual(expect.objectContaining({ targetEmployeeId: TEST_COACH_EMPLOYEE_ID, notificationType: 'class_cancelled' }));
  await db.delete(bookings).where(eq(bookings.sessionId, id));
  expect((await write(path, { instructorId: TEST_COACH_EMPLOYEE_ID }, 'PATCH')).status).toBe(409);
});

it('shares the coach roster with member scans and does not charge twice', async () => {
  await db.update(classSessions).set({ sessionDate: localToday(), startTime: '00:00', endTime: '23:59' })
    .where(eq(classSessions.id, TEST_COACH_SESSION_ID));
  await db.update(contracts).set({ planId: TEST_COUNT_PLAN_ID, remainingCounts: 3 }).where(eq(contracts.id, TEST_CONTRACT_ID));
  const balance = async () => (await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID)))[0].remainingCounts;
  const qr = await coachRequest('/api/coach/classes/' + TEST_COACH_SESSION_ID + '/qr-token', { token: await getCoachToken() });
  expect(qr.status).toBe(200);
  const { token } = (await qr.json()).data;
  const scan = (value: string) => memberAuthRequest('/api/member/classes/attend', { method: 'POST', body: JSON.stringify({ token: value }) });
  expect((await scan(token + 'X')).status).toBe(400);
  const scans = await Promise.all([scan(token), scan(token)]);
  expect(scans.map(row => row.status)).toEqual([200, 200]);
  expect(await balance()).toBe(2);
  const [booking] = await db.select().from(bookings).where(eq(bookings.id, TEST_BOOKING_ID));
  expect(booking.attendanceMethod).toBe('QR');
  const coachToken = await getCoachToken();
  const mark = (attended: boolean) => coachRequest('/api/coach/classes/' + TEST_BOOKING_ID + '/attendance', {
    token: coachToken, method: 'POST', body: JSON.stringify({ attended }),
  });
  await db.update(members).set({ status: 'SUSPENDED' }).where(eq(members.id, TEST_MEMBER_ID));
  expect((await mark(false)).status).toBe(200);
  expect(await balance()).toBe(3);
  expect((await mark(true)).status).toBe(403);
  await db.update(members).set({ status: 'ACTIVE' }).where(eq(members.id, TEST_MEMBER_ID));
  expect((await mark(true)).status).toBe(200);
  expect((await db.select().from(bookings).where(eq(bookings.id, TEST_BOOKING_ID)))[0].attendanceMethod).toBe('MANUAL');
  expect((await write(sessions + '/' + TEST_COACH_SESSION_ID, { reason: '停課' }, 'PATCH')).status).toBe(200);
  expect(await balance()).toBe(3);
  expect((await scan(token)).status).toBe(400);
});
