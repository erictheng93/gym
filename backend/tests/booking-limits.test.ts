import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, bookings, branches, classSessions, members, tenants } from '../src/db/index.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { authRequest, memberAuthRequest, getAuthToken, cleanupTestFixtures, createTestFixtures,
  TEST_BRANCH_ID, TEST_CLASS_ID, TEST_MEMBER_ID, TEST_TENANT_ID } from './helpers.js';

describe('staff and member booking limits', () => {
  let token: string;
  let otherBranchId: string;
  beforeAll(async () => {
    await createTestFixtures();
    const [branch] = await db.insert(branches).values({ code: 'BOOK-LIMIT', name: 'Other branch', tenantId: TEST_TENANT_ID }).returning();
    otherBranchId = branch.id;
    token = await getAuthToken();
  });
  afterAll(cleanupTestFixtures);

  const memberBook = (sessionId: string) => memberAuthRequest('/api/member/bookings', {
    method: 'POST', body: JSON.stringify({ sessionId }),
  });
  const staffBook = (sessionId: string) => authRequest('/api/bookings', {
    method: 'POST', token, body: JSON.stringify({ sessionId, memberId: TEST_MEMBER_ID }),
  });
  async function slot(days: number, startTime: string, endTime: string, branchId = TEST_BRANCH_ID) {
    const [session] = await db.insert(classSessions).values({ sessionDate: addDays(localToday(), days),
      classId: TEST_CLASS_ID, branchId, startTime, endTime, maxCapacity: 1 }).returning();
    return session.id;
  }

  it('serializes concurrent overlapping bookings from either channel and accepts adjacent classes', async () => {
    const first = await slot(2, '11:00', '12:00');
    const second = await slot(2, '11:30', '12:00');
    const responses = await Promise.all([memberBook(first), staffBook(second)]);
    expect(responses.map(r => r.status).sort()).toEqual([201, 400]);
    expect((await responses.find(r => !r.ok)!.json()).error).toContain('時間重疊');
    expect((await staffBook(await slot(2, '12:00', '13:00'))).status).toBe(201);
    expect((await memberBook(await slot(2, '23:30', '00:30'))).status).toBe(201);
    expect((await staffBook(await slot(3, '00:15', '01:00'))).status).toBe(400);
  });

  it('keeps a cross-branch candidate on the waitlist when the gym closes cross-branch booking', async () => {
    const sessionId = await slot(4, '11:00', '12:00', otherBranchId);
    const [local] = await db.insert(members).values({ memberCode: 'WAIT-HOST', fullName: '本店學員', phone: '0912333000',
      joinDate: localToday(), tenantId: TEST_TENANT_ID, branchId: otherBranchId }).returning();
    const [seat] = await db.insert(bookings).values({ sessionId, memberId: local.id, bookingStatus: 'CONFIRMED' }).returning();
    await db.update(classSessions).set({ currentCount: 1 }).where(eq(classSessions.id, sessionId));
    const waiting = await memberBook(sessionId);
    expect(waiting.status).toBe(201);
    const { data } = await waiting.json();
    expect(data.booking.bookingStatus).toBe('WAITLIST');
    await db.update(tenants).set({ settings: { system: { bookingSettings: { groupClassesEnabled: true }, businessSettings: { allowCrossBranchEntry: false } } } })
      .where(eq(tenants.id, TEST_TENANT_ID));
    try {
      const cancelled = await authRequest(`/api/bookings/${seat.id}/cancel`, { method: 'POST', token, body: '{}' });
      expect(cancelled.status).toBe(200);
      const [saved] = await db.select().from(bookings).where(eq(bookings.id, data.booking.id));
      expect(saved.bookingStatus).toBe('WAITLIST');
    } finally {
      await db.update(tenants).set({ settings: { system: { bookingSettings: { groupClassesEnabled: true } } } }).where(eq(tenants.id, TEST_TENANT_ID));
    }
  });

  it('uses the tenant booking window and the member’s home branch on both channels', async () => {
    const far = await slot(16, '10:00', '11:00');
    const away = await slot(3, '10:00', '11:00', otherBranchId);
    for (const book of [staffBook, memberBook]) {
      const res = await book(far);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain('14 天');
    }
    await db.update(tenants).set({ settings: { system: {
      businessSettings: { allowCrossBranchEntry: false }, bookingSettings: { groupClassesEnabled: true, advanceBookingDays: 21 },
    } } }).where(eq(tenants.id, TEST_TENANT_ID));
    for (const book of [staffBook, memberBook]) {
      const res = await book(away);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain('跨分店');
    }
    expect((await memberBook(far)).status).toBe(201);
    await db.update(tenants).set({ settings: { system: { bookingSettings: { groupClassesEnabled: true } } } }).where(eq(tenants.id, TEST_TENANT_ID));
    expect((await staffBook(away)).status).toBe(201);
  });
});
