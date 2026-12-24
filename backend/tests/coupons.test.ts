import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { db, coupons, couponUsages, contracts, employees, payments, users } from '../src/db/index.js';
import { createStaffSession } from '../src/auth/staff-session.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  getAuthToken,
  TEST_TENANT_ID,
  TEST_BRANCH_ID,
  TEST_JOB_TITLE_ID,
  TEST_MEMBER_ID,
  TEST_PLAN_ID,
  TEST_COUNT_PLAN_ID,
  TEST_TENANT_B_ID,
  TEST_MEMBER_B_ID,
  TEST_CONTRACT_B_ID,
  TEST_BRANCH_B_ID,
} from './helpers.js';
import { localToday } from '../src/utils/report-dates.js';

const COUPON_ID = '00000000-0000-4000-8000-0000000000e1';
const COUPON_B_ID = '00000000-0000-4000-8000-0000000000e2';
// Extra tenant-A contracts of TEST_MEMBER_ID (total 1000 each)
const EXTRA_CONTRACT_IDS = [1, 2, 3, 4, 5].map(n => `00000000-0000-4000-8000-0000000000f${n}`);
const DRAFT_ID = EXTRA_CONTRACT_IDS[0]!;

const day = (offset: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return localToday(d);
};

type CouponOverrides = Partial<typeof coupons.$inferInsert>;

async function resetCoupon(overrides: CouponOverrides = {}) {
  await db.delete(couponUsages).where(eq(couponUsages.couponId, COUPON_ID));
  await db.delete(coupons).where(eq(coupons.id, COUPON_ID));
  await db.insert(coupons).values({
    id: COUPON_ID,
    tenantId: TEST_TENANT_ID,
    code: 'SAVE20',
    name: 'Save 20%',
    discountType: 'PERCENTAGE',
    discountValue: '20',
    maxDiscount: '150',
    validFrom: day(-1),
    validUntil: day(1),
    usageLimit: null,
    usageLimitPerMember: 10,
    isActive: true,
    applicablePlans: [],
    ...overrides,
  });
}

describe('Coupons API', () => {
  let token: string;
  const send = (path: string, method: string, body?: unknown) => authRequest(path, {
    method,
    token,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const stored = async (id: string) => (await db.select().from(contracts).where(eq(contracts.id, id)))[0]!;
  const use = (body: Record<string, unknown>, couponId = COUPON_ID) => send(`/api/coupons/${couponId}/use`, 'POST', body);

  beforeAll(async () => {
    await createTestFixtures();
    token = await getAuthToken();
    const today = day(0);
    await db.insert(contracts).values(EXTRA_CONTRACT_IDS.map((id, i) => ({
      id,
      contractNo: `CPN-${i}`,
      memberId: TEST_MEMBER_ID,
      planId: TEST_PLAN_ID,
      startDate: today,
      originalEndDate: day(30),
      endDate: day(30),
      status: 'DRAFT' as const,
      totalAmount: '1000',
      paidAmount: '0',
      paymentStatus: 'UNPAID' as const,
      termsAccepted: true,
      branchId: TEST_BRANCH_ID,
      tenantId: TEST_TENANT_ID,
    }))).onConflictDoNothing();
    await db.insert(coupons).values({
      id: COUPON_B_ID,
      tenantId: TEST_TENANT_B_ID,
      code: 'BONLY',
      name: 'B only',
      discountType: 'FIXED',
      discountValue: '100',
      validFrom: day(-1),
      validUntil: day(1),
    }).onConflictDoNothing();
  });

  afterAll(async () => {
    await db.delete(couponUsages).where(inArray(couponUsages.couponId, [COUPON_ID, COUPON_B_ID]));
    await db.delete(coupons).where(inArray(coupons.id, [COUPON_ID, COUPON_B_ID]));
    await cleanupTestFixtures();
  });

  beforeEach(async () => {
    await resetCoupon();
    await db.update(contracts).set({ status: 'DRAFT', totalAmount: '1000', paidAmount: '0', paymentStatus: 'UNPAID', digitalSignature: null, contractPdf: null })
      .where(inArray(contracts.id, EXTRA_CONTRACT_IDS));
  });

  describe('POST /api/coupons/:id/use', () => {
    it('computes the discount server-side and ignores a client discountAmount', async () => {
      const res = await use({ memberId: TEST_MEMBER_ID, contractId: DRAFT_ID, discountAmount: 999999 });
      expect(res.status).toBe(200);
      const body = await res.json();
      // 20% of 1000 = 200, capped by maxDiscount 150
      expect(Number(body.data.discountAmount)).toBe(150);
      expect(body.data.finalAmount).toBe(850);

      const rows = await db.select().from(couponUsages).where(eq(couponUsages.couponId, COUPON_ID));
      expect(rows).toHaveLength(1);
      expect(Number(rows[0].discountAmount)).toBe(150);
      expect(await stored(DRAFT_ID)).toMatchObject({ totalAmount: '850.00', paymentStatus: 'UNPAID' });

      const detail = await (await send(`/api/contracts/${DRAFT_ID}`, 'GET')).json();
      expect(detail.data.coupon).toEqual({ code: 'SAVE20', name: 'Save 20%', discountAmount: '150.00' });
    });

    it.each([
      ['active', { status: 'ACTIVE' as const }],
      ['signed', { digitalSignature: randomUUID() }],
    ])('does not change the amount of a contract that is already %s', async (_label, values) => {
      await db.update(contracts).set(values).where(eq(contracts.id, DRAFT_ID));
      expect((await use({ memberId: TEST_MEMBER_ID, contractId: DRAFT_ID })).status).toBe(400);
      expect((await stored(DRAFT_ID)).totalAmount).toBe('1000.00');
    });

    it('does not change the amount once a payment is under way', async () => {
      const [payment] = await db.insert(payments).values({
        contractId: DRAFT_ID, memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
        amount: '1000', paymentMethod: 'CREDIT_CARD', type: 'INCOME', status: 'PENDING',
      }).returning();
      try {
        expect((await use({ memberId: TEST_MEMBER_ID, contractId: DRAFT_ID })).status).toBe(400);
        expect((await stored(DRAFT_ID)).totalAmount).toBe('1000.00');
      } finally {
        await db.delete(payments).where(eq(payments.id, payment!.id));
      }
    });

    it.each([['gives the use back when a draft is cancelled', 'DRAFT', 200], ['keeps the use of a contract that took effect', 'ACTIVE', 400]] as const)(
      '%s', async (_label, status, next) => {
        await resetCoupon({ usageLimit: 1, usageLimitPerMember: 1 });
        expect((await use({ memberId: TEST_MEMBER_ID, contractId: DRAFT_ID })).status).toBe(200);
        await db.update(contracts).set({ status }).where(eq(contracts.id, DRAFT_ID));
        expect((await send(`/api/contracts/${DRAFT_ID}/cancel`, 'POST', {})).status).toBe(200);
        expect((await stored(DRAFT_ID)).totalAmount).toBe(status === 'DRAFT' ? '1000.00' : '850.00');
        expect((await use({ memberId: TEST_MEMBER_ID, contractId: EXTRA_CONTRACT_IDS[1] })).status).toBe(next);
      });

    it('adds the discount back on cancelling a draft only when it had been taken off', async () => {
      const cancel = async () => expect((await send(`/api/contracts/${DRAFT_ID}/cancel`, 'POST', { reason: '測試' })).status).toBe(200);
      await use({ memberId: TEST_MEMBER_ID, contractId: DRAFT_ID });
      await cancel();
      expect(await stored(DRAFT_ID)).toMatchObject({ status: 'CANCELLED', totalAmount: '1000.00' });

      // Before decision 105 redeeming only recorded the usage and left the price alone.
      await db.update(contracts).set({ status: 'DRAFT' }).where(eq(contracts.id, DRAFT_ID));
      await db.insert(couponUsages).values({ couponId: COUPON_ID, memberId: TEST_MEMBER_ID, contractId: DRAFT_ID, discountAmount: '150' });
      await cancel();
      expect(await stored(DRAFT_ID)).toMatchObject({ status: 'CANCELLED', totalAmount: '1000.00' });
      expect(await db.select().from(couponUsages).where(eq(couponUsages.contractId, DRAFT_ID))).toEqual([]);
    });

    it('lets the front desk redeem but not manage coupons', async () => {
      const [desk] = await db.insert(employees).values({
        employeeCode: 'CPNDESK', fullName: 'Desk', phone: '0900000999', tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, jobTitleId: TEST_JOB_TITLE_ID, employmentType: 'FULL_TIME',
        hireDate: '2026-01-01', status: 'ACTIVE', customPermissions: { contracts: { read: true, create: true } },
      }).returning();
      const [user] = await db.insert(users).values({ email: `${randomUUID()}@test.test`, role: 'staff', tenantId: TEST_TENANT_ID, employeeId: desk!.id }).returning();
      try {
        const as = (await createStaffSession(user!))!.token;
        const post = (path: string, body: object) => authRequest(path, { method: 'POST', token: as, body: JSON.stringify(body) });
        expect((await post('/api/coupons/validate', { code: 'SAVE20', amount: 1000, memberId: TEST_MEMBER_ID })).status).toBe(200);
        expect((await post(`/api/coupons/${COUPON_ID}/use`, { memberId: TEST_MEMBER_ID, contractId: DRAFT_ID })).status).toBe(200);
        expect((await post('/api/coupons', {})).status).toBe(403);
        await db.update(employees).set({ customPermissions: { contracts: { read: true } } }).where(eq(employees.id, desk!.id));
        expect((await post(`/api/coupons/${COUPON_ID}/use`, { memberId: TEST_MEMBER_ID, contractId: EXTRA_CONTRACT_IDS[1] })).status).toBe(403);
      } finally {
        await db.delete(users).where(eq(users.id, user!.id));
        await db.delete(employees).where(eq(employees.id, desk!.id));
      }
    });

    it('caps a fixed discount at the contract amount', async () => {
      await resetCoupon({ discountType: 'FIXED', discountValue: '5000', maxDiscount: null });
      const res = await use({ memberId: TEST_MEMBER_ID, contractId: DRAFT_ID });
      expect(res.status).toBe(200);
      expect(Number((await res.json()).data.discountAmount)).toBe(1000);
      expect(await stored(DRAFT_ID)).toMatchObject({ totalAmount: '0.00', paymentStatus: 'PAID' });
    });

    it.each([
      ['inactive', { isActive: false }],
      ['expired', { validFrom: day(-10), validUntil: day(-1) }],
      ['not yet valid', { validFrom: day(1), validUntil: day(10) }],
      ['below the minimum purchase', { minPurchase: '5000' }],
      ['not applicable to the contract plan', { applicablePlans: [TEST_COUNT_PLAN_ID] }],
      ['limited to another branch', { branchId: TEST_BRANCH_B_ID }],
    ])('rejects a coupon that is %s', async (_label, overrides) => {
      await resetCoupon(overrides as CouponOverrides);
      const res = await use({ memberId: TEST_MEMBER_ID, contractId: DRAFT_ID });
      expect(res.status).toBe(400);
      const rows = await db.select().from(couponUsages).where(eq(couponUsages.couponId, COUPON_ID));
      expect(rows).toHaveLength(0);
    });

    it('enforces the total usage limit', async () => {
      await resetCoupon({ usageLimit: 1 });
      expect((await use({ memberId: TEST_MEMBER_ID, contractId: EXTRA_CONTRACT_IDS[0] })).status).toBe(200);
      expect((await use({ memberId: TEST_MEMBER_ID, contractId: EXTRA_CONTRACT_IDS[1] })).status).toBe(400);
    });

    it('enforces the per-member usage limit', async () => {
      await resetCoupon({ usageLimitPerMember: 1 });
      expect((await use({ memberId: TEST_MEMBER_ID, contractId: EXTRA_CONTRACT_IDS[0] })).status).toBe(200);
      expect((await use({ memberId: TEST_MEMBER_ID, contractId: EXTRA_CONTRACT_IDS[1] })).status).toBe(400);
    });

    it('refuses to apply the same coupon to a contract twice', async () => {
      expect((await use({ memberId: TEST_MEMBER_ID, contractId: DRAFT_ID })).status).toBe(200);
      expect((await use({ memberId: TEST_MEMBER_ID, contractId: DRAFT_ID })).status).toBe(409);
    });

    it('does not allow the usage limit to be raced past', async () => {
      await resetCoupon({ usageLimit: 1 });
      const results = await Promise.all(EXTRA_CONTRACT_IDS.map(contractId => use({ memberId: TEST_MEMBER_ID, contractId })));
      expect(results.filter(r => r.status === 200)).toHaveLength(1);
      const rows = await db.select().from(couponUsages).where(eq(couponUsages.couponId, COUPON_ID));
      expect(rows).toHaveLength(1);
    });

    it('treats another tenant contract as missing', async () => {
      const res = await use({ memberId: TEST_MEMBER_B_ID, contractId: TEST_CONTRACT_B_ID });
      expect(res.status).toBe(404);
    });

    it('treats a contract of a different member as missing', async () => {
      const res = await use({ memberId: TEST_MEMBER_B_ID, contractId: DRAFT_ID });
      expect(res.status).toBe(404);
    });

    it('treats another tenant coupon as missing', async () => {
      const res = await use({ memberId: TEST_MEMBER_ID, contractId: DRAFT_ID }, COUPON_B_ID);
      expect(res.status).toBe(404);
      const rows = await db.select().from(couponUsages).where(eq(couponUsages.couponId, COUPON_B_ID));
      expect(rows).toHaveLength(0);
    });

    it("does not let another tenant's coupon be read, checked, changed or deleted", async () => {
      const stored = async () => (await db.select().from(coupons).where(eq(coupons.id, COUPON_B_ID)))[0];
      const before = await stored();
      expect((await send(`/api/coupons/${COUPON_B_ID}`, 'GET')).status).toBe(404);
      expect((await send(`/api/coupons/${COUPON_B_ID}`, 'PATCH', { name: 'Hijacked' })).status).toBe(404);
      expect((await send(`/api/coupons/${COUPON_B_ID}`, 'DELETE')).status).toBe(404);
      expect((await send('/api/coupons/validate', 'POST', { code: 'BONLY', amount: 500 })).status).toBe(400);
      expect(await stored()).toEqual(before);
    });

    it('requires memberId and contractId', async () => {
      const res = await use({ discountAmount: 100 });
      expect(res.status).toBe(400);
    });
  });

  describe('POST /api/coupons/validate', () => {
    it('accepts `amount` as an alias of purchaseAmount', async () => {
      const res = await send('/api/coupons/validate', 'POST', { code: 'save20', amount: 500 });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.discountAmount).toBe(100);
      expect(body.data.finalAmount).toBe(400);
    });

    it('enforces the minimum purchase instead of computing NaN', async () => {
      await resetCoupon({ minPurchase: '1000' });
      const res = await send('/api/coupons/validate', 'POST', { code: 'SAVE20', amount: 500 });
      expect(res.status).toBe(400);
    });

    it('rejects a request without an amount', async () => {
      const res = await send('/api/coupons/validate', 'POST', { code: 'SAVE20' });
      expect(res.status).toBe(400);
    });
  });

  describe('DELETE /api/coupons/:id', () => {
    it('waits for a redemption in progress and then keeps the used coupon', async () => {
      let removal!: Promise<Response>;
      try {
        await db.transaction(async tx => {
          // Stands in for /use: the coupon row is locked and the usage is not committed yet.
          const [holder] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid from coupons where id = ${COUPON_ID} for update`);
          await tx.insert(couponUsages).values({ couponId: COUPON_ID, memberId: TEST_MEMBER_ID, contractId: DRAFT_ID, discountAmount: '100' });
          removal = send(`/api/coupons/${COUPON_ID}`, 'DELETE');
          await vi.waitFor(async () => {
            const [waiter] = await db.execute(sql`select pid from pg_locks where not granted and ${holder!.pid}::int = any(pg_blocking_pids(pid))`);
            expect(waiter).toBeDefined();
          }, { timeout: 5000 });
        });
      } finally {
        await Promise.allSettled([removal]);
      }
      expect((await removal).status).toBe(409);
      expect(await db.select().from(couponUsages).where(eq(couponUsages.couponId, COUPON_ID))).toHaveLength(1);
    });
  });

  describe('PATCH /api/coupons/:id', () => {
    it('leaves unsent defaulted fields unchanged', async () => {
      await resetCoupon({ isActive: false, usageLimitPerMember: 3 });
      const res = await send(`/api/coupons/${COUPON_ID}`, 'PATCH', { name: 'Renamed' });
      expect(res.status).toBe(200);

      const [row] = await db.select().from(coupons).where(eq(coupons.id, COUPON_ID));
      expect(row.name).toBe('Renamed');
      expect(row.isActive).toBe(false);
      expect(row.usageLimitPerMember).toBe(3);
    });
  });
});
