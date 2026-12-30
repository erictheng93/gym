import crypto from 'crypto';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { hash } from '@node-rs/argon2';
import { and, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import app from '../src/app.js';
import { db, contracts, contractLogs, payments, members, membershipPlans, files, users, sessions, bookings, classSessions, notifications, employees, ptSessions } from '../src/db/index.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import { fileService } from '../src/services/files.js';
import { addDays, addMonths, localToday } from '../src/utils/report-dates.js';
import { closeBrowser, generateContractHtml } from '../src/services/pdf.js';
import {
  createTestFixtures, signatureBody,
  cleanupTestFixtures,
  getAuthToken,
  authRequest,
  memberAuthRequest,
  TEST_TENANT_ID,
  TEST_TENANT_B_ID,
  TEST_BRANCH_ID,
  TEST_EMPLOYEE_ID,
  TEST_MEMBER_ID,
  TEST_PLAN_ID,
  TEST_CONTRACT_ID,
  TEST_CONTRACT_B_ID,
  TEST_MEMBER_B_ID,
  TEST_CLASS_ID,
} from './helpers.js';

// =============================================================================
// TRANSFER / RENEW / EARLY RESUME / SIGNATURE AGAINST A REAL DATABASE
// =============================================================================
// docs/product-decisions.md rows 2-5. R2 is replaced by an in-memory S3 client so
// the real FileService (tenant-scoped key + files row) runs end to end.

const r2 = vi.hoisted(() => {
  process.env.R2_ACCOUNT_ID = 'test-account';
  process.env.R2_ACCESS_KEY_ID = 'test-key';
  process.env.R2_SECRET_ACCESS_KEY = 'test-secret';
  return { objects: new Map<string, Buffer>() };
});

vi.mock('@aws-sdk/client-s3', () => {
  class Command { constructor(public input: { Key: string; Body?: Buffer }) {} }
  class PutObjectCommand extends Command {}
  class GetObjectCommand extends Command {}
  class DeleteObjectCommand extends Command {}
  class S3Client {
    async send(command: Command) {
      const key = command.input.Key;
      if (command instanceof PutObjectCommand) r2.objects.set(key, Buffer.from(command.input.Body!));
      if (command instanceof DeleteObjectCommand) r2.objects.delete(key);
      if (command instanceof GetObjectCommand) {
        const body = r2.objects.get(key);
        if (!body) throw new Error('NoSuchKey');
        return { Body: { transformToByteArray: async () => new Uint8Array(body) } };
      }
      return {};
    }
  }
  return { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand };
});

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: async (_client: unknown, command: { input: { Key: string } }) => `https://r2.test/${command.input.Key}?signed=1`,
}));

// Lets one test make the last step of the transfer transaction throw.
const failRecalculate = vi.hoisted(() => ({ on: false }));
vi.mock('../src/services/contract-payment.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/contract-payment.js')>();
  return {
    ...actual,
    recalculateContractPayment: async (...args: Parameters<typeof actual.recalculateContractPayment>) => {
      if (failRecalculate.on) throw new Error('injected failure at the end of the transfer');
      return actual.recalculateContractPayment(...args);
    },
  };
});

// 1x1 PNG
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PNG_DATA_URL = `data:image/png;base64,${PNG_BASE64}`;

const TRANSFER_TIME_PLAN_ID = crypto.randomUUID();
const TRANSFER_COUNT_PLAN_ID = crypto.randomUUID();
const RECIPIENT_ID = crypto.randomUUID();
const BANNED_ID = crypto.randomUUID();
const MANAGER_ID = crypto.randomUUID();
const STAFF_ID = crypto.randomUUID();
const PASSWORD = 'PlanTest123!';

const today = localToday;
const renewalStart = addMonths(today().slice(0, 7) + '-01', 4);
const futureEnd = addDays(renewalStart, -1);

type Status = 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'EXPIRED' | 'CANCELLED';

async function createContract(opts: {
  status?: Status; planId?: string; memberId?: string; endDate?: string; remainingCounts?: number | null; signed?: boolean;
} = {}) {
  const id = crypto.randomUUID();
  await db.insert(contracts).values({
    id,
    contractNo: `TR${id.slice(0, 8)}`,
    memberId: opts.memberId ?? TEST_MEMBER_ID,
    planId: opts.planId ?? TRANSFER_TIME_PLAN_ID,
    branchId: TEST_BRANCH_ID,
    tenantId: TEST_TENANT_ID,
    startDate: addDays(today(), -30),
    originalEndDate: opts.endDate ?? futureEnd,
    endDate: opts.endDate ?? futureEnd,
    status: opts.status ?? 'ACTIVE',
    soldCounts: opts.planId === TRANSFER_COUNT_PLAN_ID ? 10 : null,
    remainingCounts: opts.remainingCounts ?? null,
    totalAmount: '3000',
    paidAmount: '3000',
    paymentStatus: 'PAID',
    digitalSignature: opts.signed ? crypto.randomUUID() : null,
  });
  return id;
}

const getContract = async (id: string) => (await db.select().from(contracts).where(eq(contracts.id, id)))[0]!;
const logsOf = (contractId: string) => db.select().from(contractLogs).where(eq(contractLogs.contractId, contractId));
const paymentsOf = (contractId: string) => db.select().from(payments).where(eq(payments.contractId, contractId));
const transferredFrom = (id: string) => db.select().from(contracts).where(eq(contracts.transferredFromContractId, id));

async function createUser(id: string, email: string, role: 'staff' | 'manager') {
  await db.insert(users).values({
    id, email, passwordHash: await hash(PASSWORD), role, employeeId: TEST_EMPLOYEE_ID, tenantId: TEST_TENANT_ID, isActive: true, emailVerified: true,
  });
  const res = await app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const data = await res.json();
  if (!data.success) throw new Error(`login failed: ${JSON.stringify(data)}`);
  return data.data.token as string;
}

describe('Contract transfer / renew / early resume / signature (real DB)', () => {
  let adminToken: string;
  let managerToken: string;
  let staffToken: string;

  const post = (path: string, body?: unknown, token = adminToken) => authRequest(path, {
    method: 'POST',
    token,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  beforeAll(async () => {
    await createTestFixtures();
    adminToken = await getAuthToken();
    managerToken = await createUser(MANAGER_ID, 'pn-manager@gym-nexus.test', 'manager');
    staffToken = await createUser(STAFF_ID, 'pn-staff@gym-nexus.test', 'staff');

    await db.insert(membershipPlans).values([
      {
        id: TRANSFER_TIME_PLAN_ID, name: '季卡（可轉讓）', code: 'PNT3', planType: 'TIME_BASED', durationMonths: 3,
        price: '4500', allowPause: true, allowTransfer: true, tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID,
      },
      {
        id: TRANSFER_COUNT_PLAN_ID, name: '10 堂（可轉讓）', code: 'PNC10', planType: 'COUNT_BASED', classCounts: 10,
        price: '8000', allowPause: true, allowTransfer: true, tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID,
      },
    ]);
    const joinDate = today();
    await db.insert(members).values([
      { id: RECIPIENT_ID, fullName: '受讓會員', phone: '0911000001', memberCode: `PNR${RECIPIENT_ID.slice(0, 6)}`, branchId: TEST_BRANCH_ID, status: 'EXPIRED', joinDate, tenantId: TEST_TENANT_ID },
      { id: BANNED_ID, fullName: '停權會員', phone: '0911000002', memberCode: `PNB${BANNED_ID.slice(0, 6)}`, branchId: TEST_BRANCH_ID, status: 'BANNED', joinDate, tenantId: TEST_TENANT_ID },
    ]);
  });

  afterEach(async () => {
    failRecalculate.on = false;
    const extraContracts = db.select({ id: contracts.id }).from(contracts)
      .where(and(eq(contracts.tenantId, TEST_TENANT_ID), ne(contracts.id, TEST_CONTRACT_ID)));
    await db.delete(payments).where(inArray(payments.contractId, extraContracts));
    await db.delete(contractLogs).where(inArray(contractLogs.contractId, extraContracts));
    await db.delete(contracts).where(and(eq(contracts.tenantId, TEST_TENANT_ID), isNotNull(contracts.transferredFromContractId)));
    await db.delete(contracts).where(and(eq(contracts.tenantId, TEST_TENANT_ID), ne(contracts.id, TEST_CONTRACT_ID)));
    await db.update(members).set({ status: 'EXPIRED' }).where(eq(members.id, RECIPIENT_ID));
    await db.update(membershipPlans).set({ price: '4500' }).where(eq(membershipPlans.id, TRANSFER_TIME_PLAN_ID));
  });

  afterAll(async () => {
    await closeBrowser();
    const tenantContracts = db.select({ id: contracts.id }).from(contracts).where(eq(contracts.tenantId, TEST_TENANT_ID));
    await db.delete(payments).where(inArray(payments.contractId, tenantContracts));
    await db.delete(contractLogs).where(inArray(contractLogs.contractId, tenantContracts));
    await db.delete(files).where(inArray(files.tenantId, [TEST_TENANT_ID, TEST_TENANT_B_ID]));
    await db.delete(sessions).where(inArray(sessions.userId, [MANAGER_ID, STAFF_ID]));
    await cleanupTestFixtures();
  });

  // ---------------------------------------------------------------------------
  describe('POST /api/contracts/:id/transfer (decision 2)', () => {
    it('leaves drafts inactive and cancels even override bookings on transfer of the last contract', async () => {
      const [owner] = await db.insert(members).values({ fullName: '轉讓測試', phone: '0911000099',
        memberCode: 'TRANSFER-ONLY', branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, status: 'INACTIVE', joinDate: today() }).returning();
      const status = async () => (await db.select().from(members).where(eq(members.id, owner.id)))[0].status;
      let sessionId: string | undefined;
      try {
        const draft = await createContract({ memberId: owner.id, status: 'DRAFT' });
        expect((await post('/api/contracts/' + draft + '/cancel', { reason: '測試' }, managerToken)).status).toBe(200);
        expect(await status()).toBe('INACTIVE');
        const id = await createContract({ memberId: owner.id });
        await db.update(members).set({ status: 'ACTIVE' }).where(eq(members.id, owner.id));
        const [session] = await db.insert(classSessions).values({ classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID,
          sessionDate: addDays(today(), 9), startTime: '08:00', endTime: '09:00', maxCapacity: 1, currentCount: 1 }).returning();
        sessionId = session.id;
        const [booking] = await db.insert(bookings).values({ memberId: owner.id, sessionId: session.id,
          bookingStatus: 'CONFIRMED', overrideReason: '體驗' }).returning();
        expect((await post('/api/contracts/' + id + '/transfer', { toMemberId: TEST_MEMBER_ID }, managerToken)).status).toBe(201);
        expect(await status()).toBe('EXPIRED');
        expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0].bookingStatus).toBe('CANCELLED');
      } finally {
        if (sessionId) {
          await db.delete(bookings).where(eq(bookings.sessionId, sessionId));
          await db.delete(classSessions).where(eq(classSessions.id, sessionId));
        }
      }
    });

    it.each([4, 0])('transfers exactly the %i remaining lessons and preserves the original sale', async remainingCounts => {
      const id = await createContract({ planId: TRANSFER_COUNT_PLAN_ID, remainingCounts });
      const res = await post(`/api/contracts/${id}/transfer`, { toMemberId: RECIPIENT_ID });
      expect(res.status).toBe(201);
      const { data } = await res.json();
      expect(data.contract).toMatchObject({ soldCounts: remainingCounts, remainingCounts, endDate: futureEnd });
      expect((await getContract(id)).soldCounts).toBe(10);
    });

    it('moves the contract to the recipient in one transaction: TRANSFERRED original, new contract, both logs, fee on the new contract', async () => {
      const id = await createContract({ planId: TRANSFER_COUNT_PLAN_ID, remainingCounts: 7 });

      const res = await post(`/api/contracts/${id}/transfer`, {
        toMemberId: RECIPIENT_ID, fee: 300, paymentMethod: 'CASH', reason: '會員出國',
      }, managerToken);

      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.data.original.status).toBe('TRANSFERRED');

      expect((await getContract(id)).status).toBe('TRANSFERRED');
      const [created] = await transferredFrom(id);
      expect(created).toMatchObject({
        id: body.data.contract.id,
        memberId: RECIPIENT_ID,
        planId: TRANSFER_COUNT_PLAN_ID,
        branchId: TEST_BRANCH_ID,
        status: 'ACTIVE',
        startDate: today(),
        endDate: futureEnd,
        originalEndDate: futureEnd,
        remainingCounts: 7,
        totalAmount: '0.00',
        paidAmount: '300.00',
        paymentStatus: 'PAID',
        tenantId: TEST_TENANT_ID,
      });

      for (const contractId of [id, created!.id]) {
        const logs = await logsOf(contractId);
        expect(logs).toHaveLength(1);
        expect(logs[0]).toMatchObject({
          logType: 'TRANSFER', originalMemberId: TEST_MEMBER_ID, targetMemberId: RECIPIENT_ID, reason: '會員出國', tenantId: TEST_TENANT_ID,
        });
      }

      expect(await paymentsOf(id)).toHaveLength(0);
      const fees = await paymentsOf(created!.id);
      expect(fees).toHaveLength(1);
      expect(fees[0]).toMatchObject({ amount: '300.00', type: 'INCOME', status: 'COMPLETED', paymentMethod: 'CASH', memberId: RECIPIENT_ID });

      const [recipient] = await db.select().from(members).where(eq(members.id, RECIPIENT_ID));
      expect(recipient!.status).toBe('ACTIVE');
    });

    it("cancels the original member's open bookings and promotes the waitlist they were blocking", async () => {
      const id = await createContract({ status: 'ACTIVE' });
      const waiterId = crypto.randomUUID();
      await db.insert(members).values({ id: waiterId, fullName: '候補會員', phone: '0911000003', memberCode: `PNW${waiterId.slice(0, 6)}`,
        branchId: TEST_BRANCH_ID, status: 'ACTIVE', joinDate: today(), tenantId: TEST_TENANT_ID });
      const waiterContract = await createContract({ status: 'ACTIVE', memberId: waiterId });
      const sessionDate = addDays(today(), 7);
      // Both sessions are full: the original member holds the seat in one and waits in the other.
      const [held, waited] = await db.insert(classSessions).values(['10:00', '12:00'].map(startTime => ({
        classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate, startTime, endTime: '13:00',
        maxCapacity: 1, currentCount: 1, waitlistCount: 1,
      }))).returning();
      const created = await db.insert(bookings).values([
        { sessionId: held!.id, memberId: TEST_MEMBER_ID, contractId: id, bookingStatus: 'CONFIRMED' as const },
        { sessionId: held!.id, memberId: waiterId, contractId: waiterContract, bookingStatus: 'WAITLIST' as const, waitlistPosition: 1 },
        { sessionId: waited!.id, memberId: waiterId, contractId: waiterContract, bookingStatus: 'CONFIRMED' as const },
        { sessionId: waited!.id, memberId: TEST_MEMBER_ID, contractId: id, bookingStatus: 'WAITLIST' as const, waitlistPosition: 1 },
      ]).returning();
      const statusOf = async (i: number) => (await db.select().from(bookings).where(eq(bookings.id, created[i]!.id)))[0]!;
      const countsOf = async (sessionId: string) => (await db.select().from(classSessions).where(eq(classSessions.id, sessionId)))[0]!;

      try {
        expect((await post(`/api/contracts/${id}/transfer`, { toMemberId: RECIPIENT_ID }, managerToken)).status).toBe(201);

        expect(await statusOf(0)).toMatchObject({ bookingStatus: 'CANCELLED', cancelReason: '合約已轉讓' });
        expect(await statusOf(3)).toMatchObject({ bookingStatus: 'CANCELLED', cancelReason: '合約已轉讓' });
        expect((await statusOf(1)).bookingStatus).toBe('CONFIRMED');
        expect(await countsOf(held!.id)).toMatchObject({ currentCount: 1, waitlistCount: 0 });
        expect(await countsOf(waited!.id)).toMatchObject({ currentCount: 1, waitlistCount: 0 });

        // The original member is told about each cancelled booking, so they do not turn up for it.
        const notices = await db.select().from(notifications)
          .where(inArray(notifications.referenceId, [created[0]!.id, created[3]!.id]));
        expect(notices).toHaveLength(2);
        expect(notices.every(n => n.targetMemberId === TEST_MEMBER_ID && n.message?.includes('已轉讓'))).toBe(true);
        // ...and the promoted waitlister is told their booking is now confirmed.
        const [promotedNotice] = await db.select().from(notifications).where(eq(notifications.referenceId, created[1]!.id));
        expect(promotedNotice).toMatchObject({ targetMemberId: waiterId, notificationType: 'waitlist_promoted' });
      } finally {
        await db.delete(notifications).where(inArray(notifications.referenceId, created.map(b => b.id)));
        await db.delete(bookings).where(inArray(bookings.sessionId, [held!.id, waited!.id]));
        await db.delete(classSessions).where(inArray(classSessions.id, [held!.id, waited!.id]));
      }
    });

    // Deadlock guard: member M waits in S1 on contract B and in S2 on contract C. Cancelling the
    // original member's S1 seat promotes the waitlist, which share-locks M until commit. If the
    // transfer only locked C later (S2's promotion), a resume of C (locks C, then updates M) could
    // deadlock with it. The transfer must lock C before it takes any member lock.
    it('locks every waitlisted contract before any promotion takes a member lock', async () => {
      const id = await createContract({ status: 'ACTIVE' });
      const waiterId = crypto.randomUUID();
      await db.insert(members).values({ id: waiterId, fullName: '雙候補會員', phone: '0911000004', memberCode: `PDL${waiterId.slice(0, 6)}`,
        branchId: TEST_BRANCH_ID, status: 'ACTIVE', joinDate: today(), tenantId: TEST_TENANT_ID });
      const contractB = await createContract({ status: 'ACTIVE', memberId: waiterId });
      const contractC = await createContract({ status: 'PAUSED', memberId: waiterId });
      const sessionDate = addDays(today(), 7);
      const [s1, s2] = await db.insert(classSessions).values(['10:00', '12:00'].map(startTime => ({
        classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate, startTime, endTime: '13:00',
        maxCapacity: 1, currentCount: 1, waitlistCount: 1,
      }))).returning();
      // the transfer cancels CONFIRMED bookings in id order: S1's first
      const [first, second] = [crypto.randomUUID(), crypto.randomUUID()].sort();
      const created = await db.insert(bookings).values([
        { id: first, sessionId: s1!.id, memberId: TEST_MEMBER_ID, contractId: id, bookingStatus: 'CONFIRMED' as const },
        { id: second, sessionId: s2!.id, memberId: TEST_MEMBER_ID, contractId: id, bookingStatus: 'CONFIRMED' as const },
        { sessionId: s1!.id, memberId: waiterId, contractId: contractB, bookingStatus: 'WAITLIST' as const, waitlistPosition: 1 },
        { sessionId: s2!.id, memberId: waiterId, contractId: contractC, bookingStatus: 'WAITLIST' as const, waitlistPosition: 1 },
      ]).returning();

      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      let holding!: () => void;
      const held = new Promise<void>(resolve => { holding = resolve; });
      // stands in for a concurrent resume of C that has locked C and is about to update M
      const blocker = db.transaction(async (tx) => {
        await tx.select({ id: contracts.id }).from(contracts).where(eq(contracts.id, contractC)).for('update');
        holding();
        await gate;
      });
      try {
        await held;
        const transfer = post(`/api/contracts/${id}/transfer`, { toMemberId: RECIPIENT_ID }, managerToken);
        // wait until the transfer is parked on C's row lock
        for (let i = 0; ; i++) {
          const [{ waiting }] = await db.execute<{ waiting: number }>(sql`select count(*)::int as waiting from pg_locks where not granted`);
          if (waiting > 0) break;
          if (i > 200) throw new Error('transfer never blocked on contract C');
          await new Promise(r => setTimeout(r, 25));
        }
        // the transfer holds no lock on M yet, so the resume could proceed: no deadlock cycle
        await expect(db.execute(sql`select id from members where id = ${waiterId} for update nowait`)).resolves.toBeDefined();
        release();
        await blocker;
        expect((await transfer).status).toBe(201);
      } finally {
        release();
        await blocker.catch(() => {});
        await db.delete(notifications).where(inArray(notifications.referenceId, created.map(b => b.id)));
        await db.delete(bookings).where(inArray(bookings.sessionId, [s1!.id, s2!.id]));
        await db.delete(classSessions).where(inArray(classSessions.id, [s1!.id, s2!.id]));
      }
    });

    // PT attendance locks its session and then the contract, also for lessons that already ended.
    it('takes an ended but unmarked PT session before the contract', async () => {
      const id = await createContract({ status: 'ACTIVE' });
      const [session] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate: addDays(today(), 7), startTime: '10:00', endTime: '11:00',
        maxCapacity: 5, currentCount: 1,
      }).returning();
      const [booking] = await db.insert(bookings).values({ sessionId: session!.id, memberId: TEST_MEMBER_ID, contractId: id,
        bookingStatus: 'CONFIRMED' as const }).returning();
      const [pt] = await db.insert(ptSessions).values({ tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_EMPLOYEE_ID,
        memberId: TEST_MEMBER_ID, contractId: id, sessionDate: addDays(today(), -1), startTime: '10:00', endTime: '11:00', bookedBy: 'COACH' }).returning();
      let transfer!: Promise<Response>;
      try {
        await db.transaction(async tx => {
          const [holder] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid from pt_sessions where id = ${pt!.id} for no key update`);
          transfer = post(`/api/contracts/${id}/transfer`, { toMemberId: RECIPIENT_ID }, managerToken);
          await vi.waitFor(async () => {
            const [waiter] = await db.execute(sql`select pid from pg_locks where not granted and ${holder!.pid}::int = any(pg_blocking_pids(pid))`);
            expect(waiter).toBeDefined();
          }, { timeout: 5000 });
          await tx.execute(sql`select id from contracts where id = ${id} for no key update nowait`);
        });
        expect((await transfer).status).toBe(409);
      } finally {
        await Promise.allSettled([transfer]);
        await db.delete(ptSessions).where(eq(ptSessions.id, pt!.id));
        await db.delete(bookings).where(eq(bookings.id, booking!.id));
        await db.delete(classSessions).where(eq(classSessions.id, session!.id));
      }
    });

    it('refuses while a started session today is not marked yet, then leaves the settled booking untouched', async () => {
      const id = await createContract({ status: 'ACTIVE' });
      const [started] = await db.insert(classSessions).values({
        classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID, sessionDate: localToday(), startTime: '00:00', endTime: '00:30',
        maxCapacity: 5, currentCount: 1,
      }).returning();
      const [booking] = await db.insert(bookings).values({ sessionId: started!.id, memberId: TEST_MEMBER_ID, contractId: id,
        bookingStatus: 'CONFIRMED' as const }).returning();
      try {
        // attendance can only deduct from an ACTIVE contract, so the transfer waits for it
        expect((await post(`/api/contracts/${id}/transfer`, { toMemberId: RECIPIENT_ID }, managerToken)).status).toBe(409);
        const [blocked] = await db.select().from(contracts).where(eq(contracts.id, id));
        expect(blocked!.status).toBe('ACTIVE');

        await db.update(bookings).set({ bookingStatus: 'ATTENDED' }).where(eq(bookings.id, booking!.id));
        expect((await post(`/api/contracts/${id}/transfer`, { toMemberId: RECIPIENT_ID }, managerToken)).status).toBe(201);
        const [after] = await db.select().from(bookings).where(eq(bookings.id, booking!.id));
        expect(after!.bookingStatus).toBe('ATTENDED');
      } finally {
        await db.delete(notifications).where(eq(notifications.referenceId, booking!.id));
        await db.delete(bookings).where(eq(bookings.sessionId, started!.id));
        await db.delete(classSessions).where(eq(classSessions.id, started!.id));
      }
    });

    it("refuses while yesterday's class can still be marked, then hands over what is left", async () => {
      const id = await createContract({ planId: TRANSFER_COUNT_PLAN_ID, remainingCounts: 10 });
      const [started] = await db.insert(classSessions).values({ classId: TEST_CLASS_ID, branchId: TEST_BRANCH_ID,
        sessionDate: addDays(localToday(), -1), startTime: '23:00', endTime: '23:59', maxCapacity: 5, currentCount: 1 }).returning();
      const [booking] = await db.insert(bookings).values({ sessionId: started!.id, memberId: TEST_MEMBER_ID, contractId: id,
        bookingStatus: 'CONFIRMED' }).returning();
      try {
        expect((await post(`/api/contracts/${id}/transfer`, { toMemberId: RECIPIENT_ID }, managerToken)).status).toBe(409);
        expect((await post(`/api/bookings/${booking!.id}/attend`, { attended: true }, managerToken)).status).toBe(200);
        const res = await post(`/api/contracts/${id}/transfer`, { toMemberId: RECIPIENT_ID }, managerToken);
        expect(res.status).toBe(201);
        expect((await res.json()).data.contract).toMatchObject({ soldCounts: 9, remainingCounts: 9 });
      } finally {
        await db.delete(notifications).where(eq(notifications.referenceId, booking!.id));
        await db.delete(bookings).where(eq(bookings.sessionId, started!.id));
        await db.delete(classSessions).where(eq(classSessions.id, started!.id));
      }
    });

    describe('PT sessions booked against the contract', () => {
      const addPt = async (contractId: string, sessionDate: string, startTime: string) => {
        const [coach] = await db.select().from(employees).where(eq(employees.id, TEST_EMPLOYEE_ID));
        const coachId = crypto.randomUUID();
        await db.insert(employees).values({ ...coach!, id: coachId, employeeCode: `PC${coachId.slice(0, 6)}`, email: null, userId: null });
        const [pt] = await db.insert(ptSessions).values({ tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId, memberId: TEST_MEMBER_ID,
          contractId, sessionDate, startTime, endTime: '23:59', bookedBy: 'MEMBER' }).returning();
        return pt!;
      };
      const cleanup = async (pt: { id: string; coachId: string }) => {
        await db.delete(notifications).where(eq(notifications.referenceId, pt.id));
        await db.delete(ptSessions).where(eq(ptSessions.id, pt.id));
        await db.delete(employees).where(eq(employees.id, pt.coachId));
      };

      it('refuses while a started BOOKED PT session is not marked yet', async () => {
        const id = await createContract({ status: 'ACTIVE' });
        const pt = await addPt(id, today(), '00:00');
        try {
          const res = await post(`/api/contracts/${id}/transfer`, { toMemberId: RECIPIENT_ID }, managerToken);
          expect(res.status).toBe(409);
          expect((await res.json()).error).toBe('合約尚有已開課但未點名的預約，請先完成點名再轉讓');
          expect((await getContract(id)).status).toBe('ACTIVE');
        } finally { await cleanup(pt); }
      });

      it('cancels future BOOKED PT sessions and notifies the member and the coach', async () => {
        const id = await createContract({ status: 'ACTIVE' });
        const pt = await addPt(id, addDays(today(), 3), '10:00');
        try {
          expect((await post(`/api/contracts/${id}/transfer`, { toMemberId: RECIPIENT_ID }, managerToken)).status).toBe(201);
          const [after] = await db.select().from(ptSessions).where(eq(ptSessions.id, pt.id));
          expect(after).toMatchObject({ status: 'CANCELLED', cancelReason: '合約已轉讓', cancelledByType: 'STAFF' });
          const notices = await db.select().from(notifications).where(eq(notifications.referenceId, pt.id));
          expect(notices.map(n => n.notificationType)).toEqual(['pt_cancelled', 'pt_cancelled']);
          expect(notices.map(n => n.targetMemberId ?? n.targetEmployeeId).sort()).toEqual([TEST_MEMBER_ID, pt.coachId].sort());
        } finally { await cleanup(pt); }
      });
    });

    it('records no payment without a fee, and the 0-amount contract reads PAID', async () => {
      const id = await createContract();
      const res = await post(`/api/contracts/${id}/transfer`, { toMemberId: RECIPIENT_ID });
      expect(res.status).toBe(201);
      const [created] = await transferredFrom(id);
      expect(created).toMatchObject({ soldCounts: null, remainingCounts: null, totalAmount: '0.00', paymentStatus: 'PAID', endDate: futureEnd });
      expect(await paymentsOf(created!.id)).toHaveLength(0);
    });

    it("refunding the transfer fee leaves the recipient's contract active", async () => {
      const id = await createContract();
      expect((await post(`/api/contracts/${id}/transfer`, {
        toMemberId: RECIPIENT_ID, fee: 500, paymentMethod: 'CASH',
      })).status).toBe(201);
      const [created] = await transferredFrom(id);
      expect((await post('/api/payments', {
        memberId: RECIPIENT_ID, contractId: created!.id, branchId: TEST_BRANCH_ID, amount: 500,
        paymentMethod: 'CASH', paymentDate: today(), paymentType: 'REFUND',
      })).status).toBe(201);
      expect(await getContract(created!.id)).toMatchObject({ status: 'ACTIVE', paymentStatus: 'PAID' });
    });

    it('is manager and above only: staff get 403 and nothing changes', async () => {
      const id = await createContract();
      const res = await post(`/api/contracts/${id}/transfer`, { toMemberId: RECIPIENT_ID }, staffToken);
      expect(res.status).toBe(403);
      expect((await getContract(id)).status).toBe('ACTIVE');
      expect(await transferredFrom(id)).toHaveLength(0);
    });

    it.each([
      ['a plan that does not allow transfer', { planId: TEST_PLAN_ID }, RECIPIENT_ID, '不允許轉讓'],
      ['a PAUSED contract', { status: 'PAUSED' as const }, RECIPIENT_ID, '有效狀態'],
      ['a DRAFT contract', { status: 'DRAFT' as const }, RECIPIENT_ID, '有效狀態'],
      ['a contract past its end date', { endDate: addDays(today(), -10) }, RECIPIENT_ID, '到期'],
      ['the same member', {}, TEST_MEMBER_ID, '原會員'],
      ['a BANNED recipient', {}, BANNED_ID, '受讓會員狀態'],
    ])('rejects %s with 400 and changes nothing', async (_name, opts, toMemberId, error) => {
      const id = await createContract(opts);
      const before = await getContract(id);

      const res = await post(`/api/contracts/${id}/transfer`, { toMemberId });

      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain(error);
      expect((await getContract(id)).status).toBe(before.status);
      expect(await transferredFrom(id)).toHaveLength(0);
      expect(await logsOf(id)).toHaveLength(0);
    });

    it('refuses a contract that still has money owing', async () => {
      const id = await createContract();
      await db.update(contracts).set({ paidAmount: '1800', paymentStatus: 'PARTIAL' }).where(eq(contracts.id, id));
      const res = await post(`/api/contracts/${id}/transfer`, { toMemberId: RECIPIENT_ID });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain('NT$ 1,200');
      expect((await getContract(id)).status).toBe('ACTIVE');
      expect(await transferredFrom(id)).toHaveLength(0);
    });

    it('requires a payment method when a fee is given', async () => {
      const id = await createContract();
      const res = await post(`/api/contracts/${id}/transfer`, { toMemberId: RECIPIENT_ID, fee: 100 });
      expect(res.status).toBe(400);
      expect((await getContract(id)).status).toBe('ACTIVE');
    });

    it('404s another tenant\'s contract, and a recipient from another tenant', async () => {
      const other = await post(`/api/contracts/${TEST_CONTRACT_B_ID}/transfer`, { toMemberId: RECIPIENT_ID });
      expect(other.status).toBe(404);
      expect((await getContract(TEST_CONTRACT_B_ID)).status).toBe('ACTIVE');

      const id = await createContract();
      const res = await post(`/api/contracts/${id}/transfer`, { toMemberId: TEST_MEMBER_B_ID });
      expect(res.status).toBe(404);
      expect((await res.json()).error).toContain('受讓會員');
      expect((await getContract(id)).status).toBe('ACTIVE');
    });

    it('rolls back the status change, the new contract, both logs and the fee when the last step fails', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const id = await createContract({ planId: TRANSFER_COUNT_PLAN_ID, remainingCounts: 4 });
      failRecalculate.on = true;

      const res = await post(`/api/contracts/${id}/transfer`, { toMemberId: RECIPIENT_ID, fee: 500, paymentMethod: 'CASH' });

      expect(res.status).toBe(500);
      expect((await getContract(id)).status).toBe('ACTIVE');
      expect(await transferredFrom(id)).toHaveLength(0);
      expect(await logsOf(id)).toHaveLength(0);
      const fees = await db.select().from(payments).where(and(eq(payments.memberId, RECIPIENT_ID), eq(payments.amount, '500.00')));
      expect(fees).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------------------------
  describe('POST /api/contracts/:id/renew (decision 3)', () => {
    it('TIME_BASED: DRAFT at the current plan price, from the day after the old end date, old contract untouched', async () => {
      const id = await createContract({ planId: TRANSFER_TIME_PLAN_ID, endDate: futureEnd });
      await db.update(membershipPlans).set({ price: '4800' }).where(eq(membershipPlans.id, TRANSFER_TIME_PLAN_ID));
      const before = await getContract(id);

      const res = await post(`/api/contracts/${id}/renew`, undefined, staffToken);

      expect(res.status).toBe(201);
      const { data } = await res.json();
      expect(data).toMatchObject({
        memberId: TEST_MEMBER_ID,
        planId: TRANSFER_TIME_PLAN_ID,
        status: 'DRAFT',
        startDate: renewalStart,
        endDate: addMonths(renewalStart, 3),
        originalEndDate: addMonths(renewalStart, 3),
        remainingCounts: null,
        totalAmount: '4800.00',
        paymentStatus: 'UNPAID',
        digitalSignature: null,
      });
      expect(await getContract(id)).toEqual(before);
      expect(await logsOf(id)).toHaveLength(0);
      const logs = await logsOf(data.id);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ logType: 'RENEWAL', reason: `續約自合約 ${before.contractNo}` });
    });

    it('renews at the current count and validity without changing the old sale', async () => {
      const id = await createContract({ planId: TRANSFER_COUNT_PLAN_ID, endDate: futureEnd, remainingCounts: 2 });
      const plan = eq(membershipPlans.id, TRANSFER_COUNT_PLAN_ID);
      await db.update(membershipPlans).set({ classCounts: 20, daysPerCount: 10 }).where(plan);
      try {
        const res = await post(`/api/contracts/${id}/renew`);
        expect(res.status).toBe(201);
        const { data } = await res.json();
        const endDate = addDays(renewalStart, 200);
        expect(data).toMatchObject({ status: 'DRAFT', startDate: renewalStart, endDate, originalEndDate: endDate,
          soldCounts: 20, remainingCounts: 20, totalAmount: '8000.00' });
        expect(await getContract(id)).toMatchObject({ soldCounts: 10, remainingCounts: 2, endDate: futureEnd });
      } finally {
        await db.update(membershipPlans).set({ classCounts: 10, daysPerCount: 7 }).where(plan);
      }
    });

    it('starts today when the old contract has expired', async () => {
      const id = await createContract({ planId: TRANSFER_COUNT_PLAN_ID, status: 'EXPIRED', endDate: addDays(today(), -10) });
      const res = await post(`/api/contracts/${id}/renew`);
      expect(res.status).toBe(201);
      const { data } = await res.json();
      expect(data.startDate).toBe(today());
      expect((await getContract(id)).status).toBe('EXPIRED');
    });

    it('returns 409 with the existing draft instead of creating a second one', async () => {
      const id = await createContract({ planId: TRANSFER_COUNT_PLAN_ID, endDate: futureEnd });
      const first = await (await post(`/api/contracts/${id}/renew`)).json();
      const second = await post(`/api/contracts/${id}/renew`);
      expect(second.status).toBe(409);
      expect((await second.json()).data.id).toBe(first.data.id);
    });

    it('returns 409 when renewing a 0-credit contract again on a later day while its earlier renewal draft is still DRAFT', async () => {
      const id = await createContract({ planId: TRANSFER_COUNT_PLAN_ID, endDate: futureEnd, remainingCounts: 0 });
      const first = await (await post(`/api/contracts/${id}/renew`)).json();
      // Simulate the draft having been created yesterday with yesterday's startDate
      await db.update(contracts).set({ startDate: addDays(today(), -1) }).where(eq(contracts.id, first.data.id));

      const second = await post(`/api/contracts/${id}/renew`);
      expect(second.status).toBe(409);
      expect((await second.json()).data.id).toBe(first.data.id);
    });

    it.each(['DRAFT', 'PAUSED', 'CANCELLED'] as const)('rejects a %s contract with 400', async (status) => {
      const id = await createContract({ status });
      const res = await post(`/api/contracts/${id}/renew`);
      expect(res.status).toBe(400);
    });

    it('rejects a deactivated plan with 400', async () => {
      const planId = crypto.randomUUID();
      await db.insert(membershipPlans).values({
        id: planId, name: '停售方案', code: 'PNOFF', planType: 'TIME_BASED', durationMonths: 1, price: '1000',
        isActive: false, tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID,
      });
      const id = await createContract({ planId });
      const res = await post(`/api/contracts/${id}/renew`);
      expect(res.status).toBe(400);
    });

    it('404s another tenant\'s contract', async () => {
      const res = await post(`/api/contracts/${TEST_CONTRACT_B_ID}/renew`);
      expect(res.status).toBe(404);
    });
  });

  // ---------------------------------------------------------------------------
  describe('POST /api/contracts/:id/resume (decision 4: early resume)', () => {
    const E = futureEnd;
    const pause = (id: string, startOffset: number, endOffset: number) =>
      post(`/api/contracts/${id}/pause`, { startDate: addDays(today(), startOffset), endDate: addDays(today(), endOffset) });

    it('shortens the extension to the days actually paused and logs them', async () => {
      const id = await createContract({ endDate: E });
      expect((await pause(id, -3, 7)).status).toBe(200);
      expect((await getContract(id)).endDate).toBe(addDays(E, 10));

      const res = await post(`/api/contracts/${id}/resume`);

      expect(res.status).toBe(200);
      expect((await res.json()).data.endDate).toBe(addDays(E, 3));
      const contract = await getContract(id);
      expect(contract).toMatchObject({ status: 'ACTIVE', endDate: addDays(E, 3) });
      const resume = (await logsOf(id)).find(l => l.logType === 'RESUME');
      expect(resume).toMatchObject({ daysAffected: 3 });
    });

    it('keeps the full planned extension when resumed on or after the planned end', async () => {
      const id = await createContract({ endDate: E });
      await pause(id, -12, -2);
      await post(`/api/contracts/${id}/resume`);
      expect((await getContract(id)).endDate).toBe(addDays(E, 10));
      expect((await logsOf(id)).find(l => l.logType === 'RESUME')).toMatchObject({ daysAffected: 10 });
    });

    it('accumulates over several pauses', async () => {
      const id = await createContract({ endDate: E });
      await pause(id, -5, 5);       // planned 10, actual 5
      await post(`/api/contracts/${id}/resume`);
      expect((await getContract(id)).endDate).toBe(addDays(E, 5));
      // As if resumed a few days ago: a later pause may not reach back before that day.
      await db.update(contractLogs).set({ startDate: addDays(today(), -3) })
        .where(and(eq(contractLogs.contractId, id), eq(contractLogs.logType, 'RESUME')));

      await pause(id, -2, 8);       // planned 10, actual 2
      await post(`/api/contracts/${id}/resume`);
      expect((await getContract(id)).endDate).toBe(addDays(E, 7));
      expect((await logsOf(id)).filter(l => l.logType === 'RESUME').map(l => l.daysAffected).sort()).toEqual([2, 5]);
    });

    it('keeps an extension granted during the pause', async () => {
      const id = await createContract({ endDate: E });
      await pause(id, -3, 7);
      expect((await post(`/api/contracts/${id}/extend`, { days: 5 })).status).toBe(200);
      await post(`/api/contracts/${id}/resume`);
      expect((await getContract(id)).endDate).toBe(addDays(E, 3 + 5));
    });

    it('restores the pre-pause end date of an older pause registered ahead of time', async () => {
      const id = await createContract({ endDate: addDays(E, 5), status: 'PAUSED' });
      await db.insert(contractLogs).values({ contractId: id, logType: 'PAUSE', startDate: addDays(today(), 5), endDate: addDays(today(), 10),
        daysAffected: 5, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID });
      await post(`/api/contracts/${id}/resume`);
      expect((await getContract(id)).endDate).toBe(E);
      expect((await logsOf(id)).find(l => l.logType === 'RESUME')).toMatchObject({ daysAffected: 0 });
    });

    it('404s another tenant\'s contract', async () => {
      expect((await post(`/api/contracts/${TEST_CONTRACT_B_ID}/resume`)).status).toBe(404);
    });
  });

  // ---------------------------------------------------------------------------
  describe('POST /api/contracts/:id/signature (decision 5)', () => {
    const sign = async (id: string, image = PNG_DATA_URL, token = staffToken) =>
      post(`/api/contracts/${id}/signature`, await signatureBody(id, token, { image }), token);

    it('stores the PNG in tenant-scoped storage, points digital_signature at it, and unlocks activation', async () => {
      const id = await createContract({ status: 'DRAFT' });
      expect((await post(`/api/contracts/${id}/activate`)).status).toBe(400);

      const res = await sign(id);

      expect(res.status).toBe(200);
      const contract = await getContract(id);
      expect(contract.digitalSignature).toBeTruthy();
      expect(contract.contractPdf).toBeTruthy();
      const archive = await fileService.getContent(contract.contractPdf!, TEST_TENANT_ID);
      expect(archive?.data.subarray(0, 4).toString()).toBe('%PDF');
      expect(contract.termsAccepted).toBe(true);
      const pdfUrl = `/api/member/contracts/${id}/pdf`;
      const memberPdf = await memberAuthRequest(pdfUrl);
      expect(memberPdf.status).toBe(200);
      expect(Buffer.from(await memberPdf.arrayBuffer())).toEqual(archive!.data);
      const other = generateMemberTokens({ id: RECIPIENT_ID, memberCode: `PNR${RECIPIENT_ID.slice(0, 6)}`, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID });
      expect((await memberAuthRequest(pdfUrl, { token: other.accessToken })).status).toBe(404);
      expect((await memberAuthRequest(`/api/member/contracts/${TEST_CONTRACT_B_ID}/pdf`)).status).toBe(404);
      const rejectedDelete = await authRequest(`/api/files/${contract.contractPdf}`, { method: 'DELETE', token: adminToken });
      expect(rejectedDelete.status).toBe(409);
      const [file] = await db.select().from(files).where(eq(files.id, contract.digitalSignature!));
      expect(file).toMatchObject({ tenantId: TEST_TENANT_ID, mimeType: 'image/png', folder: 'contract-signatures', uploadedBy: STAFF_ID, localContent: null });
      const [pdfFile] = await db.select().from(files).where(eq(files.id, contract.contractPdf!));
      expect(pdfFile?.localContent).toBeNull();
      expect(file!.storageKey.startsWith(`${TEST_TENANT_ID}/contract-signatures/`)).toBe(true);
      expect(r2.objects.get(file!.storageKey)?.toString('base64')).toBe(PNG_BASE64);

      const detail = await (await authRequest(`/api/contracts/${id}`, { method: 'GET', token: adminToken })).json();
      expect(detail.data.signatureUrl).toBe(`https://r2.test/${file!.storageKey}?signed=1`);

      expect((await post(`/api/contracts/${id}/activate`)).status).toBe(200);
    });

    it('refuses to delete a referenced signature through the generic files API', async () => {
      const id = await createContract({ status: 'ACTIVE' });
      expect((await sign(id)).status).toBe(200);
      const signatureId = (await getContract(id)).digitalSignature!;
      const [file] = await db.select().from(files).where(eq(files.id, signatureId));

      const res = await authRequest(`/api/files/${signatureId}`, { method: 'DELETE', token: adminToken });

      expect(res.status).toBe(409);
      expect(await db.select().from(files).where(eq(files.id, signatureId))).toHaveLength(1);
      expect(r2.objects.has(file!.storageKey)).toBe(true);
    });

    it('requires both signatures', async () => {
      const id = await createContract({ status: 'DRAFT' });
      const path = `/api/contracts/${id}/signature`;
      expect((await post(path, await signatureBody(id, staffToken, { representativeImage: undefined }), staffToken)).status).toBe(400);
      expect((await post(path, await signatureBody(id, staffToken, { image: undefined }), staffToken)).status).toBe(400);
    });

    it('lets a DRAFT be re-signed', async () => {
      const id = await createContract({ status: 'DRAFT' });
      await sign(id);
      const first = (await getContract(id)).digitalSignature;
      expect((await sign(id)).status).toBe(200);
      expect((await getContract(id)).digitalSignature).not.toBe(first);
    });

    it('signs an unsigned ACTIVE contract once, never overwrites it, and removes the rejected upload', async () => {
      const id = await createContract({ status: 'ACTIVE' });
      expect((await sign(id)).status).toBe(200);
      const signatureId = (await getContract(id)).digitalSignature;
      const filesBefore = await db.select().from(files).where(eq(files.tenantId, TEST_TENANT_ID));

      const res = await sign(id);

      expect(res.status).toBe(400);
      expect((await getContract(id)).digitalSignature).toBe(signatureId);
      expect(await db.select().from(files).where(eq(files.tenantId, TEST_TENANT_ID))).toHaveLength(filesBefore.length);
    });

    it.each([
      ['not a data URL', 'https://evil.test/a.png'],
      ['truncated PNG', `data:image/png;base64,${Buffer.from(PNG_BASE64, 'base64').subarray(0, 32).toString('base64')}`],
      ['not PNG', `data:image/png;base64,${Buffer.from('GIF89a-not-a-png').toString('base64')}`],
      ['too large', `data:image/png;base64,${Buffer.concat([Buffer.from(PNG_BASE64, 'base64'), Buffer.alloc(600 * 1024)]).toString('base64')}`],
    ])('rejects an image that is %s with 400', async (_name, image) => {
      const id = await createContract({ status: 'DRAFT' });
      const res = await sign(id, image);
      expect(res.status).toBe(400);
      expect((await getContract(id)).digitalSignature).toBeNull();
    });

    it('404s another tenant\'s contract without uploading anything', async () => {
      const before = r2.objects.size;
      const res = await sign(TEST_CONTRACT_B_ID);
      expect(res.status).toBe(404);
      expect(r2.objects.size).toBe(before);
      expect((await getContract(TEST_CONTRACT_B_ID)).digitalSignature).toBeNull();
    });

    it('reads the signature back only for its own tenant (what the PDF embeds)', async () => {
      const id = await createContract({ status: 'DRAFT' });
      await sign(id);
      const fileId = (await getContract(id)).digitalSignature!;

      const own = await fileService.getContent(fileId, TEST_TENANT_ID);
      expect(own?.mimeType).toBe('image/png');
      expect(own?.data.toString('base64')).toBe(PNG_BASE64);
      expect(await fileService.getContent(fileId, TEST_TENANT_B_ID)).toBeNull();
    });
  });

  describe('contract PDF template', () => {
    const base = {
      contractNo: 'C1', memberName: '王<小明>', memberCode: 'M1', memberPhone: '0900', planName: 'P', planType: 'TIME_BASED',
      startDate: '2026-01-01', endDate: '2026-12-31', totalAmount: 1000, branchName: 'B', createdAt: '2026-01-01T00:00:00Z',
    };

    it('embeds the signature as a data: image above the member signature line', () => {
      const html = generateContractHtml({ ...base, signatureDataUri: PNG_DATA_URL, representativeDataUri: PNG_DATA_URL });
      expect(html).toContain(`<img class="signature-image" src="${PNG_DATA_URL}" alt="會員簽名">`);
      expect(html).toContain(`<img class="signature-image" src="${PNG_DATA_URL}" alt="健身房代表簽名">`);
    });

    it('renders no image for an unsigned contract', () => {
      expect(generateContractHtml(base)).not.toContain('signature-image"');
    });
  });
});
