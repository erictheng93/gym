import { runAsSystem } from '../src/services/audit-context.js';
import crypto from 'crypto';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { db, contracts, contractLogs, members, payments } from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  getAuthToken,
  authRequest,
  TEST_TENANT_ID,
  TEST_BRANCH_ID,
  TEST_MEMBER_ID,
  TEST_PLAN_ID,
  TEST_EMPLOYEE_ID,
  TEST_CONTRACT_ID,
  TEST_CONTRACT_B_ID,
  TEST_MEMBER_B_ID,
} from './helpers.js';
import { addDays, localToday } from '../src/utils/report-dates.js';

// =============================================================================
// CONTRACT LIFECYCLE AGAINST A REAL DATABASE
// =============================================================================
// POST /:id/cancel (with refund), /:id/extend and /:id/resume run in one
// transaction each; these tests check the rows Postgres actually holds
// afterwards, including a rollback when the last step of a cancel fails.

// Lets one test make the final step of the cancel transaction throw.
const failRecalculate = vi.hoisted(() => ({ on: false }));
vi.mock('../src/services/contract-payment.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/contract-payment.js')>();
  return {
    ...actual,
    recalculateContractPayment: async (...args: Parameters<typeof actual.recalculateContractPayment>) => {
      if (failRecalculate.on) throw new Error('injected failure after the refund insert');
      return actual.recalculateContractPayment(...args);
    },
  };
});

const createdContractIds: string[] = [];

type Status = 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'EXPIRED' | 'CANCELLED';

async function createContract(opts: { status?: Status; totalAmount?: string; endDate?: string; contractNo?: string } = {}) {
  const id = crypto.randomUUID();
  await db.insert(contracts).values({
    id,
    contractNo: opts.contractNo ?? `LC${id.slice(0, 8)}`,
    memberId: TEST_MEMBER_ID,
    planId: TEST_PLAN_ID,
    branchId: TEST_BRANCH_ID,
    tenantId: TEST_TENANT_ID,
    salesPersonId: TEST_EMPLOYEE_ID,
    startDate: '2026-01-01',
    originalEndDate: opts.endDate ?? '2026-12-31',
    endDate: opts.endDate ?? '2026-12-31',
    status: opts.status ?? 'ACTIVE',
    totalAmount: opts.totalAmount ?? '3000',
    paidAmount: '0',
    paymentStatus: 'UNPAID',
  });
  createdContractIds.push(id);
  return id;
}

async function addPayment(contractId: string, amount: string, type: 'INCOME' | 'REFUND' = 'INCOME') {
  await db.insert(payments).values({
    contractId,
    memberId: TEST_MEMBER_ID,
    branchId: TEST_BRANCH_ID,
    tenantId: TEST_TENANT_ID,
    amount,
    paymentMethod: 'CASH',
    type,
    status: 'COMPLETED',
  });
}

async function getContract(id: string) {
  const [row] = await db.select().from(contracts).where(eq(contracts.id, id));
  return row!;
}

const logsOf = (contractId: string) => db.select().from(contractLogs).where(eq(contractLogs.contractId, contractId));
const paymentsOf = (contractId: string) => db.select().from(payments).where(eq(payments.contractId, contractId));

describe('Contract lifecycle (real DB)', () => {
  let token: string;

  const post = (path: string, body?: unknown) => authRequest(path, {
    method: 'POST',
    token,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  beforeAll(async () => {
    await createTestFixtures();
    token = await getAuthToken();
  });

  afterEach(async () => {
    failRecalculate.on = false;
    if (createdContractIds.length > 0) {
      const ids = createdContractIds.splice(0);
      await db.delete(payments).where(inArray(payments.contractId, ids));
      await db.delete(contractLogs).where(inArray(contractLogs.contractId, ids));
      await db.delete(contracts).where(inArray(contracts.id, ids));
    }
  });

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  // ---------------------------------------------------------------------------
  describe('POST /api/contracts/:id/cancel', () => {
    it('expires only after the last active or paused contract and preserves manual blocks', async () => {
      const status = async () => (await db.select().from(members).where(eq(members.id, TEST_MEMBER_ID)))[0].status;
      const cancel = async (id: string) => expect((await post('/api/contracts/' + id + '/cancel', { reason: '終止' })).status).toBe(200);
      try {
        await db.update(contracts).set({ status: 'PAUSED' }).where(eq(contracts.id, TEST_CONTRACT_ID));
        await cancel(await createContract());
        expect(await status()).toBe('ACTIVE');
        await cancel(TEST_CONTRACT_ID);
        expect(await status()).toBe('EXPIRED');
        for (const blocked of ['BANNED', 'SUSPENDED'] as const) {
          await db.update(members).set({ status: blocked }).where(eq(members.id, TEST_MEMBER_ID));
          await cancel(await createContract());
          expect(await status()).toBe(blocked);
        }
      } finally {
        await db.delete(contractLogs).where(eq(contractLogs.contractId, TEST_CONTRACT_ID));
        await db.update(contracts).set({ status: 'ACTIVE' }).where(eq(contracts.id, TEST_CONTRACT_ID));
        await db.update(members).set({ status: 'ACTIVE' }).where(eq(members.id, TEST_MEMBER_ID));
      }
    });

    it('cancels an ACTIVE contract and writes the CANCEL log, without a payment when no refund is given', async () => {
      const id = await createContract();

      const res = await post(`/api/contracts/${id}/cancel`, { reason: '會員搬家' });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.contract.status).toBe('CANCELLED');
      expect(body.data.refund).toBeNull();

      expect((await getContract(id)).status).toBe('CANCELLED');
      const logs = await logsOf(id);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        logType: 'CANCEL',
        reason: '會員搬家',
        createdByEmployee: TEST_EMPLOYEE_ID,
        branchId: TEST_BRANCH_ID,
        tenantId: TEST_TENANT_ID,
      });
      expect(await paymentsOf(id)).toHaveLength(0);
    });

    it('records the refund as a positive COMPLETED REFUND payment in the same transaction', async () => {
      const id = await createContract({ totalAmount: '3000' });
      await addPayment(id, '3000');

      const res = await post(`/api/contracts/${id}/cancel`, {
        reason: '提前解約',
        refund: { amount: 1200, paymentMethod: 'BANK_TRANSFER' },
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.refund).toMatchObject({ amount: '1200.00', type: 'REFUND', status: 'COMPLETED' });

      const refunds = (await paymentsOf(id)).filter(p => p.type === 'REFUND');
      expect(refunds).toHaveLength(1);
      expect(refunds[0]).toMatchObject({
        amount: '1200.00',
        status: 'COMPLETED',
        paymentMethod: 'BANK_TRANSFER',
        memberId: TEST_MEMBER_ID,
        branchId: TEST_BRANCH_ID,
        createdBy: TEST_EMPLOYEE_ID,
      });

      // recalculateContractPayment ran: paidAmount counts COMPLETED INCOME only
      const contract = await getContract(id);
      expect(contract.status).toBe('CANCELLED');
      expect(contract.paidAmount).toBe('3000.00');
      expect(contract.paymentStatus).toBe('PAID');
      expect((await logsOf(id)).map(l => l.logType)).toEqual(['CANCEL']);
    });

    it('returns the final gross receipts and REFUNDED state on a full termination refund', async () => {
      const id = await createContract({ totalAmount: '1000' });
      await addPayment(id, '300');
      await addPayment(id, '125', 'REFUND');
      const cancel = () => post(`/api/contracts/${id}/cancel`, { refund: { amount: 175, paymentMethod: 'CASH' } });

      const response = await cancel();
      expect(response.status).toBe(200);
      const closed = { status: 'CANCELLED', paymentStatus: 'REFUNDED', paidAmount: '300.00' };
      expect((await response.json()).data.contract).toMatchObject(closed);
      expect(await getContract(id)).toMatchObject(closed);
      expect((await cancel()).status).toBe(400);
      expect((await logsOf(id)).map(log => log.logType)).toEqual(['CANCEL']);
      expect((await paymentsOf(id)).filter(payment => payment.type === 'REFUND')).toHaveLength(2);
    });

    it('rejects a refund larger than the money still held and changes nothing', async () => {
      const id = await createContract({ totalAmount: '3000' });
      await addPayment(id, '3000');
      await addPayment(id, '2500', 'REFUND'); // 500 left to refund

      const res = await post(`/api/contracts/${id}/cancel`, {
        refund: { amount: 501, paymentMethod: 'CASH' },
      });

      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain('500.00');
      expect((await getContract(id)).status).toBe('ACTIVE');
      expect(await logsOf(id)).toHaveLength(0);
      expect((await paymentsOf(id)).filter(p => p.type === 'REFUND')).toHaveLength(1);
    });

    it('checks the remaining balance after a concurrent payment refund commits', async () => {
      const id = await createContract();
      await addPayment(id, '100');

      const waitForWaiter = (blocker: number) => vi.waitFor(async () => {
        const [waiter] = await db.execute<{ pid: number }>(sql`
          select pid from pg_locks
          where not granted and ${blocker}::int = any(pg_blocking_pids(pid))
        `);
        if (!waiter) throw new Error(`No request waiting on PostgreSQL backend ${blocker}`);
        return waiter.pid;
      }, { timeout: 5000 });

      let payment!: Promise<Response>;
      let cancel!: Promise<Response>;
      try {
        await db.transaction(async tx => {
          // Queue the two real requests on this row in a known order before releasing it.
          const [holder] = await tx.execute<{ pid: number }>(sql`
            select pg_backend_pid() as pid from contracts where id = ${id} for update
          `);
          payment = post('/api/payments', {
            contractId: id, memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID,
            paymentType: 'REFUND', amount: 60, paymentMethod: 'CASH',
          });
          const paymentPid = await waitForWaiter(holder!.pid);
          cancel = post(`/api/contracts/${id}/cancel`, { refund: { amount: 60, paymentMethod: 'CASH' } });
          await waitForWaiter(paymentPid);
        });
      } finally {
        await Promise.allSettled([payment, cancel]);
      }

      expect((await payment).status).toBe(201);
      const result = await cancel;
      expect(result.status).toBe(400);
      expect((await result.json()).error).toContain('40.00');
      expect((await getContract(id)).status).toBe('ACTIVE');
      expect(await logsOf(id)).toHaveLength(0);
      expect((await paymentsOf(id)).filter(p => p.type === 'REFUND')).toMatchObject([
        { amount: '60.00', status: 'COMPLETED' },
      ]);
    });

    it('rolls back the status change, the log and the refund when a later step fails', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const id = await createContract({ totalAmount: '3000' });
      await addPayment(id, '3000');
      failRecalculate.on = true;

      const res = await post(`/api/contracts/${id}/cancel`, {
        reason: 'should not stick',
        refund: { amount: 3000, paymentMethod: 'CASH' },
      });

      expect(res.status).toBe(500);
      expect((await getContract(id)).status).toBe('ACTIVE');
      expect(await logsOf(id)).toHaveLength(0);
      expect((await paymentsOf(id)).filter(p => p.type === 'REFUND')).toHaveLength(0);
    });

    it.each(['CANCELLED', 'EXPIRED'] as const)('refuses to cancel a %s contract', async (status) => {
      const id = await createContract({ status });

      const res = await post(`/api/contracts/${id}/cancel`, {});

      expect(res.status).toBe(400);
      expect((await getContract(id)).status).toBe(status);
      expect(await logsOf(id)).toHaveLength(0);
    });

    it.each(['DRAFT', 'PAUSED'] as const)('cancels a %s contract', async (status) => {
      const id = await createContract({ status });
      expect((await post(`/api/contracts/${id}/cancel`, {})).status).toBe(200);
      expect((await getContract(id)).status).toBe('CANCELLED');
    });

    it("returns 404 for another tenant's contract and leaves it untouched", async () => {
      const res = await post(`/api/contracts/${TEST_CONTRACT_B_ID}/cancel`, {
        refund: { amount: 1, paymentMethod: 'CASH' },
      });

      expect(res.status).toBe(404);
      expect((await getContract(TEST_CONTRACT_B_ID)).status).toBe('ACTIVE');
      expect(await paymentsOf(TEST_CONTRACT_B_ID)).toHaveLength(0);
    });

    it('validates the refund body', async () => {
      const id = await createContract();
      expect((await post(`/api/contracts/${id}/cancel`, { refund: { amount: 0, paymentMethod: 'CASH' } })).status).toBe(400);
      expect((await post(`/api/contracts/${id}/cancel`, { refund: { amount: 10, paymentMethod: 'GOLD' } })).status).toBe(400);
      expect((await getContract(id)).status).toBe('ACTIVE');
    });
  });

  // ---------------------------------------------------------------------------
  describe('POST /api/contracts/:id/extend', () => {
    it('moves endDate by the given days, keeps originalEndDate and logs EXTEND', async () => {
      const id = await createContract({ endDate: '2026-12-25' });

      const res = await post(`/api/contracts/${id}/extend`, { days: 10, reason: '設備維修補償' });

      expect(res.status).toBe(200);
      expect((await res.json()).data.endDate).toBe('2027-01-04');
      const contract = await getContract(id);
      expect(contract.endDate).toBe('2027-01-04');
      expect(contract.originalEndDate).toBe('2026-12-25');
      const logs = await logsOf(id);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        logType: 'EXTEND',
        startDate: '2026-12-25',
        endDate: '2027-01-04',
        daysAffected: 10,
        reason: '設備維修補償',
        createdByEmployee: TEST_EMPLOYEE_ID,
      });
    });

    it('refuses DRAFT and CANCELLED contracts', async () => {
      for (const status of ['DRAFT', 'CANCELLED'] as const) {
        const id = await createContract({ status, endDate: '2026-12-25' });
        expect((await post(`/api/contracts/${id}/extend`, { days: 5 })).status).toBe(400);
        expect((await getContract(id)).endDate).toBe('2026-12-25');
      }
    });

    it('rejects non-positive or fractional days', async () => {
      const id = await createContract();
      for (const days of [0, -3, 1.5]) {
        expect((await post(`/api/contracts/${id}/extend`, { days })).status).toBe(400);
      }
    });

    it("returns 404 for another tenant's contract", async () => {
      const before = await getContract(TEST_CONTRACT_B_ID);
      expect((await post(`/api/contracts/${TEST_CONTRACT_B_ID}/extend`, { days: 5 })).status).toBe(404);
      expect((await getContract(TEST_CONTRACT_B_ID)).endDate).toBe(before.endDate);
    });
  });

  // ---------------------------------------------------------------------------
  describe('concurrent writers', () => {
    /**
     * Holds the contract row lock (like a cancel / extend in progress) while `request`
     * reads the row and blocks on its UPDATE, then applies `change` and commits.
     */
    async function whileLocked(id: string, request: () => Promise<Response>, change: Partial<typeof contracts.$inferInsert>) {
      let res!: Promise<Response>;
      // The competing writer runs during the request and has its own audit identity.
      await runAsSystem('test:competing-contract-writer', () => db.transaction(async (tx) => {
        await tx.select({ id: contracts.id }).from(contracts).where(eq(contracts.id, id)).for('update');
        res = request();
        await new Promise((r) => setTimeout(r, 300)); // let it read the old row and reach its UPDATE
        await tx.update(contracts).set(change).where(eq(contracts.id, id));
      }));
      return res;
    }

    it('activate does not resurrect a DRAFT cancelled after it was read', async () => {
      const id = await createContract({ status: 'DRAFT', endDate: addDays(localToday(), 1) });
      await db.update(contracts).set({ digitalSignature: crypto.randomUUID(), contractPdf: crypto.randomUUID() }).where(eq(contracts.id, id));

      const res = await whileLocked(id, () => post(`/api/contracts/${id}/activate`), { status: 'CANCELLED' });

      expect(res.status).toBe(409);
      expect((await getContract(id)).status).toBe('CANCELLED');
    });

    it('activating the first contract turns an INACTIVE member ACTIVE (decision 65)', async () => {
      const id = await createContract({ status: 'DRAFT', endDate: addDays(localToday(), 1) });
      await db.update(contracts).set({ digitalSignature: crypto.randomUUID(), contractPdf: crypto.randomUUID() }).where(eq(contracts.id, id));
      await db.update(members).set({ status: 'INACTIVE' }).where(eq(members.id, TEST_MEMBER_ID));
      try {
        expect((await post(`/api/contracts/${id}/activate`)).status).toBe(200);
        const [member] = await db.select({ status: members.status }).from(members).where(eq(members.id, TEST_MEMBER_ID));
        expect(member!.status).toBe('ACTIVE');
      } finally {
        await db.update(members).set({ status: 'ACTIVE' }).where(eq(members.id, TEST_MEMBER_ID));
      }
    });

    it.each(['SUSPENDED', 'BANNED'] as const)('activating a contract leaves a %s member as is (decision 66)', async status => {
      const id = await createContract({ status: 'DRAFT', endDate: addDays(localToday(), 1) });
      await db.update(contracts).set({ digitalSignature: crypto.randomUUID(), contractPdf: crypto.randomUUID() }).where(eq(contracts.id, id));
      await db.update(members).set({ status }).where(eq(members.id, TEST_MEMBER_ID));
      try {
        expect((await post(`/api/contracts/${id}/activate`)).status).toBe(200);
        const [member] = await db.select({ status: members.status }).from(members).where(eq(members.id, TEST_MEMBER_ID));
        expect(member!.status).toBe(status);
      } finally {
        await db.update(members).set({ status: 'ACTIVE' }).where(eq(members.id, TEST_MEMBER_ID));
      }
    });

    it('pause adds its days on top of an extension committed after it was read', async () => {
      const id = await createContract({ endDate: '2026-12-31' });

      const res = await whileLocked(id, () => post(`/api/contracts/${id}/pause`, { startDate: '2026-06-01', endDate: '2026-06-11' }),
        { endDate: '2027-01-10' }); // a manual +10 days

      expect(res.status).toBe(200);
      expect((await getContract(id)).endDate).toBe('2027-01-20');
    });
  });

  describe('POST /api/contracts/:id/pause start date', () => {
    it('refuses days before the contract or before the last resume, so no day is credited twice', async () => {
      const id = await createContract({ endDate: addDays(localToday(), 100) });
      const pause = (from: number) => post(`/api/contracts/${id}/pause`,
        { startDate: addDays(localToday(), from), endDate: addDays(localToday(), from + 10) });
      const beforeStart = await post(`/api/contracts/${id}/pause`, { startDate: '2025-12-31', endDate: '2026-01-10' });
      expect(beforeStart.status).toBe(400);
      expect((await pause(-20)).status).toBe(200);
      expect((await post(`/api/contracts/${id}/resume`)).status).toBe(200);
      const credited = (await getContract(id)).endDate;

      const again = await pause(-20);
      expect(again.status).toBe(400);
      expect((await again.json()).error).toContain(localToday());
      expect(await getContract(id)).toMatchObject({ status: 'ACTIVE', endDate: credited });
      expect((await pause(0)).status).toBe(200);
    });
  });

  describe('POST /api/contracts/:id/resume', () => {
    it('sets ACTIVE and writes one RESUME log with operator and branch', async () => {
      const id = await createContract({ status: 'PAUSED' });

      expect((await post(`/api/contracts/${id}/resume`)).status).toBe(200);
      expect((await getContract(id)).status).toBe('ACTIVE');
      const logs = await logsOf(id);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ logType: 'RESUME', createdByEmployee: TEST_EMPLOYEE_ID, branchId: TEST_BRANCH_ID });

      // A second resume finds the contract ACTIVE and writes nothing
      expect((await post(`/api/contracts/${id}/resume`)).status).toBe(400);
      expect(await logsOf(id)).toHaveLength(1);
    });

    it.each([['SUSPENDED', 'SUSPENDED'], ['BANNED', 'BANNED'], ['EXPIRED', 'ACTIVE']] as const)(
      'resumes the contract of a %s member, leaving the member %s', async (before, after) => {
        const id = await createContract();
        expect((await post(`/api/contracts/${id}/pause`, { startDate: '2026-06-01', endDate: '2026-06-11' })).status).toBe(200);
        await db.update(members).set({ status: before }).where(eq(members.id, TEST_MEMBER_ID));
        try {
          expect((await post(`/api/contracts/${id}/resume`)).status).toBe(200);
          expect((await getContract(id)).status).toBe('ACTIVE');
          const [member] = await db.select({ status: members.status }).from(members).where(eq(members.id, TEST_MEMBER_ID));
          expect(member!.status).toBe(after);
        } finally {
          await db.update(members).set({ status: 'ACTIVE' }).where(eq(members.id, TEST_MEMBER_ID));
        }
      });
  });

  // ---------------------------------------------------------------------------
  describe('GET /api/contracts filters', () => {
    const list = async (query: string) => {
      const res = await authRequest(`/api/contracts?${query}`, { method: 'GET', token });
      return { status: res.status, body: await res.json() };
    };

    it('filters by memberId, branchId, status and search (contract no.)', async () => {
      const id = await createContract({ status: 'DRAFT', contractNo: `FLT-${crypto.randomUUID().slice(0, 6)}` });
      const { contractNo } = await getContract(id);

      const byMember = await list(`memberId=${TEST_MEMBER_ID}&limit=100`);
      expect(byMember.status).toBe(200);
      expect(byMember.body.data.length).toBeGreaterThan(0);
      expect(byMember.body.data.every((r: { contract: { memberId: string } }) => r.contract.memberId === TEST_MEMBER_ID)).toBe(true);

      const otherMember = await list(`memberId=${TEST_MEMBER_B_ID}`);
      expect(otherMember.body.data).toEqual([]); // another tenant's member: nothing leaks

      const bySearch = await list(`search=${contractNo}`);
      expect(bySearch.body.data.map((r: { contract: { id: string } }) => r.contract.id)).toEqual([id]);
      expect(bySearch.body.pagination.total).toBe(1);

      const bySearchName = await list(`search=Test%20Member&status=DRAFT&branchId=${TEST_BRANCH_ID}&limit=100`);
      expect(bySearchName.body.data.map((r: { contract: { id: string } }) => r.contract.id)).toContain(id);
      expect(bySearchName.body.data.every((r: { contract: { status: string } }) => r.contract.status === 'DRAFT')).toBe(true);
    });

    it('rejects malformed memberId / branchId with 400', async () => {
      expect((await list('memberId=not-a-uuid')).status).toBe(400);
      expect((await list('branchId=nope')).status).toBe(400);
    });
  });

  // ---------------------------------------------------------------------------
  describe('GET /api/contracts/:id', () => {
    it('returns the plan flags, branch, sales person and log operator the detail page needs', async () => {
      const id = await createContract({ endDate: '2026-12-25' });
      await post(`/api/contracts/${id}/extend`, { days: 1 });

      const res = await authRequest(`/api/contracts/${id}`, { method: 'GET', token });
      const { data } = await res.json();

      expect(data.plan).toMatchObject({ id: TEST_PLAN_ID, durationMonths: 1, allowPause: true, allowTransfer: false });
      expect(data.branch).toMatchObject({ id: TEST_BRANCH_ID, name: 'Test Branch' });
      expect(data.salesPerson).toMatchObject({ id: TEST_EMPLOYEE_ID, fullName: 'Test Admin' });
      expect(data.logs[0]).toMatchObject({ logType: 'EXTEND', daysAffected: 1, createdByName: 'Test Admin' });
    });
  });
});
