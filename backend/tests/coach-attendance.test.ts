import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, isNull, sql } from 'drizzle-orm';
import app from '../src/app.js';
import { db, attendances } from '../src/db/index.js';
import { clockIn } from '../src/services/attendance-clock.js';
import { authRequest, cleanupCoachTestFixtures, coachAuthRequest, createCoachTestFixtures, getAuthToken, getCoachToken,
  TEST_BRANCH_ID, TEST_COACH_EMPLOYEE_ID } from './helpers.js';

describe('coach clock-in and clock-out (decision 23)', () => {
  let token: string;
  const send = (path: string, method = 'GET', body?: unknown, headers?: Record<string, string>) =>
    coachAuthRequest(`/api/coach/attendance${path}`, { method, token, headers, body: body === undefined ? undefined : JSON.stringify(body) });

  beforeAll(async () => {
    await createCoachTestFixtures();
    await db.delete(attendances).where(eq(attendances.employeeId, TEST_COACH_EMPLOYEE_ID));
    token = await getCoachToken();
  });
  beforeEach(async () => {
    await db.delete(attendances).where(eq(attendances.employeeId, TEST_COACH_EMPLOYEE_ID));
  });
  afterAll(async () => {
    await db.delete(attendances).where(eq(attendances.employeeId, TEST_COACH_EMPLOYEE_ID));
    await cleanupCoachTestFixtures();
  });

  it('clocks in with IP and GPS as the coach from the token', async () => {
    expect((await (await send('/today')).json()).data).toBeNull();
    vi.stubEnv('TRUST_PROXY', '1');
    let res: Response;
    try {
      res = await send('/clock-in', 'POST', { gps: { latitude: 25, longitude: 121.5 } }, { 'X-Forwarded-For': '203.0.113.7' });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(res.status).toBe(201);
    const { data } = await res.json();
    expect(data).toMatchObject({ employeeId: TEST_COACH_EMPLOYEE_ID, branchId: TEST_BRANCH_ID, locationIp: '203.0.113.7', locationGps: '25,121.5', checkOut: null });
    expect((await (await send('/today')).json()).data.id).toBe(data.id);
    expect((await send('/clock-in', 'POST', {})).status).toBe(409);

    const list = await (await authRequest(`/api/attendances?employee_id=${TEST_COACH_EMPLOYEE_ID}`)).json();
    expect(list.data.map((r: { id: string }) => r.id)).toContain(data.id);
  });

  it('clocks out the open record with work hours and checkout GPS', async () => {
    expect((await send('/clock-in', 'POST', {})).status).toBe(201);
    const res = await send('/clock-out', 'POST', { gps: { latitude: 24.9, longitude: 121.6 } });
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.checkoutGps).toBe('24.9,121.6');
    expect(data.workHours).not.toBeNull();
    expect((await (await send('/today')).json()).data).toMatchObject({ id: data.id, workHours: data.workHours });
    expect((await send('/clock-out', 'POST', {})).status).toBe(404);
  });

  it('clocks in without GPS when location is denied', async () => {
    const res = await send('/clock-in', 'POST', {});
    expect(res.status).toBe(201);
    expect((await res.json()).data.locationGps).toBeNull();
  });

  it('allows only one of several simultaneous clock-ins', async () => {
    await db.delete(attendances).where(eq(attendances.employeeId, TEST_COACH_EMPLOYEE_ID));
    // Warm 6 pooled connections and call the service directly: connection setup and HTTP overhead stagger requests and hide the race.
    await Promise.all(Array.from({ length: 6 }, () => db.transaction(tx => tx.execute(sql`select pg_sleep(0.05)`))));
    const results = await Promise.all(Array.from({ length: 6 }, () =>
      db.transaction(tx => clockIn(tx, { employeeId: TEST_COACH_EMPLOYEE_ID, branchId: TEST_BRANCH_ID, ip: null }))));
    expect(results.filter(r => r.ok)).toHaveLength(1);
    expect(results.filter(r => !r.ok && r.status === 409)).toHaveLength(5);
    const open = await db.select().from(attendances)
      .where(and(eq(attendances.employeeId, TEST_COACH_EMPLOYEE_ID), isNull(attendances.checkOut)));
    expect(open).toHaveLength(1);
  });

  it('treats a record left open for over 24 hours as no open record', async () => {
    await db.delete(attendances).where(eq(attendances.employeeId, TEST_COACH_EMPLOYEE_ID));
    await db.insert(attendances).values({ employeeId: TEST_COACH_EMPLOYEE_ID, branchId: TEST_BRANCH_ID, checkIn: new Date(Date.now() - 25 * 60 * 60 * 1000) });
    expect((await (await send('/today')).json()).data).toBeNull();
    const out = await send('/clock-out', 'POST', {});
    expect(out.status).toBe(404);
    expect((await out.json()).error).toBe('找不到尚未下班的打卡記錄');
    expect((await send('/clock-in', 'POST', {})).status).toBe(201);
  });

  it('rejects staff sessions on coach routes and coach tokens on staff routes', async () => {
    const staff = await app.request('/api/coach/attendance/today', { headers: { Authorization: `Bearer ${await getAuthToken()}` } });
    expect(staff.status).toBe(401);
    const coach = await coachAuthRequest('/api/attendances', { token, method: 'POST', body: JSON.stringify({ employee_id: TEST_COACH_EMPLOYEE_ID }) });
    expect(coach.status).toBe(401);
  });
});
