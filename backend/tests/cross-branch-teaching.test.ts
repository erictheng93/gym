import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { auditLogs, branches, classes, classSchedules, classSessions, db, employeeBranches, employees } from '../src/db/index.js';
import { invalidateTenantBranchesCache } from '../src/utils/tenant-cache.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { whileUncommitted } from './blocked-by.js';
import { authRequest, cleanupCoachTestFixtures, createCoachTestFixtures, getAuthToken, TEST_BRANCH_ID as main,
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

beforeAll(async () => {
  await createCoachTestFixtures();
  token = await getAuthToken();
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
