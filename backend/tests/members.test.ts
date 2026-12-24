import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import app from '../src/app.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  getAuthToken,
  TEST_MEMBER_ID,
  TEST_SESSION_ID,
  TEST_BRANCH_ID,
  TEST_MEMBER_B_ID,
  TEST_USER_ID,
  TEST_TENANT_ID,
  TEST_JOB_TITLE_ID,
} from './helpers.js';
import { eq, sql } from 'drizzle-orm';
import { bookings, branches, db, users, members, memberCredentials, employees } from '../src/db/index.js';

const SECOND_BRANCH_ID = '00000000-0000-4000-8000-0000000000c9';

describe('Members API', () => {
  let authToken: string;

  beforeAll(async () => {
    await createTestFixtures();
    await db.insert(branches).values({ id: SECOND_BRANCH_ID, name: 'Second Branch', code: 'TST002', tenantId: TEST_TENANT_ID }).onConflictDoNothing();
    authToken = await getAuthToken();
  });

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  describe('GET /api/members', () => {
    it('should list members', async () => {
      const response = await authRequest('/api/members', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      const ids = data.data.map((member: { id: string }) => member.id);
      expect(ids).toContain(TEST_MEMBER_ID);
      expect(ids).not.toContain(TEST_MEMBER_B_ID);
      expect(data).toHaveProperty('pagination');
    });

    it('exports the requested members within the search and tenant filters', async () => {
      const read = async (query: string) => {
        const response = await authRequest('/api/members/export?' + query, { token: authToken });
        expect(response.headers.get('Content-Type')).toContain('text/csv');
        return response.text();
      };
      expect(await read(`ids=${TEST_MEMBER_ID}&search=M00000`)).toContain('M000001');
      expect(await read(`ids=${TEST_MEMBER_B_ID}`)).not.toContain('OM0001');
      expect(await read(`ids=${TEST_MEMBER_ID}&search=no-such-member`)).not.toContain('M000001');
    });

    it('should filter members by branch', async () => {
      const response = await authRequest(`/api/members?branchId=${TEST_BRANCH_ID}`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      // All returned members should belong to the specified branch
      expect(data.data.map((member: { id: string }) => member.id)).toContain(TEST_MEMBER_ID);
      data.data.forEach((member: { branchId: string }) => {
        expect(member.branchId).toBe(TEST_BRANCH_ID);
      });
      const empty = await authRequest(`/api/members?branchId=${SECOND_BRANCH_ID}`, { token: authToken });
      expect((await empty.json()).data).toEqual([]);
    });

    it('should paginate results', async () => {
      const [extra] = await db.insert(members).values({
        fullName: 'Second Page', memberCode: 'PAGE-2', phone: '', branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, joinDate: '2020-01-01',
      }).returning({ id: members.id });
      const page = async (n: number) => (await (await authRequest(`/api/members?page=${n}&limit=1`, { token: authToken })).json()).data;
      try {
        const [first, second] = [await page(1), await page(2)];
        expect([first.length, second.length]).toEqual([1, 1]);
        expect(second[0].id).not.toBe(first[0].id);
      } finally {
        await db.delete(members).where(eq(members.id, extra.id));
      }

      const response = await authRequest('/api/members?page=1&limit=5', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.pagination.page).toBe(1);
      expect(data.pagination.limit).toBe(5);
    });
  });

  describe('GET /api/members/:id', () => {
    it('should get member by ID', async () => {
      const response = await authRequest(`/api/members/${TEST_MEMBER_ID}`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.id).toBe(TEST_MEMBER_ID);
      expect(data.data.fullName).toBe('Test Member');
      expect(data.data.memberCode).toBe('M000001');
    });

    it('should return 404 for non-existent member', async () => {
      const response = await authRequest('/api/members/00000000-0000-4000-8000-999999999999', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });

  describe('POST /api/members', () => {
    it('should create a new member', async () => {
      const newMember = {
        fullName: 'New Test Member',
        phone: '0987654321',
        emergencyPhone: '+886-911-234-567',
        email: 'newmember@test.test',
        branchId: TEST_BRANCH_ID,
        memberStatus: 'ACTIVE',
        gender: 'MALE',
      };

      const response = await authRequest('/api/members', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify(newMember),
      });

      expect(response.status).toBe(201);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.fullName).toBe(newMember.fullName);
      expect(data.data.phone).toBe(newMember.phone);
      expect(data.data.emergencyPhone).toBe('0911234567');
      expect(data.data.memberCode).toBeTruthy(); // Auto-generated
      expect(data.data.status).toBe('INACTIVE'); // decision 66: active only once a contract is activated
    });

    it('refuses to create a member as ACTIVE (decision 66)', async () => {
      const response = await authRequest('/api/members', {
        method: 'POST', token: authToken,
        body: JSON.stringify({ fullName: 'Born Active', branchId: TEST_BRANCH_ID, status: 'ACTIVE' }),
      });
      expect(response.status).toBe(400);
    });

    it.each(['+886', '886', '+8860', '00886'])('rejects another member claiming the same phone with %s', async prefix => {
      const [own] = await db.select({ phone: members.phone }).from(members).where(eq(members.id, TEST_MEMBER_ID));
      const formatted = own.phone.replace(/[- ]/g, '').replace(/^0(9\d{2})(\d{3})(\d{3})$/, prefix + ' $1-$2-$3');
      const create = await authRequest('/api/members', {
        method: 'POST', token: authToken,
        body: JSON.stringify({ fullName: 'Duplicate Phone', phone: formatted, branchId: TEST_BRANCH_ID }),
      });
      expect(create.status).toBe(409);
      const result = await authRequest(`/api/members?search=${encodeURIComponent(formatted)}`, { token: authToken });
      expect((await result.json()).data).toEqual(expect.arrayContaining([expect.objectContaining({ id: TEST_MEMBER_ID })]));
    });

    it.each(['+886 912 345 678', '886912345678', '00886912345678', '+8860912345678'])('rejects duplicate %s on direct database writes', async phone => {
      await expect(db.insert(members).values({
        fullName: 'Database phone check', memberCode: 'DB-PHONE-TEST',
        phone, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, joinDate: '2020-01-01',
      })).rejects.toMatchObject({ cause: { code: '23505', constraint_name: 'members_tenant_normalized_phone_uidx' } });
    });

    it('rejects an overlong Taiwan mobile in both the API and the database', async () => {
      const data = { phone: '+8869123456780', fullName: 'Malformed mobile', branchId: TEST_BRANCH_ID };
      const response = await authRequest('/api/members', { method: 'POST', token: authToken, body: JSON.stringify(data) });
      expect(response.status).toBe(400);
      await expect(db.insert(members).values({ ...data, memberCode: 'DB-INVALID-MOBILE', tenantId: TEST_TENANT_ID, joinDate: '2020-01-01' }))
        .rejects.toMatchObject({ cause: { constraint_name: 'members_phone_valid_tw_mobile' } });
    });

    it('allows multiple members without a phone while rejecting malformed nonempty values', async () => {
      for (const phone of [undefined, null, '', 'invalid']) {
        const response = await authRequest('/api/members', {
          method: 'POST', token: authToken,
          body: JSON.stringify({ fullName: 'Optional Phone', branchId: TEST_BRANCH_ID, phone }),
        });
        expect(response.status).toBe(phone === 'invalid' ? 400 : 201);
      }
    });

    it('rejects an all-whitespace name', async () => {
      const response = await authRequest('/api/members', {
        method: 'POST', token: authToken,
        body: JSON.stringify({ fullName: '   ', phone: '0977888801', branchId: TEST_BRANCH_ID }),
      });
      expect(response.status).toBe(400);
    });

    it('should validate required fields', async () => {
      const response = await authRequest('/api/members', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          // Missing fullName
          branchId: TEST_BRANCH_ID,
        }),
      });

      expect(response.status).toBe(400);
    });

    it('should return 400 for invalid branchId', async () => {
      const response = await authRequest('/api/members', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          fullName: 'Bad Branch Member',
          phone: '0912345678',
          branchId: '00000000-0000-4000-8000-999999999999',
        }),
      });

      expect(response.status).toBe(400);
    });
  });

  describe('PATCH /api/members/:id', () => {
    it('leaves a waitlisted member available for promotion while expiry waits for the session', async () => {
      const [booking] = await db.insert(bookings).values({
        sessionId: TEST_SESSION_ID, memberId: TEST_MEMBER_ID, bookingStatus: 'WAITLIST', waitlistPosition: 1,
      }).returning();
      let expiry!: Promise<Response>;
      try {
        await db.transaction(async tx => {
          const [holder] = await tx.execute<{ pid: number }>(sql`
            select pg_backend_pid() as pid from class_sessions where id = ${TEST_SESSION_ID} for no key update
          `);
          expiry = authRequest(`/api/members/${TEST_MEMBER_ID}`, {
            method: 'PATCH', token: authToken, body: JSON.stringify({ status: 'EXPIRED' }),
          });
          await vi.waitFor(async () => {
            const [waiter] = await tx.execute(sql`
              select pid from pg_locks where not granted and ${holder!.pid}::int = any(pg_blocking_pids(pid))
            `);
            expect(waiter).toBeDefined();
          }, { timeout: 5000 });
          // Take the same lock as promoteWaitlist without waiting for a deadlock timeout.
          await tx.execute(sql`select id from members where id = ${TEST_MEMBER_ID} for share nowait`);
        });
        expect((await expiry).status).toBe(200);
        expect((await db.select().from(bookings).where(eq(bookings.id, booking!.id)))[0]?.bookingStatus).toBe('CANCELLED');
      } finally {
        await expiry;
        await db.delete(bookings).where(eq(bookings.id, booking!.id));
        await db.update(members).set({ status: 'ACTIVE' }).where(eq(members.id, TEST_MEMBER_ID));
      }
    });

    it('voids a pending password reset link only when the email really changes', async () => {
      const own = eq(memberCredentials.memberId, TEST_MEMBER_ID);
      const [before] = await db.select({ email: members.email }).from(members).where(eq(members.id, TEST_MEMBER_ID));
      const patch = async (email: string | null) => expect((await authRequest(`/api/members/${TEST_MEMBER_ID}`, {
        method: 'PATCH', token: authToken, body: JSON.stringify({ email }),
      })).status).toBe(200);
      const pending = async () => (await db.select().from(memberCredentials).where(own))[0]!.passwordResetTokenHash;
      await db.delete(memberCredentials).where(own);
      await db.insert(memberCredentials).values({ memberId: TEST_MEMBER_ID, passwordHash: '', passwordResetTokenHash: 'pending', passwordResetExpiresAt: new Date(Date.now() + 60_000) });
      try {
        await patch(before!.email);
        expect(await pending()).toBe('pending');
        await patch('moved@test.test');
        expect(await pending()).toBeNull();
      } finally {
        await db.delete(memberCredentials).where(own);
        await db.update(members).set({ email: before!.email }).where(eq(members.id, TEST_MEMBER_ID));
      }
    });

    it('checks the salesperson only when it changes', async () => {
      const [departed] = await db.insert(employees).values({ fullName: 'Departed Sales', employeeCode: 'GONE01', branchId: TEST_BRANCH_ID,
        jobTitleId: TEST_JOB_TITLE_ID, tenantId: TEST_TENANT_ID, employmentType: 'FULL_TIME', hireDate: '2026-01-01', status: 'RESIGNED' }).returning();
      const send = (path: string, method: string, body: object) => authRequest(path, { method, token: authToken, body: JSON.stringify(body) });
      const patch = (salesPersonId: string) => send(`/api/members/${TEST_MEMBER_ID}`, 'PATCH', { fullName: 'Test Member', salesPersonId });
      try {
        expect((await send('/api/members', 'POST', { fullName: 'No Sale', branchId: TEST_BRANCH_ID, salesPersonId: departed!.id })).status).toBe(400);
        expect((await patch(departed!.id)).status).toBe(400);
        await db.update(members).set({ salesPersonId: departed!.id }).where(eq(members.id, TEST_MEMBER_ID));
        expect((await patch(departed!.id)).status).toBe(200);
      } finally {
        await db.update(members).set({ salesPersonId: null }).where(eq(members.id, TEST_MEMBER_ID));
        await db.delete(employees).where(eq(employees.id, departed!.id));
      }
    });

    it('should update member', async () => {
      const [before] = await db.select({ fullName: members.fullName, phone: members.phone })
        .from(members).where(eq(members.id, TEST_MEMBER_ID));
      const updates = {
        fullName: 'Updated Member Name',
        phone: '0911111111',
      };

      try {
        const response = await authRequest(`/api/members/${TEST_MEMBER_ID}`, {
          method: 'PATCH',
          token: authToken,
          body: JSON.stringify(updates),
        });

        expect(response.status).toBe(200);

        const data = await response.json();
        expect(data.success).toBe(true);
        expect(data.data.fullName).toBe(updates.fullName);
        expect(data.data.phone).toBe(updates.phone);
      } finally {
        await db.update(members)
          .set({ fullName: before!.fullName, phone: before!.phone })
          .where(eq(members.id, TEST_MEMBER_ID));
      }
    });

    it('allows a manager to restore ACTIVE with an active contract (decision 69)', async () => {
      const patch = (status: string) => authRequest(`/api/members/${TEST_MEMBER_ID}`, {
        method: 'PATCH', token: authToken, body: JSON.stringify({ status }),
      });
      try {
        const set = await patch('INACTIVE');
        expect(set.status).toBe(200);
        expect((await set.json()).data.status).toBe('INACTIVE');
        expect((await patch('ACTIVE')).status).toBe(200);
        await db.update(members).set({ status: 'EXPIRED' }).where(eq(members.id, TEST_MEMBER_ID));
        expect((await patch('ACTIVE')).status).toBe(200);
        // Lifting a suspension stays a manual (manager+) move
        await db.update(members).set({ status: 'SUSPENDED' }).where(eq(members.id, TEST_MEMBER_ID));
        expect((await patch('ACTIVE')).status).toBe(200);
      } finally {
        await db.update(members).set({ status: 'ACTIVE' }).where(eq(members.id, TEST_MEMBER_ID));
      }
    });

    it('stores and clears height', async () => {
      const set = await authRequest(`/api/members/${TEST_MEMBER_ID}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ height: 172.5 }),
      });
      expect(set.status).toBe(200);
      expect((await set.json()).data.height).toBe(172.5);

      const cleared = await authRequest(`/api/members/${TEST_MEMBER_ID}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ height: null }),
      });
      expect((await cleared.json()).data.height).toBeNull();
    });

    it('should update member branch (transfer)', async () => {
      try {
        const response = await authRequest(`/api/members/${TEST_MEMBER_ID}`, {
          method: 'PATCH',
          token: authToken,
          body: JSON.stringify({
            branchId: SECOND_BRANCH_ID,
          }),
        });

        expect(response.status).toBe(200);

        const data = await response.json();
        expect(data.success).toBe(true);
        const [row] = await db.select({ branchId: members.branchId }).from(members).where(eq(members.id, TEST_MEMBER_ID));
        expect(row!.branchId).toBe(SECOND_BRANCH_ID);
      } finally {
        await db.update(members).set({ branchId: TEST_BRANCH_ID }).where(eq(members.id, TEST_MEMBER_ID));
      }
    });

    it('should return 400 when transferring to invalid branch', async () => {
      const response = await authRequest(`/api/members/${TEST_MEMBER_ID}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({
          branchId: '00000000-0000-4000-8000-999999999999',
        }),
      });

      expect(response.status).toBe(400);
    });

    it('should return 404 for non-existent member', async () => {
      const response = await authRequest('/api/members/00000000-0000-4000-8000-999999999999', {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ fullName: 'Ghost' }),
      });

      expect(response.status).toBe(404);
    });

    it('should return 404 when updating a member from another tenant', async () => {
      const response = await authRequest(`/api/members/${TEST_MEMBER_B_ID}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ fullName: 'Hijacked' }),
      });

      expect(response.status).toBe(404);
    });
  });

  describe('GET /api/members/:id/contracts', () => {
    it('should get member contracts', async () => {
      const response = await authRequest(`/api/members/${TEST_MEMBER_ID}/contracts`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(Array.isArray(data.data)).toBe(true);
      // Should have at least the test contract
      expect(data.data.length).toBeGreaterThanOrEqual(1);
      // Each contract should have plan info
      expect(data.data[0]).toHaveProperty('plan');
    });

    it('should return 404 for non-existent member', async () => {
      const response = await authRequest('/api/members/00000000-0000-4000-8000-999999999999/contracts', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });

  describe('GET /api/members (search & filters)', () => {
    it('should search members by name', async () => {
      const response = await authRequest('/api/members?search=Test', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.length).toBeGreaterThanOrEqual(1);
      expect(data.data.every((m: { fullName: string; email: string | null }) => /test/i.test(`${m.fullName} ${m.email}`))).toBe(true);
      const none = await authRequest('/api/members?search=no-such-member', { token: authToken });
      expect((await none.json()).data).toEqual([]);
    });

    it('should filter by status', async () => {
      const response = await authRequest('/api/members?status=ACTIVE', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.map((member: { id: string }) => member.id)).toContain(TEST_MEMBER_ID);
      data.data.forEach((member: { status: string }) => {
        expect(member.status).toBe('ACTIVE');
      });
      const banned = await authRequest('/api/members?status=BANNED', { token: authToken });
      expect((await banned.json()).data).toEqual([]);
    });

    it('should sort by fullName ascending', async () => {
      const [extra] = await db.insert(members).values({
        fullName: 'Aaron First', memberCode: 'SORT-1', phone: '', branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, joinDate: '2020-01-01',
      }).returning({ id: members.id });
      const response = await authRequest('/api/members?sortBy=fullName&sortOrder=asc', {
        method: 'GET',
        token: authToken,
      });
      await db.delete(members).where(eq(members.id, extra.id));

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.length).toBeGreaterThan(1);
      // Verify sorted order
      for (let i = 1; i < data.data.length; i++) {
        expect(data.data[i].fullName.localeCompare(data.data[i - 1].fullName)).toBeGreaterThanOrEqual(0);
      }
    });
  });

  describe('DELETE /api/members/:id', () => {
    it('should soft-delete a member (set status=SUSPENDED)', async () => {
      // Create a member to delete (don't delete the fixture member)
      const createRes = await authRequest('/api/members', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          fullName: 'Member To Delete',
          phone: '0977888999',
          branchId: TEST_BRANCH_ID,
        }),
      });
      const createData = await createRes.json();
      const deleteMemberId = createData.data.id;

      const response = await authRequest(`/api/members/${deleteMemberId}`, {
        method: 'DELETE',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);

      // Verify the member status is SUSPENDED
      const getRes = await authRequest(`/api/members/${deleteMemberId}`, {
        method: 'GET',
        token: authToken,
      });

      const getData = await getRes.json();
      expect(getData.data.status).toBe('SUSPENDED');
    });

    it('refuses staff (front desk) and leaves the member active', async () => {
      await db.update(users).set({ role: 'staff' }).where(eq(users.id, TEST_USER_ID));
      try {
        const response = await authRequest(`/api/members/${TEST_MEMBER_ID}`, { method: 'DELETE', token: authToken });
        expect(response.status).toBe(403);
      } finally {
        await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
      }
      const [row] = await db.select({ status: members.status }).from(members).where(eq(members.id, TEST_MEMBER_ID));
      expect(row!.status).not.toBe('SUSPENDED');
    });

    it('should return 404 when deleting non-existent member', async () => {
      const response = await authRequest('/api/members/00000000-0000-4000-8000-999999999999', {
        method: 'DELETE',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });

  describe('Tenant Isolation', () => {
    it('should return 404 when getting a member from another tenant', async () => {
      const response = await authRequest(`/api/members/${TEST_MEMBER_B_ID}`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });

    it('should return 404 when deleting a member from another tenant', async () => {
      const response = await authRequest(`/api/members/${TEST_MEMBER_B_ID}`, {
        method: 'DELETE',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });

    it('should return 404 when getting contracts for a member from another tenant', async () => {
      const response = await authRequest(`/api/members/${TEST_MEMBER_B_ID}/contracts`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });

  describe('Authorization', () => {
    it('should reject unauthenticated requests with 401', async () => {
      const response = await app.request('/api/members');

      expect(response.status).toBe(401);
    });
  });
});
