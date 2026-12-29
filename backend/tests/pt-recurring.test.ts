import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  auditLogs, bookings, classSessions, coachAvailability, coachTimeOff,
  contracts, members, notifications, ptSessions, tenants,
} from '../src/db/index.js';
import { db } from '../src/db/index.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { whileUncommitted } from './blocked-by.js';
import {
  cleanupCoachTestFixtures, coachRequest, createCoachTestFixtures, getCoachToken,
  memberAuthRequest, TEST_BRANCH_B_ID, TEST_BRANCH_ID, TEST_CLASS_ID, TEST_COACH_EMPLOYEE_ID,
  TEST_CONTRACT_ID, TEST_COUNT_PLAN_ID, TEST_EMPLOYEE_ID, TEST_MEMBER_B_ID, TEST_MEMBER_ID,
  TEST_TENANT_ID,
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

describe('Task 1: recurring PT booking', () => {
  beforeEach(async () => {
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

  it('spans two consecutive contracts by expiry date', async () => {
    const dates = weeks(8);
    await db.update(contracts).set({
      endDate: dates[4]!, originalEndDate: dates[4]!, remainingCounts: 10,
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
