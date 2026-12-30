import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { db, classes, classSessions, bookings, notifications, members, tenants, contracts, membershipPlans, users, sessions } from '../src/db/index.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import { localToday, addDays } from '../src/utils/report-dates.js';
import { hash } from '@node-rs/argon2';
import { eq, and } from 'drizzle-orm';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  getAuthToken,
  TEST_BRANCH_ID,
  TEST_BRANCH_B_ID,
  TEST_MEMBER_ID,
  TEST_CONTRACT_ID,
  TEST_PLAN_ID,
  TEST_COUNT_PLAN_ID,
  TEST_USER_ID,
  TEST_STAFF_USER_ID,
  TEST_EMPLOYEE_ID,
  TEST_STAFF_EMAIL,
  TEST_STAFF_PASSWORD,
  memberAuthRequest,
  TEST_CLASS_ID,
  TEST_SESSION_ID,
  TEST_TENANT_ID,
  TEST_MEMBER_B_ID,
  TEST_TENANT_B_ID,
} from './helpers.js';

describe('Bookings API', () => {
  let authToken: string;

  beforeAll(async () => {
    await createTestFixtures();
    authToken = await getAuthToken();
  });

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  // =========================================================================
  // GET /api/bookings
  // =========================================================================

  describe('GET /api/bookings', () => {
    it('lists only bookings held at this tenant', async () => {
      const [session] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID, branchId: TEST_BRANCH_B_ID, sessionDate: addDays(localToday(), 1),
        startTime: '07:00', endTime: '08:00', maxCapacity: 5,
      }).returning();
      const [own, foreign] = await db.insert(bookings).values([
        { sessionId: TEST_SESSION_ID, memberId: TEST_MEMBER_ID, bookingStatus: 'CONFIRMED' },
        { sessionId: session.id, memberId: TEST_MEMBER_B_ID, bookingStatus: 'CONFIRMED' },
      ]).returning();

      try {
        const response = await authRequest('/api/bookings?limit=100', { method: 'GET', token: authToken });
        expect(response.status).toBe(200);
        const body = await response.json();
        const ids = body.data.map((b: { id: string }) => b.id);
        expect(ids).toContain(own.id);
        expect(ids).not.toContain(foreign.id);
        expect(body.meta.total).toBe(ids.length);
        const probe = await authRequest(`/api/bookings?sessionId=${foreign.sessionId}`, { token: authToken });
        expect((await probe.json()).data).toEqual([]);
      } finally {
        await db.delete(bookings).where(eq(bookings.sessionId, session.id));
        await db.delete(bookings).where(eq(bookings.id, own.id));
        await db.delete(classSessions).where(eq(classSessions.id, session.id));
      }
    });

    it('should filter by memberId', async () => {
      const [booking] = await db.insert(bookings).values({
        sessionId: TEST_SESSION_ID,
        memberId: TEST_MEMBER_ID,
        bookingStatus: 'CONFIRMED',
      }).returning();

      try {
        const response = await authRequest(`/api/bookings?memberId=${TEST_MEMBER_ID}`, {
          method: 'GET',
          token: authToken,
        });

        expect(response.status).toBe(200);

        const data = await response.json();
        expect(data.success).toBe(true);
        expect(data.data.some((b: { id: string }) => b.id === booking.id)).toBe(true);
        expect(data.data.every((b: { memberId: string }) => b.memberId === TEST_MEMBER_ID)).toBe(true);

        const other = await authRequest('/api/bookings?memberId=00000000-0000-4000-8000-999999999999', {
          method: 'GET',
          token: authToken,
        });
        expect(other.status).toBe(200);
        expect((await other.json()).data).toEqual([]);
      } finally {
        await db.delete(bookings).where(eq(bookings.id, booking.id));
      }
    });

    it('should filter by session date', async () => {
      const [session] = await db.select().from(classSessions).where(eq(classSessions.id, TEST_SESSION_ID)).limit(1);
      const [booking] = await db.insert(bookings).values({
        sessionId: TEST_SESSION_ID,
        memberId: TEST_MEMBER_ID,
        bookingStatus: 'CONFIRMED',
      }).returning();

      try {
        const onDay = await authRequest(`/api/bookings?date=${session.sessionDate}`, { method: 'GET', token: authToken });
        expect(onDay.status).toBe(200);
        const onDayData = await onDay.json();
        expect(onDayData.data.some((b: { id: string }) => b.id === booking.id)).toBe(true);
        expect(onDayData.data.every((b: { session: { sessionDate: string } }) => b.session.sessionDate === session.sessionDate)).toBe(true);

        const otherDay = await authRequest('/api/bookings?date=1999-01-01', { method: 'GET', token: authToken });
        const otherDayData = await otherDay.json();
        expect(otherDayData.data).toEqual([]);
        expect(otherDayData.meta.total).toBe(0);

        const bad = await authRequest('/api/bookings?date=tomorrow', { method: 'GET', token: authToken });
        expect(bad.status).toBe(400);
      } finally {
        await db.delete(bookings).where(eq(bookings.id, booking.id));
      }
    });

    it('should filter by status', async () => {
      const [booking] = await db.insert(bookings).values({
        sessionId: TEST_SESSION_ID,
        memberId: TEST_MEMBER_ID,
        bookingStatus: 'CONFIRMED',
      }).returning();

      try {
        const response = await authRequest('/api/bookings?status=CONFIRMED', {
          method: 'GET',
          token: authToken,
        });

        expect(response.status).toBe(200);

        const data = await response.json();
        expect(data.success).toBe(true);
        expect(data.data.some((b: { id: string }) => b.id === booking.id)).toBe(true);
        expect(data.data.every((b: { bookingStatus: string }) => b.bookingStatus === 'CONFIRMED')).toBe(true);

        const cancelled = await authRequest('/api/bookings?status=CANCELLED', {
          method: 'GET',
          token: authToken,
        });
        expect(cancelled.status).toBe(200);
        expect((await cancelled.json()).data.some((b: { id: string }) => b.id === booking.id)).toBe(false);
      } finally {
        await db.delete(bookings).where(eq(bookings.id, booking.id));
      }
    });
  });

  describe('GET /api/bookings/stats', () => {
    it('groups all statuses by session date within the authorized branches, including zero counts', async () => {
      const date = '2038-03-12';
      const slots = await db.insert(classSessions).values([
        { branchId: TEST_BRANCH_ID, sessionDate: date },
        { branchId: TEST_BRANCH_ID, sessionDate: date },
        { branchId: TEST_BRANCH_ID, sessionDate: date },
        { branchId: TEST_BRANCH_ID, sessionDate: '2038-03-13' },
        { branchId: TEST_BRANCH_B_ID, sessionDate: date },
      ].map((slot, i) => ({
        ...slot, classId: TEST_CLASS_ID, startTime: `${10 + i}:00`, endTime: `${11 + i}:00`, maxCapacity: 10,
      }))).returning();
      try {
        await db.insert(bookings).values([
          { sessionId: slots[0].id, memberId: TEST_MEMBER_ID, bookingStatus: 'CONFIRMED' },
          { sessionId: slots[1].id, memberId: TEST_MEMBER_ID, bookingStatus: 'CONFIRMED' },
          { sessionId: slots[2].id, memberId: TEST_MEMBER_ID, bookingStatus: 'NO_SHOW' },
          { sessionId: slots[3].id, memberId: TEST_MEMBER_ID, bookingStatus: 'WAITLIST' },
          { sessionId: slots[4].id, memberId: TEST_MEMBER_B_ID, bookingStatus: 'ATTENDED' },
        ]);
        const response = await authRequest(`/api/bookings/stats?date=${date}`, { token: authToken });
        expect(response.status).toBe(200);
        expect((await response.json()).data).toEqual({
          confirmed: 2, waitlist: 0, attended: 0, noShow: 1, cancelled: 0,
        });
        const allDates = await authRequest('/api/bookings/stats', { token: authToken });
        expect((await allDates.json()).data.waitlist).toBeGreaterThanOrEqual(1);
      } finally {
        for (const slot of slots) {
          await db.delete(bookings).where(eq(bookings.sessionId, slot.id));
          await db.delete(classSessions).where(eq(classSessions.id, slot.id));
        }
      }
    });

    it('rejects invalid session dates before querying PostgreSQL', async () => {
      const response = await authRequest('/api/bookings/stats?date=2026-02-30', { token: authToken });
      expect(response.status).toBe(400);
    });
  });

  // =========================================================================
  // POST /api/bookings
  // =========================================================================

  describe('POST /api/bookings', () => {
    it('should create a CONFIRMED booking', async () => {
      let createdBookingId: string | undefined;
      try {
        const response = await authRequest('/api/bookings', {
          method: 'POST',
          token: authToken,
          body: JSON.stringify({
            sessionId: TEST_SESSION_ID,
            memberId: TEST_MEMBER_ID,
            contractId: TEST_CONTRACT_ID,
          }),
        });

        expect(response.status).toBe(201);

        const data = await response.json();
        createdBookingId = data.data.id;
        expect(data.success).toBe(true);
        expect(data.data.bookingStatus).toBe('CONFIRMED');
        expect(data.data.memberId).toBe(TEST_MEMBER_ID);
        expect(data.data.sessionId).toBe(TEST_SESSION_ID);

        // Verify session count incremented
        const [session] = await db
          .select()
          .from(classSessions)
          .where(eq(classSessions.id, TEST_SESSION_ID));
        expect(session).toMatchObject({ currentCount: 1, waitlistCount: 0 });
      } finally {
        if (createdBookingId) {
          await db.delete(bookings).where(eq(bookings.id, createdBookingId));
        }
        await db.update(classSessions).set({
          maxCapacity: 20,
          currentCount: 0,
          waitlistCount: 0,
        }).where(eq(classSessions.id, TEST_SESSION_ID));
      }
    });

    it('should reject duplicate booking', async () => {
      const [existing] = await db.insert(bookings).values({
        sessionId: TEST_SESSION_ID,
        memberId: TEST_MEMBER_ID,
        contractId: TEST_CONTRACT_ID,
        bookingStatus: 'CONFIRMED',
      }).returning();

      try {
        const response = await authRequest('/api/bookings', {
          method: 'POST',
          token: authToken,
          body: JSON.stringify({
            sessionId: TEST_SESSION_ID,
            memberId: TEST_MEMBER_ID,
          }),
        });

        expect(response.status).toBe(400);
        expect((await response.json()).error).toBe('您已預約此課程');
        expect(await db.select().from(bookings).where(eq(bookings.sessionId, TEST_SESSION_ID))).toHaveLength(1);
      } finally {
        await db.delete(bookings).where(eq(bookings.id, existing.id));
      }
    });

    it('should create WAITLIST booking when full', async () => {
      // Set session to full capacity
      await db.update(classSessions).set({
        maxCapacity: 1,
        currentCount: 1,
      }).where(eq(classSessions.id, TEST_SESSION_ID));

      // Create a new member for this booking
      const [waitlistMember] = await db.insert(members).values({
        fullName: 'Waitlist Member',
        phone: '0911222333',
        memberCode: 'M-WAIT-001',
        branchId: TEST_BRANCH_ID,
        status: 'ACTIVE',
        joinDate: localToday(new Date()),
        tenantId: TEST_TENANT_ID,
      }).returning();

      const [waitlistContract] = await db.insert(contracts).values({
        contractNo: 'C-WAIT-001',
        memberId: waitlistMember.id,
        planId: TEST_PLAN_ID,
        startDate: localToday(new Date()),
        originalEndDate: '2099-01-01',
        endDate: '2099-01-01',
        status: 'ACTIVE',
        totalAmount: '1000',
        paymentStatus: 'PAID',
        branchId: TEST_BRANCH_ID,
        tenantId: TEST_TENANT_ID,
      }).returning();

      let createdBookingId: string | undefined;
      try {
        const response = await authRequest('/api/bookings', {
          method: 'POST',
          token: authToken,
          body: JSON.stringify({
            sessionId: TEST_SESSION_ID,
            memberId: waitlistMember.id,
          }),
        });

        expect(response.status).toBe(201);

        const data = await response.json();
        createdBookingId = data.data.id;
        expect(data.data.bookingStatus).toBe('WAITLIST');
        expect(data.data.waitlistPosition).toBe(1);
      } finally {
        if (createdBookingId) {
          await db.delete(bookings).where(eq(bookings.id, createdBookingId));
        }
        await db.delete(contracts).where(eq(contracts.id, waitlistContract.id));
        await db.delete(members).where(eq(members.id, waitlistMember.id));
        await db.update(classSessions).set({
          maxCapacity: 20,
          currentCount: 0,
          waitlistCount: 0,
        }).where(eq(classSessions.id, TEST_SESSION_ID));
      }
    });

    it('assigns exactly one confirmed seat when two members book the last seat together', async () => {
      const [second] = await db.insert(members).values({
        memberCode: 'M-LAST-SEAT', fullName: 'Last Seat', phone: '0999888123', joinDate: '2020-01-01',
        branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, status: 'ACTIVE',
      }).returning();
      const [session] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate: addDays(localToday(), 2),
        startTime: '10:00', endTime: '11:00', maxCapacity: 1,
      }).returning();
      const responses = await Promise.all([TEST_MEMBER_ID, second.id].map(memberId =>
        authRequest('/api/bookings', { method: 'POST', token: authToken,
          body: JSON.stringify({ memberId, sessionId: session.id, override: { reason: '體驗課' } }) })));
      expect(responses.map(response => response.status)).toEqual([201, 201]);
      const rows = await db.select().from(bookings).where(eq(bookings.sessionId, session.id));
      expect(rows.map(row => row.bookingStatus).sort()).toEqual(['CONFIRMED', 'WAITLIST']);
      const [stored] = await db.select().from(classSessions).where(eq(classSessions.id, session.id));
      expect(stored).toMatchObject({ currentCount: 1, waitlistCount: 1 });
    });

    it('prefers a covering time-based plan before a later-ending package, and honours an explicitly selected package', async () => {
      const [member] = await db.insert(members).values({ memberCode: 'M-MIXED-PLANS', fullName: 'Mixed Plans',
        phone: '0966234521', joinDate: localToday(), branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID }).returning();
      const common = { memberId: member.id, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
        startDate: localToday(), totalAmount: '1000', status: 'ACTIVE' as const };
      const [period, pack] = await db.insert(contracts).values([
        { ...common, contractNo: 'C-PERIOD-MIX', planId: TEST_PLAN_ID, endDate: addDays(localToday(), 7), originalEndDate: addDays(localToday(), 7) },
        { ...common, contractNo: 'C-PACK-MIX', planId: TEST_COUNT_PLAN_ID, remainingCounts: 3, endDate: addDays(localToday(), 16), originalEndDate: addDays(localToday(), 16) },
      ]).returning();
      const slots = await db.insert(classSessions).values([addDays(localToday(), 6),addDays(localToday(), 7),addDays(localToday(), 8)].map(sessionDate => ({
        classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate, startTime: '18:11', endTime: '19:11', maxCapacity: 2,
      }))).returning();
      for (const [index, expected] of [period.id, pack.id, pack.id].entries()) {
        const res = await authRequest('/api/bookings', { method: 'POST', token: authToken, body: JSON.stringify({
          memberId: member.id, sessionId: slots[index].id, ...(index === 1 ? { contractId: pack.id } : {}),
        }) });
        expect(res.status).toBe(201);
        expect((await res.json()).data.contractId).toBe(expected);
      }
    });

    it('reserves the last credit once across concurrent bookings and releases it on cancellation', async () => {
      const [contract] = await db.insert(contracts).values({
        contractNo: 'C-RACE-1', memberId: TEST_MEMBER_ID, planId: TEST_COUNT_PLAN_ID,
        branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, startDate: '2020-01-01',
        originalEndDate: addDays(localToday(), 2), endDate: addDays(localToday(), 2), status: 'ACTIVE',
        totalAmount: '1000', remainingCounts: 1,
      }).returning();
      const targets = await db.insert(classSessions).values(['12:00', '14:00'].map(startTime => ({
        classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate: addDays(localToday(), 2),
        startTime, endTime: startTime === '12:00' ? '13:00' : '15:00', maxCapacity: 10,
      }))).returning();
      const book = (sessionId: string) => memberAuthRequest('/api/member/bookings', {
        method: 'POST', body: JSON.stringify({ sessionId, contractId: contract.id }),
      });
      const responses = await Promise.all(targets.map(session => book(session.id)));
      expect(responses.map(r => r.status).sort()).toEqual([201, 400]);
      const winner = await responses.find(r => r.ok)!.json();
      const cancelled = await authRequest(`/api/bookings/${winner.data.booking.id}/cancel`, {
        method: 'POST', token: authToken, body: '{}',
      });
      expect(cancelled.ok).toBe(true);
      expect((await book(targets.find(s => s.id !== winner.data.booking.sessionId)!.id)).status).toBe(201);
    });

    it('does not reserve a waitlist credit and checks remaining credit when a seat opens', async () => {
      const [contract] = await db.insert(contracts).values({
        contractNo: 'WAIT-CREDIT', memberId: TEST_MEMBER_ID, planId: TEST_COUNT_PLAN_ID, tenantId: TEST_TENANT_ID,
        branchId: TEST_BRANCH_ID, status: 'ACTIVE', startDate: '2020-01-01', endDate: '2099-12-31',
        originalEndDate: '2099-12-31', remainingCounts: 1, totalAmount: '2000',
      }).returning();
      const slots = await db.insert(classSessions).values(['11:00','12:00'].map(startTime => ({
        classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate: addDays(localToday(), 4),
        startTime, endTime: startTime === '11:00' ? '12:00' : '13:00', maxCapacity: 1, currentCount: startTime === '11:00' ? 1 : 0,
      }))).returning();
      const [occupant] = await db.insert(members).values({
        memberCode: 'M-WAIT-OCC', fullName: 'Occupied Seat', phone: '0911555222', joinDate: '2020-01-01',
        branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
      }).returning();
      const [occupied] = await db.insert(bookings).values({ sessionId: slots[0].id, memberId: occupant.id, bookingStatus: 'CONFIRMED' }).returning();
      const book = (sessionId: string) => memberAuthRequest('/api/member/bookings', {
        method: 'POST', body: JSON.stringify({ sessionId, contractId: contract.id }),
      });
      await db.update(contracts).set({ remainingCounts: 0 }).where(eq(contracts.id, contract.id));
      expect((await book(slots[0].id)).status).toBe(400);
      await db.update(contracts).set({ remainingCounts: 1 }).where(eq(contracts.id, contract.id));
      expect((await (await book(slots[0].id)).json()).data.booking.bookingStatus).toBe('WAITLIST');
      expect((await (await book(slots[1].id)).json()).data.booking.bookingStatus).toBe('CONFIRMED');
      expect((await authRequest(`/api/bookings/${occupied.id}/cancel`, { method: 'POST', token: authToken, body: '{}' })).status).toBe(200);
      expect((await db.select().from(classSessions).where(eq(classSessions.id, slots[0].id)))[0])
        .toMatchObject({ currentCount: 0, waitlistCount: 1 });
      expect(await db.select().from(notifications).where(and(eq(notifications.targetMemberId, TEST_MEMBER_ID),
        eq(notifications.notificationType, 'waitlist_credit')))).toHaveLength(1);
      // Restored credit makes the original candidate eligible ahead of a new booking.
      await db.update(contracts).set({ remainingCounts: 2 }).where(eq(contracts.id, contract.id));
      const newcomer = await authRequest('/api/bookings', { method: 'POST', token: authToken,
        body: JSON.stringify({ sessionId: slots[0].id, memberId: occupant.id, override: { reason: '補課' } }) });
      expect((await newcomer.json()).data).toMatchObject({ bookingStatus: 'WAITLIST', waitlistPosition: 1 });
      const [first] = await db.select().from(bookings).where(and(eq(bookings.memberId, TEST_MEMBER_ID), eq(bookings.sessionId, slots[0].id)));
      expect(first.bookingStatus).toBe('CONFIRMED');
      expect((await db.select().from(classSessions).where(eq(classSessions.id, slots[0].id)))[0])
        .toMatchObject({ currentCount: 1, waitlistCount: 1 });
      expect((await db.select().from(contracts).where(eq(contracts.id, contract.id)))[0].remainingCounts).toBe(2);
    });

    it.each(['paused', 'future'])('keeps the original waitlist position for a %s contract until eligible', async reason => {
      const [session] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate: addDays(localToday(), 5),
        startTime: reason === 'paused' ? '10:00' : '12:00', endTime: reason === 'paused' ? '11:00' : '13:00',
        maxCapacity: 1, currentCount: 0, waitlistCount: 1,
      }).returning();
      const [member] = await db.insert(members).values({ memberCode: 'W-' + reason, fullName: 'Waiting member',
        phone: reason === 'paused' ? '0990011223' : '0990011224', joinDate: '2020-01-01', tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID }).returning();
      const [contract] = await db.insert(contracts).values({ memberId: member.id, tenantId: TEST_TENANT_ID,
        planId: TEST_PLAN_ID, branchId: TEST_BRANCH_ID, contractNo: 'CW-' + reason, totalAmount: '1000',
        startDate: reason === 'future' ? addDays(localToday(), 4) : '2020-01-01', endDate: addDays(localToday(), 5),
        originalEndDate: addDays(localToday(), 5), status: reason === 'paused' ? 'PAUSED' : 'ACTIVE' }).returning();
      const [waiting] = await db.insert(bookings).values({ sessionId: session.id, memberId: member.id,
        contractId: contract.id, bookingStatus: 'WAITLIST', waitlistPosition: 3 }).returning();
      const response = await authRequest('/api/bookings', { method: 'POST', token: authToken,
        body: JSON.stringify({ sessionId: session.id, memberId: TEST_MEMBER_ID, override: { reason: '補課' } }) });
      const { data } = await response.json();
      expect(data.bookingStatus).toBe('CONFIRMED');
      const readWaiting = async () => (await db.select().from(bookings).where(eq(bookings.id, waiting.id)))[0];
      expect(await readWaiting()).toMatchObject({ bookingStatus: 'WAITLIST', waitlistPosition: 3 });
      expect(await db.select().from(notifications).where(eq(notifications.targetMemberId, member.id))).toHaveLength(0);
      await db.update(contracts).set({ status: 'ACTIVE', startDate: '2020-01-01' }).where(eq(contracts.id, contract.id));
      expect((await authRequest(`/api/bookings/${data.id}/cancel`, { method: 'POST', token: authToken, body: '{}' })).status).toBe(200);
      expect(await readWaiting()).toMatchObject({ bookingStatus: 'CONFIRMED', waitlistPosition: null });
    });

    it.each(['expired', 'transferred', 'inactive-member'] as const)(
      'removes a permanently ineligible %s entry before assigning the open seat to a new booking', async (reason) => {
        const [session] = await db.insert(classSessions).values({ classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID,
          sessionDate: addDays(localToday(), 11), startTime: { expired: '10:00', transferred: '11:00', 'inactive-member': '12:00' }[reason],
          endTime: { expired: '11:00', transferred: '12:00', 'inactive-member': '13:00' }[reason], maxCapacity: 1, currentCount: 0, waitlistCount: 1 }).returning();
        const [member] = await db.insert(members).values({ memberCode: 'W-' + reason, fullName: 'Waitlist member',
          phone: { expired: '0990011225', transferred: '0990011226', 'inactive-member': '0990011227' }[reason], status: reason === 'inactive-member' ? 'SUSPENDED' : 'ACTIVE', joinDate: '2020-01-01',
          tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID }).returning();
        const [contract] = await db.insert(contracts).values({ memberId: member.id, tenantId: TEST_TENANT_ID,
          planId: TEST_PLAN_ID, branchId: TEST_BRANCH_ID, contractNo: 'CW-' + reason, startDate: '2020-01-01',
          endDate: reason === 'expired' ? addDays(localToday(), 10) : addDays(localToday(), 11), originalEndDate: addDays(localToday(), 11),
          status: reason === 'transferred' ? 'TRANSFERRED' : 'ACTIVE', totalAmount: '1000' }).returning();
        const [waiting] = await db.insert(bookings).values({ sessionId: session.id, memberId: member.id,
          contractId: contract.id, bookingStatus: 'WAITLIST', waitlistPosition: 1 }).returning();
        const response = await authRequest('/api/bookings', { method: 'POST', token: authToken,
          body: JSON.stringify({ sessionId: session.id, memberId: TEST_MEMBER_ID, override: { reason: '補課' } }) });
        expect(response.status).toBe(201);
        expect((await response.json()).data.bookingStatus).toBe('CONFIRMED');
        expect((await db.select().from(classSessions).where(eq(classSessions.id, session.id)))[0])
          .toMatchObject({ currentCount: 1, waitlistCount: 0 });
        expect((await db.select().from(bookings).where(eq(bookings.id, waiting.id)))[0])
          .toMatchObject({ bookingStatus: 'CANCELLED', waitlistPosition: null });
        const inbox = await db.select().from(notifications).where(eq(notifications.referenceId, waiting.id));
        expect(inbox).toHaveLength(1);
        expect(inbox[0].targetMemberId).toBe(member.id);
      }
    );

    it('rejects both booking channels when the active contract expires before class day', async () => {
      const [session] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate: addDays(localToday(), 12),
        startTime: '16:00', endTime: '17:00', maxCapacity: 1,
      }).returning();
      const [expiring] = await db.insert(contracts).values({
        memberId: TEST_MEMBER_ID, planId: TEST_PLAN_ID, tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID,
        contractNo: 'C-EXPIRES-BEFORE-CLASS', status: 'ACTIVE', startDate: localToday(),
        endDate: addDays(localToday(), 11), originalEndDate: addDays(localToday(), 11), totalAmount: '1000',
      }).returning();
      const body = JSON.stringify({ memberId: TEST_MEMBER_ID, contractId: expiring.id, sessionId: session.id });
      const responses = await Promise.all([
        authRequest('/api/bookings', { method: 'POST', token: authToken, body }),
        memberAuthRequest('/api/member/bookings', { method: 'POST', body }),
      ]);
      for (const response of responses) {
        expect(response.status).toBe(400);
        expect((await response.json()).code).toBe('NO_VALID_CONTRACT');
      }
      expect(await db.select().from(bookings).where(eq(bookings.sessionId, session.id))).toHaveLength(0);
    });

    it('should reject non-existent session', async () => {
      const response = await authRequest('/api/bookings', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          sessionId: '00000000-0000-4000-8000-999999999999',
          memberId: TEST_MEMBER_ID,
        }),
      });

      expect(response.status).toBe(404);
    });

    it('should reject past session', async () => {
      // Create a past session
      const pastDate = new Date();
      pastDate.setDate(pastDate.getDate() - 1);

      const [pastSession] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID,
        branchId: TEST_BRANCH_ID,
        instructorId: null,
        sessionDate: localToday(pastDate),
        startTime: '10:00',
        endTime: '11:00',
        maxCapacity: 20,
        sessionStatus: 'SCHEDULED',
      }).returning();

      const response = await authRequest('/api/bookings', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          sessionId: pastSession.id,
          memberId: TEST_MEMBER_ID,
        }),
      });

      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe('無法預約過去的課程');
    });
  });

  // =========================================================================
  // GET /api/bookings/:id
  // =========================================================================

  describe('GET /api/bookings/:id', () => {
    it('should get booking details', async () => {
      const [booking] = await db.insert(bookings).values({
        sessionId: TEST_SESSION_ID,
        memberId: TEST_MEMBER_ID,
        contractId: TEST_CONTRACT_ID,
        bookingStatus: 'CONFIRMED',
      }).returning();

      try {
        const response = await authRequest(`/api/bookings/${booking.id}`, {
          method: 'GET',
          token: authToken,
        });

        expect(response.status).toBe(200);

        const data = await response.json();
        expect(data.success).toBe(true);
        expect(data.data).toHaveProperty('session');
        expect(data.data).toHaveProperty('class');
        expect(data.data).toHaveProperty('member');
        expect(data.data.member.id).toBe(TEST_MEMBER_ID);
      } finally {
        await db.delete(bookings).where(eq(bookings.id, booking.id));
      }
    });

    it('should return 404 for non-existent booking', async () => {
      const response = await authRequest('/api/bookings/00000000-0000-4000-8000-999999999999', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });

  // =========================================================================
  // POST /api/bookings/:id/cancel
  // =========================================================================

  describe('POST /api/bookings/:id/cancel', () => {
    it.each([30, -30])('with no deadline set, cancels free of charge until class starts and refuses afterwards (%i min before)', async minutes => {
      const starts = new Date(Date.now() + minutes * 60_000);
      const [session] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate: localToday(starts),
        startTime: starts.toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei' }), endTime: '23:59',
        maxCapacity: 1, currentCount: 1,
      }).returning();
      const [contract] = await db.insert(contracts).values({ memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
        planId: TEST_COUNT_PLAN_ID, contractNo: `LATE-CANCEL-${minutes}`, startDate: localToday(),
        endDate: '2099-12-31', originalEndDate: '2099-12-31', remainingCounts: 3, totalAmount: '1000', status: 'ACTIVE',
      }).returning();
      const [booking] = await db.insert(bookings).values({
        sessionId: session.id, memberId: TEST_MEMBER_ID, contractId: contract.id, bookingStatus: 'CONFIRMED',
      }).returning();
      try {
        const desk = () => authRequest(`/api/bookings/${booking.id}/cancel`, { method: 'POST', token: authToken, body: '{}' });
        if (minutes < 0) expect((await desk()).status).toBe(400);
        expect((await memberAuthRequest(`/api/member/bookings/${booking.id}`, { method: 'DELETE' })).status).toBe(minutes > 0 ? 200 : 400);
        expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0]).toMatchObject({
          bookingStatus: minutes > 0 ? 'CANCELLED' : 'CONFIRMED', countDeducted: false,
        });
        expect((await db.select().from(contracts).where(eq(contracts.id, contract.id)))[0].remainingCounts).toBe(3);
      } finally {
        await db.delete(bookings).where(eq(bookings.id, booking.id));
        await db.delete(classSessions).where(eq(classSessions.id, session.id));
        await db.delete(contracts).where(eq(contracts.id, contract.id));
      }
    });

    it('books a non-cancellable class only once accepted, and binds only members who accepted it', async () => {
      const [tenant] = await db.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, TEST_TENANT_ID));
      const date = addDays(localToday(), 3);
      const sessions = await db.insert(classSessions).values(['06:00', '08:00'].map(startTime => ({ classId: TEST_CLASS_ID,
        branchId: TEST_BRANCH_ID, sessionDate: date, startTime, endTime: startTime.replace(':00', ':45'), maxCapacity: 5 }))).returning();
      const [contract] = await db.insert(contracts).values({ memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
        planId: TEST_COUNT_PLAN_ID, contractNo: 'NO-CANCEL', startDate: localToday(), endDate: '2099-12-31', originalEndDate: '2099-12-31',
        remainingCounts: 5, totalAmount: '1000', status: 'ACTIVE' }).returning();
      const book = (i: number, extra = {}) => memberAuthRequest('/api/member/bookings', { method: 'POST',
        body: JSON.stringify({ sessionId: sessions[i]!.id, contractId: contract!.id, ...extra }) });
      const cancel = (id: string) => memberAuthRequest(`/api/member/bookings/${id}`, { method: 'DELETE' });
      const setClass = (nonCancellable: boolean) => authRequest(`/api/classes/${TEST_CLASS_ID}`, { method: 'PATCH', token: authToken,
        body: JSON.stringify({ nonCancellable }) });
      try {
        await db.update(tenants).set({ settings: { system: { bookingSettings: { groupClassesEnabled: true } } } }).where(eq(tenants.id, TEST_TENANT_ID));
        const before = (await (await book(0)).json()).data.booking.id;
        expect((await setClass(true)).status).toBe(200);
        const refused = await book(1);
        expect([refused.status, (await refused.json()).code]).toEqual([400, 'NON_CANCELLABLE_UNCONFIRMED']);
        const desk = await authRequest('/api/bookings', { method: 'POST', token: authToken,
          body: JSON.stringify({ sessionId: sessions[1]!.id, memberId: TEST_MEMBER_ID }) });
        expect((await desk.json()).code).toBe('NON_CANCELLABLE_UNCONFIRMED');
        const accepted = await book(1, { acceptNonCancellable: true });
        expect(accepted.status).toBe(201);
        const { id } = (await accepted.json()).data.booking;
        // Booked before the class changed: still free to cancel.
        expect((await cancel(before)).status).toBe(200);
        await setClass(false);
        const denied = await cancel(id);
        expect([denied.status, (await denied.json()).error]).toEqual([400, '此課程報名後不可取消']);
        expect((await authRequest(`/api/bookings/${id}/cancel`, { method: 'POST', token: authToken, body: '{}' })).status).toBe(400);
        await db.update(bookings).set({ bookingStatus: 'WAITLIST' }).where(eq(bookings.id, id));
        expect((await cancel(id)).status).toBe(200);
      } finally {
        await db.update(classes).set({ nonCancellable: false }).where(eq(classes.id, TEST_CLASS_ID));
        await db.update(tenants).set({ settings: tenant!.settings }).where(eq(tenants.id, TEST_TENANT_ID));
        for (const s of sessions) await db.delete(bookings).where(eq(bookings.sessionId, s.id));
        for (const s of sessions) await db.delete(classSessions).where(eq(classSessions.id, s.id));
        await db.delete(contracts).where(eq(contracts.id, contract!.id));
      }
    });

    it('applies the tenant cancellation window to confirmed bookings but allows withdrawing from the waitlist', async () => {
      const [tenant] = await db.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, TEST_TENANT_ID));
      const starts = new Date(Date.now() + 45 * 60_000);
      const [session] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate: localToday(starts),
        startTime: starts.toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei' }), endTime: '23:59',
        maxCapacity: 1, currentCount: 1,
      }).returning();
      const [booking] = await db.insert(bookings).values({ sessionId: session.id, memberId: TEST_MEMBER_ID, bookingStatus: 'CONFIRMED' }).returning();
      try {
        await db.update(tenants).set({ settings: { system: { bookingSettings: { cancelBeforeHours: 6 } } } }).where(eq(tenants.id, TEST_TENANT_ID));
        const cancel = () => memberAuthRequest(`/api/member/bookings/${booking.id}`, { method: 'DELETE' });
        expect((await cancel()).status).toBe(400);
        await db.update(bookings).set({ bookingStatus: 'WAITLIST' }).where(eq(bookings.id, booking.id));
        expect((await cancel()).status).toBe(200);
      } finally {
        await db.update(tenants).set({ settings: tenant.settings }).where(eq(tenants.id, TEST_TENANT_ID));
        await db.delete(bookings).where(eq(bookings.id, booking.id));
        await db.delete(classSessions).where(eq(classSessions.id, session.id));
      }
    });

    it('allows withdrawing from the waitlist until the class starts', async () => {
      const starts = new Date(Date.now() + 30 * 60_000);
      const [session] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate: localToday(starts),
        startTime: starts.toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei' }), endTime: '23:59',
        maxCapacity: 1, currentCount: 1, waitlistCount: 1,
      }).returning();
      const [booking] = await db.insert(bookings).values({
        sessionId: session.id, memberId: TEST_MEMBER_ID, bookingStatus: 'WAITLIST', waitlistPosition: 1,
      }).returning();
      try {
        expect((await memberAuthRequest(`/api/member/bookings/${booking.id}`, { method: 'DELETE' })).status).toBe(200);
        expect((await db.select().from(classSessions).where(eq(classSessions.id, session.id)))[0])
          .toMatchObject({ currentCount: 1, waitlistCount: 0 });
      } finally {
        await db.delete(bookings).where(eq(bookings.id, booking.id));
        await db.delete(classSessions).where(eq(classSessions.id, session.id));
      }
    });

    it('should cancel a confirmed booking', async () => {
      // Create a far-future session so cancellation is allowed (>2hr before)
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 7);

      const [futureSession] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID,
        branchId: TEST_BRANCH_ID,
        instructorId: null,
        sessionDate: localToday(futureDate),
        startTime: '14:00',
        endTime: '15:00',
        maxCapacity: 20,
        currentCount: 1,
        sessionStatus: 'SCHEDULED',
      }).returning();

      // Create a new member for fresh booking
      const [cancelMember] = await db.insert(members).values({
        fullName: 'Cancel Test Member',
        phone: '0933444555',
        memberCode: 'M-CANCEL-01',
        branchId: TEST_BRANCH_ID,
        status: 'ACTIVE',
        joinDate: localToday(new Date()),
        tenantId: TEST_TENANT_ID,
      }).returning();

      const [booking] = await db.insert(bookings).values({
        sessionId: futureSession.id,
        memberId: cancelMember.id,
        bookingStatus: 'CONFIRMED',
      }).returning();

      const response = await authRequest(`/api/bookings/${booking.id}/cancel`, {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({ reason: 'Test cancellation' }),
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0])
        .toMatchObject({ bookingStatus: 'CANCELLED', cancelReason: 'Test cancellation' });
      expect((await db.select().from(classSessions).where(eq(classSessions.id, futureSession.id)))[0].currentCount).toBe(0);
    });

    it('cancels ineligible waitlist entries, notifies their member once and promotes the next eligible booking', async () => {
      // Create a future session
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 8);

      const [futureSession] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID,
        branchId: TEST_BRANCH_ID,
        sessionDate: localToday(futureDate),
        startTime: '14:00',
        endTime: '15:00',
        maxCapacity: 1,
        currentCount: 1,
        waitlistCount: 3,
        sessionStatus: 'SCHEDULED',
      }).returning();

      // Create two members
      const [member1] = await db.insert(members).values({
        fullName: 'Confirm Member',
        phone: '0955111222',
        memberCode: 'M-PRO-001',
        branchId: TEST_BRANCH_ID,
        status: 'ACTIVE',
        joinDate: localToday(new Date()),
        tenantId: TEST_TENANT_ID,
      }).returning();

      const [member2] = await db.insert(members).values({
        fullName: 'Waitlist Member 2',
        phone: '0955333444',
        memberCode: 'M-PRO-002',
        branchId: TEST_BRANCH_ID,
        status: 'ACTIVE',
        joinDate: localToday(new Date()),
        tenantId: TEST_TENANT_ID,
      }).returning();

      // Create confirmed and waitlist bookings
      const [confirmedBooking] = await db.insert(bookings).values({
        sessionId: futureSession.id,
        memberId: member1.id,
        bookingStatus: 'CONFIRMED',
      }).returning();

      // A member whose contract ceased to qualify is skipped before the next member.
      const [foreign] = await db.insert(bookings).values({
        sessionId: futureSession.id, memberId: TEST_MEMBER_B_ID, bookingStatus: 'WAITLIST', waitlistPosition: 0,
      }).returning();
      const [invalid] = await db.insert(bookings).values({
        sessionId: futureSession.id, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID,
        bookingStatus: 'WAITLIST', waitlistPosition: 1,
      }).returning();
      await db.update(contracts).set({ status: 'CANCELLED' }).where(eq(contracts.id, TEST_CONTRACT_ID));
      try {
        const [waitlistBooking] = await db.insert(bookings).values({
          sessionId: futureSession.id,
          memberId: member2.id,
          bookingStatus: 'WAITLIST',
          waitlistPosition: 2,
          overrideBy: TEST_USER_ID, overrideReason: '主管核准',
        }).returning();

        // Concurrent cancellation must promote exactly one member.
        const key = crypto.randomUUID();
        const cancel = () => authRequest(`/api/bookings/${confirmedBooking.id}/cancel`, {
          method: 'POST',
          token: authToken, headers: { 'Idempotency-Key': key },
          body: JSON.stringify({ reason: 'Promote test' }),
        });

        const responses = await Promise.all([cancel(), cancel()]);
        expect(responses.map(response => response.status).sort()).toEqual([200, 200]);
        const [session] = await db.select().from(classSessions).where(eq(classSessions.id, futureSession.id));
        expect(session).toMatchObject({ currentCount: 1, waitlistCount: 0 });

        // Verify waitlist member was promoted
        const [updatedWaitlist] = await db
          .select()
          .from(bookings)
          .where(eq(bookings.id, waitlistBooking.id));

        expect(updatedWaitlist.bookingStatus).toBe('CONFIRMED');
        expect((await db.select().from(bookings).where(eq(bookings.id, invalid.id)))[0]).toMatchObject({ bookingStatus: 'CANCELLED', waitlistPosition: null, cancelReason: '合約資格已失效' });
        expect((await db.select().from(bookings).where(eq(bookings.id, foreign.id)))[0].bookingStatus).toBe('CANCELLED');
        const moved = await db.select().from(notifications).where(eq(notifications.targetMemberId, TEST_MEMBER_B_ID));
        expect(moved).toHaveLength(1);
        expect(moved[0]).toMatchObject({ tenantId: TEST_TENANT_B_ID, targetMemberId: TEST_MEMBER_B_ID,
          referenceId: null, referenceType: null, branchId: null, data: null });
        const inboxFor = async (tenantId: string) => {
          const token = generateMemberTokens({ id: TEST_MEMBER_B_ID, memberCode: 'OM0001', branchId: TEST_BRANCH_B_ID, tenantId }).accessToken;
          return (await (await memberAuthRequest('/api/member/notifications/history', { token })).json()).data.notifications;
        };
        const movedInbox = await inboxFor(TEST_TENANT_B_ID);
        expect(movedInbox).toContainEqual(expect.objectContaining({ id: moved[0].id, reference: null, data: null,
          message: '您的候補資格已變更，一筆候補已取消。' }));
        for (const privateValue of [foreign.id, futureSession.id, futureSession.sessionDate, TEST_CLASS_ID, TEST_TENANT_ID, TEST_BRANCH_ID]) {
          expect(JSON.stringify(movedInbox)).not.toContain(privateValue);
        }
        expect(await inboxFor(TEST_TENANT_ID)).toHaveLength(0);
        const sent = await db.select().from(notifications).where(eq(notifications.referenceId, invalid.id));
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ tenantId: TEST_TENANT_ID, targetMemberId: TEST_MEMBER_ID, notificationType: 'waitlist_cancelled' });
        const inbox = await (await memberAuthRequest('/api/member/notifications/history')).json();
        expect(inbox.data.notifications).toContainEqual(expect.objectContaining({ id: sent[0].id, reference: { type: 'booking', id: invalid.id } }));

        expect(updatedWaitlist.waitlistPosition).toBeNull();
      } finally {
        await db.update(contracts).set({ status: 'ACTIVE' }).where(eq(contracts.id, TEST_CONTRACT_ID));
      }
    });

    it('should reject already cancelled booking', async () => {
      // Create a session and a cancelled booking
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 9);

      const [futureSession] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID,
        branchId: TEST_BRANCH_ID,
        sessionDate: localToday(futureDate),
        startTime: '16:00',
        endTime: '17:00',
        maxCapacity: 20,
        sessionStatus: 'SCHEDULED',
      }).returning();

      const [cancelledBooking] = await db.insert(bookings).values({
        sessionId: futureSession.id,
        memberId: TEST_MEMBER_ID,
        bookingStatus: 'CANCELLED',
        cancelledAt: new Date(),
      }).returning();

      const response = await authRequest(`/api/bookings/${cancelledBooking.id}/cancel`, {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({ reason: 'double cancel' }),
      });

      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe('此預約無法取消');
    });
  });

  // =========================================================================
  // POST /api/bookings/:id/attend
  // =========================================================================

  describe('POST /api/bookings/:id/attend', () => {
    let attendanceToken: string;
    beforeAll(async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${localToday()}T12:00:00+08:00`) });
      attendanceToken = await getAuthToken();
    });
    afterAll(() => { vi.useRealTimers(); });
    it('should mark as attended and deduct count', async () => {
      const today = localToday();

      // Create a COUNT_BASED plan and contract
      const [countPlan] = await db.insert(membershipPlans).values({
        name: 'Attend Count Plan',
        code: 'ATTEND-COUNT',
        planType: 'COUNT_BASED', includesGroupClasses: false,
        classCounts: 10,
        price: '3000',
        tenantId: TEST_TENANT_ID,
        branchId: TEST_BRANCH_ID,
        isActive: true,
        allowPause: false,
        allowTransfer: false,
      }).returning();

      const endDate = new Date();
      endDate.setMonth(endDate.getMonth() + 3);

      const [countContract] = await db.insert(contracts).values({
        contractNo: 'C-ATT-001',
        memberId: TEST_MEMBER_ID,
        planId: countPlan.id,
        startDate: today,
        originalEndDate: localToday(endDate),
        endDate: localToday(endDate),
        status: 'ACTIVE',
        remainingCounts: 10,
        totalAmount: '3000',
        paymentStatus: 'PAID',
        branchId: TEST_BRANCH_ID,
        tenantId: TEST_TENANT_ID,
      }).returning();

      // Create a today session
      const [todaySession] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID,
        branchId: TEST_BRANCH_ID,
        sessionDate: today,
        startTime: '10:00',
        endTime: '11:00',
        maxCapacity: 20,
        currentCount: 1,
        sessionStatus: 'SCHEDULED',
      }).returning();

      // Create a confirmed booking
      const [booking] = await db.insert(bookings).values({
        sessionId: todaySession.id,
        memberId: TEST_MEMBER_ID,
        contractId: countContract.id,
        bookingStatus: 'CONFIRMED',
      }).returning();

      const attend = () => authRequest(`/api/bookings/${booking.id}/attend`, {
        method: 'POST',
        token: attendanceToken,
      });

      const responses = await Promise.all([attend(), attend()]);
      expect(responses.map(response => response.status).sort()).toEqual([200, 400]);
      const data = await responses.find(response => response.ok)!.json();
      expect(data.success).toBe(true);
      expect(data.data.remainingCounts).toBe(9);

      const [storedContract] = await db.select().from(contracts).where(eq(contracts.id, countContract.id));
      expect(storedContract.remainingCounts).toBe(9);
      const [storedBooking] = await db.select().from(bookings).where(eq(bookings.id, booking.id));
      expect(storedBooking).toMatchObject({ bookingStatus: 'ATTENDED', countDeducted: true });

      // attending the same booking again must not deduct a second session
      const again = await authRequest(`/api/bookings/${booking.id}/attend`, { method: 'POST', token: attendanceToken });
      expect(again.status).toBe(400);
      const [afterRepeat] = await db.select().from(contracts).where(eq(contracts.id, countContract.id));
      expect(afterRepeat.remainingCounts).toBe(9);
      const key = crypto.randomUUID();
      const correct = (attended: boolean, requestKey = key) => authRequest(`/api/bookings/${booking.id}/attend`, {
        method: 'POST', token: attendanceToken, headers: { 'Idempotency-Key': requestKey }, body: JSON.stringify({ attended, reason: '點名更正' }),
      });
      const refunds = await Promise.all([correct(false), correct(false)]);
      for (const response of refunds) {
        expect(response.status).toBe(200);
        expect((await response.json()).data.remainingCounts).toBe(10);
      }
      expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0])
        .toMatchObject({ bookingStatus: 'NO_SHOW', countDeducted: false });
      expect((await correct(true)).status).toBe(409);
      expect((await (await correct(true, crypto.randomUUID())).json()).data.remainingCounts).toBe(9);
    });

    it('refunds past attendance once and allows first attendance only while the session is scheduled', async () => {
      const yesterday = addDays(localToday(), -1);
      const [session] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate: yesterday,
        startTime: '15:40', endTime: '16:40', maxCapacity: 3, sessionStatus: 'COMPLETED',
      }).returning();
      const [contract] = await db.insert(contracts).values({
        memberId: TEST_MEMBER_ID, planId: TEST_COUNT_PLAN_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
        contractNo: 'C-PAST-AUDIT', startDate: yesterday, endDate: yesterday, originalEndDate: yesterday,
        status: 'EXPIRED', remainingCounts: 0, totalAmount: '400',
      }).returning();
      const [booking] = await db.insert(bookings).values({ sessionId: session.id, memberId: TEST_MEMBER_ID, contractId: contract.id,
        bookingStatus: 'ATTENDED', countDeducted: true, deductedCounts: 2, attendedAt: new Date() }).returning();
      const key = crypto.randomUUID();
      const mark = (attended: boolean, requestKey = key) => authRequest(`/api/bookings/${booking.id}/attend`, {
        method: 'POST', token: attendanceToken, headers: { 'Idempotency-Key': requestKey }, body: JSON.stringify({ attended, reason: '點名更正' }),
      });
      for (const res of await Promise.all([mark(false), mark(false)])) {
        expect(res.status).toBe(200);
        expect((await res.json()).data.remainingCounts).toBe(2);
      }
      expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0])
        .toMatchObject({ bookingStatus: 'NO_SHOW', deductedCounts: 0 });
      expect((await mark(true, crypto.randomUUID())).status).toBe(200);
      await db.update(classSessions).set({ sessionStatus: 'CANCELLED' }).where(eq(classSessions.id, session.id));
      expect((await mark(false, crypto.randomUUID())).status).toBe(400);
      await db.update(bookings).set({ bookingStatus: 'CONFIRMED' }).where(eq(bookings.id, booking.id));
      for (const sessionStatus of ['COMPLETED', 'SCHEDULED'] as const) {
        await db.update(classSessions).set({ sessionStatus }).where(eq(classSessions.id, session.id));
        expect((await mark(true, crypto.randomUUID())).status).toBe(sessionStatus === 'SCHEDULED' ? 200 : 400);
      }
    });

    it('should reject attend for non-CONFIRMED booking', async () => {
      const today = localToday();

      const [todaySession] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID,
        branchId: TEST_BRANCH_ID,
        sessionDate: today,
        startTime: '11:00',
        endTime: '12:00',
        maxCapacity: 20,
        currentCount: 1,
        sessionStatus: 'SCHEDULED',
      }).returning();

      // Create a booking that is already ATTENDED
      const [attendedBooking] = await db.insert(bookings).values({
        sessionId: todaySession.id,
        memberId: TEST_MEMBER_ID,
        bookingStatus: 'ATTENDED',
        attendedAt: new Date(),
      }).returning();

      const response = await authRequest(`/api/bookings/${attendedBooking.id}/attend`, {
        method: 'POST',
        token: attendanceToken,
      });

      expect(response.status).toBe(400);

      const data = await response.json();
      expect(data.error).toBe('只有已確認的預約才能簽到');
    });

    it('rejects a correction for a session outside the staff tenant branches', async () => {
      const [session] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID, branchId: TEST_BRANCH_B_ID, sessionDate: localToday(),
        startTime: '12:00', endTime: '13:00', maxCapacity: 10, currentCount: 1,
      }).returning();
      const [booking] = await db.insert(bookings).values({
        sessionId: session.id, memberId: TEST_MEMBER_B_ID, bookingStatus: 'ATTENDED',
      }).returning();
      const response = await authRequest(`/api/bookings/${booking.id}/attend`, {
        method: 'POST', token: attendanceToken, body: JSON.stringify({ attended: false }),
      });
      expect(response.status).toBe(404);
      expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0].bookingStatus).toBe('ATTENDED');
    });

    it('should reject attend on wrong day', async () => {
      // Create a future session (not today)
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 3);

      const [futureSession] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID,
        branchId: TEST_BRANCH_ID,
        sessionDate: localToday(futureDate),
        startTime: '10:00',
        endTime: '11:00',
        maxCapacity: 20,
        currentCount: 1,
        sessionStatus: 'SCHEDULED',
      }).returning();

      const [booking] = await db.insert(bookings).values({
        sessionId: futureSession.id,
        memberId: TEST_MEMBER_ID,
        bookingStatus: 'ATTENDED',
      }).returning();

      const response = await authRequest(`/api/bookings/${booking.id}/attend`, {
        method: 'POST',
        token: attendanceToken, body: JSON.stringify({ attended: false }),
      });

      expect(response.status).toBe(400);

      const data = await response.json();
      expect(data.error).toContain('點名開放時間');
    });

    it('should reject attend with insufficient remaining counts', async () => {
      const today = localToday();
      const endDate = new Date();
      endDate.setMonth(endDate.getMonth() + 3);

      // Create a COUNT_BASED contract with 0 remaining counts
      const [zeroPlan] = await db.insert(membershipPlans).values({
        name: 'Zero Count Plan',
        code: 'PLAN-ZERO',
        planType: 'COUNT_BASED', includesGroupClasses: false,
        classCounts: 10,
        price: '3000',
        tenantId: TEST_TENANT_ID,
        branchId: TEST_BRANCH_ID,
        isActive: true,
        allowPause: false,
        allowTransfer: false,
      }).returning();

      const [zeroContract] = await db.insert(contracts).values({
        contractNo: 'C-ZERO-001',
        memberId: TEST_MEMBER_ID,
        planId: zeroPlan.id,
        startDate: today,
        originalEndDate: localToday(endDate),
        endDate: localToday(endDate),
        status: 'ACTIVE',
        remainingCounts: 0,
        totalAmount: '3000',
        paymentStatus: 'PAID',
        branchId: TEST_BRANCH_ID,
        tenantId: TEST_TENANT_ID,
      }).returning();

      const [todaySession] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID,
        branchId: TEST_BRANCH_ID,
        sessionDate: today,
        startTime: '12:00',
        endTime: '13:00',
        maxCapacity: 20,
        currentCount: 1,
        sessionStatus: 'SCHEDULED',
      }).returning();

      const [booking] = await db.insert(bookings).values({
        sessionId: todaySession.id,
        memberId: TEST_MEMBER_ID,
        contractId: zeroContract.id,
        bookingStatus: 'CONFIRMED',
      }).returning();

      const response = await authRequest(`/api/bookings/${booking.id}/attend`, {
        method: 'POST',
        token: attendanceToken,
      });

      expect(response.status).toBe(400);

      const data = await response.json();
      expect(data.error).toBe('剩餘次數不足');
      expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0])
        .toMatchObject({ bookingStatus: 'CONFIRMED', countDeducted: false });
      expect((await db.select().from(contracts).where(eq(contracts.id, zeroContract.id)))[0].remainingCounts).toBe(0);
    });

    it('should return 404 for non-existent booking', async () => {
      const response = await authRequest('/api/bookings/00000000-0000-4000-8000-999999999999/attend', {
        method: 'POST',
        token: attendanceToken,
      });

      expect(response.status).toBe(404);
    });
  });

  // =========================================================================
  // Manager+ override: book without a valid contract (trial / make-up class)
  // =========================================================================

  describe('POST /api/bookings with override', () => {
    const today = localToday();
    let leadId: string;
    let staffToken: string;
    const sessionIds: string[] = [];

    let slot = 0;
    const newSession = async (sessionDate: string) => {
      const startTime = `04:${String(slot++).padStart(2, '0')}`;
      const [s] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID,
        branchId: TEST_BRANCH_ID,
        sessionDate,
        startTime,
        endTime: `04:${String(slot).padStart(2, '0')}`,
        maxCapacity: 20,
        currentCount: 0,
        sessionStatus: 'SCHEDULED',
      }).returning();
      sessionIds.push(s!.id);
      return s!.id;
    };
    const tomorrow = () => {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      return localToday(d);
    };
    const book = (token: string, body: Record<string, unknown>) =>
      authRequest('/api/bookings', { method: 'POST', token, body: JSON.stringify(body) });

    beforeAll(async () => {
      // A member with no contract at all (e.g. a lead trying a class)
      const [lead] = await db.insert(members).values({
        fullName: 'Trial Lead',
        phone: '0911000999',
        memberCode: 'M-TRIAL-001',
        branchId: TEST_BRANCH_ID,
        status: 'ACTIVE',
        joinDate: today,
        tenantId: TEST_TENANT_ID,
      }).returning();
      leadId = lead!.id;

      await db.delete(users).where(eq(users.id, TEST_STAFF_USER_ID));
      await db.insert(users).values({
        id: TEST_STAFF_USER_ID,
        email: TEST_STAFF_EMAIL,
        passwordHash: await hash(TEST_STAFF_PASSWORD),
        role: 'staff',
        employeeId: TEST_EMPLOYEE_ID,
        tenantId: TEST_TENANT_ID,
        isActive: true,
        emailVerified: true,
      });
      const login = await authRequest('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: TEST_STAFF_EMAIL, password: TEST_STAFF_PASSWORD }),
      });
      expect(login.status).toBe(200);
      staffToken = (await login.json()).data.token;
    });

    afterAll(async () => {
      for (const id of sessionIds) {
        await db.delete(bookings).where(eq(bookings.sessionId, id));
        await db.delete(classSessions).where(eq(classSessions.id, id));
      }
      await db.delete(bookings).where(eq(bookings.memberId, leadId));
      await db.delete(members).where(eq(members.id, leadId));
      await db.delete(sessions).where(eq(sessions.userId, TEST_STAFF_USER_ID));
      await db.delete(users).where(eq(users.id, TEST_STAFF_USER_ID));
    });

    it('still rejects a member without a valid contract when there is no override', async () => {
      const sessionId = await newSession(tomorrow());
      const response = await book(authToken, { sessionId, memberId: leadId });
      expect(response.status).toBe(400);
      expect((await response.json()).code).toBe('NO_VALID_CONTRACT');
    });

    it('lets a manager+ book without a contract and records the reason and approver', async () => {
      const sessionId = await newSession(tomorrow());
      const response = await book(authToken, { sessionId, memberId: leadId, override: { reason: '  體驗課  ' } });
      expect(response.status).toBe(201);
      const data = await response.json();
      expect(data.data.contractId).toBeNull();

      const [stored] = await db.select().from(bookings).where(eq(bookings.id, data.data.id));
      expect(stored).toMatchObject({
        contractId: null,
        bookingStatus: 'CONFIRMED',
        overrideReason: '體驗課',
        overrideBy: TEST_USER_ID,
      });
    });

    it('limits manager overrides to members of the current tenant', async () => {
      const sessionId = await newSession(tomorrow());
      const response = await book(authToken, { sessionId, memberId: TEST_MEMBER_B_ID, override: { reason: '體驗課' } });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe('會員不存在或狀態無效');
      expect(await db.select().from(bookings).where(eq(bookings.sessionId, sessionId))).toHaveLength(0);
    });

    it('rejects an override from the staff role with 403 and books nothing', async () => {
      const sessionId = await newSession(tomorrow());
      const response = await book(staffToken, { sessionId, memberId: leadId, override: { reason: '體驗課' } });
      expect(response.status).toBe(403);
      expect(await db.select().from(bookings).where(eq(bookings.sessionId, sessionId))).toHaveLength(0);
    });

    it('lets the staff role book normally with a valid contract', async () => {
      const sessionId = await newSession(tomorrow());
      const response = await book(staffToken, { sessionId, memberId: TEST_MEMBER_ID });
      expect(response.status).toBe(201);
      const [stored] = await db.select().from(bookings).where(eq(bookings.sessionId, sessionId));
      expect(stored).toMatchObject({ contractId: expect.any(String), overrideReason: null, overrideBy: null });
    });

    it.each([
      ['empty', ''],
      ['whitespace only', '    '],
      ['too short', 'a'],
      ['too long', 'x'.repeat(201)],
    ])('rejects an override with a %s reason', async (_label, reason) => {
      const sessionId = await newSession(tomorrow());
      const response = await book(authToken, { sessionId, memberId: leadId, override: { reason } });
      expect(response.status).toBe(400);
      expect(await db.select().from(bookings).where(eq(bookings.sessionId, sessionId))).toHaveLength(0);
    });

    it('refuses a contract that belongs to another member and books nothing', async () => {
      const sessionId = await newSession(tomorrow());
      const [before] = await db.select({ remainingCounts: contracts.remainingCounts })
        .from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
      // TEST_CONTRACT_ID is TEST_MEMBER_ID's ACTIVE contract, not the lead's
      const response = await book(staffToken, { sessionId, memberId: leadId, contractId: TEST_CONTRACT_ID });
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body).toMatchObject({ code: 'NO_VALID_CONTRACT', error: '此合約無法用於預約' });
      expect(await db.select().from(bookings).where(eq(bookings.sessionId, sessionId))).toHaveLength(0);
      const [after] = await db.select({ remainingCounts: contracts.remainingCounts })
        .from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
      expect(after).toEqual(before);
    });

    it('rejects an override that also names a contract', async () => {
      const sessionId = await newSession(tomorrow());
      const response = await book(authToken, {
        sessionId, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID, override: { reason: '體驗課' },
      });
      expect(response.status).toBe(400);
    });

    it('still applies the duplicate-booking rule', async () => {
      const sessionId = await newSession(tomorrow());
      expect((await book(authToken, { sessionId, memberId: leadId, override: { reason: '體驗課' } })).status).toBe(201);
      const again = await book(authToken, { sessionId, memberId: leadId, override: { reason: '體驗課' } });
      expect(again.status).toBe(400);
      expect((await again.json()).error).toBe('您已預約此課程');
    });

    it('appends an override booking after the last waitlist position even when the queue has gaps', async () => {
      const sessionId = await newSession(tomorrow());
      await db.insert(bookings).values({ sessionId, memberId: TEST_MEMBER_ID, bookingStatus: 'WAITLIST', waitlistPosition: 3 });
      await db.update(classSessions).set({ maxCapacity: 1, currentCount: 1, waitlistCount: 1 }).where(eq(classSessions.id, sessionId));
      const response = await book(authToken, { sessionId, memberId: leadId, override: { reason: '補課' } });
      expect(response.status).toBe(201);
      const data = await response.json();
      expect(data.data).toMatchObject({ bookingStatus: 'WAITLIST', waitlistPosition: 2 });
    });

    it('attends an override booking without deducting any session or failing', async () => {
      const sessionId = await newSession(today);
      await db.update(classSessions).set({ startTime: '00:00', endTime: '23:59' }).where(eq(classSessions.id, sessionId));
      // A same-day session is already "past" for the booking API, so insert the override booking directly.
      const [booking] = await db.insert(bookings).values({
        sessionId, memberId: leadId, contractId: null, bookingStatus: 'CONFIRMED',
        overrideReason: '體驗課', overrideBy: TEST_USER_ID,
      }).returning();
      const created = { data: { id: booking!.id } };

      const [before] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
      const response = await authRequest(`/api/bookings/${created.data.id}/attend`, { method: 'POST', token: authToken });
      expect(response.status).toBe(200);
      expect((await response.json()).data.remainingCounts).toBeNull();

      const [stored] = await db.select().from(bookings).where(eq(bookings.id, created.data.id));
      expect(stored).toMatchObject({ bookingStatus: 'ATTENDED', countDeducted: false, contractId: null });
      const [after] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
      expect(after!.remainingCounts).toBe(before!.remainingCounts);
    });

    it('ignores the override field on the member self-service route', async () => {
      const sessionId = await newSession(tomorrow());
      const blocked = await memberAuthRequest('/api/member/bookings', {
        method: 'POST',
        body: JSON.stringify({ sessionId, override: { reason: '體驗課' } }),
      });
      // member has a valid contract: books normally, override is not recorded
      expect(blocked.status).toBe(201);
      const [stored] = await db.select().from(bookings).where(eq(bookings.sessionId, sessionId));
      expect(stored).toMatchObject({ contractId: expect.any(String), overrideReason: null, overrideBy: null });
    });
  });
});
