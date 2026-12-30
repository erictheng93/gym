import { invalidateTenantBranchesCache } from '../src/utils/tenant-cache.js';
import { localToday } from '../src/utils/report-dates.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { db, branches, tenants, checkIns, contracts, members, bookings, classSessions, users, employees } from '../src/db/index.js';
import { eq, inArray, sql } from 'drizzle-orm';
import { lockMemberBookings } from '../src/services/booking-reservations.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  memberAuthRequest,
  getAuthToken,
  TEST_MEMBER_ID,
  TEST_BRANCH_ID,
  TEST_TENANT_ID,
  TEST_PLAN_ID,
  TEST_COUNT_PLAN_ID,
  TEST_SESSION_ID, TEST_CLASS_ID, TEST_USER_ID, TEST_EMPLOYEE_ID, TEST_BRANCH_B_ID, TEST_MEMBER_B_ID,
} from './helpers.js';

describe('Check-ins API', () => {
  let authToken: string;

  beforeAll(async () => {
    await createTestFixtures();
    authToken = await getAuthToken();
  });

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  beforeEach(async () => {
    await db.delete(checkIns).where(eq(checkIns.memberId, TEST_MEMBER_ID));
  });

  it('does not deadlock with a booking that holds the member and then takes the contract', async () => {
    let checkIn!: Promise<Response>;
    try {
      await db.transaction(async tx => {
        await lockMemberBookings(tx, TEST_MEMBER_ID);
        const [holder] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid from members where id = ${TEST_MEMBER_ID} for share`);
        checkIn = authRequest('/api/check-ins', { method: 'POST', token: authToken,
          body: JSON.stringify({ memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID }) });
        await vi.waitFor(async () => {
          const [waiter] = await db.execute(sql`select pid from pg_locks where not granted and ${holder!.pid}::int = any(pg_blocking_pids(pid))`);
          expect(waiter).toBeDefined();
        }, { timeout: 5000 });
        await tx.select({ id: contracts.id }).from(contracts).where(eq(contracts.memberId, TEST_MEMBER_ID)).for('no key update');
      });
    } finally {
      await Promise.allSettled([checkIn]);
    }
    expect((await checkIn).status).toBe(201);
  });

  it('counts recent and older check-ins in the member statistics', async () => {
    const member = { memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID };
    const rows = await db.insert(checkIns).values([
      { ...member, checkInTime: new Date() },
      { ...member, checkInTime: new Date(Date.now() - 60 * 86400000) },
    ]).returning({ id: checkIns.id });
    try {
      const response = await memberAuthRequest('/api/member/check-in/stats');
      expect(response.status).toBe(200);
      expect((await response.json()).data).toMatchObject({ total: 2, thisMonth: 1, last30Days: 1 });
    } finally {
      await db.delete(checkIns).where(inArray(checkIns.id, rows.map(row => row.id)));
    }
  });

  describe('reading seeded check-ins', () => {
    const at = new Date();
    const today = localToday(at);
    const hoursAgo = (hours: number) => new Date(at.getTime() - hours * 3_600_000);
    const list = async (query = '') => {
      const response = await authRequest(`/api/check-ins${query}`, { token: authToken });
      expect(response.status).toBe(200);
      return response.json();
    };
    const ids = (body: { data: { id: string }[] }) => body.data.map(row => row.id).sort();
    let otherMemberId: string;
    let older: string, mine: string, mineAgain: string, other: string, foreign: string;

    beforeAll(async () => {
      const [member] = await db.insert(members).values({ tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID,
        fullName: 'List Other', phone: '0933000111', memberCode: 'CI-LIST-2', status: 'ACTIVE', joinDate: today }).returning();
      otherMemberId = member.id;
    });

    beforeEach(async () => {
      const own = { memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID };
      [older, mine, mineAgain, other, foreign] = (await db.insert(checkIns).values([
        { ...own, checkInTime: hoursAgo(72) },
        { ...own, checkInTime: at },
        { ...own, checkInTime: at },
        { memberId: otherMemberId, branchId: TEST_BRANCH_ID, checkInTime: at },
        { memberId: TEST_MEMBER_B_ID, branchId: TEST_BRANCH_B_ID, checkInTime: at },
      ]).returning({ id: checkIns.id })).map(row => row.id);
    });

    afterEach(async () => {
      await db.delete(checkIns).where(inArray(checkIns.memberId, [otherMemberId, TEST_MEMBER_B_ID]));
    });

    afterAll(async () => {
      await db.delete(members).where(eq(members.id, otherMemberId));
    });

    it('lists only the check-ins of this tenant', async () => {
      const body = await list();
      expect(ids(body)).toEqual([older, mine, mineAgain, other].sort());
      expect(body.pagination.total).toBe(4);
      expect(ids(await list(`?branchId=${TEST_BRANCH_B_ID}`))).toEqual([]);
      expect((await authRequest(`/api/check-ins/${foreign}`, { token: authToken })).status).toBe(404);
    });

    it('should filter by member', async () => {
      expect(ids(await list(`?memberId=${otherMemberId}`))).toEqual([other]);
    });

    it('should filter by date range', async () => {
      const startOfToday = encodeURIComponent(`${today}T00:00:00+08:00`);
      expect(ids(await list(`?startDate=${startOfToday}`))).toEqual([mine, mineAgain, other].sort());
      expect(ids(await list(`?endDate=${startOfToday}`))).toEqual([older]);
    });

    it('counts only today and this tenant in the daily stats', async () => {
      const stats = async (query = '') =>
        (await (await authRequest(`/api/check-ins/stats/today${query}`, { token: authToken })).json()).data;
      const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', hour: '2-digit', hourCycle: 'h23' }).format(at));
      const expected = { total: 3, uniqueMembers: 2, hourlyBreakdown: [{ hour, count: 3 }] };

      expect(await stats()).toEqual(expected);
      expect(await stats(`?branchId=${TEST_BRANCH_ID}`)).toEqual(expected);
      expect(await stats(`?branchId=${TEST_BRANCH_B_ID}`)).toEqual({ total: 0, uniqueMembers: 0, hourlyBreakdown: [] });
    });
  });

  describe('POST /api/check-ins', () => {
    it('honors the cross-branch entry setting without recording a rejected visit', async () => {
      const [branch] = await db.insert(branches).values({ tenantId: TEST_TENANT_ID, code: 'R3-OTHER', name: 'Other branch' })
        .returning({ id: branches.id });
      const [tenant] = await db.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, TEST_TENANT_ID));
      invalidateTenantBranchesCache(TEST_TENANT_ID);
      const enter = () => authRequest('/api/check-ins', { method: 'POST', token: authToken,
        body: JSON.stringify({ memberId: TEST_MEMBER_ID, branchId: branch.id }) });
      try {
        await db.update(tenants).set({ settings: { system: { businessSettings: { allowCrossBranchEntry: false } } } })
          .where(eq(tenants.id, TEST_TENANT_ID));
        const rejected = await enter();
        expect(rejected.status).toBe(403);
        expect((await rejected.json()).code).toBe('CROSS_BRANCH_ENTRY_DISABLED');
        await db.update(tenants).set({ settings: { system: { businessSettings: { allowCrossBranchEntry: true } } } })
          .where(eq(tenants.id, TEST_TENANT_ID));
        expect((await enter()).status).toBe(201);
      } finally {
        await db.delete(checkIns).where(eq(checkIns.branchId, branch.id));
        await db.delete(branches).where(eq(branches.id, branch.id));
        await db.update(tenants).set({ settings: tenant.settings }).where(eq(tenants.id, TEST_TENANT_ID));
        invalidateTenantBranchesCache(TEST_TENANT_ID);
      }
    });

    it.each(['staff', 'vice_manager'] as const)('hides visiting members on a manual %s check-in', async role => {
      const [branch] = await db.insert(branches).values({ tenantId: TEST_TENANT_ID, code: 'VISITOR', name: 'Other' }).returning();
      const [tenant] = await db.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, TEST_TENANT_ID));
      await db.update(users).set({ role }).where(eq(users.id, TEST_USER_ID));
      await db.update(employees).set({ customPermissions: { checkin: { create: true } } }).where(eq(employees.id, TEST_EMPLOYEE_ID));
      await db.update(members).set({ branchId: branch.id }).where(eq(members.id, TEST_MEMBER_ID));
      await db.update(tenants).set({ settings: { system: { businessSettings: { allowCrossBranchEntry: false } } } }).where(eq(tenants.id, TEST_TENANT_ID));
      try {
        const response = await authRequest('/api/check-ins', { token: authToken, method: 'POST',
          body: JSON.stringify({ branchId: TEST_BRANCH_ID, memberId: TEST_MEMBER_ID }) });
        expect(response.status).toBe(404);
        expect(await response.json()).not.toHaveProperty('data');
      } finally {
        await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
        await db.update(employees).set({ customPermissions: null }).where(eq(employees.id, TEST_EMPLOYEE_ID));
        await db.update(members).set({ branchId: TEST_BRANCH_ID }).where(eq(members.id, TEST_MEMBER_ID));
        await db.delete(branches).where(eq(branches.id, branch.id));
        await db.update(tenants).set({ settings: tenant.settings }).where(eq(tenants.id, TEST_TENANT_ID));
        invalidateTenantBranchesCache(TEST_TENANT_ID);
      }
    });

    it('should create check-in for member with active contract', async () => {
      const response = await authRequest('/api/check-ins', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          memberId: TEST_MEMBER_ID,
          branchId: TEST_BRANCH_ID,
          checkInType: 'ENTRY',
        }),
      });

      expect(response.status).toBe(201);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.memberId).toBe(TEST_MEMBER_ID);
      expect(data.data.branchId).toBe(TEST_BRANCH_ID);
      expect(data.data.member).not.toHaveProperty('phone');
      expect(data.data.member).not.toHaveProperty('email');
    });

    it('should return already checked in for same day', async () => {
      // First check-in
      await authRequest('/api/check-ins', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          memberId: TEST_MEMBER_ID,
          branchId: TEST_BRANCH_ID,
        }),
      });

      // Second check-in same day
      const response = await authRequest('/api/check-ins', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          memberId: TEST_MEMBER_ID,
          branchId: TEST_BRANCH_ID,
        }),
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.alreadyCheckedIn).toBe(true);
    });

    it('should reject check-in for non-existent member', async () => {
      const response = await authRequest('/api/check-ins', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          memberId: '00000000-0000-4000-8000-999999999999',
          branchId: TEST_BRANCH_ID,
        }),
      });

      expect(response.status).toBe(404);
    });

    it("rejects a check-in at another tenant's branch", async () => {
      const response = await authRequest('/api/check-ins', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          memberId: TEST_MEMBER_ID,
          branchId: TEST_BRANCH_B_ID,
        }),
      });

      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe('無效的分店');
      expect(await db.select().from(checkIns).where(eq(checkIns.memberId, TEST_MEMBER_ID))).toHaveLength(0);
    });
  });

  describe('COUNT_BASED contract session deduction', () => {
    const createdMemberIds: string[] = [];

    /** A fresh member (so same-day check-ins don't collide) with one contract */
    async function memberWithContract(contract: {
      planId?: string;
      status?: 'ACTIVE' | 'PAUSED' | 'EXPIRED';
      remainingCounts?: number | null;
      endOffsetDays?: number;
    }) {
      const suffix = crypto.randomUUID().slice(0, 8);
      const todayStr = localToday(new Date());
      const end = new Date();
      end.setDate(end.getDate() + (contract.endOffsetDays ?? 90));
      const endStr = localToday(end);

      const [member] = await db.insert(members).values({
        fullName: `Count Test ${suffix}`,
        phone: `09${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
        memberCode: `MC${suffix}`,
        branchId: TEST_BRANCH_ID,
        status: 'ACTIVE',
        joinDate: todayStr,
        tenantId: TEST_TENANT_ID,
      }).returning();
      createdMemberIds.push(member.id);

      const [row] = await db.insert(contracts).values({
        contractNo: `CC${suffix}`,
        memberId: member.id,
        planId: contract.planId ?? TEST_COUNT_PLAN_ID,
        startDate: todayStr,
        originalEndDate: endStr,
        endDate: endStr,
        status: contract.status ?? 'ACTIVE',
        remainingCounts: contract.remainingCounts === undefined ? 10 : contract.remainingCounts,
        totalAmount: '2000',
        paymentStatus: 'PAID',
        branchId: TEST_BRANCH_ID,
        tenantId: TEST_TENANT_ID,
      }).returning();
      return { member, contract: row };
    }

    function checkIn(memberId: string, extra: Record<string, unknown> = {}) {
      return authRequest('/api/check-ins', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({ memberId, branchId: TEST_BRANCH_ID, ...extra }),
      });
    }

    async function remainingCounts(contractId: string) {
      const [row] = await db.select().from(contracts).where(eq(contracts.id, contractId));
      return row.remainingCounts;
    }

    afterAll(async () => {
      if (createdMemberIds.length === 0) return;
      await db.delete(checkIns).where(inArray(checkIns.memberId, createdMemberIds));
      await db.delete(contracts).where(inArray(contracts.memberId, createdMemberIds));
      await db.delete(members).where(inArray(members.id, createdMemberIds));
    });

    it('preserves class credits on entry and on a same-day repeat', async () => {
      const { member, contract } = await memberWithContract({ remainingCounts: 10 });

      expect((await checkIn(member.id)).status).toBe(201);
      expect(await remainingCounts(contract.id)).toBe(10);

      const repeat = await checkIn(member.id);
      expect(repeat.status).toBe(200);
      expect((await repeat.json()).data.alreadyCheckedIn).toBe(true);
      expect(await remainingCounts(contract.id)).toBe(10);
    });

    it('refuses unsigned self check-in while allowing the authorized front desk entry', async () => {
      const { member, contract } = await memberWithContract({ remainingCounts: 1 });
      const token = generateMemberTokens({ id: member.id, memberCode: member.memberCode,
        branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID }).accessToken;
      const qr = () => memberAuthRequest('/api/member/check-in/qr', { method: 'POST', token,
        body: JSON.stringify({ branchId: TEST_BRANCH_ID, qrPayload: { m: member.memberCode, t: Date.now() } }) });
      const responses = await Promise.all([qr(), checkIn(member.id), qr()]);
      expect(responses.map(r => r.status).sort()).toEqual([201, 404, 404]);
      expect(await db.select().from(checkIns).where(eq(checkIns.memberId, member.id))).toHaveLength(1);
      expect(await remainingCounts(contract.id)).toBe(1);
    });

    it('allows entry alongside a booking that reserves the last credit', async () => {
      const { member, contract } = await memberWithContract({ remainingCounts: 1 });
      try {
        const [booking, entry] = await Promise.all([
          authRequest('/api/bookings', { method: 'POST', token: authToken,
            body: JSON.stringify({ memberId: member.id, contractId: contract.id, sessionId: TEST_SESSION_ID }) }),
          checkIn(member.id),
        ]);
        expect([booking.status, entry.status].sort()).toEqual([201, 201]);
        const storedBookings = await db.select().from(bookings).where(eq(bookings.memberId, member.id));
        const entries = await db.select().from(checkIns).where(eq(checkIns.memberId, member.id));
        expect(storedBookings.length + entries.length).toBe(2);
        expect(await remainingCounts(contract.id)).toBe(storedBookings.length);
      } finally {
        await db.delete(bookings).where(eq(bookings.memberId, member.id));
      }
    });

    it('returns the sessions left after entry and records the check-in method', async () => {
      const { member, contract } = await memberWithContract({ remainingCounts: 5 });

      const response = await checkIn(member.id, { checkInMethod: 'QR_CODE' });
      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.data.contract).toMatchObject({
        id: contract.id,
        contractNo: contract.contractNo,
        planType: 'COUNT_BASED',
        remainingCounts: 5,
        countDeducted: false,
      });
      const [row] = await db.select().from(checkIns).where(eq(checkIns.id, body.data.id));
      expect(row.checkInMethod).toBe('QR_CODE');

      const repeat = await (await checkIn(member.id)).json();
      expect(repeat.data.alreadyCheckedIn).toBe(true);
      expect(repeat.data.contract).toMatchObject({ remainingCounts: 5, countDeducted: false });
    });

    it('defaults the check-in method to MANUAL and reports no deduction for TIME_BASED', async () => {
      const { member } = await memberWithContract({ planId: TEST_PLAN_ID, remainingCounts: null });

      const body = await (await checkIn(member.id)).json();
      expect(body.data.contract).toMatchObject({ planType: 'TIME_BASED', remainingCounts: null, countDeducted: false });
      const [row] = await db.select().from(checkIns).where(eq(checkIns.id, body.data.id));
      expect(row.checkInMethod).toBe('MANUAL');
    });

    it('does not touch remainingCounts of a TIME_BASED contract', async () => {
      const { member, contract } = await memberWithContract({ planId: TEST_PLAN_ID, remainingCounts: null });

      expect((await checkIn(member.id)).status).toBe(201);
      expect(await remainingCounts(contract.id)).toBeNull();
    });

    it('rejects a member whose only contract is a PAUSED pack or an expired membership', async () => {
      const paused = await memberWithContract({ status: 'PAUSED' });
      const expired = await memberWithContract({ planId: TEST_PLAN_ID, remainingCounts: null, endOffsetDays: -1 });

      for (const [code, { member, contract }] of [['CONTRACT_PAUSED', paused], ['CONTRACT_EXPIRED', expired]] as const) {
        const response = await checkIn(member.id);
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ code, data: { hasActiveContract: false } });
        expect(await remainingCounts(contract.id)).toBe(contract.remainingCounts);
      }
    });

    it('admits the member after roll call has used their last credit at this branch', async () => {
      const { member, contract } = await memberWithContract({ remainingCounts: 0 });
      const [session] = await db.insert(classSessions).values({ classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID,
        sessionDate: localToday(),
        startTime: '08:00', endTime: '09:00', maxCapacity: 1 }).returning();
      try {
        await db.insert(bookings).values({ sessionId: session.id, memberId: member.id, contractId: contract.id,
          bookingStatus: 'ATTENDED', countDeducted: true, deductedCounts: 1 });
        expect((await checkIn(member.id)).status).toBe(201);
        expect(await remainingCounts(contract.id)).toBe(0);
      } finally {
        await db.delete(bookings).where(eq(bookings.sessionId, session.id));
        await db.delete(classSessions).where(eq(classSessions.id, session.id));
      }
    });

    it('prefers a usable contract over a later-ending used-up pack', async () => {
      const { member, contract: empty } = await memberWithContract({ remainingCounts: 0 });
      const [monthly] = await db.insert(contracts).values({ ...empty, id: crypto.randomUUID(),
        contractNo: `M${empty.contractNo}`.slice(0, 30), planId: TEST_PLAN_ID, remainingCounts: null,
        endDate: localToday(), originalEndDate: localToday() }).returning();

      const lookup = await authRequest(`/api/check-ins/member-lookup?q=${encodeURIComponent(member.memberCode)}`, { token: authToken });
      expect((await lookup.json()).data[0].contract).toMatchObject({ id: monthly.id });

      const response = await checkIn(member.id);
      expect(response.status).toBe(201);
      expect((await response.json()).data.contract).toMatchObject({ id: monthly.id });
    });

    it('rejects check-in when a COUNT_BASED contract has no sessions left', async () => {
      const { member, contract } = await memberWithContract({ remainingCounts: 0 });

      const response = await checkIn(member.id);

      expect(response.status).toBe(400);
      expect((await response.json()).code).toBe('NO_REMAINING_COUNTS');
      expect(await db.select().from(checkIns).where(eq(checkIns.memberId, member.id))).toHaveLength(0);
      expect(await remainingCounts(contract.id)).toBe(0);
    });

    it('rejects check-in with an explicit contractId of a non-active contract', async () => {
      const { member, contract } = await memberWithContract({ status: 'PAUSED' });
      // A usable contract exists, so only the explicit choice of the paused one can refuse entry
      await db.insert(contracts).values({ ...contract, id: crypto.randomUUID(),
        contractNo: `A${contract.contractNo}`.slice(0, 30), planId: TEST_PLAN_ID, remainingCounts: null, status: 'ACTIVE' });

      const response = await checkIn(member.id, { contractId: contract.id });

      expect(response.status).toBe(400);
      expect((await response.json()).code).toBe('CONTRACT_PAUSED');
      expect(await db.select().from(checkIns).where(eq(checkIns.memberId, member.id))).toHaveLength(0);
    });
  });

  describe('GET /api/check-ins/:id', () => {
    it('should get check-in by ID', async () => {
      // Clear any prior check-ins for TEST_MEMBER_ID so POST deterministically creates one
      await db.delete(checkIns).where(eq(checkIns.memberId, TEST_MEMBER_ID));

      // First create a check-in
      const createResponse = await authRequest('/api/check-ins', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          memberId: TEST_MEMBER_ID,
          branchId: TEST_BRANCH_ID,
        }),
      });

      expect(createResponse.status).toBe(201);
      const createData = await createResponse.json();
      expect(createData.data?.id).toBeTruthy();

      const checkInId = createData.data.id;

      // Get by ID
      const response = await authRequest(`/api/check-ins/${checkInId}`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.id).toBe(checkInId);
      expect(data.data).toHaveProperty('member');
      expect(data.data).toHaveProperty('branch');
    });

    it('should return 404 for non-existent check-in', async () => {
      const response = await authRequest('/api/check-ins/00000000-0000-4000-8000-999999999999', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });
});
