import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  auditLogs, bookings, coachAvailability, coachMemberAssignments, contracts, db, jobTitles,
  members, membershipPlans, notifications, ptSessions,
} from '../src/db/index.js';
import { inSpendOrder, reservedClassCounts } from '../src/services/booking-reservations.js';
import { generateCoachTokens } from '../src/services/coach-jwt.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import {
  cleanupCoachTestFixtures, coachRequest, createCoachTestFixtures, getCoachToken,
  TEST_BOOKING_ID, TEST_BRANCH_ID, TEST_COACH_EMPLOYEE_ID, TEST_CONTRACT_ID, TEST_COUNT_PLAN_ID,
  TEST_EMPLOYEE_ID, TEST_JOB_TITLE_ID, TEST_MEMBER_ID, TEST_TENANT_ID,
} from './helpers.js';

it('orders packages by matching lesson size, then earliest expiry, then id', () => {
  const day = '2027-01-01';
  const rows = [
    { id: 'd', groupSize: 2, endDate: addDays(day, 2) },
    { id: 'c', groupSize: 2, endDate: day },
    { id: 'b', groupSize: 2, endDate: day },
    { id: 'a', groupSize: 1, endDate: day },
  ];
  expect(inSpendOrder(rows, 2).map(row => row.id)).toEqual(['b', 'c', 'd', 'a']);
});

describe('coach small-group lessons', () => {
  const tenantId = TEST_TENANT_ID;
  const branchId = TEST_BRANCH_ID;
  const coachId = TEST_COACH_EMPLOYEE_ID;
  const memberId = TEST_MEMBER_ID;
  const partnerId = crypto.randomUUID();
  const partnerContractId = crypto.randomUUID();
  const thirdId = crypto.randomUUID();
  const today = localToday();
  const sessionDate = addDays(today, 2);
  const dates = [0, 7, 14, 21].map(days => addDays(sessionDate, days));
  const hours = { tenantId, dayOfWeek: new Date(sessionDate).getUTCDay(), startTime: '09:00', endTime: '12:00' };
  const pair = { memberId, startTime: '09:00', partnerIds: [partnerId], groupSize: 2 };
  const single = { ...pair, sessionDate };
  const recurring = { ...pair, dates };
  let token: string;
  const post = (body: object, suffix = '', auth = token) => coachRequest('/api/coach/pt/sessions' + suffix, {
    token: auth, method: 'POST', body: JSON.stringify(body),
  });
  const sessions = () => db.select().from(ptSessions).where(eq(ptSessions.tenantId, tenantId));

  beforeEach(async () => {
    await createCoachTestFixtures();
    token ??= await getCoachToken();
    await db.delete(bookings).where(eq(bookings.id, TEST_BOOKING_ID));
    await db.insert(coachAvailability).values({ ...hours, coachId });
    await db.update(membershipPlans).set({ groupSize: 2 }).where(eq(membershipPlans.id, TEST_COUNT_PLAN_ID));
    const pack = { planId: TEST_COUNT_PLAN_ID, soldCounts: 10, remainingCounts: 10 };
    await db.update(contracts).set(pack).where(eq(contracts.id, TEST_CONTRACT_ID));
    const endDate = addDays(today, 70);
    for (const [id, fullName, code, phone] of [
      [partnerId, '王小明', 'PTG2', '0911110022'],
      [thirdId, '林小華', 'PTG3', '0911110033'],
    ] as const) {
      await db.insert(members).values({ id, fullName, phone, memberCode: code, branchId, tenantId, joinDate: today });
      await db.insert(coachMemberAssignments).values({ coachId, memberId: id, tenantId });
      await db.insert(contracts).values({
        ...pack, id: id === partnerId ? partnerContractId : crypto.randomUUID(), memberId: id, tenantId, branchId,
        contractNo: code, status: 'ACTIVE', startDate: today, endDate, originalEndDate: endDate, totalAmount: '2000',
      });
    }
  });

  afterEach(async () => {
    await db.delete(ptSessions).where(eq(ptSessions.tenantId, tenantId));
    await cleanupCoachTestFixtures();
  });

  it('previews without writes, then reserves both contracts once per date in four distinct groups', async () => {
    const counts = () => Promise.all([
      db.$count(ptSessions, eq(ptSessions.tenantId, tenantId)),
      db.$count(notifications, eq(notifications.tenantId, tenantId)),
      db.$count(auditLogs, eq(auditLogs.tenantId, tenantId)),
    ]);
    const before = await counts();
    const request = { ...recurring, contractId: TEST_CONTRACT_ID };
    const preview = await post({ ...request, preview: true }, '/recurring');
    expect(preview.status).toBe(200);
    expect((await preview.json()).data.created).toMatchObject(dates.map(date => ({ date })));
    expect(await counts()).toEqual(before);

    const res = await post(request, '/recurring');
    expect(res.status).toBe(201);
    expect((await res.json()).data).toMatchObject({ created: dates.map(date => ({ date })), skipped: [] });
    const rows = await sessions();
    expect(rows).toHaveLength(8);
    expect(new Set(rows.map(row => row.groupId)).size).toBe(4);
    for (const date of dates) {
      const lesson = rows.filter(row => row.sessionDate === date);
      const groupId = lesson[0]?.groupId;
      expect(groupId).toEqual(expect.any(String));
      expect(lesson).toEqual(expect.arrayContaining([
        expect.objectContaining({ groupId, groupSize: 2, memberId, contractId: TEST_CONTRACT_ID }),
        expect.objectContaining({ groupId, groupSize: 2, memberId: partnerId, contractId: partnerContractId }),
      ]));
    }
    expect(await reservedClassCounts(db, TEST_CONTRACT_ID)).toBe(4);
    expect(await reservedClassCounts(db, partnerContractId)).toBe(4);
  });

  it('rolls back just the dates the partner cannot attend and names them in each skip', async () => {
    await db.update(contracts).set({ remainingCounts: 2 }).where(eq(contracts.id, partnerContractId));
    const res = await post(recurring, '/recurring');
    expect(res.status).toBe(201);
    expect((await res.json()).data).toMatchObject({
      created: dates.slice(0, 2).map(date => ({ date })),
      skipped: dates.slice(2).map(date => ({ date, code: 'NO_CREDITS', error: '王小明：剩餘堂數不足' })),
    });
    expect(await sessions()).toHaveLength(4);
    expect(await reservedClassCounts(db, TEST_CONTRACT_ID)).toBe(2);
    expect(await reservedClassCounts(db, partnerContractId)).toBe(2);
  });

  it('rejects invalid rosters on both routes without booking the lead student', async () => {
    for (const invalid of [
      { groupSize: 1 }, { groupSize: 5 }, { partnerIds: [partnerId, thirdId] },
      { groupSize: 3, partnerIds: [partnerId, partnerId] }, { partnerIds: [memberId] },
    ]) {
      expect((await post({ ...single, ...invalid })).status).toBe(400);
      expect((await post({ ...recurring, ...invalid }, '/recurring')).status).toBe(400);
    }
    expect(await sessions()).toEqual([]);
  });

  it('rejects an unassigned partner for the entire request', async () => {
    await db.update(coachMemberAssignments).set({ coachId: TEST_EMPLOYEE_ID }).where(eq(coachMemberAssignments.memberId, partnerId));
    expect((await post(single)).status).toBe(404);
    expect((await post(recurring, '/recurring')).status).toBe(404);
    expect(await sessions()).toEqual([]);
  });

  it('rolls back the lead seat when a partner has no credits', async () => {
    await db.update(contracts).set({ remainingCounts: 0 }).where(eq(contracts.id, partnerContractId));
    const res = await post(single);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('NO_CREDITS');
    expect(await sessions()).toEqual([]);
  });

  it('fills an existing seat only with its group id, respecting the original time and capacity', async () => {
    const opened = await post({ ...single, partnerIds: [] });
    expect(opened.status).toBe(201);
    const { data } = await opened.json();
    expect(data).toMatchObject({ groupId: expect.any(String), groupSize: 2, groupCount: 1 });
    const seat = { memberId: partnerId, sessionDate, startTime: single.startTime };
    for (const body of [seat, { ...seat, groupSize: 2 }]) {
      const conflict = await post(body);
      expect(conflict.status).toBe(409);
      expect((await conflict.json()).code).toBe('SLOT_TAKEN');
    }
    const add = { ...seat, groupId: data.groupId, groupSize: 2 };
    expect((await post({ ...add, startTime: '10:00' })).status).toBe(404);
    const filled = await post(add);
    expect(filled.status).toBe(201);
    expect((await filled.json()).data).toMatchObject({ groupId: data.groupId, groupSize: 2, groupCount: 2 });
    const full = await post({ ...add, memberId: thirdId, groupSize: 3 });
    expect(full.status).toBe(409);
    expect((await full.json()).code).toBe('GROUP_FULL');
    const list = await coachRequest('/api/coach/pt/sessions?from=' + sessionDate, { token });
    const roster = (await list.json()).data;
    expect(roster).toHaveLength(2);
    for (const id of [memberId, partnerId]) {
      expect(roster).toContainEqual(expect.objectContaining({ memberId: id, groupId: data.groupId, groupSize: 2, groupCount: 2 }));
    }
  });

  it('serializes two coaches booking a shared partner without leaving a partial lesson', async () => {
    await db.update(jobTitles).set({ code: 'COACH' }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
    await db.insert(coachAvailability).values({ ...hours, coachId: TEST_EMPLOYEE_ID });
    await db.insert(coachMemberAssignments).values([thirdId, partnerId].map(id => ({
      tenantId, memberId: id, coachId: TEST_EMPLOYEE_ID, role: 'SECONDARY' as const,
    })));
    const other = generateCoachTokens({
      id: TEST_EMPLOYEE_ID, employeeCode: 'EMP001', tenantId, branchId, jobTitle: 'COACH',
    }).accessToken;
    const results = await Promise.all([post(single), post({ ...single, memberId: thirdId }, '', other)]);
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    const winner = results[0].status === 201 ? memberId : thirdId;
    const rows = await sessions();
    expect(rows.map(s => s.memberId).sort()).toEqual([winner, partnerId].sort());
    expect(rows[0]!.groupId).toEqual(expect.any(String));
    expect(rows[1]).toMatchObject({ groupId: rows[0]!.groupId, coachId: rows[0]!.coachId });
  });
});
