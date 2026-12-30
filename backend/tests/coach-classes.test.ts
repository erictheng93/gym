import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { and, eq, inArray, ne } from 'drizzle-orm';
import app from '../src/app.js';
import { generateCoachTokens } from '../src/services/coach-jwt.js';
import { decryptField } from '../src/services/personal-data.js';
import {
  db,
  bookings,
  classSessions,
  members,
  contracts,
  contractLogs,
  classRecords, notifications,
  users, employees, jobTitles, classes,
} from '../src/db/index.js';
import {
  createCoachIsolationFixtures,
  cleanupCoachTestFixtures,
  getCoachToken, authRequest,
  TEST_COACH_SESSION_ID,
  TEST_COACH_CLASS_ID,
  TEST_COACH_EMPLOYEE_ID,
  TEST_BOOKING_ID,
  TEST_SESSION_ID,
  TEST_TENANT_ID,
  TEST_TENANT_B_ID,
  TEST_BRANCH_ID,
  TEST_EMPLOYEE_ID,
  TEST_BRANCH_B_ID,
  TEST_EMPLOYEE_B_ID,
  TEST_JOB_TITLE_B_ID,
  TEST_MEMBER_ID,
  TEST_COUNT_PLAN_ID,
  TEST_CONTRACT_ID,
} from './helpers.js';
import { addDays, localToday } from '../src/utils/report-dates.js';

// =============================================================================
// Coach Profile, Schedule & Classes API Tests
// =============================================================================
// Covers:
//   GET  /api/coach/me/              - Coach profile with stats
//   GET  /api/coach/schedule         - Schedule for a date range
//   GET  /api/coach/schedule/today   - Today's classes
//   GET  /api/coach/classes          - List classes
//   GET  /api/coach/classes/:id      - Class detail
//   POST /api/coach/classes/:id/attendance - Mark attendance (booking ID)
//   POST /api/coach/classes/:id/cancel    - Cancel class (session ID)

const todayStr = localToday(new Date());
const MISSING_ID = '00000000-0000-4000-8000-ffffffffffff';

async function makeCoachRequest(path: string, options: RequestInit = {}) {
  const token = await getCoachToken();
  const headers = new Headers(options.headers);
  headers.set('X-Coach-Token', token);
  headers.set('X-Tenant-Id', TEST_TENANT_ID);
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  return app.request(path, { ...options, headers });
}

/** Request as a coach of ANOTHER tenant. */
function otherTenantCoachRequest(path: string, options: RequestInit = {}) {
  const { accessToken } = generateCoachTokens({
    id: TEST_EMPLOYEE_B_ID,
    employeeCode: 'OEMP01',
    branchId: TEST_BRANCH_B_ID,
    tenantId: TEST_TENANT_B_ID,
    jobTitle: 'COACH',
  });
  const headers = new Headers(options.headers);
  headers.set('X-Coach-Token', accessToken);
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  return app.request(path, { ...options, headers });
}

describe('Coach Profile, Schedule & Classes API', () => {
  // Rows created by individual tests; removed in afterAll before fixture cleanup
  const createdBookingIds: string[] = [];
  const createdContractIds: string[] = [];
  let memberSeq = 0;

  async function createMember() {
    memberSeq += 1;
    const [member] = await db.insert(members).values({
      fullName: `Class Test Member ${memberSeq}`,
      phone: `09778890${memberSeq.toString().padStart(2, '0')}`,
      memberCode: `M-CLS-${memberSeq.toString().padStart(2, '0')}`,
      branchId: TEST_BRANCH_ID,
      status: 'ACTIVE',
      joinDate: todayStr,
      tenantId: TEST_TENANT_ID,
    }).returning();
    return member;
  }

  async function createCountContract(memberId: string, contractNo: string) {
    const [contract] = await db.insert(contracts).values({
      contractNo,
      memberId,
      planId: TEST_COUNT_PLAN_ID,
      startDate: todayStr,
      originalEndDate: '2099-12-31',
      endDate: '2099-12-31',
      status: 'ACTIVE',
      totalAmount: '2000',
      paidAmount: '2000',
      paymentStatus: 'PAID',
      termsAccepted: true,
      remainingCounts: 5,
      branchId: TEST_BRANCH_ID,
      tenantId: TEST_TENANT_ID,
    }).returning();
    createdContractIds.push(contract.id);
    return contract;
  }

  async function createBooking(values: {
    sessionId: string;
    memberId: string;
    contractId?: string;
  }) {
    const [booking] = await db.insert(bookings).values({
      ...values,
      bookingStatus: 'CONFIRMED',
    }).returning();
    createdBookingIds.push(booking.id);
    return booking;
  }

  let otherUserId: string;
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${todayStr}T11:00:00+08:00`) });
    await createCoachIsolationFixtures();
    const [user] = await db.insert(users).values({ email: 'coach@other-gym.test', passwordHash: 'unused',
      role: 'staff', tenantId: TEST_TENANT_B_ID }).returning();
    otherUserId = user.id;
    await db.update(jobTitles).set({ code: 'SRCOACH' }).where(eq(jobTitles.id, TEST_JOB_TITLE_B_ID));
    await db.update(employees).set({ userId: user.id }).where(eq(employees.id, TEST_EMPLOYEE_B_ID));
  });

  afterEach(async () => {
    if (createdBookingIds.length > 0) {
      await db.delete(classRecords).where(inArray(classRecords.bookingId, createdBookingIds));
      await db.delete(notifications).where(inArray(notifications.referenceId, createdBookingIds));
      await db.delete(bookings).where(inArray(bookings.id, createdBookingIds));
      createdBookingIds.length = 0;
    }
    await db.delete(classRecords).where(eq(classRecords.bookingId, TEST_BOOKING_ID));
    await db.delete(classSessions).where(
      and(eq(classSessions.classId, TEST_COACH_CLASS_ID), ne(classSessions.id, TEST_COACH_SESSION_ID))
    );
    if (createdContractIds.length > 0) {
      await db.delete(contractLogs).where(inArray(contractLogs.contractId, createdContractIds));
      await db.delete(contracts).where(inArray(contracts.id, createdContractIds));
      createdContractIds.length = 0;
    }
    await db.update(bookings).set({
      bookingStatus: 'CONFIRMED',
      attendedAt: null,
      countDeducted: false,
      deductedCounts: 0,
      cancelReason: null,
      cancelledAt: null,
    }).where(eq(bookings.id, TEST_BOOKING_ID));
    await db.update(classSessions).set({
      sessionStatus: 'SCHEDULED',
      currentCount: 0,
      waitlistCount: 0,
      cancelledReason: null,
      cancelledAt: null,
    }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
    await db.update(classes).set({
      requiresCount: false,
      countDeduction: 1,
    }).where(eq(classes.id, TEST_COACH_CLASS_ID));
  });

  afterAll(async () => {
    if (createdBookingIds.length > 0) {
      await db.delete(classRecords).where(inArray(classRecords.bookingId, createdBookingIds));
      await db.delete(bookings).where(inArray(bookings.id, createdBookingIds));
    }
    await db.delete(classRecords).where(eq(classRecords.bookingId, TEST_BOOKING_ID));
    for (const contractId of createdContractIds) {
      await db.delete(contractLogs).where(eq(contractLogs.contractId, contractId));
    }
    await db.update(employees).set({ userId: null }).where(eq(employees.id, TEST_EMPLOYEE_B_ID));
    await db.delete(users).where(eq(users.id, otherUserId));
    await cleanupCoachTestFixtures();
    vi.useRealTimers();
  });

  // ===========================================================================
  // 1. Coach Profile
  // ===========================================================================

  describe('Coach Profile', () => {
    it('GET /api/coach/me returns the coach profile and stats', async () => {
      const response = await makeCoachRequest('/api/coach/me');

      expect(response.status).toBe(200);

      const json = await response.json();
      expect(json.success).toBe(true);
      expect(json.data.id).toBe(TEST_COACH_EMPLOYEE_ID);
      expect(json.data.employee_code).toBe('COACH001');
      expect(json.data.full_name).toBe('Test Coach');
      expect(json.data.branch_id).toBe(TEST_BRANCH_ID);
      expect(json.data.job_title).toBe('教練');
      expect(json.data.status).toBe('ACTIVE');

      // Fixtures: 1 active assignment, 1 scheduled session today
      expect(json.data.stats.student_count).toBe(1);
      expect(json.data.stats.today_class_count).toBe(1);
      expect(json.data.stats.week_class_count).toBe(1);
    });

    it('GET /api/coach/me without token should return 401', async () => {
      const response = await app.request('/api/coach/me', {
        method: 'GET',
      });

      expect(response.status).toBe(401);
    });
  });

  // ===========================================================================
  // 2. Schedule
  // ===========================================================================

  describe('Schedule', () => {
    it('GET /api/coach/schedule returns the coach session with its members for the range', async () => {
      const response = await makeCoachRequest(
        `/api/coach/schedule?start_date=${todayStr}&end_date=${todayStr}`
      );

      expect(response.status).toBe(200);

      const json = await response.json();
      expect(json.success).toBe(true);
      expect(json.data.date_range).toEqual({ start_date: todayStr, end_date: todayStr });
      expect(Array.isArray(json.data.availability)).toBe(true);

      const session = json.data.bookings.find((b: { id: string }) => b.id === TEST_COACH_SESSION_ID);
      expect(session).toBeDefined();
      expect(session.class_name).toBe('私人教練課');
      expect(session.session_date).toBe(todayStr);
      expect(session.status).toBe('SCHEDULED');
      expect(session.member.id).toBe(TEST_MEMBER_ID);
      expect(session.member.member_code).toBe('M000001');
      // Other coaches' sessions must not leak into this schedule
      expect(json.data.bookings.some((b: { id: string }) => b.id === TEST_SESSION_ID)).toBe(false);
    });

    it("GET /api/coach/schedule/today returns today's session with attendance summary", async () => {
      const response = await makeCoachRequest('/api/coach/schedule/today');

      expect(response.status).toBe(200);

      const json = await response.json();
      expect(json.success).toBe(true);
      expect(json.data.date).toBe(todayStr);
      expect(json.data.sessions).toHaveLength(1);
      expect(json.data.sessions[0].id).toBe(TEST_COACH_SESSION_ID);
      expect(json.data.sessions[0].attendance).toEqual({ confirmed: 1, attended: 0, noShow: 0 });
      expect(json.data.summary).toEqual({
        total_classes: 1,
        scheduled: 1,
        completed: 0,
        cancelled: 0,
      });
    });

    it('GET /api/coach/schedule/today for a coach in another tenant returns no sessions', async () => {
      const response = await otherTenantCoachRequest('/api/coach/schedule/today');

      expect(response.status).toBe(200);
      const json = await response.json();
      expect(json.data.sessions).toEqual([]);
      expect(json.data.summary.total_classes).toBe(0);
    });
  });

  // ===========================================================================
  // 3. Classes
  // ===========================================================================

  describe('Classes', () => {
    it("GET /api/coach/classes lists only the coach's sessions with their bookings", async () => {
      const response = await makeCoachRequest('/api/coach/classes');

      expect(response.status).toBe(200);

      const json = await response.json();
      expect(json.success).toBe(true);
      expect(json.meta.limit).toBe(20);
      expect(json.meta.offset).toBe(0);

      const session = json.data.find((s: { id: string }) => s.id === TEST_COACH_SESSION_ID);
      expect(session).toBeDefined();
      expect(session.class_name).toBe('私人教練課');
      expect(session.bookings).toHaveLength(1);
      expect(session.bookings[0].member_id).toBe(TEST_MEMBER_ID);
      expect(session.bookings[0].booking_status).toBe('CONFIRMED');
      expect(json.data.some((s: { id: string }) => s.id === TEST_SESSION_ID)).toBe(false);
    });

    it('GET /api/coach/classes with date filter only returns sessions on that date', async () => {
      const response = await makeCoachRequest(`/api/coach/classes?date=${todayStr}`);

      expect(response.status).toBe(200);

      const json = await response.json();
      expect(json.data.length).toBeGreaterThanOrEqual(1);
      for (const session of json.data) {
        expect(session.session_date).toBe(todayStr);
      }

      const empty = await (await makeCoachRequest('/api/coach/classes?date=1999-01-01')).json();
      expect(empty.data).toEqual([]);
      expect(empty.meta.total).toBe(0);
    });

    it('GET /api/coach/classes for a coach in another tenant returns nothing', async () => {
      const response = await otherTenantCoachRequest('/api/coach/classes');

      expect(response.status).toBe(200);
      const json = await response.json();
      expect(json.data).toEqual([]);
    });

    it('GET /api/coach/classes/:id returns session detail with bookings', async () => {
      const response = await makeCoachRequest(`/api/coach/classes/${TEST_COACH_SESSION_ID}`);

      expect(response.status).toBe(200);

      const json = await response.json();
      expect(json.success).toBe(true);
      expect(json.data.id).toBe(TEST_COACH_SESSION_ID);
      expect(json.data.class_id).toBe(TEST_COACH_CLASS_ID);
      expect(json.data.class_name).toBe('私人教練課');
      expect(json.data.session_date).toBe(todayStr);
      expect(json.data.start_time).toMatch(/^10:00/);
      expect(json.data.end_time).toMatch(/^11:00/);
      expect(json.data.status).toBe('SCHEDULED');
      expect(json.data.lesson_plan).toBeNull();
      expect(json.data.bookings).toHaveLength(1);
      expect(json.data.bookings[0]).toMatchObject({
        id: TEST_BOOKING_ID,
        member_id: TEST_MEMBER_ID,
        member_code: 'M000001',
        booking_status: 'CONFIRMED',
        record: null,
      });
    });

    it("GET /api/coach/classes/:id for another coach's session should return 403", async () => {
      // TEST_SESSION_ID belongs to TEST_EMPLOYEE_ID, not TEST_COACH_EMPLOYEE_ID
      const response = await makeCoachRequest(`/api/coach/classes/${TEST_SESSION_ID}`);

      expect(response.status).toBe(403);

      const json = await response.json();
      expect(json.success).toBe(false);
      expect(json.code).toBe('FORBIDDEN');
    });

    it("GET /api/coach/classes/:id from another tenant's coach should return 403 without leaking data", async () => {
      const response = await otherTenantCoachRequest(`/api/coach/classes/${TEST_COACH_SESSION_ID}`);

      expect(response.status).toBe(403);
      const json = await response.json();
      expect(json.code).toBe('FORBIDDEN');
      expect(JSON.stringify(json)).not.toContain('M000001');
    });

    it('GET /api/coach/classes/:id for non-existent session should return 404', async () => {
      const response = await makeCoachRequest(`/api/coach/classes/${MISSING_ID}`);

      expect(response.status).toBe(404);

      const json = await response.json();
      expect(json.success).toBe(false);
      expect(json.code).toBe('NOT_FOUND');
    });
  });

  // ===========================================================================
  // 4. Attendance
  // ===========================================================================

  describe('Attendance', () => {
    it('attended=true marks the booking ATTENDED and stamps attended_at', async () => {
      const response = await makeCoachRequest(`/api/coach/classes/${TEST_BOOKING_ID}/attendance`, {
        method: 'POST',
        body: JSON.stringify({ attended: true }),
      });

      expect(response.status).toBe(200);

      const json = await response.json();
      expect(json.success).toBe(true);
      expect(json.status).toBe('ATTENDED');

      const [row] = await db.select().from(bookings).where(eq(bookings.id, TEST_BOOKING_ID));
      expect(row.bookingStatus).toBe('ATTENDED');
      expect(row.attendedAt).not.toBeNull();
    });

    it('attended=false marks the booking NO_SHOW without attended_at', async () => {
      const member = await createMember();
      const booking = await createBooking({
        sessionId: TEST_COACH_SESSION_ID,
        memberId: member.id,
      });

      const response = await makeCoachRequest(`/api/coach/classes/${booking.id}/attendance`, {
        method: 'POST',
        body: JSON.stringify({ attended: false }),
      });

      expect(response.status).toBe(200);

      const json = await response.json();
      expect(json.success).toBe(true);
      expect(json.status).toBe('NO_SHOW');

      const [row] = await db.select().from(bookings).where(eq(bookings.id, booking.id));
      expect(row.bookingStatus).toBe('NO_SHOW');
      expect(row.attendedAt).toBeNull();
    });

    async function markWithRecord(classRecord: Record<string, string>) {
      const response = await makeCoachRequest(`/api/coach/classes/${TEST_BOOKING_ID}/attendance`, {
        method: 'POST', body: JSON.stringify({ attended: true, class_record: classRecord }),
      });
      expect(response.status).toBe(200);
      const [record] = await db.select().from(classRecords).where(eq(classRecords.bookingId, TEST_BOOKING_ID));
      return record;
    }

    it('encrypts attendance health text and returns readable class and student details', async () => {
      const record = await markWithRecord({
        warmup: '慢跑 5 分鐘', member_condition: '輕微疲勞', coach_notes: '狀況良好', next_plan: '加重 5kg',
      });
      expect(record.warmupContent).toBe('慢跑 5 分鐘');
      expect(record.memberCondition).toMatch(/^v1\./);
      expect(record.coachNotes).toMatch(/^v1\./);
      expect(decryptField('class_records.member_condition:' + record.id, record.memberCondition!)).toBe('輕微疲勞');
      expect(decryptField('class_records.coach_notes:' + record.id, record.coachNotes!)).toBe('狀況良好');
      expect(record.nextPlan).toBe('加重 5kg');
      expect(record.coachId).toBe(TEST_COACH_EMPLOYEE_ID);

      // The session detail exposes the record for that booking
      const detail = await (await makeCoachRequest(`/api/coach/classes/${TEST_COACH_SESSION_ID}`)).json();
      const detailBooking = detail.data.bookings.find((b: { id: string }) => b.id === TEST_BOOKING_ID);
      expect(detailBooking.record).toMatchObject({ member_condition: '輕微疲勞', coach_notes: '狀況良好' });
      const student = await (await makeCoachRequest(`/api/coach/students/${TEST_MEMBER_ID}`)).json();
      expect(student.data.class_history[0]).toMatchObject({ id: TEST_BOOKING_ID, coach_notes: '狀況良好' });
    });

    it('preserves omitted health text on repeat attendance and clears empty strings to NULL', async () => {
      const first = await markWithRecord({ member_condition: '輕微疲勞', coach_notes: '狀況良好' });
      expect(await markWithRecord({ next_plan: '伸展' })).toMatchObject({
        id: first.id, nextPlan: '伸展', memberCondition: first.memberCondition, coachNotes: first.coachNotes,
      });
      expect(await markWithRecord({ member_condition: '', coach_notes: '' })).toMatchObject({
        id: first.id, memberCondition: null, coachNotes: null,
      });
    });

    it('re-encrypts updated health text on repeat attendance and returns the new values', async () => {
      const first = await markWithRecord({ member_condition: '第一次狀況', coach_notes: '第一次備註' });
      const second = await markWithRecord({ member_condition: '第二次狀況', coach_notes: '第二次備註' });
      expect(second.id).toBe(first.id);
      expect(second.memberCondition).toMatch(/^v1\./);
      expect(second.coachNotes).toMatch(/^v1\./);
      expect(second.memberCondition).not.toBe(first.memberCondition);
      expect(second.coachNotes).not.toBe(first.coachNotes);
      expect(decryptField('class_records.member_condition:' + second.id, second.memberCondition!)).toBe('第二次狀況');
      expect(decryptField('class_records.coach_notes:' + second.id, second.coachNotes!)).toBe('第二次備註');

      const detail = await (await makeCoachRequest(`/api/coach/classes/${TEST_COACH_SESSION_ID}`)).json();
      const detailBooking = detail.data.bookings.find((b: { id: string }) => b.id === TEST_BOOKING_ID);
      expect(detailBooking.record).toMatchObject({ member_condition: '第二次狀況', coach_notes: '第二次備註' });
      const student = await (await makeCoachRequest(`/api/coach/students/${TEST_MEMBER_ID}`)).json();
      expect(student.data.class_history[0]).toMatchObject({ id: TEST_BOOKING_ID, coach_notes: '第二次備註' });
    });

    it('refuses attendance on cancelled bookings and cancelled sessions without consuming credits', async () => {
      const member = await createMember();
      const contract = await createCountContract(member.id, 'C-CLS-CANCEL');
      const booking = await createBooking({ sessionId: TEST_COACH_SESSION_ID, memberId: member.id, contractId: contract.id });
      const attend = () => makeCoachRequest(`/api/coach/classes/${booking.id}/attendance`, {
        method: 'POST', body: JSON.stringify({ attended: true }),
      });
      await db.update(bookings).set({ bookingStatus: 'CANCELLED' }).where(eq(bookings.id, booking.id));
      expect((await attend()).status).toBe(400);
      await db.update(bookings).set({ bookingStatus: 'CONFIRMED' }).where(eq(bookings.id, booking.id));
      await db.update(classSessions).set({ sessionStatus: 'CANCELLED' }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
      try {
        expect((await attend()).status).toBe(400);
        const [stored] = await db.select().from(contracts).where(eq(contracts.id, contract.id));
        expect(stored.remainingCounts).toBe(5);
      } finally {
        await db.update(classSessions).set({ sessionStatus: 'SCHEDULED' }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
      }
    });

    it('cannot spend the credits on the original contract after a transfer', async () => {
      const member = await createMember();
      const contract = await createCountContract(member.id, 'C-CLS-TRANSFER');
      const booking = await createBooking({ sessionId: TEST_COACH_SESSION_ID, memberId: member.id, contractId: contract.id });
      await db.update(contracts).set({ status: 'TRANSFERRED' }).where(eq(contracts.id, contract.id));
      const response = await makeCoachRequest(`/api/coach/classes/${booking.id}/attendance`, {
        method: 'POST', body: JSON.stringify({ attended: true }),
      });
      expect(response.status).toBe(400);
      const [stored] = await db.select().from(bookings).where(eq(bookings.id, booking.id));
      expect(stored.bookingStatus).toBe('CONFIRMED');
    });

    it('caps a legacy multi-credit class at one credit and logs it once', async () => {
      await db.update(classes).set({ countDeduction: 2 }).where(eq(classes.id, TEST_COACH_CLASS_ID));
      const member = await createMember();
      const contract = await createCountContract(member.id, 'C-CLS-COUNT-1');
      const booking = await createBooking({
        sessionId: TEST_COACH_SESSION_ID,
        memberId: member.id,
        contractId: contract.id,
      });

      const key = crypto.randomUUID();
      const attend = () => makeCoachRequest(`/api/coach/classes/${booking.id}/attendance`, {
        method: 'POST', headers: { 'Idempotency-Key': key },
        body: JSON.stringify({ attended: true }),
      });

      const concurrent = await Promise.all([attend(), attend()]);
      expect(concurrent.map(response => response.status)).toEqual([200, 200]);

      const [afterFirst] = await db.select().from(contracts).where(eq(contracts.id, contract.id));
      expect(afterFirst.remainingCounts).toBe(4);
      const [bookingRow] = await db.select().from(bookings).where(eq(bookings.id, booking.id));
      expect(bookingRow.countDeducted).toBe(true);
      const logs = await db.select().from(contractLogs).where(eq(contractLogs.contractId, contract.id));
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ logType: 'CLASS_USED', daysAffected: 1 });

      // Marking the same booking again must not deduct a second class
      expect((await attend()).status).toBe(200);
      const [afterSecond] = await db.select().from(contracts).where(eq(contracts.id, contract.id));
      expect(afterSecond.remainingCounts).toBe(4);

      await db.update(classes).set({ countDeduction: 4 }).where(eq(classes.id, TEST_COACH_CLASS_ID));
      const correction = () => makeCoachRequest(`/api/coach/classes/${booking.id}/attendance`, {
        method: 'POST', body: JSON.stringify({ attended: false, reason: '點名更正' }),
      });
      expect((await Promise.all([correction(), correction()])).map(r => r.status)).toEqual([200, 200]);
      expect((await attend()).status).toBe(200); // Old request replays without reverting the later correction.
      expect((await db.select().from(contracts).where(eq(contracts.id, contract.id)))[0].remainingCounts).toBe(5);
      const [corrected] = await db.select().from(bookings).where(eq(bookings.id, booking.id));
      expect(corrected).toMatchObject({ bookingStatus: 'NO_SHOW', countDeducted: false, deductedCounts: 0, attendedAt: null });
      expect((await db.select().from(contractLogs).where(eq(contractLogs.contractId, contract.id)))
        .map(log => [log.logType, log.daysAffected]).sort()).toEqual([['CLASS_REFUND', 1], ['CLASS_USED', 1]]);
      expect((await makeCoachRequest(`/api/coach/classes/${booking.id}/attendance`, { method: 'POST',
        headers: { 'Idempotency-Key': key }, body: JSON.stringify({ attended: false }) })).status).toBe(409);
      await db.update(classes).set({ countDeduction: 1 }).where(eq(classes.id, TEST_COACH_CLASS_ID));
    });

    it('restores precisely the charged balance on a direct ATTENDED to NO_SHOW correction', async () => {
      const member = await createMember();
      const contract = await createCountContract(member.id, 'C-CLS-DIRECT');
      const booking = await createBooking({ sessionId: TEST_COACH_SESSION_ID, memberId: member.id, contractId: contract.id });
      const mark = (attended: boolean) => makeCoachRequest(`/api/coach/classes/${booking.id}/attendance`, {
        method: 'POST', body: JSON.stringify({ attended, reason: '點名更正' }),
      });
      expect((await mark(true)).status).toBe(200);
      expect((await db.select().from(contracts).where(eq(contracts.id, contract.id)))[0].remainingCounts).toBe(4);
      expect((await mark(false)).status).toBe(200);
      expect((await db.select().from(contracts).where(eq(contracts.id, contract.id)))[0].remainingCounts).toBe(5);
      expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0])
        .toMatchObject({ bookingStatus: 'NO_SHOW', attendedAt: null, countDeducted: false, deductedCounts: 0 });
      expect((await db.select().from(contractLogs).where(eq(contractLogs.contractId, contract.id)))
        .map(row => [row.logType, row.daysAffected]).sort()).toEqual([['CLASS_REFUND', 1], ['CLASS_USED', 1]]);
    });

    it('refunds a legacy deduction only when the log explicitly identifies the booking', async () => {
      const member = await createMember();
      const contract = await createCountContract(member.id, 'C-CLS-LEGACY');
      const booking = await createBooking({ sessionId: TEST_COACH_SESSION_ID, memberId: member.id, contractId: contract.id });
      await db.update(bookings).set({ bookingStatus: 'ATTENDED', countDeducted: true, deductedCounts: null })
        .where(eq(bookings.id, booking.id));
      const correct = () => makeCoachRequest(`/api/coach/classes/${booking.id}/attendance`, {
        method: 'POST', body: JSON.stringify({ attended: false, reason: '點名更正' }),
      });
      await db.update(bookings).set({ bookingStatus: 'NO_SHOW' }).where(eq(bookings.id, booking.id));
      const restoreAttendance = await makeCoachRequest(`/api/coach/classes/${booking.id}/attendance`, {
        method: 'POST', body: JSON.stringify({ attended: true, reason: '點名更正' }),
      });
      expect(restoreAttendance.status).toBe(200);
      expect((await db.select().from(contracts).where(eq(contracts.id, contract.id)))[0].remainingCounts).toBe(5);
      const missing = await correct();
      expect(missing.status).toBe(409);
      expect((await missing.json()).error).toContain('原始扣堂紀錄');
      await db.insert(contractLogs).values({
        contractId: contract.id, logType: 'CLASS_USED', daysAffected: 3, reason: `課程點名 - ${booking.id}`,
      });
      expect((await correct()).status).toBe(200);
      expect((await db.select().from(contracts).where(eq(contracts.id, contract.id)))[0].remainingCounts).toBe(8);
    });

    it('corrects an unlimited legacy attendance without crediting a nonexistent balance', async () => {
      const [session] = await db.insert(classSessions).values({ classId: TEST_COACH_CLASS_ID, branchId: TEST_BRANCH_ID,
        instructorId: TEST_COACH_EMPLOYEE_ID, sessionDate: todayStr, startTime: '08:10', endTime: '09:10', maxCapacity: 2 }).returning();
      const booking = await createBooking({ sessionId: session.id, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID });
      await db.update(bookings).set({ bookingStatus: 'ATTENDED', countDeducted: true }).where(eq(bookings.id, booking.id));
      const mark = (attended: boolean) => makeCoachRequest(`/api/coach/classes/${booking.id}/attendance`, {
        method: 'POST', body: JSON.stringify({ attended, reason: '點名更正' }),
      });
      expect((await mark(false)).status).toBe(200);
      expect((await mark(true)).status).toBe(200);
      expect((await mark(false)).status).toBe(200);
      expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0])
        .toMatchObject({ bookingStatus: 'NO_SHOW', deductedCounts: 0, countDeducted: false });
      expect((await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID)))[0].remainingCounts).toBeNull();
      expect(await db.select().from(contractLogs).where(eq(contractLogs.contractId, TEST_CONTRACT_ID))).toHaveLength(0);
    });

    it('rejects first roll call before the window opens', async () => {
      const [session] = await db.insert(classSessions).values({ classId: TEST_COACH_CLASS_ID, branchId: TEST_BRANCH_ID,
        instructorId: TEST_COACH_EMPLOYEE_ID, sessionDate: todayStr, startTime: '14:05', endTime: '15:05', maxCapacity: 2 }).returning();
      const booking = await createBooking({ sessionId: session.id, memberId: TEST_MEMBER_ID });
      const result = await makeCoachRequest(`/api/coach/classes/${booking.id}/attendance`, {
        method: 'POST', body: JSON.stringify({ attended: true }),
      });
      expect(result.status).toBe(400);
      expect((await result.json()).error).toContain('30 分鐘');
    });

    it('rejects both attendance states for a future session', async () => {
      const [session] = await db.insert(classSessions).values({ classId: TEST_COACH_CLASS_ID, branchId: TEST_BRANCH_ID,
        instructorId: TEST_COACH_EMPLOYEE_ID, sessionDate: '2099-12-25', startTime: '10:00', endTime: '11:00', maxCapacity: 2 }).returning();
      const booking = await createBooking({ sessionId: session.id, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID });
      for (const attended of [true, false]) {
        const res = await makeCoachRequest(`/api/coach/classes/${booking.id}/attendance`, {
          method: 'POST', body: JSON.stringify({ attended, reason: '點名更正' }),
        });
        expect(res.status).toBe(400);
        expect((await res.json()).error).toContain('點名開放時間');
      }
      expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0].bookingStatus).toBe('CONFIRMED');
    });

    it('does not deduct a class when the member is marked NO_SHOW', async () => {
      const member = await createMember();
      const contract = await createCountContract(member.id, 'C-CLS-COUNT-2');
      const booking = await createBooking({
        sessionId: TEST_COACH_SESSION_ID,
        memberId: member.id,
        contractId: contract.id,
      });

      const response = await makeCoachRequest(`/api/coach/classes/${booking.id}/attendance`, {
        method: 'POST',
        body: JSON.stringify({ attended: false }),
      });
      expect(response.status).toBe(200);

      const [row] = await db.select().from(contracts).where(eq(contracts.id, contract.id));
      expect(row.remainingCounts).toBe(5);
    });

    it("rejects attendance for a booking on another coach's session with 403", async () => {
      const member = await createMember();
      const booking = await createBooking({ sessionId: TEST_SESSION_ID, memberId: member.id });

      const response = await makeCoachRequest(`/api/coach/classes/${booking.id}/attendance`, {
        method: 'POST',
        body: JSON.stringify({ attended: true }),
      });

      expect(response.status).toBe(403);
      expect((await response.json()).code).toBe('FORBIDDEN');
      const [row] = await db.select().from(bookings).where(eq(bookings.id, booking.id));
      expect(row.bookingStatus).toBe('CONFIRMED');
    });

    it('rejects attendance from a coach of another tenant with 403', async () => {
      const member = await createMember();
      const booking = await createBooking({ sessionId: TEST_COACH_SESSION_ID, memberId: member.id });

      const response = await otherTenantCoachRequest(`/api/coach/classes/${booking.id}/attendance`, {
        method: 'POST',
        body: JSON.stringify({ attended: true }),
      });

      expect(response.status).toBe(403);
      const [row] = await db.select().from(bookings).where(eq(bookings.id, booking.id));
      expect(row.bookingStatus).toBe('CONFIRMED');
    });

    it('for non-existent booking should return 404', async () => {
      const response = await makeCoachRequest(`/api/coach/classes/${MISSING_ID}/attendance`, {
        method: 'POST',
        body: JSON.stringify({ attended: true }),
      });

      expect(response.status).toBe(404);

      const json = await response.json();
      expect(json.success).toBe(false);
      expect(json.code).toBe('NOT_FOUND');
    });

    it('rejects a body without the attended flag with 400', async () => {
      const response = await makeCoachRequest(`/api/coach/classes/${TEST_BOOKING_ID}/attendance`, {
        method: 'POST',
        body: JSON.stringify({}),
      });

      expect(response.status).toBe(400);
    });
  });

  // ===========================================================================
  // 5. Cancel
  // ===========================================================================

  describe('Cancel', () => {
    it("rejects cancellation from another tenant's coach with 403 and leaves the session untouched", async () => {
      const response = await otherTenantCoachRequest(`/api/coach/classes/${TEST_COACH_SESSION_ID}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'not mine' }),
      });

      expect(response.status).toBe(403);
      const [row] = await db.select().from(classSessions).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
      expect(row.sessionStatus).toBe('SCHEDULED');
    });

    it("cannot complete another coach's session or another tenant's session", async () => {
      // Overdue with no bookings, so only the ownership check can refuse it.
      const [session] = await db.insert(classSessions).values({
        classId: TEST_COACH_CLASS_ID, branchId: TEST_BRANCH_ID, instructorId: TEST_EMPLOYEE_ID,
        sessionDate: todayStr, startTime: '07:30', endTime: '08:30', maxCapacity: 2,
      }).returning();
      const path = `/api/coach/classes/${session.id}/complete`;
      expect((await makeCoachRequest(path, { method: 'POST' })).status).toBe(403);
      expect((await otherTenantCoachRequest(path, { method: 'POST' })).status).toBe(403);
      const [saved] = await db.select().from(classSessions).where(eq(classSessions.id, session.id));
      expect(saved.sessionStatus).toBe('SCHEDULED');
    });

    it('completes an overdue session after all attendance is recorded', async () => {
      const [session] = await db.insert(classSessions).values({
        classId: TEST_COACH_CLASS_ID, branchId: TEST_BRANCH_ID, instructorId: TEST_COACH_EMPLOYEE_ID,
        sessionDate: addDays(todayStr, -2), startTime: '07:30', endTime: '08:30', maxCapacity: 2,
      }).returning();
      const present = await createBooking({ sessionId: session.id, memberId: TEST_MEMBER_ID });
      const absent = await createBooking({ sessionId: session.id, memberId: (await createMember()).id });
      const complete = () => makeCoachRequest(`/api/coach/classes/${session.id}/complete`, { method: 'POST' });
      expect((await complete()).status).toBe(409);
      const mark = (id: string, attended: boolean) => makeCoachRequest(`/api/coach/classes/${id}/attendance`, {
        method: 'POST', body: JSON.stringify({ attended, reason: '點名更正' }),
      });
      expect((await mark(present.id, true)).status).toBe(400);
      const staffMark = (id: string, attended: boolean) => authRequest(`/api/bookings/${id}/attend`, {
        method: 'POST', body: JSON.stringify({ attended, reason: '點名更正' }),
      });
      expect((await staffMark(present.id, true)).status).toBe(200);
      expect((await complete()).status).toBe(409);
      expect((await staffMark(absent.id, false)).status).toBe(200);
      expect((await complete()).status).toBe(200);
      expect((await complete()).status).toBe(200);
      const [saved] = await db.select().from(classSessions).where(eq(classSessions.id, session.id));
      expect(saved.sessionStatus).toBe('COMPLETED');
    });

    it('keeps roll-call notes and refunds the charged class once on cancellation', async () => {
      const member = await createMember();
      const contract = await createCountContract(member.id, 'C-CANCEL-REFUND');
      const [session] = await db.insert(classSessions).values({
        classId: TEST_COACH_CLASS_ID, branchId: TEST_BRANCH_ID, instructorId: TEST_COACH_EMPLOYEE_ID,
        sessionDate: todayStr, startTime: '09:05', endTime: '10:05', maxCapacity: 2,
      }).returning();
      const booking = await createBooking({ sessionId: session.id, memberId: member.id, contractId: contract.id });
      await db.update(classes).set({ requiresCount: true, countDeduction: 2 }).where(eq(classes.id, TEST_COACH_CLASS_ID));
      try {
        const mark = await makeCoachRequest(`/api/coach/classes/${booking.id}/attendance`, {
          method: 'POST', body: JSON.stringify({ attended: true, notes: '點名備註' }),
        });
        expect(mark.status).toBe(200);
        const [record] = await db.select().from(classRecords).where(eq(classRecords.bookingId, booking.id));
        expect(decryptField('class_records.coach_notes:' + record.id, record.coachNotes!)).toBe('點名備註');
        expect((await db.select().from(contracts).where(eq(contracts.id, contract.id)))[0].remainingCounts).toBe(4);
        const cancel = () => makeCoachRequest(`/api/coach/classes/${session.id}/cancel`, {
          method: 'POST', body: JSON.stringify({ reason: '課程取消測試' }),
        });
        expect((await cancel()).status).toBe(200);
        expect((await cancel()).status).toBe(400);
        const [saved] = await db.select().from(contracts).where(eq(contracts.id, contract.id));
        expect(saved.remainingCounts).toBe(contract.remainingCounts);
        expect((await db.select().from(contractLogs).where(eq(contractLogs.contractId, contract.id)))
          .map(log => log.logType).sort()).toEqual(['CLASS_REFUND', 'CLASS_USED']);
      } finally {
        await db.update(classes).set({ requiresCount: false, countDeduction: 1 }).where(eq(classes.id, TEST_COACH_CLASS_ID));
      }
    });

    it('cancels confirmed and waiting bookings and clears both counters', async () => {
      await db.update(bookings).set({ bookingStatus: 'ATTENDED', attendedAt: new Date() })
        .where(eq(bookings.id, TEST_BOOKING_ID));

      const member = await createMember();
      const confirmed = await createBooking({
        sessionId: TEST_COACH_SESSION_ID,
        memberId: member.id,
      });

      const waitingMember = await createMember();
      const waiting = await createBooking({ sessionId: TEST_COACH_SESSION_ID, memberId: waitingMember.id });
      await db.update(bookings).set({ bookingStatus: 'WAITLIST', waitlistPosition: 1 }).where(eq(bookings.id, waiting.id));
      await db.update(classSessions).set({ waitlistCount: 1 }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
      const key = crypto.randomUUID();
      const cancel = () => makeCoachRequest(`/api/coach/classes/${TEST_COACH_SESSION_ID}/cancel`, {
        method: 'POST', headers: { 'Idempotency-Key': key },
        body: JSON.stringify({ reason: 'Personal emergency' }),
      });

      const responses = await Promise.all([cancel(), cancel()]);
      expect(responses.map(response => response.status).sort()).toEqual([200, 200]);
      expect((await responses.find(response => response.ok)!.json()).success).toBe(true);

      const [session] = await db.select().from(classSessions).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
      expect(session).toMatchObject({ sessionStatus: 'CANCELLED', currentCount: 0, waitlistCount: 0 });
      expect((await db.select().from(bookings).where(eq(bookings.id, waiting.id)))[0]).toMatchObject({ bookingStatus: 'CANCELLED', waitlistPosition: null });
      expect(session.cancelledReason).toBe('Personal emergency');
      expect(session.cancelledAt).not.toBeNull();

      const [cancelledBooking] = await db.select().from(bookings).where(eq(bookings.id, confirmed.id));
      expect(cancelledBooking.bookingStatus).toBe('CANCELLED');
      expect(cancelledBooking.cancelReason).toContain('Personal emergency');

      const notices = await db.select().from(notifications)
        .where(inArray(notifications.referenceId, [confirmed.id, waiting.id]));
      expect(notices.map(notice => notice.targetMemberId).sort()).toEqual([member.id, waitingMember.id].sort());
      expect(notices.every(notice => notice.message?.includes('Personal emergency'))).toBe(true);

      // Already-attended bookings also become cancelled.
      const [attendedBooking] = await db.select().from(bookings).where(eq(bookings.id, TEST_BOOKING_ID));
      expect(attendedBooking.bookingStatus).toBe('CANCELLED');
    });

    it('without reason should return 400', async () => {
      const response = await makeCoachRequest(`/api/coach/classes/${TEST_COACH_SESSION_ID}/cancel`, {
        method: 'POST',
        body: JSON.stringify({}),
      });

      expect(response.status).toBe(400);
    });

    it('for already cancelled session should return 400 ALREADY_CANCELLED', async () => {
      await db.update(classSessions).set({ sessionStatus: 'CANCELLED' })
        .where(eq(classSessions.id, TEST_COACH_SESSION_ID));
      const response = await makeCoachRequest(`/api/coach/classes/${TEST_COACH_SESSION_ID}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Trying to cancel again' }),
      });

      expect(response.status).toBe(400);

      const json = await response.json();
      expect(json.success).toBe(false);
      expect(json.code).toBe('ALREADY_CANCELLED');
    });

    it('for a COMPLETED session should return 400 ALREADY_COMPLETED', async () => {
      const [completed] = await db.insert(classSessions).values({
        classId: TEST_COACH_CLASS_ID,
        branchId: TEST_BRANCH_ID,
        instructorId: TEST_COACH_EMPLOYEE_ID,
        sessionDate: todayStr,
        startTime: '14:15',
        endTime: '15:15',
        maxCapacity: 1,
        currentCount: 0,
        waitlistCount: 0,
        sessionStatus: 'COMPLETED',
      }).returning();

      const response = await makeCoachRequest(`/api/coach/classes/${completed.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'too late' }),
      });

      expect(response.status).toBe(400);
      expect((await response.json()).code).toBe('ALREADY_COMPLETED');
    });

    it('for a non-existent session should return 404', async () => {
      const response = await makeCoachRequest(`/api/coach/classes/${MISSING_ID}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'x' }),
      });

      expect(response.status).toBe(404);
    });
  });
});
