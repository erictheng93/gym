import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { bookings, db, tenants, classSessions } from '../src/db/index.js';
import { closeOverdueClasses } from '../src/cron/class-attendance.js';
import { markBookingAttendance } from '../src/services/booking.js';
import { readSystemSettings, validateSystemPatch } from '../src/services/system-settings.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { createCoachTestFixtures, cleanupCoachTestFixtures, memberAuthRequest, coachAuthRequest, getCoachToken,
  authRequest, TEST_TENANT_ID, TEST_MEMBER_ID, TEST_COACH_CLASS_ID, TEST_BRANCH_ID, TEST_BOOKING_ID, TEST_SESSION_ID,
  TEST_COACH_SESSION_ID, TEST_CONTRACT_ID, TEST_COACH_EMPLOYEE_ID } from './helpers.js';

beforeAll(createCoachTestFixtures);
afterAll(cleanupCoachTestFixtures);

it('defaults to closed and accepts a boolean switch', () => {
  expect(readSystemSettings({}).bookingSettings.groupClassesEnabled).toBe(false);
  expect(validateSystemPatch({}, { bookingSettings: { groupClassesEnabled: true } }).success).toBe(true);
});

it('exposes the current switch to both apps, hides sessions and blocks both booking channels', async () => {
  const [tenant] = await db.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, TEST_TENANT_ID));
  const token = await getCoachToken();
  try {
    for (const enabled of [true, false]) {
      await db.update(tenants).set({ settings: { system: { bookingSettings: { groupClassesEnabled: enabled } } } }).where(eq(tenants.id, TEST_TENANT_ID));
      const [member, coach, list] = await Promise.all([
        memberAuthRequest('/api/member/profile'), coachAuthRequest('/api/coach/profile', { token }), memberAuthRequest('/api/member/classes/sessions'),
      ]);
      expect((await member.json()).data.member.group_classes_enabled).toBe(enabled);
      expect((await coach.json()).data.group_classes_enabled).toBe(enabled);
      expect((await list.json()).data.sessions.length > 0).toBe(enabled);
    }
    for (const response of [
      await memberAuthRequest('/api/member/bookings', { method: 'POST', body: JSON.stringify({ sessionId: TEST_SESSION_ID }) }),
      await authRequest('/api/bookings', { method: 'POST', body: JSON.stringify({ sessionId: TEST_SESSION_ID, memberId: TEST_MEMBER_ID }) }),
      await authRequest('/api/bookings', { method: 'POST', body: JSON.stringify({ sessionId: TEST_SESSION_ID, memberId: crypto.randomUUID() }) }),
    ]) {
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'GROUP_CLASSES_DISABLED', error: '團課目前未開放' });
    }
  } finally {
    await db.update(tenants).set({ settings: tenant.settings }).where(eq(tenants.id, TEST_TENANT_ID));
  }
});

it('allows members to cancel and coaches to finish existing bookings after closure', async () => {
  const [tenant] = await db.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, TEST_TENANT_ID));
  const day = addDays(localToday(), 1);
  const sessions = await db.insert(classSessions).values(['09', '11'].map(hour => ({
    classId: TEST_COACH_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate: day, instructorId: TEST_COACH_EMPLOYEE_ID,
    startTime: hour + ':00', endTime: hour + ':55', maxCapacity: 5,
  }))).returning();
  const [cancel, attend] = await db.insert(bookings).values(sessions.map(session => ({
    sessionId: session.id, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID, bookingStatus: 'CONFIRMED' as const,
  }))).returning();
  try {
    await db.update(tenants).set({ settings: {} }).where(eq(tenants.id, TEST_TENANT_ID));
    expect((await memberAuthRequest('/api/member/bookings/' + cancel.id, { method: 'DELETE' })).status).toBe(200);
    expect(await db.transaction(tx => markBookingAttendance(tx, attend.id, {
      attended: true, coachId: TEST_COACH_EMPLOYEE_ID, now: new Date(day + 'T11:00:00+08:00'),
    }))).toMatchObject({ ok: true });
    await closeOverdueClasses(new Date(day + 'T15:00:00+08:00'));
    const [overdue] = await db.select().from(bookings).where(eq(bookings.id, TEST_BOOKING_ID));
    expect(overdue.bookingStatus).toBe('NO_SHOW');
  } finally {
    await db.delete(bookings).where(inArray(bookings.id, [cancel.id, attend.id]));
    await db.delete(classSessions).where(inArray(classSessions.id, sessions.map(s => s.id)));
    await db.update(classSessions).set({ sessionStatus: 'SCHEDULED' }).where(inArray(classSessions.id, [TEST_SESSION_ID, TEST_COACH_SESSION_ID]));
    await db.update(bookings).set({ bookingStatus: 'CONFIRMED', attendedAt: null }).where(eq(bookings.id, TEST_BOOKING_ID));
    await db.update(tenants).set({ settings: tenant.settings }).where(eq(tenants.id, TEST_TENANT_ID));
  }
});
