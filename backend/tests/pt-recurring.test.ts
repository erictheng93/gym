import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  auditLogs, bookings, branches, classSessions, coachAvailability, coachMemberAssignments,
  coachTimeOff, contractLogs, contracts, employees, members, membershipPlans, notifications, ptSessions, tenants, users,
} from '../src/db/index.js';
import { db } from '../src/db/index.js';
import { generateCoachTokens } from '../src/services/coach-jwt.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { whileUncommitted } from './blocked-by.js';
import {
  cleanupCoachTestFixtures, coachRequest, createAuthClient, createCoachTestFixtures, getAuthToken,
  getCoachToken, memberAuthRequest, TEST_BRANCH_B_ID, TEST_BRANCH_ID, TEST_CLASS_ID,
  TEST_COACH_EMPLOYEE_ID, TEST_COACH_JOB_TITLE_ID, TEST_CONTRACT_ID, TEST_COUNT_PLAN_ID, TEST_PLAN_ID,
  TEST_EMPLOYEE_ID, TEST_MEMBER_B_ID, TEST_MEMBER_ID, TEST_TENANT_ID, TEST_USER_ID,
} from './helpers.js';

const today = localToday();
// Pick a future date 2 days from now so it is always a valid future weekday.
const firstDate = addDays(today, 2);
const dow = new Date(firstDate).getUTCDay();
const weeks = (n: number, start = firstDate) => Array.from({ length: n }, (_, i) => addDays(start, i * 7));
const WEEKDAY_NAMES = ['日', '一', '二', '三', '四', '五', '六'];

let token: string;
const coachApi = (path: string, method = 'GET', body?: unknown, customToken = token) =>
  coachRequest('/api/coach' + path, {
    token: customToken,
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

const SECOND_CONTRACT_ID = '00000000-0000-4000-8000-0000000000d2';
const OTHER_MEMBER_ID = '00000000-0000-4000-8000-0000000000d3';
const SECOND_COACH_EMPLOYEE_ID = '00000000-0000-4000-8000-0000000000d4';
const SECOND_COACH_USER_ID = '00000000-0000-4000-8000-0000000000d6';

describe('Task 1: recurring PT booking', () => {
  beforeEach(async () => {
    await db.delete(contractLogs).where(eq(contractLogs.tenantId, TEST_TENANT_ID));
    await createCoachTestFixtures();
    token ??= await getCoachToken();
    await db.update(tenants).set({
      settings: { system: { bookingSettings: { advanceBookingDays: 14, groupClassesEnabled: true } } },
    }).where(eq(tenants.id, TEST_TENANT_ID));
    await db.update(contracts).set({
      planId: TEST_COUNT_PLAN_ID,
      remainingCounts: 20,
      startDate: addDays(today, -10),
      endDate: addDays(today, 200),
      originalEndDate: addDays(today, 200),
      status: 'ACTIVE',
    }).where(eq(contracts.id, TEST_CONTRACT_ID));
    await db.delete(coachAvailability).where(eq(coachAvailability.tenantId, TEST_TENANT_ID));
    await db.update(bookings).set({ contractId: null }).where(eq(bookings.contractId, TEST_CONTRACT_ID));
    await db.insert(coachAvailability).values({
      tenantId: TEST_TENANT_ID,
      coachId: TEST_COACH_EMPLOYEE_ID,
      dayOfWeek: dow,
      startTime: '09:00',
      endTime: '21:00',
    });
  });

  afterEach(async () => {
    await db.delete(notifications).where(eq(notifications.tenantId, TEST_TENANT_ID));
    await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
    await db.delete(coachTimeOff).where(eq(coachTimeOff.tenantId, TEST_TENANT_ID));
    await db.delete(bookings).where(eq(bookings.memberId, OTHER_MEMBER_ID));
    await db.delete(contracts).where(eq(contracts.id, SECOND_CONTRACT_ID));
    await db.delete(members).where(eq(members.id, OTHER_MEMBER_ID));
    await cleanupCoachTestFixtures();
  });

  it('books 10 weekly slots despite 14-day member advance limit, while member self-booking stays capped at 14 days', async () => {
    const dates = weeks(10);
    const res = await coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID,
      startTime: '19:00',
      dates,
      preview: false,
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.created).toHaveLength(10);
    expect(body.data.skipped).toEqual([]);

    // Member sees all 10 sessions
    const memberRes = await memberAuthRequest('/api/member/pt/sessions');
    expect(memberRes.status).toBe(200);
    const memberJson = await memberRes.json();
    expect(memberJson.data).toHaveLength(10);

    // One consolidated notification for member, 0 for coach
    const notices = await db.select().from(notifications).where(and(
      eq(notifications.tenantId, TEST_TENANT_ID),
      eq(notifications.notificationType, 'pt_booked'),
    ));
    expect(notices.filter(n => n.targetMemberId === TEST_MEMBER_ID)).toHaveLength(1);
    expect(notices.filter(n => n.targetEmployeeId === TEST_COACH_EMPLOYEE_ID)).toHaveLength(0);
    const msg = notices[0]!.message;
    expect(msg).toContain(`每週${WEEKDAY_NAMES[dow]} 19:00`);
    expect(msg).toContain('共 10 堂');

    // Member self-booking on day 15 is still rejected
    const day15 = addDays(today, 15);
    await db.insert(coachAvailability).values({
      tenantId: TEST_TENANT_ID,
      coachId: TEST_COACH_EMPLOYEE_ID,
      dayOfWeek: new Date(day15).getUTCDay(),
      startTime: '09:00',
      endTime: '21:00',
    }).onConflictDoNothing();
    const selfRes = await memberAuthRequest('/api/member/pt/sessions', {
      method: 'POST',
      body: JSON.stringify({ coachId: TEST_COACH_EMPLOYEE_ID, sessionDate: day15, startTime: '10:00' }),
    });
    expect(selfRes.status).toBe(400);
    expect((await selfRes.json()).code).toBe('SLOT_UNAVAILABLE');
  });

  it('allows coach single-session booking up to day 182 and rejects day 183', async () => {
    const day182 = addDays(today, 182);
    const day183 = addDays(today, 183);
    for (const d of [day182, day183]) {
      const dDow = new Date(d).getUTCDay();
      if (dDow !== dow) {
        await db.insert(coachAvailability).values({
          tenantId: TEST_TENANT_ID,
          coachId: TEST_COACH_EMPLOYEE_ID,
          dayOfWeek: dDow,
          startTime: '09:00',
          endTime: '21:00',
        }).onConflictDoNothing();
      }
    }
    const okRes = await coachApi('/pt/sessions', 'POST', {
      memberId: TEST_MEMBER_ID, sessionDate: day182, startTime: '10:00',
    });
    expect(okRes.status).toBe(201);

    const failRes = await coachApi('/pt/sessions', 'POST', {
      memberId: TEST_MEMBER_ID, sessionDate: day183, startTime: '10:00',
    });
    expect(failRes.status).toBe(400);
    expect((await failRes.json()).code).toBe('SLOT_UNAVAILABLE');
  });

  it('respects remaining credits minus already reserved sessions', async () => {
    await db.update(contracts).set({ remainingCounts: 4 }).where(eq(contracts.id, TEST_CONTRACT_ID));
    // Reserve 1 session already
    await db.insert(ptSessions).values({
      tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_COACH_EMPLOYEE_ID,
      memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID,
      sessionDate: addDays(today, 1), startTime: '10:00', endTime: '11:00', bookedBy: 'COACH',
    });

    const dates = weeks(6);
    const res = await coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false,
    });
    expect(res.status).toBe(201);
    const { data } = await res.json();
    expect(data.created.map((c: { date: string }) => c.date)).toEqual(dates.slice(0, 3));
    expect(data.skipped).toEqual(dates.slice(3).map(date => ({
      date, code: 'NO_CREDITS', error: '剩餘堂數不足',
    })));
  });

  it('skips day off, group class, other-student slot, and member overlap with exact codes', async () => {
    const dates = weeks(10);
    // Day 1: coach day off
    await db.insert(coachTimeOff).values({
      tenantId: TEST_TENANT_ID, coachId: TEST_COACH_EMPLOYEE_ID, offDate: dates[1]!,
    });
    // Day 2: coach teaches a group class at 19:00
    const [groupSess] = await db.insert(classSessions).values({
      classId: TEST_CLASS_ID, instructorId: TEST_COACH_EMPLOYEE_ID, branchId: TEST_BRANCH_ID,
      sessionDate: dates[2]!, startTime: '19:00', endTime: '20:00', maxCapacity: 10,
    }).returning();
    // Day 3: another student already booked this coach at 19:00
    await db.insert(members).values({
      id: OTHER_MEMBER_ID, fullName: 'Other Student', phone: '0911222333', memberCode: 'OTHR01',
      branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, status: 'ACTIVE', joinDate: today,
    });
    await db.insert(ptSessions).values({
      tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_COACH_EMPLOYEE_ID,
      memberId: OTHER_MEMBER_ID, contractId: TEST_CONTRACT_ID,
      sessionDate: dates[3]!, startTime: '19:00', endTime: '20:00', bookedBy: 'COACH',
    });
    // Day 4: student has another coach at 19:00
    await db.insert(ptSessions).values({
      tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_EMPLOYEE_ID,
      memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID,
      sessionDate: dates[4]!, startTime: '19:00', endTime: '20:00', bookedBy: 'COACH',
    });

    try {
      const res = await coachApi('/pt/sessions/recurring', 'POST', {
        memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false,
      });
      expect(res.status).toBe(201);
      const { data } = await res.json();
      expect(data.created).toHaveLength(6);
      expect(data.skipped).toEqual([
        { date: dates[1], code: 'SLOT_UNAVAILABLE', error: '教練當天不開放' },
        { date: dates[2], code: 'SLOT_TAKEN', error: '該時段已有課' },
        { date: dates[3], code: 'SLOT_TAKEN', error: '該時段已有課' },
        { date: dates[4], code: 'MEMBER_OVERLAP', error: '學員在此時段已有課' },
      ]);
    } finally {
      await db.delete(classSessions).where(eq(classSessions.id, groupSess!.id));
    }
  });

  it('uses up the earlier pack, also past its refund deadline, before the next one', async () => {
    const dates = weeks(8);
    await db.update(contracts).set({
      endDate: dates[1]!, originalEndDate: dates[1]!, remainingCounts: 5,
    }).where(eq(contracts.id, TEST_CONTRACT_ID));
    await db.insert(contracts).values({
      id: SECOND_CONTRACT_ID, contractNo: 'PT-REC-2', memberId: TEST_MEMBER_ID,
      planId: TEST_COUNT_PLAN_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
      startDate: addDays(dates[4]!, 1), endDate: addDays(dates[7]!, 30), originalEndDate: addDays(dates[7]!, 30),
      status: 'ACTIVE', remainingCounts: 10, totalAmount: '10000', paidAmount: '10000', paymentStatus: 'PAID',
    });

    const res = await coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false,
    });
    expect(res.status).toBe(201);
    const { data } = await res.json();
    expect(data.created).toHaveLength(8);
    const stored = await db.select().from(ptSessions).where(inArray(ptSessions.id, data.created.map((c: { id: string }) => c.id)));
    const byDate = new Map(stored.map(s => [s.sessionDate, s.contractId]));
    for (const d of dates.slice(0, 5)) expect(byDate.get(d)).toBe(TEST_CONTRACT_ID);
    for (const d of dates.slice(5)) expect(byDate.get(d)).toBe(SECOND_CONTRACT_ID);
  });

  it('returns 409 ALREADY_BOOKED on duplicate submission without creating extra rows', async () => {
    const dates = weeks(3);
    expect((await coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false,
    })).status).toBe(201);

    const dup = await coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false,
    });
    expect(dup.status).toBe(409);
    const body = await dup.json();
    expect(body.data.created).toEqual([]);
    expect(body.data.skipped).toEqual(dates.map(date => ({
      date, code: 'ALREADY_BOOKED', error: '已經排好了',
    })));
    expect(await db.select().from(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID))).toHaveLength(3);
  });

  it('preview leaves zero rows in pt_sessions, notifications, and audit_logs, and matches confirmation', async () => {
    const dates = weeks(4);
    await db.insert(coachTimeOff).values({
      tenantId: TEST_TENANT_ID, coachId: TEST_COACH_EMPLOYEE_ID, offDate: dates[2]!,
    });
    const countAll = async () => {
      const [s] = await db.select({ n: sql<number>`count(*)::int` }).from(ptSessions);
      const [n] = await db.select({ n: sql<number>`count(*)::int` }).from(notifications);
      const [a] = await db.select({ n: sql<number>`count(*)::int` }).from(auditLogs);
      return { sessions: s!.n, notifications: n!.n, audits: a!.n };
    };
    const before = await countAll();
    const previewRes = await coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: true,
    });
    expect(previewRes.status).toBe(200);
    expect(await countAll()).toEqual(before);

    const previewData = (await previewRes.json()).data;
    const confirmRes = await coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false,
    });
    expect(confirmRes.status).toBe(201);
    const confirmData = (await confirmRes.json()).data;
    expect(confirmData.created.map((c: { date: string }) => c.date))
      .toEqual(previewData.created.map((c: { date: string }) => c.date));
    expect(confirmData.skipped).toEqual(previewData.skipped);
  });

  it('handles a slot taken between preview and confirmation', async () => {
    const dates = weeks(3);
    const preview = await coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: true,
    });
    expect((await preview.json()).data.created).toHaveLength(3);

    await db.insert(members).values({
      id: OTHER_MEMBER_ID, fullName: 'Other', phone: '0911222444', memberCode: 'OTHR02',
      branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, status: 'ACTIVE', joinDate: today,
    });
    await db.insert(ptSessions).values({
      tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_COACH_EMPLOYEE_ID,
      memberId: OTHER_MEMBER_ID, contractId: TEST_CONTRACT_ID,
      sessionDate: dates[1]!, startTime: '19:00', endTime: '20:00', bookedBy: 'COACH',
    });

    const confirm = await coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false,
    });
    expect(confirm.status).toBe(201);
    const { data } = await confirm.json();
    expect(data.created.map((c: { date: string }) => c.date)).toEqual([dates[0], dates[2]]);
    expect(data.skipped).toEqual([{ date: dates[1], code: 'SLOT_TAKEN', error: '該時段已有課' }]);
  });

  it('rejects unassigned member (404), inactive member (400), and unteachable branch (400) with zero writes', async () => {
    const dates = weeks(2);
    expect((await coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_B_ID, startTime: '19:00', dates, preview: false,
    })).status).toBe(404);

    expect((await coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID, startTime: '19:00', dates, branchId: TEST_BRANCH_B_ID, preview: false,
    })).status).toBe(400);

    await db.update(members).set({ status: 'BANNED' }).where(eq(members.id, TEST_MEMBER_ID));
    expect((await coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false,
    })).status).toBe(400);

    expect(await db.select().from(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID))).toHaveLength(0);
  });

  it('rejects invalid date arrays with 400', async () => {
    const badCases = [
      weeks(1),
      weeks(25),
      [firstDate, firstDate],
      [firstDate, addDays(firstDate, 1)],
      [addDays(today, -1), addDays(today, 6)],
      [addDays(today, 176), addDays(today, 183)],
    ];
    for (const dates of badCases) {
      const res = await coachApi('/pt/sessions/recurring', 'POST', {
        memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false,
      });
      expect(res.status, JSON.stringify(dates)).toBe(400);
    }
  });

  it('serializes concurrent recurring bookings for the same member without deadlocks', async () => {
    const dates = weeks(3);
    const [r1, r2] = await Promise.all([
      coachApi('/pt/sessions/recurring', 'POST', { memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false }),
      coachApi('/pt/sessions/recurring', 'POST', { memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([201, 409]);
    expect(await db.select().from(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID))).toHaveLength(3);
  });

  it('serializes two coaches concurrently booking the same slot for the same member with one lesson per day', async () => {
    const dates = weeks(3);
    await db.insert(users).values({
      id: SECOND_COACH_USER_ID,
      email: 'coach2@gym-nexus.test',
      role: 'staff',
      tenantId: TEST_TENANT_ID,
      isActive: true,
      emailVerified: true,
    }).onConflictDoNothing();
    await db.insert(employees).values({
      id: SECOND_COACH_EMPLOYEE_ID,
      fullName: 'Second Coach',
      email: 'coach2@gym-nexus.test',
      employeeCode: 'COACH002',
      userId: SECOND_COACH_USER_ID,
      jobTitleId: TEST_COACH_JOB_TITLE_ID,
      branchId: TEST_BRANCH_ID,
      tenantId: TEST_TENANT_ID,
      status: 'ACTIVE',
      employmentType: 'FULL_TIME',
      hireDate: today,
    }).onConflictDoNothing();
    await db.insert(coachMemberAssignments).values({
      coachId: SECOND_COACH_EMPLOYEE_ID,
      memberId: TEST_MEMBER_ID,
      role: 'SECONDARY',
      tenantId: TEST_TENANT_ID,
    });
    await db.insert(coachAvailability).values({
      tenantId: TEST_TENANT_ID,
      coachId: SECOND_COACH_EMPLOYEE_ID,
      dayOfWeek: dow,
      startTime: '09:00',
      endTime: '21:00',
    });
    const secondToken = generateCoachTokens({
      id: SECOND_COACH_EMPLOYEE_ID,
      employeeCode: 'COACH002',
      branchId: TEST_BRANCH_ID,
      tenantId: TEST_TENANT_ID,
      jobTitle: 'COACH',
    }).accessToken;

    try {
      const [r1, r2] = await Promise.all([
        coachApi('/pt/sessions/recurring', 'POST', { memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false }),
        coachApi('/pt/sessions/recurring', 'POST', { memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false }, secondToken),
      ]);
      expect(r1.status).not.toBe(500);
      expect(r2.status).not.toBe(500);
      expect([r1.status, r2.status].sort()).toEqual([201, 409]);

      const stored = await db.select().from(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
      expect(stored).toHaveLength(3);
      expect(stored.map(s => s.sessionDate).sort()).toEqual(dates);
    } finally {
      await db.delete(ptSessions).where(eq(ptSessions.coachId, SECOND_COACH_EMPLOYEE_ID));
      await db.delete(coachAvailability).where(eq(coachAvailability.coachId, SECOND_COACH_EMPLOYEE_ID));
      await db.delete(coachMemberAssignments).where(eq(coachMemberAssignments.coachId, SECOND_COACH_EMPLOYEE_ID));
      await db.delete(employees).where(eq(employees.id, SECOND_COACH_EMPLOYEE_ID));
      await db.delete(users).where(eq(users.id, SECOND_COACH_USER_ID));
    }
  });

  it('locks contracts from latest expiry to earliest (no deadlock with promotion/refund) and sees concurrent cancellation', async () => {
    const dates = weeks(4);
    await db.update(contracts).set({
      endDate: dates[1]!, originalEndDate: dates[1]!, remainingCounts: 5,
    }).where(eq(contracts.id, TEST_CONTRACT_ID));
    await db.insert(contracts).values({
      id: SECOND_CONTRACT_ID, contractNo: 'PT-LOCK-2', memberId: TEST_MEMBER_ID,
      planId: TEST_COUNT_PLAN_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
      startDate: addDays(dates[1]!, 1), endDate: addDays(dates[3]!, 30), originalEndDate: addDays(dates[3]!, 30),
      status: 'ACTIVE', remainingCounts: 5, totalAmount: '5000', paidAmount: '5000', paymentStatus: 'PAID',
    });

    // Hold the LATER-expiring contract; while recurring waits on it, the earlier contract must still be lockable NOWAIT.
    const res1 = await whileUncommitted(async tx => {
      await tx.execute(sql`select id from contracts where id = ${SECOND_CONTRACT_ID} for no key update`);
    }, () => coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false,
    }));
    expect(res1.status).toBe(201);

    // Also explicitly verify NOWAIT on earlier contract while holding later contract
    await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
    let pending!: Promise<Response>;
    await db.transaction(async tx => {
      const [holder] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      await tx.execute(sql`select id from contracts where id = ${SECOND_CONTRACT_ID} for no key update`);
      pending = coachApi('/pt/sessions/recurring', 'POST', {
        memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false,
      });
      await new Promise(r => setTimeout(r, 150));
      const [waiter] = await tx.execute(sql`
        select pid from pg_locks where not granted and ${holder!.pid}::int = any(pg_blocking_pids(pid))`);
      expect(waiter).toBeDefined();
      await expect(tx.execute(sql`select id from contracts where id = ${TEST_CONTRACT_ID} for no key update nowait`))
        .resolves.toBeDefined();
    });
    expect((await pending).status).toBe(201);

    // Concurrent cancellation of contracts while recurring waits -> all NO_VALID_CONTRACT
    await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
    const res2 = await whileUncommitted(async tx => {
      await tx.update(contracts).set({ status: 'CANCELLED' })
        .where(inArray(contracts.id, [TEST_CONTRACT_ID, SECOND_CONTRACT_ID]));
    }, () => coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false,
    }));
    expect(res2.status).toBe(409);
    const body2 = await res2.json();
    expect(body2.data.skipped.every((s: { code: string }) => s.code === 'NO_VALID_CONTRACT')).toBe(true);
    expect(await db.select().from(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID))).toHaveLength(0);
  });

  it('includes reserved_counts on coach student detail contracts', async () => {
    const dates = weeks(2);
    expect((await coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false,
    })).status).toBe(201);

    const detailRes = await coachApi(`/students/${TEST_MEMBER_ID}`);
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json();
    const contract = detail.data.contracts.find((c: { id: string }) => c.id === TEST_CONTRACT_ID);
    expect(contract.reserved_counts).toBe(2);
  });
});

const SIBLING_BRANCH_ID = '00000000-0000-4000-8000-0000000000d5';

describe('Task 2: cancel following PT sessions', () => {
  let staffApi: ReturnType<typeof createAuthClient>;

  beforeEach(async () => {
    await db.delete(contractLogs).where(eq(contractLogs.tenantId, TEST_TENANT_ID));
    await createCoachTestFixtures();
    token ??= await getCoachToken();
    staffApi = createAuthClient(await getAuthToken());
    await db.update(users).set({ role: 'manager' }).where(eq(users.id, TEST_USER_ID));
    await db.insert(branches).values({
      id: SIBLING_BRANCH_ID, name: '他店分店', code: 'PTR002', type: 'BRANCH', tenantId: TEST_TENANT_ID,
    }).onConflictDoNothing();
    await db.update(contracts).set({
      planId: TEST_COUNT_PLAN_ID, remainingCounts: 20,
      startDate: addDays(today, -30), endDate: addDays(today, 200), originalEndDate: addDays(today, 200),
      status: 'ACTIVE',
    }).where(eq(contracts.id, TEST_CONTRACT_ID));
    await db.delete(coachAvailability).where(eq(coachAvailability.tenantId, TEST_TENANT_ID));
    await db.update(bookings).set({ contractId: null }).where(eq(bookings.contractId, TEST_CONTRACT_ID));
    await db.insert(coachAvailability).values({
      tenantId: TEST_TENANT_ID, coachId: TEST_COACH_EMPLOYEE_ID,
      dayOfWeek: dow, startTime: '09:00', endTime: '21:00',
    });
  });

  afterEach(async () => {
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
    await db.delete(notifications).where(eq(notifications.tenantId, TEST_TENANT_ID));
    await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
    await db.delete(branches).where(eq(branches.id, SIBLING_BRANCH_ID));
    await cleanupCoachTestFixtures();
  });

  const insertSeries = (dates: string[], opts: { startTime?: string; endTime?: string; branchId?: string; status?: 'BOOKED' | 'COMPLETED'; coachId?: string; bookedBy?: 'COACH' | 'MEMBER' } = {}) =>
    db.insert(ptSessions).values(dates.map(sessionDate => ({
      tenantId: TEST_TENANT_ID,
      branchId: opts.branchId ?? TEST_BRANCH_ID,
      coachId: opts.coachId ?? TEST_COACH_EMPLOYEE_ID,
      memberId: TEST_MEMBER_ID,
      contractId: TEST_CONTRACT_ID,
      sessionDate,
      startTime: opts.startTime ?? '19:00',
      endTime: opts.endTime ?? '20:00',
      status: opts.status ?? 'BOOKED',
      bookedBy: opts.bookedBy ?? ('COACH' as const),
    }))).returning();

  it('cancels the 4th and following lessons while leaving 3 completed lessons, credits, and other slots untouched', async () => {
    const dates = weeks(10);
    const completed = await insertSeries(dates.slice(0, 3), { status: 'COMPLETED' });
    const booked = [
      ...(await insertSeries(dates.slice(3, 9))),
      ...(await insertSeries(dates.slice(9), { bookedBy: 'MEMBER' })),
    ];
    // Same day different time (20:00) and different weekday same time (19:00)
    const [otherTime] = await insertSeries([dates[4]!], { startTime: '20:00', endTime: '21:00' });
    const [otherDay] = await insertSeries([addDays(dates[4]!, 1)], { startTime: '19:00', endTime: '20:00' });

    const res = await coachApi(`/pt/sessions/${booked[0]!.id}/cancel`, 'POST', {
      reason: '行程調整', following: true,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.dates).toEqual(dates.slice(3));

    const all = await db.select().from(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
    const statusOf = new Map(all.map(s => [s.id, s.status]));
    for (const s of completed) expect(statusOf.get(s.id)).toBe('COMPLETED');
    for (const s of booked) expect(statusOf.get(s.id)).toBe('CANCELLED');
    expect(statusOf.get(otherTime!.id)).toBe('BOOKED');
    expect(statusOf.get(otherDay!.id)).toBe('BOOKED');

    const [contract] = await db.select({ remainingCounts: contracts.remainingCounts }).from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
    expect(contract!.remainingCounts).toBe(20);

    const notices = await db.select().from(notifications).where(and(
      eq(notifications.tenantId, TEST_TENANT_ID),
      eq(notifications.notificationType, 'pt_cancelled'),
    ));
    expect(notices.filter(n => n.targetMemberId === TEST_MEMBER_ID)).toHaveLength(1);
    expect(notices.filter(n => n.targetEmployeeId === TEST_COACH_EMPLOYEE_ID)).toHaveLength(0);
    expect(notices[0]!.message).toContain('共 7 堂');
  });

  it('cancels only one session with single-session wording when following is omitted', async () => {
    const dates = weeks(3);
    const rows = await insertSeries(dates);
    const res = await coachApi(`/pt/sessions/${rows[0]!.id}/cancel`, 'POST', { reason: '單堂請假' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.dates).toEqual([dates[0]]);

    const stored = await db.select().from(ptSessions).where(inArray(ptSessions.id, rows.map(r => r.id)));
    expect(stored.filter(s => s.status === 'CANCELLED')).toHaveLength(1);
    expect(stored.filter(s => s.status === 'BOOKED')).toHaveLength(2);

    const [notice] = await db.select().from(notifications).where(eq(notifications.referenceId, rows[0]!.id));
    expect(notice!.message).toBe(`${dates[0]} 19:00 的教練課已取消。單堂請假`);
  });

  it('scopes manager bulk cancel to manager branches, blocks staff role (403), and notifies member + coach with member name', async () => {
    const dates = weeks(8);
    const own = await insertSeries(dates.slice(0, 6), { branchId: TEST_BRANCH_ID });
    const sibling = await insertSeries(dates.slice(6), { branchId: SIBLING_BRANCH_ID });

    // Staff role gets 403
    await db.update(users).set({ role: 'staff' }).where(eq(users.id, TEST_USER_ID));
    expect((await staffApi.post(`/api/pt-sessions/${own[0]!.id}/cancel`, { following: true })).status).toBe(403);

    // Manager cancelling a sibling-branch session gets 404
    await db.update(users).set({ role: 'manager' }).where(eq(users.id, TEST_USER_ID));
    expect((await staffApi.post(`/api/pt-sessions/${sibling[0]!.id}/cancel`, { following: true })).status).toBe(404);

    // Another coach gets 404
    const [otherCoachSession] = await insertSeries([dates[0]!], { coachId: TEST_EMPLOYEE_ID, startTime: '14:00', endTime: '15:00' });
    expect((await coachApi(`/pt/sessions/${otherCoachSession!.id}/cancel`, 'POST', { following: true })).status).toBe(404);

    // Manager cancels own branch 6 sessions; sibling 2 remain BOOKED and omitted from dates
    const res = await staffApi.post(`/api/pt-sessions/${own[0]!.id}/cancel`, { reason: '分店調整', following: true });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.dates).toEqual(dates.slice(0, 6));

    const siblingAfter = await db.select().from(ptSessions).where(inArray(ptSessions.id, sibling.map(s => s.id)));
    expect(siblingAfter.every(s => s.status === 'BOOKED')).toBe(true);

    const notices = await db.select().from(notifications).where(and(
      eq(notifications.tenantId, TEST_TENANT_ID),
      eq(notifications.notificationType, 'pt_cancelled'),
    ));
    const memberNotice = notices.find(n => n.targetMemberId === TEST_MEMBER_ID);
    const coachNotice = notices.find(n => n.targetEmployeeId === TEST_COACH_EMPLOYEE_ID);
    expect(notices.filter(n => n.targetMemberId === TEST_MEMBER_ID)).toHaveLength(1);
    expect(notices.filter(n => n.targetEmployeeId === TEST_COACH_EMPLOYEE_ID)).toHaveLength(1);
    expect(memberNotice!.message).toContain('共 6 堂');
    expect(coachNotice!.message!.startsWith('Test Member')).toBe(true);
    expect(coachNotice!.message).toContain('共 6 堂');
  });

  it('rejects following cancel when selected session has already started without cancelling anything', async () => {
    const startedDate = addDays(today, -7);
    const futureDate = today > startedDate ? addDays(startedDate, 14) : addDays(today, 7);
    const [started, future] = await insertSeries([startedDate, futureDate]);

    const res = await coachApi(`/pt/sessions/${started!.id}/cancel`, 'POST', { following: true });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe('SESSION_STARTED');
    expect(body.error).toBe('這堂課已開始，請從下一堂取消之後的同一時段');

    const rows = await db.select().from(ptSessions).where(inArray(ptSessions.id, [started!.id, future!.id]));
    expect(rows.every(r => r.status === 'BOOKED')).toBe(true);
  });

  it('preview returns matching dates and leaves pt_sessions, notifications, and audit_logs unchanged', async () => {
    const dates = weeks(4);
    const rows = await insertSeries(dates);
    const countAll = async () => {
      const [s] = await db.select({ n: sql<number>`count(*)::int` }).from(ptSessions).where(eq(ptSessions.status, 'CANCELLED'));
      const [n] = await db.select({ n: sql<number>`count(*)::int` }).from(notifications);
      const [a] = await db.select({ n: sql<number>`count(*)::int` }).from(auditLogs);
      return { cancelled: s!.n, notifications: n!.n, audits: a!.n };
    };
    const before = await countAll();
    const previewRes = await coachApi(`/pt/sessions/${rows[0]!.id}/cancel`, 'POST', { following: true, preview: true });
    expect(previewRes.status).toBe(200);
    expect(await countAll()).toEqual(before);

    const previewDates = (await previewRes.json()).data.dates;
    const confirmRes = await coachApi(`/pt/sessions/${rows[0]!.id}/cancel`, 'POST', { following: true, preview: false });
    expect(confirmRes.status).toBe(200);
    expect((await confirmRes.json()).data.dates).toEqual(previewDates);
  });

  it('handles concurrent overlapping following cancellations without 500 or deadlock', async () => {
    const dates = weeks(5);
    const rows = await insertSeries(dates);
    const [r1, r2] = await Promise.all([
      coachApi(`/pt/sessions/${rows[0]!.id}/cancel`, 'POST', { following: true }),
      coachApi(`/pt/sessions/${rows[2]!.id}/cancel`, 'POST', { following: true }),
    ]);
    expect(r1.status).not.toBe(500);
    expect(r2.status).not.toBe(500);
    expect([r1.status, r2.status]).toContain(200);
    const stored = await db.select().from(ptSessions).where(inArray(ptSessions.id, rows.map(r => r.id)));
    expect(stored.every(s => s.status === 'CANCELLED')).toBe(true);
  });

  it('keeps other members and other coaches in the same slot BOOKED when cancelling following', async () => {
    const dates = weeks(4);
    const own = await insertSeries([dates[0]!, dates[1]!]);
    await db.insert(members).values({
      id: OTHER_MEMBER_ID, fullName: 'Other Student', phone: '0911222555', memberCode: 'OTHR05',
      branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, status: 'ACTIVE', joinDate: today,
    });
    const [otherMemberSession] = await db.insert(ptSessions).values({
      tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_COACH_EMPLOYEE_ID,
      memberId: OTHER_MEMBER_ID, contractId: TEST_CONTRACT_ID,
      sessionDate: dates[2]!, startTime: '19:00', endTime: '20:00', status: 'BOOKED', bookedBy: 'COACH',
    }).returning();
    const [otherCoachSession] = await insertSeries([dates[3]!], { coachId: TEST_EMPLOYEE_ID });

    try {
      const res = await coachApi(`/pt/sessions/${own[0]!.id}/cancel`, 'POST', { following: true });
      expect(res.status).toBe(200);
      expect((await res.json()).data.dates).toEqual([dates[0], dates[1]]);

      const check = await db.select().from(ptSessions)
        .where(inArray(ptSessions.id, [otherMemberSession!.id, otherCoachSession!.id]));
      expect(check.every(s => s.status === 'BOOKED')).toBe(true);
    } finally {
      await db.delete(ptSessions).where(eq(ptSessions.memberId, OTHER_MEMBER_ID));
      await db.delete(members).where(eq(members.id, OTHER_MEMBER_ID));
    }
  });

  it('leaves earlier BOOKED lessons untouched when cancelling from the 3rd of 6', async () => {
    const dates = weeks(6);
    const rows = await insertSeries(dates);
    const res = await coachApi(`/pt/sessions/${rows[2]!.id}/cancel`, 'POST', { following: true });
    expect(res.status).toBe(200);
    expect((await res.json()).data.dates).toEqual(dates.slice(2));

    const stored = await db.select().from(ptSessions).where(inArray(ptSessions.id, rows.map(r => r.id)));
    const statusOf = new Map(stored.map(s => [s.id, s.status]));
    for (const r of rows.slice(0, 2)) expect(statusOf.get(r.id)).toBe('BOOKED');
    for (const r of rows.slice(2)) expect(statusOf.get(r.id)).toBe('CANCELLED');
  });

  it('rejects following cancel with 400 INVALID_STATUS when selected session is already cancelled', async () => {
    const dates = weeks(3);
    const rows = await insertSeries(dates);
    await db.update(ptSessions).set({ status: 'CANCELLED' }).where(eq(ptSessions.id, rows[0]!.id));

    const res = await coachApi(`/pt/sessions/${rows[0]!.id}/cancel`, 'POST', { following: true });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('INVALID_STATUS');

    const later = await db.select().from(ptSessions).where(inArray(ptSessions.id, [rows[1]!.id, rows[2]!.id]));
    expect(later.every(s => s.status === 'BOOKED')).toBe(true);
  });
});

const MEMBER_2_ID = '00000000-0000-4000-8000-0000000000d7';
const MEMBER_3_ID = '00000000-0000-4000-8000-0000000000d8';

describe('Task 3: notice consolidation and contract pause', () => {
  let staffApi: ReturnType<typeof createAuthClient>;

  beforeEach(async () => {
    await db.delete(contractLogs).where(eq(contractLogs.tenantId, TEST_TENANT_ID));
    await createCoachTestFixtures();
    token ??= await getCoachToken();
    staffApi = createAuthClient(await getAuthToken());
    await db.update(membershipPlans).set({ allowPause: true, allowTransfer: true }).where(eq(membershipPlans.id, TEST_COUNT_PLAN_ID));
    await db.update(contracts).set({
      planId: TEST_COUNT_PLAN_ID, remainingCounts: 20,
      startDate: addDays(today, -30), endDate: addDays(today, 200), originalEndDate: addDays(today, 200),
      status: 'ACTIVE',
    }).where(eq(contracts.id, TEST_CONTRACT_ID));
    await db.delete(coachAvailability).where(eq(coachAvailability.tenantId, TEST_TENANT_ID));
    await db.update(bookings).set({ contractId: null }).where(eq(bookings.contractId, TEST_CONTRACT_ID));
    await db.insert(coachAvailability).values({
      tenantId: TEST_TENANT_ID, coachId: TEST_COACH_EMPLOYEE_ID,
      dayOfWeek: dow, startTime: '09:00', endTime: '21:00',
    });
  });

  afterEach(async () => {
    await db.delete(notifications).where(eq(notifications.tenantId, TEST_TENANT_ID));
    await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
    await db.delete(contractLogs).where(eq(contractLogs.tenantId, TEST_TENANT_ID));
    await db.delete(contracts).where(eq(contracts.id, SECOND_CONTRACT_ID));
    await db.delete(contracts).where(eq(contracts.memberId, MEMBER_2_ID));
    await db.delete(members).where(inArray(members.id, [MEMBER_2_ID, MEMBER_3_ID]));
    await cleanupCoachTestFixtures();
  });

  it('sends one schedule-change notice per member and one for the coach across 25 sessions of 3 members', async () => {
    await db.insert(members).values([
      { id: MEMBER_2_ID, fullName: 'M2', phone: '0911000012', memberCode: 'M002', branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, status: 'ACTIVE', joinDate: today },
      { id: MEMBER_3_ID, fullName: 'M3', phone: '0911000013', memberCode: 'M003', branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, status: 'ACTIVE', joinDate: today },
    ]);
    const dates = weeks(9);
    const values = [
      ...dates.slice(0, 9).map(d => ({ memberId: TEST_MEMBER_ID, sessionDate: d, startTime: '10:00', endTime: '11:00' })),
      ...dates.slice(0, 8).map(d => ({ memberId: MEMBER_2_ID, sessionDate: d, startTime: '11:00', endTime: '12:00' })),
      ...dates.slice(0, 8).map(d => ({ memberId: MEMBER_3_ID, sessionDate: d, startTime: '12:00', endTime: '13:00' })),
    ].map(v => ({
      ...v, tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_COACH_EMPLOYEE_ID,
      contractId: TEST_CONTRACT_ID, status: 'BOOKED' as const, bookedBy: 'COACH' as const,
    }));
    await db.insert(ptSessions).values(values);

    const res = await coachApi('/pt/availability', 'PUT', { weekly: [] });
    expect(res.status).toBe(200);
    expect((await res.json()).data.affectedSessions).toBe(25);

    const stillBooked = await db.select().from(ptSessions).where(and(eq(ptSessions.tenantId, TEST_TENANT_ID), eq(ptSessions.status, 'BOOKED')));
    expect(stillBooked).toHaveLength(25);

    const notices = await db.select().from(notifications).where(and(
      eq(notifications.tenantId, TEST_TENANT_ID),
      eq(notifications.notificationType, 'pt_schedule_changed'),
    ));
    expect(notices.filter(n => n.targetMemberId === TEST_MEMBER_ID)).toHaveLength(1);
    expect(notices.filter(n => n.targetMemberId === MEMBER_2_ID)).toHaveLength(1);
    expect(notices.filter(n => n.targetMemberId === MEMBER_3_ID)).toHaveLength(1);
    expect(notices.filter(n => n.targetEmployeeId === TEST_COACH_EMPLOYEE_ID)).toHaveLength(1);
  });

  it('sends one notice per recipient when a contract with 6 PT sessions is cancelled or transferred', async () => {
    const dates = weeks(6);
    const seed6 = () => db.insert(ptSessions).values(dates.map(sessionDate => ({
      tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_COACH_EMPLOYEE_ID,
      memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID, sessionDate,
      startTime: '19:00', endTime: '20:00', status: 'BOOKED' as const, bookedBy: 'COACH' as const,
    })));

    await seed6();
    const cancelRes = await staffApi.post(`/api/contracts/${TEST_CONTRACT_ID}/cancel`, { reason: '終止測試' });
    expect(cancelRes.status).toBe(200);
    const cancelNotices = await db.select().from(notifications).where(and(
      eq(notifications.tenantId, TEST_TENANT_ID), eq(notifications.notificationType, 'pt_cancelled'),
    ));
    expect(cancelNotices.filter(n => n.targetMemberId === TEST_MEMBER_ID)).toHaveLength(1);
    expect(cancelNotices.filter(n => n.targetEmployeeId === TEST_COACH_EMPLOYEE_ID)).toHaveLength(1);

    // Transfer with 6 sessions
    await db.delete(notifications).where(eq(notifications.tenantId, TEST_TENANT_ID));
    await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
    await db.update(contracts).set({ status: 'ACTIVE' }).where(eq(contracts.id, TEST_CONTRACT_ID));
    await db.insert(members).values({
      id: MEMBER_2_ID, fullName: 'Recipient', phone: '0911000099', memberCode: 'REC01',
      branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, status: 'EXPIRED', joinDate: today,
    });
    await seed6();
    const transferRes = await staffApi.post(`/api/contracts/${TEST_CONTRACT_ID}/transfer`, { toMemberId: MEMBER_2_ID });
    expect(transferRes.status).toBe(201);
    const transferNotices = await db.select().from(notifications).where(and(
      eq(notifications.tenantId, TEST_TENANT_ID), eq(notifications.notificationType, 'pt_cancelled'),
    ));
    expect(transferNotices.filter(n => n.targetMemberId === TEST_MEMBER_ID)).toHaveLength(1);
    expect(transferNotices.filter(n => n.targetEmployeeId === TEST_COACH_EMPLOYEE_ID)).toHaveLength(1);
  });

  it('cancels unstarted PT sessions before resume date on pause, keeps resume-day/later/other-contract/started sessions', async () => {
    const pauseStart = today;
    const pauseEnd = addDays(today, 30);
    const inPause = [addDays(today, 2), addDays(today, 9), addDays(today, 16), addDays(today, 23)];
    const onResume = pauseEnd;
    const afterResume = addDays(pauseEnd, 7);

    // Second contract for the same member
    await db.insert(contracts).values({
      id: SECOND_CONTRACT_ID, contractNo: 'PT-PAUSE-OTHER', memberId: TEST_MEMBER_ID,
      planId: TEST_COUNT_PLAN_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
      startDate: addDays(today, -10), endDate: addDays(today, 200), originalEndDate: addDays(today, 200),
      status: 'ACTIVE', remainingCounts: 10, totalAmount: '10000', paidAmount: '10000', paymentStatus: 'PAID',
    });

    const mk = (sessionDate: string, startTime: string, endTime: string, contractId = TEST_CONTRACT_ID) => ({
      tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_COACH_EMPLOYEE_ID,
      memberId: TEST_MEMBER_ID, contractId, sessionDate, startTime, endTime,
      status: 'BOOKED' as const, bookedBy: 'COACH' as const,
    });
    const inserted = await db.insert(ptSessions).values([
      ...inPause.map(d => mk(d, '19:00', '20:00')),
      mk(onResume, '19:00', '20:00'),
      mk(afterResume, '19:00', '20:00'),
      mk(inPause[0]!, '15:00', '16:00', SECOND_CONTRACT_ID),
      mk(today, '00:00', '01:00'), // already started today
    ]).returning();

    // Preview first: leaves DB unchanged
    const [contractBefore] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
    const previewRes = await staffApi.post(`/api/contracts/${TEST_CONTRACT_ID}/pause`, {
      startDate: pauseStart, endDate: pauseEnd, reason: '出國', preview: true,
    });
    expect(previewRes.status).toBe(200);
    expect((await previewRes.json()).data.cancelledPtDates).toEqual(inPause);
    const [contractAfterPreview] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
    expect(contractAfterPreview!.status).toBe('ACTIVE');
    expect(contractAfterPreview!.endDate).toBe(contractBefore!.endDate);
    expect(await db.select().from(notifications).where(eq(notifications.tenantId, TEST_TENANT_ID))).toHaveLength(0);

    // Real pause
    const res = await staffApi.post(`/api/contracts/${TEST_CONTRACT_ID}/pause`, {
      startDate: pauseStart, endDate: pauseEnd, reason: '出國',
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data.cancelledPtDates).toEqual(inPause);

    const rows = await db.select().from(ptSessions).where(inArray(ptSessions.id, inserted.map(s => s.id)));
    const statusOf = new Map(rows.map(r => [r.id, r.status]));
    for (const s of inserted.slice(0, 4)) expect(statusOf.get(s.id)).toBe('CANCELLED');
    for (const s of inserted.slice(4)) expect(statusOf.get(s.id)).toBe('BOOKED');

    // Notifications: 1 member + 1 coach
    const notices = await db.select().from(notifications).where(and(
      eq(notifications.tenantId, TEST_TENANT_ID), eq(notifications.notificationType, 'pt_cancelled'),
    ));
    expect(notices.filter(n => n.targetMemberId === TEST_MEMBER_ID)).toHaveLength(1);
    expect(notices.filter(n => n.targetEmployeeId === TEST_COACH_EMPLOYEE_ID)).toHaveLength(1);
  });

  it('does not cancel future lessons for a past pause ending on or before today, and preview rejects non-pausable plans', async () => {
    const [future] = await db.insert(ptSessions).values({
      tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_COACH_EMPLOYEE_ID,
      memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID,
      sessionDate: addDays(today, 3), startTime: '19:00', endTime: '20:00', status: 'BOOKED', bookedBy: 'COACH',
    }).returning();

    const pastRes = await staffApi.post(`/api/contracts/${TEST_CONTRACT_ID}/pause`, {
      startDate: addDays(today, -5), endDate: today, reason: '補登',
    });
    expect(pastRes.status).toBe(200);
    expect((await pastRes.json()).data.cancelledPtDates).toEqual([]);
    expect((await db.select().from(ptSessions).where(eq(ptSessions.id, future!.id)))[0]!.status).toBe('BOOKED');

    // Non-pausable plan preview returns 400
    await db.update(contracts).set({ status: 'ACTIVE' }).where(eq(contracts.id, TEST_CONTRACT_ID));
    await db.update(membershipPlans).set({ allowPause: false }).where(eq(membershipPlans.id, TEST_COUNT_PLAN_ID));
    const denied = await staffApi.post(`/api/contracts/${TEST_CONTRACT_ID}/pause`, {
      startDate: today, endDate: addDays(today, 10), preview: true,
    });
    expect(denied.status).toBe(400);
    expect((await denied.json()).error).toBe('此方案不允許暫停');
  });

  it('serializes concurrent pause and recurring PT booking without deadlock or orphan bookings', async () => {
    const dates = weeks(3);
    const res = await whileUncommitted(async tx => {
      await tx.update(contracts).set({ status: 'PAUSED' }).where(eq(contracts.id, TEST_CONTRACT_ID));
    }, () => coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false,
    }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.data.skipped.every((s: { code: string }) => s.code === 'NO_VALID_CONTRACT')).toBe(true);
    expect(await db.select().from(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID))).toHaveLength(0);
  });
});

describe('Task 4: early renewal start date for count-based contracts', () => {
  let staffApi: ReturnType<typeof createAuthClient>;

  beforeEach(async () => {
    await db.delete(contractLogs).where(eq(contractLogs.tenantId, TEST_TENANT_ID));
    await createCoachTestFixtures();
    token ??= await getCoachToken();
    staffApi = createAuthClient(await getAuthToken());
    await db.update(contracts).set({
      planId: TEST_COUNT_PLAN_ID,
      remainingCounts: 4,
      startDate: addDays(today, -10),
      endDate: addDays(today, 90),
      originalEndDate: addDays(today, 90),
      status: 'ACTIVE',
    }).where(eq(contracts.id, TEST_CONTRACT_ID));
    await db.delete(coachAvailability).where(eq(coachAvailability.tenantId, TEST_TENANT_ID));
    await db.update(bookings).set({ contractId: null }).where(eq(bookings.contractId, TEST_CONTRACT_ID));
    await db.insert(coachAvailability).values({
      tenantId: TEST_TENANT_ID, coachId: TEST_COACH_EMPLOYEE_ID,
      dayOfWeek: dow, startTime: '09:00', endTime: '21:00',
    });
  });

  afterEach(async () => {
    await db.delete(notifications).where(eq(notifications.tenantId, TEST_TENANT_ID));
    await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
    await db.delete(bookings).where(eq(bookings.contractId, TEST_CONTRACT_ID));
    await db.delete(contractLogs).where(eq(contractLogs.tenantId, TEST_TENANT_ID));
    await db.delete(contracts).where(and(eq(contracts.tenantId, TEST_TENANT_ID), sql`${contracts.id} <> ${TEST_CONTRACT_ID}`));
    await cleanupCoachTestFixtures();
  });

  it('starts renewal today when count-based contract has 0 remaining counts', async () => {
    await db.update(contracts).set({ remainingCounts: 0 }).where(eq(contracts.id, TEST_CONTRACT_ID));
    const detail = await (await staffApi.get(`/api/contracts/${TEST_CONTRACT_ID}`)).json();
    expect(detail.data.renewalStartDate).toBe(today);

    const res = await staffApi.post(`/api/contracts/${TEST_CONTRACT_ID}/renew`, {});
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.startDate).toBe(today);

    // Duplicate click returns 409 with existing draft id
    const dup = await staffApi.post(`/api/contracts/${TEST_CONTRACT_ID}/renew`, {});
    expect(dup.status).toBe(409);
    expect((await dup.json()).data.id).toBe(body.data.id);
  });

  it('starts renewal the day after the last reserved class (PT or group) when all remaining credits are booked, and day after endDate when unbooked credits remain', async () => {
    await db.update(contracts).set({ remainingCounts: 2 }).where(eq(contracts.id, TEST_CONTRACT_ID));
    const endDate = addDays(today, 90);
    // 0 booked -> day after endDate
    expect((await (await staffApi.get(`/api/contracts/${TEST_CONTRACT_ID}`)).json()).data.renewalStartDate)
      .toBe(addDays(endDate, 1));

    // 1 PT booked (1 remaining unbooked) -> still day after endDate
    await db.insert(ptSessions).values({
      tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_COACH_EMPLOYEE_ID,
      memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID,
      sessionDate: addDays(today, 10), startTime: '19:00', endTime: '20:00', status: 'BOOKED', bookedBy: 'COACH',
    });
    expect((await (await staffApi.get(`/api/contracts/${TEST_CONTRACT_ID}`)).json()).data.renewalStartDate)
      .toBe(addDays(endDate, 1));

    // Waitlisted or cancelled group class does not count as reserved
    const [cancelledSession] = await db.insert(classSessions).values({
      classId: TEST_CLASS_ID, instructorId: TEST_COACH_EMPLOYEE_ID, branchId: TEST_BRANCH_ID,
      sessionDate: addDays(today, 20), startTime: '10:00', endTime: '11:00', maxCapacity: 10, sessionStatus: 'CANCELLED',
    }).returning();
    const [laterSession] = await db.insert(classSessions).values({
      classId: TEST_CLASS_ID, instructorId: TEST_COACH_EMPLOYEE_ID, branchId: TEST_BRANCH_ID,
      sessionDate: addDays(today, 25), startTime: '10:00', endTime: '11:00', maxCapacity: 10, sessionStatus: 'SCHEDULED',
    }).returning();
    try {
      await db.insert(bookings).values([
        { sessionId: cancelledSession!.id, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID, bookingStatus: 'CONFIRMED' },
        { sessionId: laterSession!.id, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID, bookingStatus: 'WAITLIST', waitlistPosition: 1 },
      ]);
      expect((await (await staffApi.get(`/api/contracts/${TEST_CONTRACT_ID}`)).json()).data.renewalStartDate)
        .toBe(addDays(endDate, 1));

      // Confirm the group booking -> now 2/2 credits reserved, latest is day +25 -> renewal starts day +26
      await db.update(bookings).set({ bookingStatus: 'CONFIRMED', waitlistPosition: null })
        .where(eq(bookings.sessionId, laterSession!.id));
      expect((await (await staffApi.get(`/api/contracts/${TEST_CONTRACT_ID}`)).json()).data.renewalStartDate)
        .toBe(addDays(today, 26));

      const renew = await staffApi.post(`/api/contracts/${TEST_CONTRACT_ID}/renew`, {});
      expect(renew.status).toBe(201);
      expect((await renew.json()).data.startDate).toBe(addDays(today, 26));
    } finally {
      await db.delete(bookings).where(inArray(bookings.sessionId, [cancelledSession!.id, laterSession!.id]));
      await db.delete(classSessions).where(inArray(classSessions.id, [cancelledSession!.id, laterSession!.id]));
    }
  });

  it('past the refund deadline, starts renewal after the last lesson once every remaining one is booked, else today', async () => {
    const yesterday = addDays(today, -1);
    const pack = (values: Partial<typeof contracts.$inferInsert>) => db.update(contracts).set({
      status: 'ACTIVE', remainingCounts: 2, endDate: yesterday, originalEndDate: yesterday, ...values }).where(eq(contracts.id, TEST_CONTRACT_ID));
    const start = async () => (await (await staffApi.get(`/api/contracts/${TEST_CONTRACT_ID}`)).json()).data.renewalStartDate;
    const lesson = (days: number, startTime: string) => db.insert(ptSessions).values({
      tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_COACH_EMPLOYEE_ID, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID,
      sessionDate: addDays(today, days), startTime, endTime: startTime.slice(0, 2) + ':30', status: 'BOOKED', bookedBy: 'COACH' });
    const [group] = await db.insert(classSessions).values({ classId: TEST_CLASS_ID, instructorId: TEST_COACH_EMPLOYEE_ID, branchId: TEST_BRANCH_ID,
      sessionDate: addDays(today, 25), startTime: '10:00', endTime: '11:00', maxCapacity: 10, sessionStatus: 'SCHEDULED' }).returning();
    try {
      await pack({});
      expect(await start()).toBe(today);
      await lesson(-2, '10:00'); // held, not marked yet
      expect(await start()).toBe(today); // one lesson is still free
      await pack({ remainingCounts: 1 });
      expect(await start()).toBe(today); // all booked, but the last one is already past
      await pack({ remainingCounts: 2 });
      await lesson(10, '19:00');
      expect(await start()).toBe(addDays(today, 11));
      await pack({ remainingCounts: 3 });
      await db.insert(bookings).values({ sessionId: group!.id, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID, bookingStatus: 'CONFIRMED' });
      expect(await start()).toBe(addDays(today, 26));

      await pack({ remainingCounts: 0 });
      expect(await start()).toBe(today);
      await pack({ status: 'EXPIRED', remainingCounts: 3 });
      expect(await start()).toBe(today);
      await pack({ planId: TEST_PLAN_ID, remainingCounts: null });
      expect(await start()).toBe(today);

      await pack({ planId: TEST_COUNT_PLAN_ID, remainingCounts: 3 });
      const renewed = await staffApi.post(`/api/contracts/${TEST_CONTRACT_ID}/renew`, {});
      expect(renewed.status).toBe(201);
      const draft = (await renewed.json()).data;
      expect(draft.startDate).toBe(addDays(today, 26));
      const again = await staffApi.post(`/api/contracts/${TEST_CONTRACT_ID}/renew`, {});
      expect(again.status).toBe(409);
      expect((await again.json()).data.id).toBe(draft.id);
    } finally {
      await db.delete(bookings).where(eq(bookings.sessionId, group!.id));
      await db.delete(classSessions).where(eq(classSessions.id, group!.id));
    }
  });

  it('clamps renewal start to today when last reserved session was yesterday, and returns null for DRAFT/PAUSED', async () => {
    await db.update(contracts).set({ remainingCounts: 1 }).where(eq(contracts.id, TEST_CONTRACT_ID));
    await db.insert(ptSessions).values({
      tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_COACH_EMPLOYEE_ID,
      memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID,
      sessionDate: addDays(today, -2), startTime: '10:00', endTime: '11:00', status: 'BOOKED', bookedBy: 'COACH',
    });
    expect((await (await staffApi.get(`/api/contracts/${TEST_CONTRACT_ID}`)).json()).data.renewalStartDate).toBe(today);

    for (const status of ['DRAFT', 'PAUSED'] as const) {
      await db.update(contracts).set({ status }).where(eq(contracts.id, TEST_CONTRACT_ID));
      expect((await (await staffApi.get(`/api/contracts/${TEST_CONTRACT_ID}`)).json()).data.renewalStartDate).toBeNull();
    }
  });

  it('lets a coach book the remaining weeks onto an activated early renewal while an unactivated draft still yields NO_CREDITS', async () => {
    const dates = weeks(6);
    const first = await coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false,
    });
    expect(first.status).toBe(201);
    const firstData = (await first.json()).data;
    expect(firstData.created).toHaveLength(4);
    expect(firstData.skipped).toHaveLength(2);

    // Renew (creates DRAFT starting day after 4th lesson)
    const renewRes = await staffApi.post(`/api/contracts/${TEST_CONTRACT_ID}/renew`, {});
    expect(renewRes.status).toBe(201);
    const draft = (await renewRes.json()).data;
    expect(draft.startDate).toBe(addDays(dates[3]!, 1));

    // Before activation, booking again still gets NO_CREDITS for the last 2 weeks
    const beforeAct = await coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false,
    });
    expect(beforeAct.status).toBe(409);
    expect((await beforeAct.json()).data.skipped.slice(4).every((s: { code: string }) => s.code === 'NO_CREDITS')).toBe(true);

    // Activate renewal -> booking same 6 weeks creates the remaining 2 on the new contract
    await db.update(contracts).set({ status: 'ACTIVE' }).where(eq(contracts.id, draft.id));
    const afterAct = await coachApi('/pt/sessions/recurring', 'POST', {
      memberId: TEST_MEMBER_ID, startTime: '19:00', dates, preview: false,
    });
    expect(afterAct.status).toBe(201);
    const afterData = (await afterAct.json()).data;
    expect(afterData.skipped.map((s: { code: string }) => s.code)).toEqual(['ALREADY_BOOKED', 'ALREADY_BOOKED', 'ALREADY_BOOKED', 'ALREADY_BOOKED']);
    expect(afterData.created.map((c: { date: string }) => c.date)).toEqual(dates.slice(4));
    const newSessions = await db.select().from(ptSessions).where(inArray(ptSessions.id, afterData.created.map((c: { id: string }) => c.id)));
    expect(newSessions.every(s => s.contractId === draft.id)).toBe(true);
  });
});
