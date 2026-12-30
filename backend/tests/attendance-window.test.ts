import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { bookings, classSessions, contracts, db, ptSessions, tenants } from '../src/db/index.js';
import { closeOverdueClasses } from '../src/cron/class-attendance.js';
import { closeOverduePtSessions } from '../src/cron/pt-attendance.js';
import { markBookingAttendance } from '../src/services/booking.js';
import { markPtAttendance } from '../src/services/personal-training.js';
import { cleanupTestFixtures, createTestFixtures, TEST_BRANCH_ID, TEST_CLASS_ID, TEST_CONTRACT_ID, TEST_COUNT_PLAN_ID,
  TEST_EMPLOYEE_ID, TEST_MEMBER_ID, TEST_TENANT_ID } from './helpers.js';

const day = '2020-04-01';
const after = (hours: number) => new Date(Date.parse(day + 'T11:00:00+08:00') + hours * 3600_000);
const slot = { branchId: TEST_BRANCH_ID, sessionDate: day, startTime: '10:00', endTime: '11:00' };

async function lesson() {
  const [row] = await db.insert(ptSessions).values({ ...slot, tenantId: TEST_TENANT_ID, coachId: TEST_EMPLOYEE_ID,
    memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID, bookedBy: 'COACH' }).returning();
  const id = row!.id;
  return {
    mark: (now: Date) => db.transaction(tx => markPtAttendance(tx, id, { attended: true, coachId: TEST_EMPLOYEE_ID, now })),
    close: (now: Date) => closeOverduePtSessions(now),
    status: async () => (await db.select().from(ptSessions).where(eq(ptSessions.id, id)))[0]!.status,
  };
}
async function groupClass() {
  const [session] = await db.insert(classSessions).values({ ...slot, classId: TEST_CLASS_ID, instructorId: TEST_EMPLOYEE_ID,
    maxCapacity: 5, currentCount: 1 }).returning();
  const [row] = await db.insert(bookings).values({ sessionId: session!.id, memberId: TEST_MEMBER_ID }).returning();
  const id = row!.id;
  return {
    mark: (now: Date) => db.transaction(tx => markBookingAttendance(tx, id, { attended: true, coachId: TEST_EMPLOYEE_ID, now })),
    close: (now: Date) => closeOverdueClasses(now),
    status: async () => (await db.select().from(bookings).where(eq(bookings.id, id)))[0]!.bookingStatus,
  };
}

beforeAll(async () => {
  await createTestFixtures();
  await db.update(contracts).set({ planId: TEST_COUNT_PLAN_ID, remainingCounts: 5 }).where(eq(contracts.id, TEST_CONTRACT_ID));
});
afterAll(async () => {
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
  await cleanupTestFixtures();
});

describe.each([['personal lesson', lesson], ['group class', groupClass]])('roll call window of a %s', (_, create) => {
  const closeAfter = (hours?: number) => db.update(tenants)
    .set({ settings: { system: { bookingSettings: { groupClassesEnabled: true, attendanceCloseHours: hours } } } })
    .where(eq(tenants.id, TEST_TENANT_ID));
  beforeEach(async () => {
    await db.delete(ptSessions).where(eq(ptSessions.tenantId, TEST_TENANT_ID));
    await db.delete(classSessions).where(eq(classSessions.sessionDate, day));
  });

  it.each([[undefined, 23, 25], [2, 1, 3]])('with setting %s is open after %s hours and shut after %s', async (setting, open, shut) => {
    await closeAfter(setting);
    const { mark, status } = await create();
    expect(await mark(after(shut))).toMatchObject({ ok: false, status: 400 });
    expect(await mark(after(open))).toMatchObject({ ok: true });
    expect(['ATTENDED', 'COMPLETED']).toContain(await status());
  });

  it.each([[undefined, 24], [2, 2]])('with setting %s marks a no-show only after %s hours', async (setting, hours) => {
    await closeAfter(setting);
    const { close, status } = await create();
    const before = await status();
    await close(new Date(after(hours).getTime() - 1));
    expect(await status()).toBe(before);
    await close(after(hours));
    expect(await status()).toBe('NO_SHOW');
  });
});
