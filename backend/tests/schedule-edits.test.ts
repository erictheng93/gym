import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { bookings, classes, classSchedules, classSessions, coachTimeOff, db, employees, members, notifications } from '../src/db/index.js';
import { localToday, addDays } from '../src/utils/report-dates.js';
import { createCoachTestFixtures, cleanupCoachTestFixtures, authRequest, coachRequest, getAuthToken, getCoachToken, TEST_BRANCH_ID, TEST_TENANT_ID,
  TEST_COACH_EMPLOYEE_ID, TEST_COACH_JOB_TITLE_ID, TEST_MEMBER_ID } from './helpers.js';

// Decision 87: editing, deactivating and reactivating a weekly schedule.
const SECOND_COACH_ID = '00000000-0000-4000-8000-0000000087c2';
const OTHER_MEMBER_ID = '00000000-0000-4000-8000-0000000087a1';
let token: string;
const classIds: string[] = [];

beforeAll(async () => {
  await createCoachTestFixtures();
  token = await getAuthToken();
  await db.insert(employees).values({ id: SECOND_COACH_ID, fullName: '第二教練', employeeCode: 'COACH087', jobTitleId: TEST_COACH_JOB_TITLE_ID,
    branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, status: 'ACTIVE', employmentType: 'FULL_TIME', hireDate: localToday() });
  await db.insert(members).values({ id: OTHER_MEMBER_ID, memberCode: 'M087', fullName: '候補會員', phone: '0912087087',
    tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, joinDate: localToday() });
});
afterEach(async () => {
  const sessions = db.select({ id: classSessions.id }).from(classSessions).where(inArray(classSessions.classId, classIds));
  await db.delete(notifications).where(inArray(notifications.referenceId, sessions));
  await db.delete(bookings).where(inArray(bookings.sessionId, sessions));
  await db.delete(classSessions).where(inArray(classSessions.classId, classIds));
  await db.delete(classSchedules).where(inArray(classSchedules.classId, classIds));
  await db.delete(classes).where(inArray(classes.id, classIds));
  await db.delete(coachTimeOff).where(eq(coachTimeOff.tenantId, TEST_TENANT_ID));
  classIds.length = 0;
});
afterAll(async () => {
  await db.delete(members).where(eq(members.id, OTHER_MEMBER_ID));
  await db.delete(employees).where(eq(employees.id, SECOND_COACH_ID));
  await cleanupCoachTestFixtures();
});

const write = (path: string, data: object, method = 'POST') => authRequest(path, { token, method, body: JSON.stringify(data) });
const weekOf = (date: string) => addDays(date, -new Date(date).getUTCDay());

async function setup(dayOfWeek = 1, startTime = '07:00', endTime = '08:00', weeks = 4) {
  const [course] = await db.insert(classes).values({ name: '排程修改', maxCapacity: 10, branchId: TEST_BRANCH_ID,
    instructorId: TEST_COACH_EMPLOYEE_ID }).returning();
  classIds.push(course.id);
  const created = await write('/api/classes/schedules', { classId: course.id, branchId: TEST_BRANCH_ID, dayOfWeek, startTime, endTime });
  const schedule = (await created.json()).data.id as string;
  const generate = async () => (await write(`/api/classes/${course.id}/sessions`, { weeks })).json();
  const edit = async (data: object) => {
    const response = await write('/api/classes/schedules/' + schedule, data, 'PATCH');
    return { status: response.status, body: await response.json() };
  };
  const rows = () => db.select().from(classSessions).where(eq(classSessions.scheduleId, schedule)).orderBy(classSessions.sessionDate);
  const live = async () => (await rows()).filter(row => row.sessionStatus === 'SCHEDULED');
  await generate();
  return { course: course.id, schedule, generate, edit, rows, live };
}

it('locks sessions before the coach when a schedule edit races a substitution', async () => {
  const { course, edit, live } = await setup(new Date(addDays(localToday(), 2)).getUTCDay(), '07:00', '08:00', 2);
  const [first, second] = await live();
  let schedule!: ReturnType<typeof edit>;
  let substitute!: Promise<Response>;
  await db.transaction(async tx => {
    await tx.select().from(classSessions).where(eq(classSessions.id, first.id)).for('update');
    const [holder] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
    const waiter = async (pid: number) => (await tx.execute<{ pid: number }>(sql`
      select pid from pg_locks where not granted and ${pid}::int = any(pg_blocking_pids(pid))`))[0];
    schedule = edit({ instructorId: SECOND_COACH_ID });
    const editor = await vi.waitFor(async () => {
      const pending = await waiter(holder!.pid);
      expect(pending).toBeDefined();
      return pending!;
    });
    let done = false;
    substitute = write(`/api/classes/${course}/sessions/${second.id}`, { instructorId: SECOND_COACH_ID }, 'PATCH')
      .finally(() => { done = true; });
    // Release the first row once the substitution finishes or blocks on the editor's coach lock.
    await vi.waitFor(async () => expect(done || await waiter(editor.pid)).toBeTruthy());
  });
  expect((await Promise.all([schedule, substitute])).map(r => r.status)).toEqual([200, 200]);
  expect((await live()).map(row => row.instructorId)).toEqual([SECOND_COACH_ID, SECOND_COACH_ID]);
});

function onePerWeek(rows: { sessionDate: string }[]) {
  expect(new Set(rows.map(row => weekOf(row.sessionDate))).size).toBe(rows.length);
}

it('moves unbooked sessions to the new time after five edits, one session per slot', async () => {
  const { generate, edit, live } = await setup(new Date(addDays(localToday(), 2)).getUTCDay());
  const before = await live();
  expect(before.length).toBeGreaterThanOrEqual(3);
  for (const hour of ['09', '11', '13', '15', '17']) {
    const result = await edit({ startTime: hour + ':00', endTime: hour + ':50' });
    expect(result).toMatchObject({ status: 200, body: { kept: [], skipped: [] } });
    await generate();
  }
  const after = await live();
  expect(after.map(row => row.id)).toEqual(before.map(row => row.id));
  expect(after.every(row => row.startTime === '17:00:00' && row.endTime === '17:50:00')).toBe(true);
});

it('moves unbooked sessions to the new weekday in the same week instead of adding a second one', async () => {
  const { generate, edit, live } = await setup(1);
  const before = await live();
  expect((await edit({ dayOfWeek: 3 })).status).toBe(200);
  await generate();
  const after = await live();
  expect(after.every(row => new Date(row.sessionDate).getUTCDay() === 3)).toBe(true);
  onePerWeek(after);
  for (const old of before) expect(after).toContainEqual(expect.objectContaining({ id: old.id, sessionDate: addDays(old.sessionDate, 2) }));
});

it('gives unbooked sessions the new coach', async () => {
  const { edit, live } = await setup(new Date(addDays(localToday(), 2)).getUTCDay());
  expect((await edit({ instructorId: SECOND_COACH_ID })).status).toBe(200);
  expect((await live()).every(row => row.instructorId === SECOND_COACH_ID)).toBe(true);
});

it('keeps and lists a booked session, lower capacity included, and generation adds nothing beside it', async () => {
  const { generate, edit, live } = await setup(1);
  const [first, booked] = await live();
  await db.insert(bookings).values([{ memberId: TEST_MEMBER_ID, sessionId: booked.id, bookingStatus: 'CONFIRMED' },
    { memberId: OTHER_MEMBER_ID, sessionId: booked.id, bookingStatus: 'WAITLIST', waitlistPosition: 1 }]);
  const result = await edit({ dayOfWeek: 3, startTime: '09:00', endTime: '10:00', maxCapacity: 1 });
  expect(result.status).toBe(200);
  expect(result.body.kept).toEqual([{ id: booked.id, sessionDate: booked.sessionDate, startTime: '07:00:00', bookedCount: 1, waitlistCount: 1 }]);
  await generate();
  const after = await live();
  onePerWeek(after);
  expect(after.find(row => row.id === booked.id)).toEqual(booked);
  expect(after.find(row => row.id === first.id)).toMatchObject({ sessionDate: addDays(first.sessionDate, 2), startTime: '09:00:00', maxCapacity: 1 });
});

it('saves an edit when one future date conflicts, skips that date and lists it', async () => {
  const { generate, edit, live } = await setup(1);
  const before = await live();
  const blocked = addDays(before[1].sessionDate, 2);
  await db.insert(coachTimeOff).values({ tenantId: TEST_TENANT_ID, coachId: TEST_COACH_EMPLOYEE_ID, offDate: blocked });
  const result = await edit({ dayOfWeek: 3 });
  expect(result.status).toBe(200);
  expect(result.body.data.dayOfWeek).toBe(3);
  expect(result.body.skipped).toEqual([{ sessionDate: blocked, startTime: '07:00:00', reason: blocked + ' 教練已排休',
    sessionId: before[1].id, fromDate: before[1].sessionDate, fromStartTime: '07:00:00' }]);
  await generate();
  const after = await live();
  onePerWeek(after);
  expect(after.find(row => row.id === before[1].id)).toEqual(before[1]);
  expect(after.find(row => row.id === before[0].id)?.sessionDate).toBe(addDays(before[0].sessionDate, 2));
});

it('saves a room-only edit despite an unrelated coach day off', async () => {
  const { edit, live } = await setup(1);
  const [, second] = await live();
  await db.insert(coachTimeOff).values({ tenantId: TEST_TENANT_ID, coachId: TEST_COACH_EMPLOYEE_ID, offDate: second.sessionDate });
  expect(await edit({ room: 'B 教室' })).toMatchObject({ status: 200, body: { kept: [], skipped: [] } });
  expect((await live()).every(row => row.room === 'B 教室')).toBe(true);
});

it('still refuses edits that are invalid on every date', async () => {
  const { edit, live } = await setup(1);
  const before = await live();
  expect((await edit({ startTime: '09:00', endTime: '08:00' })).status).toBe(400);
  expect((await edit({ instructorId: TEST_MEMBER_ID })).status).toBe(400);
  expect((await edit({ maxCapacity: 0 })).status).toBe(400);
  expect(await live()).toEqual(before);
});

it('deactivation cancels unbooked sessions and keeps booked ones; reactivation and generation reopen only released slots', async () => {
  const { course, generate, edit, rows, live } = await setup(new Date(addDays(localToday(), 2)).getUTCDay());
  const [booked, released, blocked, byHand] = await live();
  expect(byHand).toBeDefined();
  await db.insert(bookings).values({ memberId: TEST_MEMBER_ID, sessionId: booked.id, bookingStatus: 'CONFIRMED' });
  expect((await write(`/api/classes/${course}/sessions/${byHand.id}`, { reason: '颱風' }, 'PATCH')).status).toBe(200);

  const off = await edit({ status: 'inactive' });
  expect(off.status).toBe(200);
  expect(off.body.kept).toEqual([expect.objectContaining({ id: booked.id, bookedCount: 1, waitlistCount: 0 })]);
  expect(await live()).toEqual([booked]);
  expect(off.body.cancelled).toEqual([released, blocked].map(row => ({ id: row.id, sessionDate: row.sessionDate, startTime: row.startTime })));
  expect((await rows()).find(row => row.id === released.id)).toMatchObject({ sessionStatus: 'CANCELLED', cancelledReason: '每週排程已停用' });
  const memberNotices = await db.select().from(notifications).where(and(eq(notifications.targetMemberId, TEST_MEMBER_ID),
    inArray(notifications.referenceId, [released.id, blocked.id])));
  expect(memberNotices).toHaveLength(0);

  await db.insert(coachTimeOff).values({ tenantId: TEST_TENANT_ID, coachId: TEST_COACH_EMPLOYEE_ID, offDate: blocked.sessionDate });
  expect((await edit({ status: 'active' })).status).toBe(200);
  expect(await live()).toEqual([booked]);
  const batch = await generate();
  expect(batch.data).toContainEqual(expect.objectContaining({ id: released.id, sessionStatus: 'SCHEDULED' }));
  expect(batch.skipped).toEqual(expect.arrayContaining([
    expect.objectContaining({ sessionDate: blocked.sessionDate, reason: expect.stringContaining('排休') }),
    expect.objectContaining({ sessionDate: byHand.sessionDate, reason: '此時段已有場次' }),
  ]));
  const after = await rows();
  onePerWeek(after);
  expect(after.find(row => row.id === byHand.id)).toMatchObject({ sessionStatus: 'CANCELLED', cancelledReason: '颱風' });
  expect(after.find(row => row.id === released.id)).toMatchObject({ sessionStatus: 'SCHEDULED', cancelledReason: null, cancelledAt: null });
});

it('runs six parallel edit and generate pairs without duplicates', async () => {
  const { generate, edit, live } = await setup(1);
  const results = await Promise.all(['09', '10', '11', '12', '13', '14'].flatMap(hour => [
    edit({ startTime: hour + ':00', endTime: hour + ':30' }).then(result => result.status), generate().then(body => body.success ? 201 : 500)]));
  expect(results.every(status => status === 200 || status === 201)).toBe(true);
  const after = await live();
  onePerWeek(after);
  expect(new Set(after.map(row => row.startTime)).size).toBe(1);
});

it('refuses the reserved schedule reasons for a manual cancel and never reopens a hand-cancelled session', async () => {
  const { course, generate, edit, rows, live } = await setup(new Date(addDays(localToday(), 2)).getUTCDay());
  const [first, second] = await live();
  const coachToken = await getCoachToken();
  for (const reason of ['每週排程已停用', '每週排程已修改']) {
    const staff = await write(`/api/classes/${course}/sessions/${first.id}`, { reason }, 'PATCH');
    expect(staff.status).toBe(400);
    expect((await staff.json()).error).toContain('保留給每週排程');
    for (const sent of [reason, ' ' + reason + '\u3000', '\t' + reason + '\n']) {
      const coach = await coachRequest(`/api/coach/classes/${second.id}/cancel`, { token: coachToken, method: 'POST', body: JSON.stringify({ reason: sent }) });
      expect(coach.status).toBe(400);
    }
  }
  expect(await live()).toEqual(expect.arrayContaining([first, second]));
  expect((await write(`/api/classes/${course}/sessions/${first.id}`, { reason: '每週排程已停用（場地維修）' }, 'PATCH')).status).toBe(200);
  expect((await coachRequest(`/api/coach/classes/${second.id}/cancel`, { token: coachToken, method: 'POST',
    body: JSON.stringify({ reason: '  教練請假 ' }) })).status).toBe(200);
  expect((await rows()).find(row => row.id === second.id)?.cancelledReason).toBe('教練請假');
  expect((await edit({ status: 'inactive' })).status).toBe(200);
  expect((await edit({ status: 'active' })).status).toBe(200);
  await generate();
  const after = await rows();
  onePerWeek(after);
  expect(after.filter(row => [first.id, second.id].includes(row.id)).map(row => row.sessionStatus)).toEqual(['CANCELLED', 'CANCELLED']);
});
