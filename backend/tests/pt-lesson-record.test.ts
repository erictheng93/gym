import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLogs, classRecords, contracts, db, employees, ptSessions, users } from '../src/db/index.js';
import { generateCoachTokens } from '../src/services/coach-jwt.js';
import { decryptField } from '../src/services/personal-data.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { cleanupCoachTestFixtures, coachRequest, createCoachTestFixtures, getCoachToken, TEST_BRANCH_ID as branchId,
  TEST_COACH_EMPLOYEE_ID as coachId, TEST_COACH_JOB_TITLE_ID, TEST_CONTRACT_ID as contractId, TEST_COUNT_PLAN_ID,
  TEST_MEMBER_ID as memberId, TEST_TENANT_ID as tenantId } from './helpers.js';

const today = localToday();
const secondCoach = crypto.randomUUID(), secondUser = crypto.randomUUID();
let token: string, otherToken: string;

async function lesson(patch: Partial<typeof ptSessions.$inferInsert> = {}) {
  const [row] = await db.insert(ptSessions).values({ tenantId, branchId, coachId, memberId, contractId, sessionDate: addDays(today, -1),
    startTime: '09:00', endTime: '10:00', bookedBy: 'COACH', status: 'COMPLETED', countDeducted: true, recognizedAmount: '300',
    attendedAt: new Date(), attendanceMethod: 'MANUAL', ...patch }).returning();
  return row!.id;
}
const path = (id: string) => `/api/coach/pt/sessions/${id}/record`;
const put = (id: string, body: object, as = token) => coachRequest(path(id), { token: as, method: 'PUT', body: JSON.stringify(body) });
const get = async (id: string) => (await (await coachRequest(path(id), { token })).json()).data;
const rows = (id: string) => db.select().from(classRecords).where(eq(classRecords.ptSessionId, id));
const full = { warmup: '划船機 5 分鐘', main: { text: '深蹲 5x5 60kg' }, cooldown: '伸展', member_condition: '膝蓋微痛',
  coach_notes: '注意膝蓋角度', next_plan: '加重 2.5kg' };

beforeAll(async () => {
  await createCoachTestFixtures();
  token = await getCoachToken();
  await db.insert(users).values({ id: secondUser, email: 'plr002@example.test', role: 'staff', tenantId, isActive: true });
  await db.insert(employees).values({ id: secondCoach, userId: secondUser, fullName: '代課教練', employeeCode: 'PLR002', jobTitleId: TEST_COACH_JOB_TITLE_ID,
    branchId, tenantId, status: 'ACTIVE', employmentType: 'FULL_TIME', hireDate: today });
  otherToken = generateCoachTokens({ id: secondCoach, employeeCode: 'PLR002', branchId, tenantId, jobTitle: 'COACH' }).accessToken;
  await db.update(contracts).set({ planId: TEST_COUNT_PLAN_ID, soldCounts: 10, remainingCounts: 5 }).where(eq(contracts.id, contractId));
});
beforeEach(() => db.delete(ptSessions).where(eq(ptSessions.tenantId, tenantId)));
afterAll(async () => {
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, tenantId));
  await db.delete(employees).where(eq(employees.id, secondCoach));
  await db.delete(users).where(eq(users.id, secondUser));
  await cleanupCoachTestFixtures();
});

it('writes, edits and clears a record without touching attendance, credits or the recognised amount', async () => {
  const id = await lesson();
  expect(await get(id)).toBeNull();
  const state = async () => [(await db.select().from(ptSessions).where(eq(ptSessions.id, id)))[0],
    (await db.select().from(contracts).where(eq(contracts.id, contractId)))[0]];
  const before = await state();
  const saved = await put(id, full);
  expect(saved.status).toBe(200);
  expect((await saved.json()).data).toMatchObject(full);
  expect(await get(id)).toMatchObject(full);
  expect((await put(id, { member_condition: '', next_plan: '維持重量' })).status).toBe(200);
  expect(await get(id)).toMatchObject({ ...full, member_condition: null, next_plan: '維持重量' });
  expect(await state()).toEqual(before);
  expect(await rows(id)).toMatchObject([{ bookingId: null, coachId, classDate: addDays(today, -1) }]);
});

it('stores health text encrypted and logs who changed it without the text', async () => {
  const id = await lesson();
  await put(id, full);
  const [row] = await rows(id);
  expect(row!.memberCondition).toMatch(/^v1\./);
  expect(decryptField('class_records.member_condition:' + row!.id, row!.memberCondition!)).toBe(full.member_condition);
  expect(decryptField('class_records.coach_notes:' + row!.id, row!.coachNotes!)).toBe(full.coach_notes);
  await put(id, { coach_notes: '改寫膝蓋備註' });
  const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, row!.id), eq(auditLogs.resourceType, 'class_records')));
  expect(logs.map(log => log.action).sort()).toEqual(['create', 'update']);
  for (const log of logs) {
    expect(log).toMatchObject({ tenantId, branchId, actorType: 'coach', userId: coachId });
    expect(JSON.stringify([log.oldValues, log.newValues])).not.toContain('膝蓋');
  }
});

it('keeps one record when two devices save the first one together', async () => {
  const id = await lesson();
  const results = await Promise.all([put(id, { warmup: '跑步' }), put(id, { cooldown: '伸展' }), put(id, { next_plan: '深蹲' })]);
  expect(results.map(result => result.status)).toEqual([200, 200, 200]);
  expect(await rows(id)).toMatchObject([{ warmupContent: '跑步', cooldownContent: '伸展', nextPlan: '深蹲' }]);
});

it('hides the record from every coach but the one teaching the lesson', async () => {
  const id = await lesson();
  await put(id, full);
  expect((await coachRequest(path(id), { token: otherToken })).status).toBe(404);
  expect((await put(id, { coach_notes: '覆寫' }, otherToken)).status).toBe(404);
  expect((await put(crypto.randomUUID(), full)).status).toBe(404);
  expect(await get(id)).toMatchObject(full);
});

it.each([
  ['not started', { sessionDate: addDays(today, 1), status: 'BOOKED' }, 400],
  ['cancelled', { status: 'CANCELLED' }, 400],
  ['missed', { status: 'NO_SHOW' }, 400],
  ['started but not marked yet', { status: 'BOOKED' }, 200],
] as const)('answers a write for a lesson that is %s', async (_, patch, status) => {
  const id = await lesson({ recognizedAmount: null, countDeducted: false, ...patch });
  expect((await put(id, full)).status).toBe(status);
  expect(await rows(id)).toHaveLength(status === 200 ? 1 : 0);
});

it('lists taught personal lessons with their record in the student history, newest first', async () => {
  const older = await lesson({ sessionDate: addDays(today, -3) });
  const newer = await lesson();
  await lesson({ sessionDate: addDays(today, 7), status: 'BOOKED', recognizedAmount: null });
  await lesson({ sessionDate: addDays(today, -2), coachId: secondCoach });
  await put(newer, full);
  const { data } = await (await coachRequest('/api/coach/students/' + memberId, { token })).json();
  const history = data.class_history.filter((row: { type: string }) => row.type === 'PT');
  expect(history).toMatchObject([
    { id: newer, status: 'COMPLETED', duration_minutes: 60, scheduled_at: addDays(today, -1) + 'T09:00:00',
      main_content: full.main, coach_notes: full.coach_notes, next_plan: full.next_plan },
    { id: older },
  ]);
  const times = data.class_history.map((row: { scheduled_at: string }) => row.scheduled_at);
  expect(times).toEqual([...times].sort().reverse());
});

it('requires a record to belong to exactly one class or lesson', async () => {
  await expect(db.insert(classRecords).values({ coachId, classDate: today })).rejects.toMatchObject({
    cause: expect.objectContaining({ constraint_name: 'class_records_one_lesson' }) });
});
