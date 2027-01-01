import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { localToday } from '../src/utils/report-dates.js';
import { randomUUID } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { and, eq, inArray, sql } from 'drizzle-orm';
import app from '../src/app.js';
import {
  db, users, sessions, employees, jobTitles, leaveRequests, attendances, shiftSchedules, employeeShifts, salaryRecords, performanceReviews,
} from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  getAuthToken,
  TEST_TENANT_ID,
  TEST_TENANT_B_ID,
  TEST_BRANCH_ID,
  TEST_BRANCH_B_ID,
  TEST_EMPLOYEE_ID,
  TEST_EMPLOYEE_B_ID,
  TEST_JOB_TITLE_ID,
} from './helpers.js';

// /api/attendances and /api/shift_schedules had no tenant filter; attendance
// check-out handed back (and a second click patched) another employee's row;
// /api/employee_shifts was mounted on the shift-schedule router; payroll and
// performance had no role check.

const STAFF_ID = '00000000-0000-4000-8000-0000000000f1';
const MANAGER_ID = '00000000-0000-4000-8000-0000000000f2';
const OTHER_EMPLOYEE_ID = '00000000-0000-4000-8000-0000000000f3';
const ATTENDANCE_B_ID = '00000000-0000-4000-8000-0000000000f4';
const SCHEDULE_A_ID = '00000000-0000-4000-8000-0000000000f5';
const SCHEDULE_B_ID = '00000000-0000-4000-8000-0000000000f6';
const ASSIGNMENT_B_ID = '00000000-0000-4000-8000-0000000000f7';
const PASSWORD = 'RolePass123!';

async function createUser(id: string, email: string, role: 'staff' | 'manager' | 'hr' | 'admin') {
  await db.insert(users).values({
    id,
    email,
    passwordHash: await hash(PASSWORD),
    role,
    employeeId: role === 'admin' ? null : TEST_EMPLOYEE_ID,
    tenantId: TEST_TENANT_ID,
    isActive: true,
    emailVerified: true,
  });
  const res = await app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const data = await res.json();
  if (!data.success) throw new Error(`login failed: ${JSON.stringify(data)}`);
  return data.data.token as string;
}

describe('HR attendance, shifts and payroll roles', () => {
  let adminToken: string;
  let staffToken: string;
  let managerToken: string;
  const userIds = [STAFF_ID, MANAGER_ID];
  const employeeIds = [TEST_EMPLOYEE_ID, OTHER_EMPLOYEE_ID, TEST_EMPLOYEE_B_ID];

  const send = (token: string, path: string, method = 'GET', body?: unknown) => authRequest(path, {
    method,
    token,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  beforeAll(async () => {
    await createTestFixtures();
    await db.delete(attendances).where(inArray(attendances.employeeId, employeeIds));
    adminToken = await getAuthToken();
    staffToken = await createUser(STAFF_ID, 'hr-staff@gym-nexus.test', 'staff');
    managerToken = await createUser(MANAGER_ID, 'hr-manager@gym-nexus.test', 'manager');

    await db.insert(employees).values({
      id: OTHER_EMPLOYEE_ID,
      fullName: 'Second Employee',
      employeeCode: 'EMPF03',
      branchId: TEST_BRANCH_ID,
      jobTitleId: TEST_JOB_TITLE_ID,
      status: 'ACTIVE',
      employmentType: 'FULL_TIME',
      hireDate: '2020-01-01',
      tenantId: TEST_TENANT_ID,
    });
    await db.insert(attendances).values({
      id: ATTENDANCE_B_ID,
      employeeId: TEST_EMPLOYEE_B_ID,
      branchId: TEST_BRANCH_B_ID,
      checkIn: new Date(Date.now() - 60 * 60 * 1000),
    });
    await db.insert(shiftSchedules).values([
      { id: SCHEDULE_A_ID, branchId: TEST_BRANCH_ID, name: 'A morning', startTime: '09:00', endTime: '18:00', tenantId: TEST_TENANT_ID },
      { id: SCHEDULE_B_ID, branchId: TEST_BRANCH_B_ID, name: 'B secret', startTime: '09:00', endTime: '18:00', tenantId: TEST_TENANT_B_ID },
    ]);
    await db.insert(employeeShifts).values({
      id: ASSIGNMENT_B_ID,
      employeeId: TEST_EMPLOYEE_B_ID,
      shiftScheduleId: SCHEDULE_B_ID,
      effectiveDate: '2020-01-01',
      tenantId: TEST_TENANT_B_ID,
    });
  });

  afterAll(async () => {
    await db.delete(employeeShifts).where(inArray(employeeShifts.employeeId, employeeIds));
    await db.delete(shiftSchedules).where(inArray(shiftSchedules.branchId, [TEST_BRANCH_ID, TEST_BRANCH_B_ID]));
    await db.delete(attendances).where(inArray(attendances.employeeId, employeeIds));
    await db.delete(sessions).where(inArray(sessions.userId, userIds));
    await db.delete(users).where(inArray(users.id, userIds));
    await cleanupTestFixtures();
  });

  describe('monthly attendance', () => {
    // Fixture setup and cleanup fire over 20,000 audit triggers on the test database.
    it('limits the detail page without truncating a month with 10,001 records', async () => {
      const date = new Date('2096-02-01T00:00:00+08:00');
      const path = '/api/attendances/monthly-stats?year=2096&month=2';
      try {
        await db.execute(sql`
          INSERT INTO attendances (employee_id, branch_id, check_in, check_out, work_hours)
          SELECT ${TEST_EMPLOYEE_ID}, ${TEST_BRANCH_ID}, ${date.toISOString()}::timestamptz,
                 ${date.toISOString()}::timestamptz + interval '1 hour', 1
          FROM generate_series(1, 10000)
        `);
        await db.insert(attendances).values([
          { employeeId: OTHER_EMPLOYEE_ID, branchId: TEST_BRANCH_ID, checkIn: new Date('2096-02-29T23:59:59.999+08:00') },
          { employeeId: OTHER_EMPLOYEE_ID, branchId: TEST_BRANCH_ID, checkIn: new Date('2096-03-01T00:00:00+08:00') },
          { employeeId: TEST_EMPLOYEE_B_ID, branchId: TEST_BRANCH_B_ID, checkIn: date, checkOut: date },
        ]);
        const result = await (await send(adminToken, path)).json();
        expect(result.data).toHaveLength(2);
        expect(result.data).toContainEqual(expect.objectContaining({
          employeeId: TEST_EMPLOYEE_ID, totalDays: 10000, presentDays: 10000, totalWorkHours: 10000,
        }));
        expect(result.data).toContainEqual(expect.objectContaining({
          employeeId: OTHER_EMPLOYEE_ID, totalDays: 1, totalWorkHours: 0, totalOvertimeHours: 0,
        }));
        const details = await (await send(adminToken, '/api/attendances?attendance_date=2096-02-01&limit=10000&offset=200')).json();
        expect(details.data).toHaveLength(200);
        expect(details.pagination).toEqual({ limit: 200, total: 10000, page: 2, totalPages: 50 });
      } finally {
        await db.delete(attendances).where(and(inArray(attendances.employeeId, employeeIds),
          sql`${attendances.checkIn} between '2096-02-01T00:00:00+08:00' and '2096-03-01T00:00:00+08:00'`));
      }
    }, 60_000);

    it('preserves shift rules, staff visibility and branch filters', async () => {
      const [schedule] = await db.insert(shiftSchedules).values({
        branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, name: 'Monthly', isDefault: true,
        startTime: '09:00', endTime: '18:00', overtimeStartAfter: '18:30', applicableDays: null,
      }).returning();
      const path = '/api/attendances/monthly-stats?year=2095&month=12';
      const punch = (employeeId: string, day: number, start: string, end: string) => ({
        employeeId, branchId: TEST_BRANCH_ID,
        checkIn: new Date(`2095-12-0${day}T${start}:00+08:00`),
        checkOut: new Date(`2095-12-0${day}T${end}:00+08:00`),
      });
      try {
        await db.insert(attendances).values([
          punch(TEST_EMPLOYEE_ID, 1, '09:30', '17:00'),
          punch(TEST_EMPLOYEE_ID, 2, '09:00', '17:00'),
          punch(TEST_EMPLOYEE_ID, 3, '09:00', '20:00'),
          punch(OTHER_EMPLOYEE_ID, 1, '09:00', '18:00'),
        ]);
        const staff = await (await send(staffToken, `${path}&branch_id=${TEST_BRANCH_ID}`)).json();
        expect(staff.data).toEqual([expect.objectContaining({
          employeeId: TEST_EMPLOYEE_ID, totalDays: 3, presentDays: 3, lateDays: 1,
          earlyLeaveDays: 1, totalOvertimeHours: 1.5, totalLateMinutes: 15,
        })]);
        expect((await (await send(adminToken, `${path}&branch_id=${TEST_BRANCH_B_ID}`)).json()).data).toEqual([]);
      } finally {
        await db.delete(shiftSchedules).where(eq(shiftSchedules.id, schedule.id));
        await db.delete(attendances).where(and(inArray(attendances.employeeId, employeeIds),
          sql`${attendances.checkIn} between '2095-12-01T00:00:00+08:00' and '2095-12-04T00:00:00+08:00'`));
      }
    });

    it('rejects invalid months and unbounded or malformed pagination', async () => {
      for (const query of ['/monthly-stats?year=2026&month=13', '?limit=-1', '?limit=0', '?limit=abc', '?offset=-1']) {
        expect((await send(adminToken, `/api/attendances${query}`)).status).toBe(400);
      }
    });
  });

  describe('attendance check-out', () => {
    afterEach(async () => {
      await db.delete(attendances).where(inArray(attendances.employeeId, [TEST_EMPLOYEE_ID, OTHER_EMPLOYEE_ID]));
    });

    it('check-in returns the created record with its employee', async () => {
      vi.stubEnv('TRUST_PROXY', '1');
      let res: Response;
      try {
        res = await authRequest('/api/attendances', { token: staffToken, method: 'POST', headers: { 'X-Forwarded-For': '203.0.113.5' },
          body: JSON.stringify({ employee_id: TEST_EMPLOYEE_ID, check_in: '2000-01-01T00:00:00Z', gps: { latitude: 25, longitude: 121.5 } }) });
      } finally {
        vi.unstubAllEnvs();
      }
      expect(res.status).toBe(201);
      const { data } = await res.json();
      expect(new Date(data.check_in).getTime()).toBeGreaterThan(Date.now() - 60000);
      expect(data.location_ip).toBe('203.0.113.5');
      expect(data.location_gps).toBe('25,121.5');
      expect(data.employee_id).toBe(TEST_EMPLOYEE_ID);
      expect(data.employee.full_name).toBe('Test Admin');
      expect(data.branch_id).toBe(TEST_BRANCH_ID);
      expect(data.check_out).toBeNull();
    });

    it('refuses a second check-in while the record is open', async () => {
      const first = await send(staffToken, '/api/attendances', 'POST', { employee_id: TEST_EMPLOYEE_ID });
      expect(first.status).toBe(201);
      const res = await send(staffToken, '/api/attendances', 'POST', { employee_id: TEST_EMPLOYEE_ID });
      expect(res.status).toBe(409);
    });

    it('returns the checked-out record itself, not the newest row of the table', async () => {
      const checkInRes = await send(staffToken, '/api/attendances', 'POST', {
        employee_id: TEST_EMPLOYEE_ID, gps: { latitude: 25, longitude: 121.5 },
      });
      expect(checkInRes.status).toBe(201);
      const mineId = (await checkInRes.json()).data.id as string;

      // A newer check-in of another employee is the newest row (what the old ?id= lookup returned)
      const other = await send(staffToken, '/api/attendances', 'POST', { employee_id: OTHER_EMPLOYEE_ID });
      expect(other.status).toBe(403);
      const [inserted] = await db.insert(attendances).values({ employeeId: OTHER_EMPLOYEE_ID, branchId: TEST_BRANCH_ID, checkIn: new Date() }).returning();
      const otherId = inserted!.id;
      expect((await send(staffToken, `/api/attendances/${otherId}`, 'PATCH', { check_out: new Date().toISOString() })).status).toBe(403);

      const res = await send(staffToken, `/api/attendances/${mineId}`, 'PATCH', { check_out: new Date().toISOString(), gps: { latitude:24.9, longitude:121.6 } });
      expect(res.status).toBe(200);
      const { data } = await res.json();
      expect(data.checkout_gps).toBe('24.9,121.6');
      expect(data.location_gps).toBe('25,121.5');
      expect(data.id).toBe(mineId);
      expect(data.employee_id).toBe(TEST_EMPLOYEE_ID);
      expect(data.check_out).not.toBeNull();

      const list = await (await send(staffToken, `/api/attendances?id=${mineId}`)).json();
      expect(list.data.map((r: { id: string }) => r.id)).toEqual([mineId]);
    });

    it('a second check-out click does not touch any record', async () => {
      const now = new Date();
      const [mine] = await db.insert(attendances).values({
        employeeId: TEST_EMPLOYEE_ID, branchId: TEST_BRANCH_ID, checkIn: new Date(now.getTime() - 60_000), checkOut: now,
      }).returning();
      const [otherRow] = await db.insert(attendances).values({
        employeeId: OTHER_EMPLOYEE_ID, branchId: TEST_BRANCH_ID, checkIn: now,
      }).returning();

      const res = await send(staffToken, `/api/attendances/${mine!.id}`, 'PATCH', { check_out: new Date().toISOString() });
      expect(res.status).toBe(409);

      const [other] = await db.select().from(attendances).where(eq(attendances.id, otherRow!.id));
      expect(other.checkOut).toBeNull();
    });

    it('a manager may correct a closed record; staff may not delete', async () => {
      const now = new Date();
      const [mine] = await db.insert(attendances).values({
        employeeId: TEST_EMPLOYEE_ID, branchId: TEST_BRANCH_ID, checkIn: new Date(now.getTime() - 60_000), checkOut: now,
      }).returning();
      const [otherRow] = await db.insert(attendances).values({
        employeeId: OTHER_EMPLOYEE_ID, branchId: TEST_BRANCH_ID, checkIn: now,
      }).returning();
      const mineId = mine!.id;
      const otherId = otherRow!.id;

      expect((await send(managerToken, `/api/attendances/${mineId}`, 'PATCH', { work_hours: 8 })).status).toBe(403);
      expect((await send(managerToken, `/api/attendances/${mineId}`, 'DELETE')).status).toBe(403);
      expect((await send(staffToken, `/api/attendances/${otherId}`)).status).toBe(404);
      expect((await (await send(staffToken, `/api/attendances?id=${otherId}`)).json()).data).toEqual([]);
      await db.update(attendances).set({ checkOut: new Date() }).where(eq(attendances.id, otherId));
      for (const hours of [-1, 25, 1e9]) {
        const res = await send(managerToken, `/api/attendances/${otherId}`, 'PATCH', { work_hours: hours });
        expect(res.status).toBe(400);
        expect(await res.text()).not.toContain('query');
      }
      const fix = await send(managerToken, `/api/attendances/${otherId}`, 'PATCH', { work_hours: 8 });
      expect(fix.status).toBe(200);
      expect((await fix.json()).data.work_hours).toBe(8);

      expect((await send(staffToken, `/api/attendances/${otherId}`, 'DELETE')).status).toBe(403);
      expect((await send(managerToken, `/api/attendances/${otherId}`, 'DELETE')).status).toBe(200);
    });

    it('a manager cannot correct or delete a punch once payroll for its month is closed', async () => {
      // 16:30 UTC on 31 January is already 1 February in Taipei: February is the month that counts.
      const [punch] = await db.insert(attendances).values({ employeeId: OTHER_EMPLOYEE_ID, branchId: TEST_BRANCH_ID,
        checkIn: new Date('2025-01-31T16:30:00Z'), checkOut: new Date('2025-01-31T20:30:00Z'), workHours: '4.00' }).returning();
      const path = `/api/attendances/${punch!.id}`;
      const slip = (period: string, status: 'PENDING' | 'APPROVED') => ({ employeeId: OTHER_EMPLOYEE_ID, branchId: TEST_BRANCH_ID,
        tenantId: TEST_TENANT_ID, period, status, baseSalary: '30000', netSalary: '30000' });
      const requests = [['PATCH', { work_hours: 5 }], ['PATCH', { corrected_check_out: '2025-02-01T05:30:00+08:00' }], ['DELETE']] as const;
      await db.insert(salaryRecords).values([slip('2025-01', 'APPROVED'), slip('2025-02', 'APPROVED')]);
      try {
        for (const status of ['APPROVED', 'PAID'] as const) {
          await db.update(salaryRecords).set({ status }).where(eq(salaryRecords.employeeId, OTHER_EMPLOYEE_ID));
          for (const [method, body] of requests) {
            const response = await send(managerToken, path, method, body);
            expect([response.status, (await response.json()).error]).toEqual([409, expect.stringContaining('2025-02 的薪資單已核准')]);
          }
        }
        expect(await db.select().from(attendances).where(eq(attendances.id, punch!.id))).toEqual([punch]);
        await db.update(salaryRecords).set({ status: 'PENDING' })
          .where(and(eq(salaryRecords.employeeId, OTHER_EMPLOYEE_ID), eq(salaryRecords.period, '2025-02')));
        for (const [method, body] of requests) expect((await send(managerToken, path, method, body)).status).toBe(200);
      } finally {
        await db.delete(salaryRecords).where(eq(salaryRecords.employeeId, OTHER_EMPLOYEE_ID));
        await db.delete(attendances).where(eq(attendances.id, punch!.id));
      }
    });

    it('computes corrected hours from check-in and accepts zero through 24 hours', async () => {
      const checkIn = new Date('2025-01-01T08:00:00Z');
      const [record] = await db.insert(attendances).values({
        employeeId: OTHER_EMPLOYEE_ID, branchId: TEST_BRANCH_ID, checkIn, checkOut: checkIn,
      }).returning();
      const path = `/api/attendances/${record!.id}`;
      const correct = (end: Date) => send(managerToken, path, 'PATCH', { corrected_check_out: end.toISOString() });
      for (const hours of [0, 8.5, 24]) {
        const end = new Date(checkIn.getTime() + hours * 3_600_000);
        const response = await correct(end);
        expect(response.status).toBe(200);
        expect((await response.json()).data).toMatchObject({ check_out: end.toISOString(), work_hours: hours });
      }
      for (const offset of [-1, 86_400_001]) {
        expect((await correct(new Date(checkIn.getTime() + offset))).status).toBe(400);
      }
      const saved = await (await send(managerToken, path)).json();
      expect(saved.data).toMatchObject({ check_out: '2025-01-02T08:00:00.000Z', work_hours: 24 });
    });

    it.each([-1, 25])('leaves an open record untouched when clock-out computes %i hours', async hours => {
      const [record] = await db.insert(attendances).values({
        employeeId: TEST_EMPLOYEE_ID, branchId: TEST_BRANCH_ID, checkIn: new Date(Date.now() - hours * 3_600_000),
      }).returning();
      try {
        const response = await send(staffToken, `/api/attendances/${record!.id}`, 'PATCH', { check_out: new Date().toISOString() });
        expect(response.status).toBe(400);
        const [saved] = await db.select().from(attendances).where(eq(attendances.id, record!.id));
        expect(saved).toMatchObject({ checkOut: null, workHours: null });
      } finally {
        await db.delete(attendances).where(eq(attendances.id, record!.id));
      }
    });
  });

  describe('attendances of another tenant', () => {
    it('are not listed', async () => {
      const list = await (await send(adminToken, '/api/attendances?limit=500')).json();
      expect(list.data.map((r: { id: string }) => r.id)).not.toContain(ATTENDANCE_B_ID);
      const byId = await (await send(adminToken, `/api/attendances?id=${ATTENDANCE_B_ID}`)).json();
      expect(byId.data).toEqual([]);
      expect(byId.pagination.total).toBe(0);
    });

    it.each([
      ['GET', undefined],
      ['PATCH', { check_out: new Date().toISOString() }],
      ['DELETE', undefined],
    ])('%s /attendances/:id returns the same 404 as a random id', async (method, body) => {
      const foreign = await send(adminToken, `/api/attendances/${ATTENDANCE_B_ID}`, method, body);
      const missing = await send(adminToken, `/api/attendances/${randomUUID()}`, method, body);
      expect(missing.status).toBe(404);
      expect(foreign.status).toBe(404);
      expect(await foreign.json()).toEqual(await missing.json());

      const [row] = await db.select().from(attendances).where(eq(attendances.id, ATTENDANCE_B_ID));
      expect(row.checkOut).toBeNull();
    });

    it('cannot check in another tenant employee', async () => {
      const res = await send(adminToken, '/api/attendances', 'POST', { employee_id: TEST_EMPLOYEE_B_ID });
      expect(res.status).toBe(404);
    });
  });

  describe('shift schedules', () => {
    it.each(['/shift_schedules?branch_id=bad', '/employee_shifts?employee_id=bad', '/employee_shifts?effective_date_lte=2026-99-99',
      '/shift_schedules?limit=-1', '/employee_shifts?offset=bad'])('rejects malformed shift filters before SQL: %s', async path => {
      const res = await send(staffToken, '/api' + path);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ success: false, error: '欄位格式有誤，請檢查輸入資料', code: 'VALIDATION_ERROR' });
    });

    it('lists only this tenant schedules', async () => {
      const list = await (await send(staffToken, '/api/shift_schedules')).json();
      const ids = list.data.map((r: { id: string }) => r.id);
      expect(ids).toContain(SCHEDULE_A_ID);
      expect(ids).not.toContain(SCHEDULE_B_ID);
    });

    it.each([
      ['GET', undefined],
      ['PATCH', { name: 'Hijacked' }],
      ['DELETE', undefined],
    ])('%s /shift_schedules/:id returns the same 404 as a random id', async (method, body) => {
      const foreign = await send(adminToken, `/api/shift_schedules/${SCHEDULE_B_ID}`, method, body);
      const missing = await send(adminToken, `/api/shift_schedules/${randomUUID()}`, method, body);
      expect(missing.status).toBe(404);
      expect(foreign.status).toBe(404);
      expect(await foreign.json()).toEqual(await missing.json());
    });

    it('left the other tenant schedule untouched', async () => {
      const [row] = await db.select().from(shiftSchedules).where(eq(shiftSchedules.id, SCHEDULE_B_ID));
      expect(row.name).toBe('B secret');
      expect(row.status).toBe('published');
    });

    it('cannot create a schedule in another tenant branch', async () => {
      const res = await send(adminToken, '/api/shift_schedules', 'POST', {
        branch_id: TEST_BRANCH_B_ID, name: 'X', start_time: '09:00', end_time: '18:00',
      });
      expect(res.status).toBe(400);
    });

    it('creates with MONDAY..SUNDAY days for a manager; staff gets 403', async () => {
      const body = { branch_id: TEST_BRANCH_ID, name: 'Weekend', start_time: '10:00', end_time: '19:00', applicable_days: ['SATURDAY', 'SUNDAY'] };
      expect((await send(staffToken, '/api/shift_schedules', 'POST', body)).status).toBe(403);
      const res = await send(managerToken, '/api/shift_schedules', 'POST', body);
      expect(res.status).toBe(201);
      const { data } = await res.json();
      try {
        expect(data.applicable_days).toEqual(['SATURDAY', 'SUNDAY']);
        const [row] = await db.select().from(shiftSchedules).where(eq(shiftSchedules.id, data.id));
        expect(row.tenantId).toBe(TEST_TENANT_ID);
      } finally {
        await db.delete(shiftSchedules).where(eq(shiftSchedules.id, data.id));
      }
    });
  });

  describe('/api/employee_shifts', () => {
    const createAssignment = async () => {
      const res = await send(managerToken, '/api/employee_shifts', 'POST', {
        employee_id: TEST_EMPLOYEE_ID, shift_schedule_id: SCHEDULE_A_ID, effective_date: '2026-01-01',
      });
      expect(res.status).toBe(201);
      return (await res.json()).data.id as string;
    };

    afterEach(async () => {
      await db.delete(employeeShifts).where(eq(employeeShifts.employeeId, TEST_EMPLOYEE_ID));
    });

    it('POST creates an assignment (it hit the shift-schedule create before)', async () => {
      const res = await send(managerToken, '/api/employee_shifts', 'POST', {
        employee_id: TEST_EMPLOYEE_ID, shift_schedule_id: SCHEDULE_A_ID, effective_date: '2026-01-01',
      });
      expect(res.status).toBe(201);
      const { data } = await res.json();
      expect(data).toMatchObject({ employee_id: TEST_EMPLOYEE_ID, shift_schedule_id: SCHEDULE_A_ID, effective_date: '2026-01-01', end_date: null });
    });

    it('POST refuses an overlapping assignment, also when sent twice at once, and allows it after removal', async () => {
      const body = { employee_id: TEST_EMPLOYEE_ID, shift_schedule_id: SCHEDULE_A_ID, effective_date: '2026-01-01' };
      const pair = await Promise.all([1, 2].map(() => send(managerToken, '/api/employee_shifts', 'POST', body)));
      expect(pair.map(r => r.status).sort()).toEqual([201, 409]);
      expect((await send(managerToken, '/api/employee_shifts', 'POST', { ...body, effective_date: '2026-03-01' })).status).toBe(409);

      const id = (await pair.find(r => r.status === 201)!.json()).data.id;
      // The page removes an assignment by ending it yesterday, here before it even started
      await send(managerToken, `/api/employee_shifts/${id}`, 'PATCH', { end_date: '2025-12-31' });
      expect((await send(managerToken, '/api/employee_shifts', 'POST', { ...body, effective_date: '2025-12-01' })).status).toBe(201);
    });

    it('GET lists assignments, not shift schedules', async () => {
      const assignmentId = await createAssignment();
      const list = await (await send(staffToken, `/api/employee_shifts?employee_id=${TEST_EMPLOYEE_ID}`)).json();
      expect(list.data).toHaveLength(1);
      expect(list.data[0]).toMatchObject({
        id: assignmentId,
        employee: { id: TEST_EMPLOYEE_ID, full_name: 'Test Admin' },
        shift_schedule: { id: SCHEDULE_A_ID, name: 'A morning' },
      });
      expect(list.pagination.total).toBe(1);

      const all = await (await send(adminToken, '/api/employee_shifts')).json();
      expect(all.data.map((r: { id: string }) => r.id)).not.toContain(ASSIGNMENT_B_ID);
    });

    it('PATCH ends the assignment (it patched a shift schedule before)', async () => {
      const assignmentId = await createAssignment();
      const res = await send(managerToken, `/api/employee_shifts/${assignmentId}`, 'PATCH', { end_date: '2026-06-30' });
      expect(res.status).toBe(200);
      expect((await res.json()).data.end_date).toBe('2026-06-30');
      const [schedule] = await db.select().from(shiftSchedules).where(eq(shiftSchedules.id, SCHEDULE_A_ID));
      expect(schedule.status).toBe('published');
    });

    it('rejects another tenant employee or schedule', async () => {
      const foreignEmployee = await send(adminToken, '/api/employee_shifts', 'POST', {
        employee_id: TEST_EMPLOYEE_B_ID, shift_schedule_id: SCHEDULE_A_ID, effective_date: '2026-01-01',
      });
      expect(foreignEmployee.status).toBe(404);
      const foreignSchedule = await send(adminToken, '/api/employee_shifts', 'POST', {
        employee_id: TEST_EMPLOYEE_ID, shift_schedule_id: SCHEDULE_B_ID, effective_date: '2026-01-01',
      });
      expect(foreignSchedule.status).toBe(404);
    });

    it.each([
      ['PATCH', { end_date: '2000-01-01' }],
      ['DELETE', undefined],
    ])('%s another tenant assignment returns the same 404 as a random id', async (method, body) => {
      const foreign = await send(adminToken, `/api/employee_shifts/${ASSIGNMENT_B_ID}`, method, body);
      const missing = await send(adminToken, `/api/employee_shifts/${randomUUID()}`, method, body);
      expect(missing.status).toBe(404);
      expect(foreign.status).toBe(404);
      expect(await foreign.json()).toEqual(await missing.json());
    });

    it('staff cannot assign; DELETE removes the assignment', async () => {
      const assignmentId = await createAssignment();
      const staff = await send(staffToken, `/api/employee_shifts/${assignmentId}`, 'DELETE');
      expect(staff.status).toBe(403);
      const res = await send(managerToken, `/api/employee_shifts/${assignmentId}`, 'DELETE');
      expect(res.status).toBe(200);
      const rows = await db.select().from(employeeShifts).where(eq(employeeShifts.id, assignmentId));
      expect(rows).toHaveLength(0);
    });
  });

  describe('payroll and performance roles', () => {
    it('HR can approve a colleague but cannot approve their own salary or performance', async () => {
      const hrId = randomUUID();
      userIds.push(hrId);
      const hrToken = await createUser(hrId, 'hr-reviewer@gym-nexus.test', 'hr');
      const subjects = [TEST_EMPLOYEE_ID, OTHER_EMPLOYEE_ID];
      const salaries = await db.insert(salaryRecords).values(subjects.map(employeeId => ({
        employeeId, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, period: localToday().slice(0, 7),
        baseSalary: '0', netSalary: '0',
      }))).returning();
      const reviews = await db.insert(performanceReviews).values(subjects.map(employeeId => ({
        employeeId, reviewPeriod: '2098-Q3', tenantId: TEST_TENANT_ID, status: 'SUBMITTED' as const,
      }))).returning();
      try {
        expect((await send(managerToken, `/api/payroll/salary-records/${salaries[1].id}`)).status).toBe(200);
        expect((await send(hrToken, `/api/payroll/salary-records/${salaries[0].id}/approve`, 'POST')).status).toBe(403);
        expect((await send(hrToken, `/api/payroll/salary-records/${salaries[0].id}`, 'PATCH', { bonus: 1000 })).status).toBe(403);
        expect((await send(hrToken, `/api/payroll/salary-records/${salaries[1].id}`, 'PATCH', { overtime_pay: 1200 })).status).toBe(403);
        const batch = await send(hrToken, '/api/payroll/batch-approve', 'POST', { ids: salaries.map(row => row.id) });
        expect((await batch.json()).data.approved_count).toBe(1);
        expect((await db.select().from(salaryRecords).where(eq(salaryRecords.id, salaries[0].id)))[0].status).toBe('PENDING');
        expect((await send(hrToken, `/api/performance/reviews/${reviews[0].id}/approve`, 'POST')).status).toBe(403);
        expect((await send(hrToken, `/api/performance/reviews/${reviews[1].id}/approve`, 'POST')).status).toBe(200);
        expect((await db.select().from(performanceReviews).where(eq(performanceReviews.id, reviews[1].id)))[0].approvedBy).toBe(TEST_EMPLOYEE_ID);
      } finally {
        await db.delete(salaryRecords).where(inArray(salaryRecords.id, salaries.map(row => row.id)));
        await db.delete(performanceReviews).where(inArray(performanceReviews.id, reviews.map(row => row.id)));
      }
    });

    it('a manager can approve or reject branch reviews, but not their own or another branch', async () => {
      const subjects = [TEST_EMPLOYEE_ID, OTHER_EMPLOYEE_ID, OTHER_EMPLOYEE_ID, TEST_EMPLOYEE_B_ID];
      const reviews = await db.insert(performanceReviews).values(subjects.map((employeeId, i) => ({
        employeeId, reviewPeriod: `2097-Q${i + 1}`, tenantId: employeeId === TEST_EMPLOYEE_B_ID ? TEST_TENANT_B_ID : TEST_TENANT_ID, status: 'SUBMITTED' as const,
      }))).returning();
      try {
        expect((await send(managerToken, `/api/performance/reviews/${reviews[0].id}/approve`, 'POST')).status).toBe(403);
        expect((await send(managerToken, `/api/performance/reviews/${reviews[1].id}/approve`, 'POST')).status).toBe(200);
        expect((await send(managerToken, `/api/performance/reviews/${reviews[2].id}/reject`, 'POST', { reason: 'QA' })).status).toBe(200);
        expect((await send(managerToken, `/api/performance/reviews/${reviews[0].id}/reject`, 'POST', {})).status).toBe(404);
        expect((await send(managerToken, `/api/performance/reviews/${reviews[3].id}/approve`, 'POST')).status).toBe(404);
        expect((await send(staffToken, `/api/performance/reviews/${reviews[2].id}/approve`, 'POST')).status).toBe(403);
      } finally {
        await db.delete(performanceReviews).where(inArray(performanceReviews.id, reviews.map(row => row.id)));
      }
    });

    it('blocks both decisions by the author even without a linked employee', async () => {
      const id = randomUUID();
      userIds.push(id);
      const token = await createUser(id, 'hr-admin@gym-nexus.test', 'admin');
      const created = await send(token, '/api/performance/reviews', 'POST', {
        employee_id: OTHER_EMPLOYEE_ID, review_period: '2097-Q3', review_type: 'QUARTERLY',
      });
      expect(created.status).toBe(201);
      const { data } = await created.json();
      const path = '/api/performance/reviews/' + data.id;
      try {
        expect(data.reviewerId).toBeNull();
        expect((await send(token, path + '/submit', 'POST')).status).toBe(200);
        for (const action of ['approve', 'reject']) {
          expect((await send(token, path + '/' + action, 'POST', {})).status).toBe(403);
        }
        expect((await send(adminToken, path + '/approve', 'POST')).status).toBe(200);
      } finally {
        await db.delete(performanceReviews).where(eq(performanceReviews.id, data.id));
      }
    });

    it('nobody can approve or reject a review they wrote themselves', async () => {
      const [review] = await db.insert(performanceReviews).values({
        employeeId: OTHER_EMPLOYEE_ID, reviewerId: TEST_EMPLOYEE_ID, reviewPeriod: '2097-Q8', tenantId: TEST_TENANT_ID, status: 'SUBMITTED',
      }).returning();
      try {
        expect((await send(managerToken, `/api/performance/reviews/${review.id}/approve`, 'POST')).status).toBe(403);
        expect((await send(managerToken, `/api/performance/reviews/${review.id}/reject`, 'POST', {})).status).toBe(403);
        expect((await db.select().from(performanceReviews).where(eq(performanceReviews.id, review.id)))[0].status).toBe('SUBMITTED');
      } finally {
        await db.delete(performanceReviews).where(eq(performanceReviews.id, review.id));
      }
    });

    it('a manager never sees the pay of someone who outranks them (decision 67)', async () => {
      const [boss] = await db.insert(jobTitles).values({ name: 'Test GM', code: 'TGM2', level: 999, tenantId: TEST_TENANT_ID }).returning();
      const bossId = randomUUID();
      await db.insert(employees).values({
        id: bossId, fullName: 'Boss Payee', employeeCode: 'EMPF98', branchId: TEST_BRANCH_ID, jobTitleId: boss.id, basicSalary: '90000',
        status: 'ACTIVE', employmentType: 'FULL_TIME', hireDate: '2020-01-01', tenantId: TEST_TENANT_ID,
      });
      const [record] = await db.insert(salaryRecords).values({
        employeeId: bossId, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, period: localToday().slice(0, 7), baseSalary: '90000', netSalary: '90000',
      }).returning();
      try {
        const list = await (await send(managerToken, '/api/payroll/salary-records?limit=100')).json();
        expect(list.data.map((row: { employee_id: string }) => row.employee_id)).not.toContain(bossId);
        expect((await send(managerToken, '/api/payroll/generate', 'POST', { period: localToday().slice(0, 7), employee_ids: [bossId] })).status).toBe(404);
        expect((await send(managerToken, `/api/payroll/salary-records/${record.id}`)).status).toBe(404);
        expect((await send(managerToken, `/api/payroll/salary-records/${record.id}/approve`, 'POST')).status).toBe(404);
        expect(await (await send(managerToken, '/api/payroll/export')).text()).not.toContain('Boss Payee');
        expect((await (await send(managerToken, `/api/employees/${bossId}`)).json()).data.basicSalary).toBeNull();
        expect((await (await send(adminToken, `/api/employees/${bossId}`)).json()).data.basicSalary).toBe('90000.00');
        expect((await send(adminToken, `/api/payroll/salary-records/${record.id}`)).status).toBe(200);
      } finally {
        await db.delete(salaryRecords).where(eq(salaryRecords.employeeId, bossId));
        await db.delete(employees).where(eq(employees.id, bossId));
        await db.delete(jobTitles).where(eq(jobTitles.id, boss.id));
      }
    });

    it('approved personal leave is unpaid at base / 30 a day, also when approved after generation (decision 67)', async () => {
      const period = localToday().slice(0, 7);
      const employeeId = randomUUID();
      await db.insert(employees).values({
        id: employeeId, fullName: 'Leave Taker', employeeCode: 'EMPF97', branchId: TEST_BRANCH_ID, jobTitleId: TEST_JOB_TITLE_ID, basicSalary: '31000',
        status: 'ACTIVE', employmentType: 'FULL_TIME', hireDate: '2020-01-01', tenantId: TEST_TENANT_ID,
      });
      const leave = (type: 'PERSONAL' | 'SICK', from: string, to: string, isHalfDay = false) => db.insert(leaveRequests).values({
        employeeId, leaveType: type, leaveStatus: 'APPROVED', isHalfDay,
        startDate: new Date(`${period}-${from}T09:00:00+08:00`), endDate: new Date(`${period}-${to}T18:00:00+08:00`),
      });
      const recordOf = async () => (await db.select().from(salaryRecords).where(eq(salaryRecords.employeeId, employeeId)))[0]!;
      try {
        await leave('PERSONAL', '02', '02');
        const generate = () => send(adminToken, '/api/payroll/generate', 'POST', { period, employee_ids: [employeeId] });
        expect((await generate()).status).toBe(200);
        expect(await recordOf()).toMatchObject({ deductions: '1033.00', personalLeaveDeduction: '1033.00' });
        // Before decision 67, leave days were recorded but only manual deductions were charged.
        await db.delete(salaryRecords).where(eq(salaryRecords.employeeId, employeeId));
        await db.insert(salaryRecords).values({
          employeeId, tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, period, baseSalary: '31000',
          leaveDays: { personal: 1 }, deductions: '50', netSalary: '30950',
        });
        for (let run = 0; run < 2; run++) {
          expect((await generate()).status).toBe(200);
          expect(await recordOf()).toMatchObject({ deductions: '1083.00', netSalary: '29917.00' });
        }
        await leave('PERSONAL', '03', '03');
        await leave('SICK', '05', '05');
        expect((await send(adminToken, '/api/payroll/generate', 'POST', { period, employee_ids: [employeeId] })).status).toBe(200);
        expect(await recordOf()).toMatchObject({ deductions: '2117.00', netSalary: '28883.00' });

        // A manual adjustment survives; a half personal day approved later adds 516
        await db.update(salaryRecords).set({ deductions: '2167', netSalary: '28833' }).where(eq(salaryRecords.employeeId, employeeId));
        await leave('PERSONAL', '08', '08', true);
        const early = await send(adminToken, `/api/payroll/salary-records/${(await recordOf()).id}/approve`, 'POST', {});
        expect([early.status, (await early.json()).error]).toEqual([409, '事假扣款有變動，請先重新計算再核准']);
        expect((await send(adminToken, '/api/payroll/generate', 'POST', { period, employee_ids: [employeeId] })).status).toBe(200);
        expect(await recordOf()).toMatchObject({ deductions: '2683.00', netSalary: '28317.00' });
        for (const status of ['APPROVED', 'PAID'] as const) {
          await db.update(salaryRecords).set({ status }).where(eq(salaryRecords.employeeId, employeeId));
          const day = status === 'APPROVED' ? '09' : '10';
          await leave('PERSONAL', day, day);
          expect((await generate()).status).toBe(200);
          expect(await recordOf()).toMatchObject({ deductions: '2683.00', netSalary: '28317.00' });
        }
      } finally {
        await db.delete(salaryRecords).where(eq(salaryRecords.employeeId, employeeId));
        await db.delete(leaveRequests).where(eq(leaveRequests.employeeId, employeeId));
        await db.delete(employees).where(eq(employees.id, employeeId));
      }
    });

    it('a manager cannot approve or reject the review of someone who outranks them', async () => {
      const [boss] = await db.insert(jobTitles).values({ name: 'Test GM', code: 'TGM', level: 999, tenantId: TEST_TENANT_ID }).returning();
      const bossId = randomUUID();
      await db.insert(employees).values({
        id: bossId, fullName: 'Boss Employee', employeeCode: 'EMPF99', branchId: TEST_BRANCH_ID, jobTitleId: boss.id,
        status: 'ACTIVE', employmentType: 'FULL_TIME', hireDate: '2020-01-01', tenantId: TEST_TENANT_ID,
      });
      const [review] = await db.insert(performanceReviews).values({
        employeeId: bossId, reviewPeriod: '2097-Q9', tenantId: TEST_TENANT_ID, status: 'SUBMITTED',
      }).returning();
      try {
        expect((await send(managerToken, `/api/performance/reviews/${review.id}/approve`, 'POST')).status).toBe(403);
        expect((await send(managerToken, `/api/performance/reviews/${review.id}/reject`, 'POST', {})).status).toBe(403);
        expect((await send(adminToken, `/api/performance/reviews/${review.id}/approve`, 'POST')).status).toBe(200);
      } finally {
        await db.delete(performanceReviews).where(eq(performanceReviews.id, review.id));
        await db.delete(employees).where(eq(employees.id, bossId));
        await db.delete(jobTitles).where(eq(jobTitles.id, boss.id));
      }
    });

    it.each([
      ['GET', '/api/payroll/salary-records'],
      ['GET', '/api/payroll/export'],
      ['POST', '/api/payroll/generate'],
      ['POST', '/api/payroll/batch-approve'],
      ['GET', '/api/performance/reviews'],
      ['GET', '/api/performance/team-dashboard'],
    ])('staff gets 403 on %s %s', async (method, path) => {
      const body = method === 'POST' ? { period: '2099-02', ids: [randomUUID()] } : undefined;
      const res = await send(staffToken, path, method, body);
      expect(res.status).toBe(403);
    });

    it('a manager can read branch reviews and salary records', async () => {
      expect((await send(managerToken, '/api/payroll/salary-records')).status).toBe(200);
      expect((await send(managerToken, '/api/performance/reviews')).status).toBe(200);
    });

    it.each([
      ['POST', '/api/payroll/promotions', { employee_id: TEST_EMPLOYEE_ID, type: 'PROMOTION', effective_date: '2000-01-01' }],
    ])('a manager gets 403 on %s %s (admin only)', async (method, path, body) => {
      const res = await send(managerToken, path, method, body);
      expect(res.status).toBe(403);
    });

    it('records the manager approving their own and branch salaries individually or in a batch, then paying', async () => {
      const salary = (employeeId: string, branchId: string, tenantId: string) => ({
        employeeId, branchId, tenantId, period: localToday().slice(0, 7), baseSalary: '0', netSalary: '0',
      });
      const [own, other, foreign] = await db.insert(salaryRecords).values([
        salary(TEST_EMPLOYEE_ID, TEST_BRANCH_ID, TEST_TENANT_ID), salary(OTHER_EMPLOYEE_ID, TEST_BRANCH_ID, TEST_TENANT_ID),
        salary(TEST_EMPLOYEE_B_ID, TEST_BRANCH_B_ID, TEST_TENANT_B_ID),
      ]).returning();
      const url = '/api/payroll/salary-records/';
      try {
        expect((await send(managerToken, url + foreign.id + '/approve', 'POST')).status).toBe(404);
        expect((await send(managerToken, url + foreign.id + '/pay', 'POST')).status).toBe(404);
        expect((await send(managerToken, url + own.id + '/approve', 'POST')).status).toBe(200);
        const batch = await send(managerToken, '/api/payroll/batch-approve', 'POST', { ids: [other.id, foreign.id] });
        expect((await batch.json()).data.approved_count).toBe(1);
        for (const row of [own, other]) {
          expect((await send(managerToken, url + row.id + '/pay', 'POST')).status).toBe(200);
          const detail = (await (await send(managerToken, url + row.id)).json()).data;
          expect(detail).toMatchObject({ approved_by: TEST_EMPLOYEE_ID, paid_by: TEST_EMPLOYEE_ID, approved_by_user_id: MANAGER_ID,
            paid_by_user_id: MANAGER_ID, approved_at: expect.any(String), paid_at: expect.any(String), status: 'PAID' });
        }
      } finally {
        await db.delete(salaryRecords).where(inArray(salaryRecords.id, [own.id, other.id, foreign.id]));
      }
    });

    it('an admin passes the role gate (random id -> 404, not 403)', async () => {
      const res = await send(adminToken, `/api/payroll/salary-records/${randomUUID()}/approve`, 'POST');
      expect(res.status).toBe(404);
    });
  });
});
