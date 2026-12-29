import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { auditLogs, branches, classes, classSchedules, classSessions, coachAvailability, contractLogs, contracts, db, employeeBranches, employees,
  memberBranches, members, notifications, ptSessions } from '../src/db/index.js';
import { invalidateTenantBranchesCache } from '../src/utils/tenant-cache.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { markPtAttendance } from '../src/services/personal-training.js';
import { whileUncommitted } from './blocked-by.js';
import { coachRequest, getCoachToken, memberAuthRequest, TEST_CONTRACT_ID, TEST_COUNT_PLAN_ID, TEST_MEMBER_ID as memberId,
  authRequest, cleanupCoachTestFixtures, createCoachTestFixtures, getAuthToken, TEST_BRANCH_ID as main,
  TEST_COACH_CLASS_ID, TEST_COACH_EMPLOYEE_ID as coachId, TEST_COACH_SESSION_ID, TEST_EMPLOYEE_ID,
  TEST_TENANT_ID as tenantId } from './helpers.js';

const other = crypto.randomUUID();
const third = crypto.randomUUID();
const date = addDays(localToday(), 2);
const dayOfWeek = new Date(date).getUTCDay();
const hours = { startTime: '13:00', endTime: '14:00' };
const single = { sessionDate: date, ...hours, instructorId: coachId };
const invalid = '請選擇可在本店授課的在職教練';
let token: string;
let coachToken: string;

beforeAll(async () => {
  await createCoachTestFixtures();
  token = await getAuthToken();
  coachToken = await getCoachToken();
  await db.insert(branches).values([
    { id: other, tenantId, name: 'Other', code: 'OTHER' },
    { id: third, tenantId, name: 'Third', code: 'THIRD' },
  ]);
  invalidateTenantBranchesCache(tenantId);
  await db.insert(employeeBranches).values({ tenantId, employeeId: coachId, otherBranchId: other, canTeach: true });
});

const link = eq(employeeBranches.employeeId, coachId);
const revoke = () => db.update(employeeBranches).set({ canTeach: false }).where(link);
beforeEach(async () => {
  await db.update(employeeBranches).set({ canTeach: true }).where(link);
});
afterEach(async () => {
  await db.update(employees).set({ branchId: main }).where(eq(employees.id, coachId));
  await db.delete(classSessions).where(and(eq(classSessions.classId, TEST_COACH_CLASS_ID), ne(classSessions.id, TEST_COACH_SESSION_ID)));
  await db.delete(classSessions).where(inArray(classSessions.branchId, [other, third]));
  await db.delete(classSchedules).where(inArray(classSchedules.branchId, [other, third]));
  await db.delete(classes).where(inArray(classes.branchId, [other, third]));
});
afterAll(async () => {
  await cleanupCoachTestFixtures();
  invalidateTenantBranchesCache(tenantId);
});

const write = (path: string, body: object, method = 'POST', marker = crypto.randomUUID()) =>
  authRequest('/api/classes' + path, { token, method, body: JSON.stringify(body), headers: { 'User-Agent': marker } });
const course = async (branchId = other, instructorId: string | null = coachId) => {
  const [row] = await db.insert(classes).values({ branchId, instructorId, name: 'Yoga', durationMinutes: 60, maxCapacity: 10 }).returning();
  return row!.id;
};
const schedule = (classId: string, branchId = other) =>
  write('/schedules', { classId, branchId, instructorId: coachId, dayOfWeek, ...hours });
const sessions = (id: string) => '/' + id + '/sessions';
const operation = async (marker: string) =>
  (await db.select().from(auditLogs).where(eq(auditLogs.userAgent, marker)))[0]!.operationId!;
const revert = (id: string) => authRequest('/api/audit-logs/operations/' + id + '/revert', {
  token, method: 'POST', body: JSON.stringify({ reason: '誤改課程' }),
});

describe('Group teaching across branches', () => {
  it('creates classes, weekly schedules, batches and individual sessions at the teaching branch', async () => {
    const created = await write('', { name: 'Yoga', branchId: other, instructorId: coachId });
    expect(created.status).toBe(201);
    const id = (await created.json()).data.id;
    expect((await schedule(id)).status).toBe(201);
    const batch = await (await write(sessions(id), { weeks: 1 })).json();
    expect(batch.data).toMatchObject([{ branchId: other, instructorId: coachId }]);
    const extra = await write(sessions(id), { ...single, sessionDate: addDays(date, 1) });
    expect(extra.status).toBe(201);
    expect((await extra.json()).data).toMatchObject([{ branchId: other, instructorId: coachId }]);
    const calendar = await coachRequest('/api/coach/schedule?start_date=' + date + '&end_date=' + date, { token: coachToken });
    expect((await calendar.json()).data.bookings).toMatchObject([{ branch_id: other, branch_name: 'Other' }]);
    const conflict = await write(sessions(TEST_COACH_CLASS_ID), single);
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error).toContain('教練已有其他課程');
  });

  it.each([other, third])('checks teaching rights when switching instructors at %s', async branchId => {
    const id = await course(branchId, null);
    const created = await write(sessions(id), { ...single, instructorId: null });
    const session = (await created.json()).data[0];
    const response = await write(sessions(id) + '/' + session.id, { instructorId: coachId }, 'PATCH');
    expect(response.status).toBe(branchId === other ? 200 : 409);
    if (branchId === third) expect((await response.json()).error).toBe(invalid);
  });

  it.each([other, third])('rejects membership without teaching rights or an unrelated branch at %s', async branchId => {
    await revoke();
    const id = await course(branchId);
    for (const response of [
      await write('', { name: 'Yoga', branchId, instructorId: coachId }),
      await schedule(id, branchId),
      await write(sessions(id), single),
    ]) {
      expect([400, 409]).toContain(response.status);
      expect((await response.json()).error).toBe(invalid);
    }
    await db.insert(classSchedules).values({ classId: id, branchId, dayOfWeek, ...hours });
    const batch = await (await write(sessions(id), { weeks: 1 })).json();
    expect(batch.data).toEqual([]);
    expect(batch.skipped).toMatchObject([{ reason: invalid }]);
  });

  it('allows renaming after revocation but checks real instructor and branch changes', async () => {
    const id = await course();
    await revoke();
    const edit = (body: object) => write('/' + id, body, 'PATCH');
    const response = await edit({ name: 'New name', branchId: other, instructorId: coachId });
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ name: 'New name', instructorId: coachId });
    expect((await edit({ instructorId: TEST_EMPLOYEE_ID })).status).toBe(400);
    expect((await edit({ branchId: third })).status).toBe(400);
  });

  it.each(['revocation', 'transfer'])('checks the committed %s after waiting for the coach lock', async change => {
    const id = change === 'transfer' ? TEST_COACH_CLASS_ID : await course();
    const response = await whileUncommitted(async tx => {
      await tx.select().from(employees).where(eq(employees.id, coachId)).for('update');
      if (change === 'transfer') await tx.update(employees).set({ branchId: third }).where(eq(employees.id, coachId));
      else await tx.update(employeeBranches).set({ canTeach: false }).where(link);
    }, () => write(sessions(id), single));
    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe(invalid);
    expect(await db.select().from(classSessions).where(and(eq(classSessions.classId, id), eq(classSessions.sessionDate, date)))).toEqual([]);
  });

  it('refuses to restore a schedule after revocation', async () => {
    const id = await course();
    const created = await schedule(id);
    expect(created.status).toBe(201);
    const slot = (await created.json()).data;
    const marker = crypto.randomUUID();
    expect((await write('/schedules/' + slot.id, { status: 'inactive' }, 'PATCH', marker)).status).toBe(200);
    await revoke();
    const response = await revert(await operation(marker));
    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe('原排程的教練已不在職或不可在本店授課，無法還原');
  });
});

const coach = (path: string, method = 'GET', data?: object) => coachRequest('/api/coach/pt' + path, {
  token: coachToken, method, body: JSON.stringify(data),
});
const member = (path: string, data?: object) => memberAuthRequest('/api/member/pt' + path, {
  method: data ? 'POST' : 'GET', body: JSON.stringify(data),
});
const morning = { dayOfWeek, startTime: '09:00', endTime: '10:00', branchId: main };
const afternoon = { dayOfWeek, ...hours, branchId: other };
const save = (weekly: object[]) => coach('/availability', 'PUT', { weekly });
const read = async () => (await (await coach('/availability')).json()).data;
const period = '?from=' + date + '&to=' + date;
const slots = '/coaches/' + coachId + '/slots' + period;
const forMember = () => db.insert(memberBranches).values({ tenantId, memberId, otherBranchId: other });
const appointment = { sessionDate: date, startTime: hours.startTime };
const book = (extra = {}) => member('/sessions', { coachId, ...appointment, ...extra });
const assign = (extra = {}) => coach('/sessions', 'POST', { memberId, ...appointment, ...extra });
const booked = () => db.select().from(ptSessions).where(and(eq(ptSessions.coachId, coachId), eq(ptSessions.status, 'BOOKED')));

describe('Personal training across branches', () => {
  beforeEach(async () => {
    await db.update(contracts).set({ planId: TEST_COUNT_PLAN_ID, remainingCounts: 5 }).where(eq(contracts.id, TEST_CONTRACT_ID));
  });
  afterEach(async () => {
    await db.delete(coachAvailability).where(eq(coachAvailability.coachId, coachId));
    await db.delete(ptSessions).where(eq(ptSessions.coachId, coachId));
    await db.delete(contractLogs).where(eq(contractLogs.contractId, TEST_CONTRACT_ID));
    await db.delete(memberBranches).where(eq(memberBranches.memberId, memberId));
  });

  it('stores the main branch as null and follows transfers without moving explicit hours', async () => {
    expect((await save([morning, { ...afternoon, branchId: other.toUpperCase() }])).status).toBe(200);
    const saved = await db.select().from(coachAvailability).where(eq(coachAvailability.coachId, coachId)).orderBy(coachAvailability.startTime);
    expect(saved.map(h => h.teachingBranchId)).toEqual([null, other]);
    expect(await read()).toEqual({
      branches: [{ id: main, name: 'Test Branch' }, { id: other, name: 'Other' }], timeOff: [],
      weekly: [{ ...morning, branchName: 'Test Branch' }, { ...afternoon, branchName: 'Other' }],
    });
    expect((await assign({ startTime: morning.startTime })).status).toBe(201);
    await db.update(employees).set({ branchId: third }).where(eq(employees.id, coachId));
    expect(await booked()).toMatchObject([{ branchId: main }]);
    expect((await read()).weekly).toMatchObject([{ branchId: third, branchName: 'Third' }, { branchId: other }]);
  });

  it('accepts legacy single-branch hours', async () => {
    await revoke();
    expect((await save([{ dayOfWeek, ...hours }])).status).toBe(200);
    expect((await db.select().from(coachAvailability).where(eq(coachAvailability.coachId, coachId)))[0]?.teachingBranchId).toBeNull();
  });

  it.each([true, false])('rejects missing branch IDs without replacing hours (still authorized: %s)', async allowed => {
    expect((await save([morning, afternoon])).status).toBe(200);
    if (!allowed) await revoke();
    const original = await read();
    const response = await save([morning, { dayOfWeek, ...hours }]);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('請重新整理後再儲存');
    expect(await read()).toEqual(original);
  });

  it('requires branch IDs even for the first save by a multi-branch coach', async () => {
    expect((await save([{ dayOfWeek, ...hours }])).status).toBe(400);
    expect((await read()).weekly).toEqual([]);
  });

  it('preserves unchanged revoked hours but rejects extending or adding ineligible hours', async () => {
    await save([afternoon]);
    await revoke();
    expect((await save([morning, afternoon])).status).toBe(200);
    const original = await read();
    expect(original.branches).toEqual([{ id: main, name: 'Test Branch' }]);
    expect(original.weekly).toMatchObject([morning, afternoon]);
    for (const change of [{ branchId: third }, { endTime: '15:00' }]) {
      const response = await save([{ ...afternoon, ...change }]);
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe('教練目前不可在此分店授課');
      expect(await read()).toEqual(original);
    }
  });

  it('only exposes eligible slots in the member’s branches, even for a known coach', async () => {
    await save([morning, afternoon]);
    const local = { date, startTime: '09:00', branchId: main, branchName: 'Test Branch' };
    const remote = { date, startTime: '13:00', branchId: other, branchName: 'Other' };
    const coachSlots = async () => (await (await coach('/slots' + period)).json()).data;
    const memberSlots = async () => (await (await member(slots)).json()).data;
    expect(await coachSlots()).toEqual([local, remote]);
    expect(await memberSlots()).toMatchObject([local]);
    const denied = await book({ branchId: main });
    expect(denied.status).toBe(400);
    expect((await denied.json()).error).toBe('只能預約所屬分店的教練');
    await forMember();
    expect(await memberSlots()).toMatchObject([local, remote]);
    await revoke();
    expect(await coachSlots()).toEqual([local]);
    expect(await memberSlots()).toMatchObject([local]);
    await db.update(employeeBranches).set({ canTeach: true }).where(link);
    expect(await coachSlots()).toEqual([local, remote]);
  });

  it('lists a coach only when at least one eligible weekly period is in scope', async () => {
    await save([afternoon]);
    const list = async () => (await (await member('/coaches')).json()).data;
    expect(await list()).toEqual([]);
    expect((await member(slots)).status).toBe(404);
    await forMember();
    expect(await list()).toMatchObject([{ id: coachId }]);
    await revoke();
    expect(await list()).toEqual([]);
  });

  it('requires a new selection when the same start moved between two member branches', async () => {
    await forMember();
    await save([afternoon]);
    const selected = (await (await member(slots)).json()).data[0];
    expect(selected.branchId).toBe(other);
    await save([{ ...afternoon, branchId: main }]);
    const response = await book({ slotRevision: selected.slotRevision });
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('SLOT_CHANGED');
    expect(await booked()).toEqual([]);
    const current = (await (await member(slots)).json()).data[0];
    expect(current.branchId).toBe(main);
    expect((await book({ slotRevision: current.slotRevision })).status).toBe(201);
    expect(await booked()).toMatchObject([{ branchId: main }]);
  });

  it('uses the slot for member bookings even when a different branch is sent and notifies both parties on a move', async () => {
    await forMember();
    await save([afternoon]);
    expect((await book({ branchId: main })).status).toBe(201);
    const [session] = await booked();
    expect(session!.branchId).toBe(other);
    expect((await (await member('/sessions')).json()).data).toMatchObject([{ branchName: 'Other' }]);
    expect((await (await coach('/sessions' + period)).json()).data).toMatchObject([{ branchName: 'Other' }]);
    const result = await save([{ ...afternoon, branchId: main }]);
    expect((await result.json()).data.affectedSessions).toBe(1);
    const messages = await db.select().from(notifications).where(and(eq(notifications.referenceId, session!.id),
      eq(notifications.notificationType, 'pt_schedule_changed')));
    expect(messages.map(m => m.targetEmployeeId ?? m.targetMemberId).sort()).toEqual([coachId, memberId].sort());
    expect(await booked()).toMatchObject([{ id: session!.id, branchId: other }]);
  });

  it.each([undefined, main, third])('validates a coach override before checking the slot (%s)', async branchId => {
    await save([afternoon]);
    const result = await assign({ branchId: branchId?.toUpperCase(), ...(branchId === third && { startTime: '17:00' }) });
    if (branchId === third) {
      expect(result.status).toBe(400);
      expect(await result.json()).toMatchObject({ code: 'INVALID_BRANCH', error: '教練目前不可在此分店授課' });
    } else {
      expect(result.status).toBe(201);
      expect((await result.json()).data.branchId).toBe(branchId ?? other);
    }
  });

  it.each(['group', 'pt'])('prevents overlaps across branches when %s is first', async first => {
    await save([afternoon]);
    const group = () => write(sessions(TEST_COACH_CLASS_ID), single);
    const [start, conflict] = first === 'group' ? [group, assign] : [assign, group];
    expect((await start()).status).toBe(201);
    expect((await conflict()).status).toBe(409);
  });

  it('rechecks retained hours against permissions committed while saving', async () => {
    await save([afternoon]);
    const original = (await read()).weekly;
    const response = await whileUncommitted(async tx => {
      await tx.select().from(employees).where(eq(employees.id, coachId)).for('update');
      await tx.update(employeeBranches).set({ canTeach: false }).where(link);
    }, () => save([{ ...afternoon, endTime: '15:00' }]));
    expect(response.status).toBe(400);
    expect((await read()).weekly).toEqual(original);
  });

  it('sees a revocation committed while a member booking waits', async () => {
    await save([afternoon]);
    await forMember();
    const response = await whileUncommitted(async tx => {
      await tx.select().from(employees).where(eq(employees.id, coachId)).for('update');
      await tx.update(employeeBranches).set({ canTeach: false }).where(link);
    }, () => book());
    expect(response.status).toBe(400);
    expect(await booked()).toEqual([]);
  });

  it('rechecks member branch access after a concurrent removal', async () => {
    await save([afternoon]);
    await forMember();
    const response = await whileUncommitted(async tx => {
      await tx.select().from(members).where(eq(members.id, memberId)).for('update');
      await tx.delete(memberBranches).where(and(eq(memberBranches.memberId, memberId), eq(memberBranches.otherBranchId, other)));
    }, () => book());
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'INVALID_COACH', error: '只能預約所屬分店的教練' });
    expect(await booked()).toEqual([]);
  });

  it('still charges exactly one lesson on attendance after revocation', async () => {
    await save([afternoon]);
    await forMember();
    expect((await book()).status).toBe(201);
    const [session] = await booked();
    expect(session!.branchId).toBe(other);
    await revoke();
    const result = await db.transaction(tx => markPtAttendance(tx, session!.id, {
      coachId, attended: true, now: new Date(date + 'T13:00:00+08:00'),
    }));
    expect(result.ok).toBe(true);
    const [contract] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
    expect(contract!.remainingCounts).toBe(4);
  });

  it.each([true, false])('restores only to the original branch when hours move (still authorized: %s)', async allowed => {
    await save([afternoon]);
    await forMember();
    const id = (await (await book()).json()).data.id;
    const marker = crypto.randomUUID();
    const cancelled = await authRequest('/api/pt-sessions/' + id + '/cancel', {
      token, method: 'POST', body: '{}', headers: { 'User-Agent': marker },
    });
    expect(cancelled.status).toBe(200);
    await save([{ ...afternoon, branchId: main }]);
    if (!allowed) await revoke();
    const result = await revert(await operation(marker));
    expect(result.status).toBe(allowed ? 200 : 409);
    if (allowed) expect(await booked()).toMatchObject([{ branchId: other }]);
    else expect((await result.json()).error).toBe('教練目前不可在此分店授課');
  });
});
