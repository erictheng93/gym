import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import {
  auditLogs, bookings, coachAvailability, coachMemberAssignments, contracts, db, jobTitles,
  members, membershipPlans, notifications, payments, ptSessions,
} from '../src/db/index.js';
import { inSpendOrder, lockMemberBookings, reservedClassCounts } from '../src/services/booking-reservations.js';
import { cancelPausedPt, prepareContractBookings } from '../src/services/booking.js';
import { generateCoachTokens } from '../src/services/coach-jwt.js';
import { lockCoach } from '../src/services/branch-memberships.js';
import { cancelPtSession, cancelPtSessions } from '../src/services/personal-training.js';
import { whileUncommitted } from './blocked-by.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import {
  authRequest, cleanupCoachTestFixtures, coachRequest, createCoachTestFixtures, getCoachToken, memberAuthRequest,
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
  const partnerToken = generateMemberTokens({ id: partnerId, memberCode: 'PTG2', branchId, tenantId }).accessToken;
  const join = (groupId: string) => memberAuthRequest('/api/member/pt/groups/' + groupId, {
    method: 'POST', token: partnerToken, body: '{}',
  });
  const takeNotices = () => db.delete(notifications).where(eq(notifications.tenantId, tenantId)).returning();
  const cancel = (id: string, body: object) => post(body, '/' + id + '/cancel');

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

  it('rejects a suspended partner without booking the active lead student', async () => {
    await db.update(members).set({ status: 'SUSPENDED' }).where(eq(members.id, partnerId));
    for (const res of [await post(single), await post(recurring, '/recurring')]) {
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe('MEMBER_INACTIVE');
    }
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

  async function secondCoach(ids: string[]) {
    await db.update(jobTitles).set({ code: 'COACH' }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
    await db.insert(coachAvailability).values({ ...hours, coachId: TEST_EMPLOYEE_ID });
    await db.insert(coachMemberAssignments).values(ids.map(id => ({
      tenantId, memberId: id, coachId: TEST_EMPLOYEE_ID, role: 'SECONDARY' as const,
    })));
    return generateCoachTokens({
      id: TEST_EMPLOYEE_ID, employeeCode: 'EMP001', tenantId, branchId, jobTitle: 'COACH',
    }).accessToken;
  }

  it('serializes two coaches booking a shared partner without leaving a partial lesson', async () => {
    const other = await secondCoach([thirdId, partnerId]);
    const results = await Promise.all([post(single), post({ ...single, memberId: thirdId }, '', other)]);
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    const winner = results[0].status === 201 ? memberId : thirdId;
    const rows = await sessions();
    expect(rows.map(s => s.memberId).sort()).toEqual([winner, partnerId].sort());
    expect(rows[0]!.groupId).toEqual(expect.any(String));
    expect(rows[1]).toMatchObject({ groupId: rows[0]!.groupId, coachId: rows[0]!.coachId });
  });

  it('serializes coaches booking the same three students in opposite orders', async () => {
    const ids = [memberId, partnerId, thirdId];
    const other = await secondCoach(ids);
    const results = await Promise.all([
      post({ ...single, groupSize: 3, partnerIds: [partnerId, thirdId] }),
      post({ ...single, groupSize: 3, memberId: thirdId, partnerIds: [partnerId, memberId] }, '', other),
    ]);
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    expect((await results.find(r => r.status === 409)!.json()).code).toBe('MEMBER_OVERLAP');
    const { data } = await results.find(r => r.status === 201)!.json();
    const rows = await sessions();
    expect(rows.map(s => s.memberId).sort()).toEqual(ids.sort());
    for (const row of rows) expect(row).toMatchObject({ groupId: data.groupId, groupSize: 3, coachId: data.coachId });
  });

  it('notifies the coach of each change and lets a member cancel only their own seat', async () => {
    const expectCoach = async (name: string, count: string) => {
      const notices = await takeNotices();
      const coach = notices.filter(n => n.targetEmployeeId === coachId);
      expect(coach).toHaveLength(1);
      expect(coach[0]!.message).toContain(name);
      expect(coach[0]!.message).toContain(count);
      return notices.filter(n => n.targetMemberId);
    };
    const opened = await memberAuthRequest('/api/member/pt/sessions', {
      method: 'POST', body: JSON.stringify({ coachId, sessionDate, startTime: single.startTime, groupSize: 2 }),
    });
    expect(opened.status).toBe(201);
    const { data: lead } = await opened.json();
    await expectCoach('Test Member', '目前 1／2 人');
    const joined = await join(lead.groupId);
    expect(joined.status).toBe(201);
    const { data: partner } = await joined.json();
    const joinedNotices = await expectCoach('王小明', '目前 2／2 人');
    const update = joinedNotices.find(n => n.targetMemberId === memberId);
    expect(update?.message).toContain('夥伴已加入，目前 2／2 人');
    expect(update?.message).not.toContain('王小明');

    const leave = (id: string, auth?: string) =>
      memberAuthRequest('/api/member/pt/sessions/' + id + '/cancel', { method: 'POST', token: auth });
    expect((await leave(lead.id)).status).toBe(200);
    expect(await sessions()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: lead.id, status: 'CANCELLED' }),
      expect.objectContaining({ id: partner.id, status: 'BOOKED' }),
    ]));
    const remaining = await expectCoach('Test Member', '目前 1／2 人');
    expect(remaining).toMatchObject([{
      targetMemberId: partnerId, message: expect.stringContaining('同組有學員取消，目前 1／2 人，課程照常'),
    }]);
    expect(remaining[0]!.message).not.toContain('Test Member');
    expect((await leave(partner.id, partnerToken)).status).toBe(200);
    expect(await expectCoach('王小明', '已無學員')).toEqual([]);
  });

  it('defaults to a single seat and keeps the coach’s other student booked', async () => {
    const { data } = await (await post(single)).json();
    const res = await cancel(data.id, {});
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ dates: [sessionDate], affected: 1 });
    expect((await sessions()).filter(s => s.status === 'BOOKED')).toMatchObject([{ memberId: partnerId }]);
  });

  it('cancels a whole lesson without sending anyone a partial cancellation notice', async () => {
    const { data } = await (await post(single)).json();
    await takeNotices();
    const res = await cancel(data.id, { wholeGroup: true });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ dates: [sessionDate], affected: 2 });
    expect((await sessions()).map(s => s.status)).toEqual(['CANCELLED', 'CANCELLED']);
    const notices = (await takeNotices()).filter(n => n.targetMemberId);
    expect(notices.map(n => n.targetMemberId).sort()).toEqual([memberId, partnerId].sort());
    for (const notice of notices) expect(notice.notificationType).toBe('pt_cancelled');
  });

  it('does not let a coach add a seat to a cancelled group', async () => {
    const { data } = await (await post({ ...single, partnerIds: [] })).json();
    expect((await cancel(data.id, { wholeGroup: true })).status).toBe(200);
    const res = await post({ ...single, memberId: partnerId, partnerIds: [], groupId: data.groupId });
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('GROUP_NOT_FOUND');
    expect(await sessions()).toMatchObject([{ id: data.id, status: 'CANCELLED' }]);
  });

  it('rechecks a group after waiting for its whole-lesson cancellation to commit', async () => {
    const { data } = await (await post({ ...single, partnerIds: [] })).json();
    const res = await whileUncommitted(async tx => {
      expect(await cancelPtSessions(tx, data.id, {
        by: 'COACH', actorId: coachId, tenantId, wholeGroup: true, following: false,
      })).toMatchObject({ ok: true });
    }, () => join(data.groupId));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('GROUP_NOT_FOUND');
    expect(await sessions()).toMatchObject([{ id: data.id, status: 'CANCELLED' }]);
  });

  it('reports one remaining student then none when both members cancel concurrently', async () => {
    expect((await post(single)).status).toBe(201);
    await takeNotices();
    const rows = await sessions();
    const lead = rows.find(s => s.memberId === memberId)!;
    const partner = rows.find(s => s.memberId === partnerId)!;
    const res = await whileUncommitted(async tx => {
      expect(await cancelPtSession(tx, lead.id, { by: 'MEMBER', actorId: memberId, enforceDeadline: true }))
        .toMatchObject({ ok: true });
    }, () => memberAuthRequest('/api/member/pt/sessions/' + partner.id + '/cancel', { method: 'POST', token: partnerToken }));
    expect(res.status).toBe(200);
    const updates = await db.select().from(notifications).where(eq(notifications.targetEmployeeId, coachId)).orderBy(notifications.createdAt);
    expect(updates).toMatchObject([
      { message: expect.stringContaining('目前 1／2 人') },
      { message: expect.stringContaining('已無學員') },
    ]);
    expect((await sessions()).map(s => s.status)).toEqual(['CANCELLED', 'CANCELLED']);
  });

  it('counts four lessons in notices and whole-group cancellation, preserving a later private lesson', async () => {
    const { data } = await (await post(recurring, '/recurring')).json();
    const notices = await takeNotices();
    const coach = notices.filter(n => n.targetEmployeeId === coachId);
    expect(coach).toHaveLength(1);
    expect(coach[0]!.message).toContain('共 4 堂');
    for (const name of ['Test Member', '王小明']) expect(coach[0]!.message?.split(name)).toHaveLength(2);
    for (const [id, other] of [[memberId, '王小明'], [partnerId, 'Test Member']] as const) {
      const own = notices.filter(n => n.targetMemberId === id);
      expect(own).toHaveLength(1);
      expect(own[0]!.message).toContain('共 4 堂');
      expect(own[0]!.message).not.toContain(other);
    }

    const solo = await post({ memberId: partnerId, sessionDate: addDays(sessionDate, 28), startTime: single.startTime });
    expect(solo.status).toBe(201);
    const res = await cancel(data.created[0].id, { wholeGroup: true, following: true });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ dates, affected: 8 });
    const rows = await sessions();
    expect(rows.filter(s => s.status === 'CANCELLED')).toHaveLength(8);
    expect(rows.filter(s => s.status === 'BOOKED')).toMatchObject([{ id: (await solo.json()).data.id, groupId: null }]);
  });

  it('cancels only the selected seat across four weeks and tells the partner once', async () => {
    const { data } = await (await post(recurring, '/recurring')).json();
    await takeNotices();
    const res = await cancel(data.created[0].id, { following: true });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ dates, affected: 4 });
    const rows = await sessions();
    expect(rows.filter(s => s.status === 'CANCELLED').map(s => s.memberId)).toEqual(Array(4).fill(memberId));
    expect(rows.filter(s => s.status === 'BOOKED').map(s => s.memberId)).toEqual(Array(4).fill(partnerId));
    const notices = (await takeNotices()).filter(n => n.targetMemberId === partnerId);
    expect(notices).toMatchObject([{ message: expect.stringContaining('目前 1／2 人') }]);
    expect(notices[0]!.message).not.toContain('Test Member');
  });

  it('leaves the coach available while a transfer reversal waits for its second member', async () => {
    expect((await post(single)).status).toBe(201);
    const owners = [
      { tenantId, memberId, contractId: TEST_CONTRACT_ID },
      { tenantId, memberId: partnerId, contractId: partnerContractId },
    ].sort((a, b) => a.memberId.localeCompare(b.memberId));
    await whileUncommitted(tx => lockMemberBookings(tx, owners[1]!.memberId),
      () => db.transaction(tx => prepareContractBookings(tx, ...owners)),
      tx => tx.execute(sql`select id from employees where id = ${coachId} for no key update nowait`));
  });

  it('reports no students left when both contracts pause concurrently', async () => {
    expect((await post(single)).status).toBe(201);
    await takeNotices();
    const pause = async (tx: Parameters<typeof prepareContractBookings>[0], id: string, contractId: string) => {
      const target = { tenantId, memberId: id, contractId };
      await prepareContractBookings(tx, target);
      return cancelPausedPt(tx, { ...target, before: addDays(sessionDate, 1) });
    };
    await whileUncommitted(tx => pause(tx, memberId, TEST_CONTRACT_ID),
      () => db.transaction(tx => pause(tx, partnerId, partnerContractId)));
    const updates = (await takeNotices()).filter(n => n.targetEmployeeId === coachId);
    expect(updates).toHaveLength(2);
    expect(updates.map(n => n.message)).toEqual(expect.arrayContaining([
      expect.stringContaining('目前 1／2 人'), expect.stringContaining('已無學員'),
    ]));
  });

  it('does not partially cancel a group when a partner has already checked in', async () => {
    const { data } = await (await post(single)).json();
    await db.update(ptSessions).set({ status: 'COMPLETED' }).where(eq(ptSessions.memberId, partnerId));
    await takeNotices();
    const res = await cancel(data.id, { wholeGroup: true });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('INVALID_STATUS');
    expect((await sessions()).find(s => s.id === data.id)?.status).toBe('BOOKED');
    expect(await takeNotices()).toEqual([]);
  });

  it('requires retry when the roster changed while waiting for the coach lock', async () => {
    const { data } = await (await post({ ...single, partnerIds: [] })).json();
    const res = await whileUncommitted(async tx => {
      await lockCoach(tx, coachId);
      await tx.insert(ptSessions).values({ tenantId, branchId, coachId, groupId: data.groupId, groupSize: 2,
        memberId: partnerId, contractId: partnerContractId, sessionDate, startTime: '09:00', endTime: '10:00', bookedBy: 'MEMBER' });
    }, () => cancel(data.id, { wholeGroup: true }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'GROUP_CHANGED', error: '名單剛有變動，請重新操作' });
    expect((await sessions()).filter(s => s.status === 'BOOKED')).toHaveLength(2);
  });

  it('never leaves a live seat when a member races whole-group cancellation', async () => {
    for (let round = 0; round < 8; round++) {
      const opened = await post({ ...single, partnerIds: [] });
      expect(opened.status).toBe(201);
      const { data } = await opened.json();
      const close = () => cancel(data.id, { wholeGroup: true });
      const [joined, cancelled] = await Promise.all([join(data.groupId), close()]);
      if (joined.status !== 201) {
        expect(joined.status).toBe(404);
        expect((await joined.json()).code).toBe('GROUP_NOT_FOUND');
      }
      if (cancelled.status === 409) {
        expect((await cancelled.json()).code).toBe('GROUP_CHANGED');
        expect(joined.status).toBe(201);
        expect((await sessions()).filter(s => s.status === 'BOOKED')).toHaveLength(2);
        expect((await close()).status).toBe(200);
      } else {
        expect(cancelled.status).toBe(200);
      }
      expect((await sessions()).filter(s => s.status === 'BOOKED')).toEqual([]);
    }
  });

  it.each([
    { action: 'pause', status: 200, body: { startDate: today, endDate: addDays(today, 24) } },
    { action: 'transfer', status: 201, body: { toMemberId: thirdId } },
    { action: 'refund', status: 201, body: {
      memberId, branchId, contractId: TEST_CONTRACT_ID, paymentMethod: 'CASH', paymentType: 'REFUND', amount: 1000,
    } },
  ])('cancels only the affected seats on contract $action and notifies the partner once', async ({ action, status, body }) => {
    await db.update(membershipPlans).set({ allowPause: true, allowTransfer: true }).where(eq(membershipPlans.id, TEST_COUNT_PLAN_ID));
    expect((await post(recurring, '/recurring')).status).toBe(201);
    await takeNotices();

    const refund = action === 'refund';
    const path = refund ? '/api/payments' : `/api/contracts/${TEST_CONTRACT_ID}/${action}`;
    try {
      if (refund) {
        // The fixture has a paid balance but the refund checks completed receipts.
        await db.insert(payments).values({
          tenantId, branchId, memberId, contractId: TEST_CONTRACT_ID, amount: '1000', paymentMethod: 'CASH', type: 'INCOME',
        });
      }
      const res = await authRequest(path, { method: 'POST', body: JSON.stringify(body) });
      expect(res.status).toBe(status);
      const rows = await sessions();
      expect(rows.filter(s => s.memberId === memberId && s.status === 'CANCELLED').map(s => s.sessionDate).sort()).toEqual(dates);
      expect(rows.filter(s => s.memberId === partnerId && s.status === 'BOOKED').map(s => s.sessionDate).sort()).toEqual(dates);
      expect(await reservedClassCounts(db, TEST_CONTRACT_ID)).toBe(0);
      expect(await reservedClassCounts(db, partnerContractId)).toBe(4);
      const notices = (await takeNotices()).filter(n => n.targetMemberId === partnerId);
      expect(notices).toMatchObject([{ message: expect.stringContaining('同組有學員取消，目前 1／2 人，課程照常') }]);
      expect(notices[0]!.message).not.toContain('Test Member');
    } finally {
      if (refund) await db.delete(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
    }
  });
});
