import crypto from 'crypto';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import app from '../src/app.js';
import webhookRoutes from '../src/routes/payment-webhooks.js';
import { db, auditLogs, payments, contracts, contractLogs, contractReceivables, members } from '../src/db/index.js';
import { recalculateContractPayment } from '../src/services/contract-payment.js';
import { initPaymentService } from '../src/services/payment.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  getAuthToken,
  createAuthClient,
  authRequest,
  TEST_TENANT_ID,
  TEST_BRANCH_ID,
  TEST_MEMBER_ID,
  TEST_PLAN_ID,
} from './helpers.js';
import { addDays, localToday } from '../src/utils/report-dates.js';

// =============================================================================
// PAYMENTS AGAINST A REAL DATABASE
// =============================================================================
// payment-webhook-routes.test.ts and payment-routes.test.ts cover routing and
// branching with a mocked db. These tests exercise the real transactions,
// FOR UPDATE locks, DRAFT-only activation and contract totals in Postgres.

const WEBHOOK_SECRET = 'whsec_real_db_test';
const ECPAY_KEY = 'ecpay_test_hash_key';
const ECPAY_IV = 'ecpay_test_hash_iv';
const LINE_SECRET = 'line_pay_test_secret';
const createdContractIds: string[] = [];

function signStripe(body: string): string {
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', WEBHOOK_SECRET).update(`${t}.${body}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

function stripeCompletedRequest(paymentId: string, sessionId: string, amount: number) {
  const body = JSON.stringify({
    type: 'checkout.session.completed',
    data: {
      object: {
        id: sessionId,
        metadata: { payment_id: paymentId },
        payment_status: 'paid',
        amount_total: Math.round(amount * 100),
      },
    },
  });
  return new Request('http://localhost/stripe', {
    method: 'POST',
    headers: { 'stripe-signature': signStripe(body), 'Content-Type': 'application/json' },
    body,
  });
}

function stripeEvent(type: string, paymentId: string) {
  const body = JSON.stringify({ type, data: { object: { id: `cs_${type}`, metadata: { payment_id: paymentId } } } });
  return webhookRoutes.fetch(new Request('http://localhost/stripe', {
    method: 'POST',
    headers: { 'stripe-signature': signStripe(body), 'Content-Type': 'application/json' },
    body,
  }));
}

// Sent to the webhook router itself; the full-app path is covered at the bottom.
function stripeCompleted(paymentId: string, sessionId: string, amount: number) {
  return webhookRoutes.fetch(stripeCompletedRequest(paymentId, sessionId, amount));
}

async function createContract(totalAmount: string, status: 'ACTIVE' | 'DRAFT' | 'PAUSED' | 'EXPIRED' | 'TRANSFERRED' | 'CANCELLED' = 'DRAFT') {
  const id = crypto.randomUUID();
  await db.insert(contracts).values({
    id,
    contractNo: `WH${id.slice(0, 8)}`,
    memberId: TEST_MEMBER_ID,
    planId: TEST_PLAN_ID,
    branchId: TEST_BRANCH_ID,
    tenantId: TEST_TENANT_ID,
    startDate: addDays(localToday(), -30),
    originalEndDate: localToday(),
    endDate: localToday(),
    status,
    totalAmount,
    paidAmount: '0',
    paymentStatus: 'UNPAID',
    // Signed, so that a full online payment may activate it
    digitalSignature: crypto.randomUUID(),
    contractPdf: crypto.randomUUID(),
  });
  createdContractIds.push(id);
  return id;
}

/** An unpaid gateway checkout row (PENDING, receiptNo = NULL until paid) */
async function createCheckoutPayment(contractId: string, amount: string, id?: string) {
  const [row] = await db.insert(payments).values({
    id,
    contractId,
    memberId: TEST_MEMBER_ID,
    branchId: TEST_BRANCH_ID,
    tenantId: TEST_TENANT_ID,
    amount,
    paymentMethod: 'CREDIT_CARD',
    type: 'INCOME',
    status: 'PENDING',
    notes: 'Payment via stripe',
  }).returning({ id: payments.id });
  return row.id;
}

async function getContract(id: string) {
  const [row] = await db.select().from(contracts).where(eq(contracts.id, id));
  return row;
}

async function getPayment(id: string) {
  const [row] = await db.select().from(payments).where(eq(payments.id, id));
  return row;
}

describe('Payments (real DB)', () => {
  let token: string;

  beforeAll(async () => {
    await createTestFixtures();
    token = await getAuthToken();
    initPaymentService({
      stripe: { secretKey: 'sk_test_real_db', webhookSecret: WEBHOOK_SECRET },
      ecpay: { merchantId: '2000132', hashKey: ECPAY_KEY, hashIv: ECPAY_IV },
      linepay: { channelId: 'line-test', channelSecret: LINE_SECRET, apiUrl: 'https://linepay.example.test' },
    });
  });

  afterEach(async () => {
    if (createdContractIds.length === 0) return;
    await db.delete(contractLogs).where(inArray(contractLogs.contractId, createdContractIds));
    await db.delete(payments).where(inArray(payments.contractId, createdContractIds));
    await db.delete(contractReceivables).where(inArray(contractReceivables.contractId, createdContractIds));
    await db.delete(contracts).where(inArray(contracts.id, createdContractIds));
    createdContractIds.length = 0;
  });

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  function staffPayment(contractId: string, amount: number, paymentType: 'INCOME' | 'REFUND' = 'INCOME') {
    return authRequest('/api/payments', {
      method: 'POST',
      token,
      body: JSON.stringify({
        contractId, memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, amount, paymentMethod: 'CASH', paymentType,
      }),
    });
  }

  it('rejects income on closed contracts and concurrent payments over the balance', async () => {
    for (const status of ['DRAFT', 'PAUSED', 'EXPIRED', 'TRANSFERRED', 'CANCELLED'] as const) {
      const contract = await createContract('100.00', status);
      expect((await staffPayment(contract, 25)).status).toBe(400);
      expect((await getContract(contract)).paidAmount).toBe('0.00');
    }

    const open = await createContract('100.00', 'ACTIVE');
    const attempts = await Promise.all([staffPayment(open, 60), staffPayment(open, 60)]);
    expect(attempts.map(result => result.status).sort()).toEqual([201, 400]);
    expect((await getContract(open)).paidAmount).toBe('60.00');

    await db.update(contracts).set({ paidAmount: '0' }).where(eq(contracts.id, open));
    expect((await staffPayment(open, 60)).status).toBe(400);
    expect(await db.select().from(payments).where(eq(payments.contractId, open))).toHaveLength(1);
  });

  it('caps simultaneous refunds at net completed receipts and rejects direct refunds on inactive contracts', async () => {
    const id = await createContract('100', 'ACTIVE');
    expect((await staffPayment(id, 30)).status).toBe(201);
    await createCheckoutPayment(id, '70');
    const refund = (amount: number) => staffPayment(id, amount, 'REFUND');
    expect((await refund(30.001)).status).toBe(400);
    const responses = await Promise.all([refund(20), refund(20)]);
    expect(responses.map(r => r.status).sort()).toEqual([201, 400]);
    expect(await getContract(id)).toMatchObject({ status: 'ACTIVE', paymentStatus: 'PARTIAL', paidAmount: '30.00' });
    expect(await db.select().from(contractLogs).where(eq(contractLogs.contractId, id))).toHaveLength(0);
    const recorded = await responses.find(r => r.status === 201)!.json();
    // Older gateway refunds store a signed amount.
    await db.update(payments).set({ amount: '-20' }).where(eq(payments.id, recorded.data.id));
    const summary = await authRequest(`/api/payments/summary?contractId=${id}`, { token });
    expect((await summary.json()).data).toMatchObject({ totalIncome: 30, totalRefund: 20, netIncome: 10 });
    for (const status of ['DRAFT', 'PAUSED', 'EXPIRED', 'TRANSFERRED', 'CANCELLED'] as const) {
      await db.update(contracts).set({ status }).where(eq(contracts.id, id));
      expect((await refund(10)).status, status).toBe(400);
    }
    await db.update(contracts).set({ status: 'ACTIVE' }).where(eq(contracts.id, id));
    expect((await refund(10)).status).toBe(201);
    expect((await refund(0.01)).status).toBe(400);
    const closed = { status: 'CANCELLED', paymentStatus: 'REFUNDED', paidAmount: '30.00' };
    expect(await getContract(id)).toMatchObject(closed);
    await db.transaction(tx => recalculateContractPayment(tx, id, TEST_TENANT_ID));
    expect(await getContract(id)).toMatchObject(closed);
    expect(await db.select().from(contractLogs).where(eq(contractLogs.contractId, id))).toMatchObject([
      { logType: 'CANCEL', reason: '合約全額退款', branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID },
    ]);
  });

  it('POST /api/payments: each staff payment is added to the contract total', async () => {
    const contractId = await createContract('5000.00', 'ACTIVE');

    expect((await staffPayment(contractId, 3000)).status).toBe(201);
    expect(await getContract(contractId)).toMatchObject({ paidAmount: '3000.00', paymentStatus: 'PARTIAL' });

    expect((await staffPayment(contractId, 2000)).status).toBe(201);
    // staff payments update the totals but never change the contract status
    expect(await getContract(contractId)).toMatchObject({
      paidAmount: '5000.00',
      paymentStatus: 'PAID',
      status: 'ACTIVE',
    });
  });

  it('POST /api/payments: concurrent staff payments on one contract all succeed', async () => {
    const contractId = await createContract('5000.00', 'ACTIVE');

    const responses = await Promise.all([
      staffPayment(contractId, 3000),
      staffPayment(contractId, 1500),
      staffPayment(contractId, 500),
    ]);

    expect(responses.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(await getContract(contractId)).toMatchObject({ paidAmount: '5000.00', paymentStatus: 'PAID' });
  });

  it('ECPay rejects underpayment and credits concurrent duplicate callbacks once', async () => {
    const contractId = await createContract('5000');
    const paymentId = await createCheckoutPayment(contractId, '5000', '7d6cc20c-6a52-42b5-b909-39702178b987');
    // Precomputed independently using ECPay's URL-encoding table: https://developers.ecpay.com.tw/2904/
    const mac = {
      '4999': '4483864BB308EE7017317B4F345D7AF5FCB130B1164FEB143121A0D34D8D3499',
      '5000': 'F54F0BECFC9EA3B9B9B8769DAF5C35130D56D83A65B2D92B645F3DC93286B183',
    };
    const callback = (amount: keyof typeof mac, signature = mac[amount]) => {
      const params = new URLSearchParams({
        auth_code: '123456',
        CustomField1: paymentId,
        MerchantTradeNo: 'merchant-test',
        PaymentDate: '2026/12/09 10:30:00',
        RtnCode: '1',
        RtnMsg: "Paid! (test) + seller's ~",
        TradeAmt: amount,
        TradeNo: 'ecpay-test',
        CheckMacValue: signature,
      });
      return app.request('/api/payments/webhook/ecpay', { method: 'POST', body: params });
    };

    expect(await (await callback('5000', 'invalid')).text()).toContain('Invalid CheckMacValue');
    expect(await getPayment(paymentId)).toMatchObject({ status: 'PENDING', receiptNo: null });
    expect(await (await callback('4999')).text()).toBe('1|OK');
    expect(await getPayment(paymentId)).toMatchObject({ status: 'PENDING', receiptNo: null, amount: '5000.00' });
    expect(await getContract(contractId)).toMatchObject({ status: 'DRAFT', paidAmount: '0.00', paymentStatus: 'UNPAID' });

    const responses = await Promise.all([callback('5000'), callback('5000')]);
    expect(await Promise.all(responses.map(res => res.text()))).toEqual(['1|OK', '1|OK']);
    expect(await (await callback('5000')).text()).toBe('1|OK');
    expect(await getPayment(paymentId)).toMatchObject({ status: 'COMPLETED', receiptNo: 'ecpay-test', amount: '5000.00' });
    expect(await db.select().from(payments).where(eq(payments.contractId, contractId))).toHaveLength(1);
    expect(await getContract(contractId)).toMatchObject({ status: 'ACTIVE', paidAmount: '5000.00', paymentStatus: 'PAID' });
  });

  it('refuses a stale or inactive checkout before LINE Pay captures funds', async () => {
    const capture = vi.spyOn(globalThis, 'fetch');
    try {
      for (const status of ['ACTIVE', 'CANCELLED'] as const) {
        const contractId = await createContract('100', status);
        const paymentId = await createCheckoutPayment(contractId, '100');
        if (status === 'ACTIVE') expect((await staffPayment(contractId, 20)).status).toBe(201);
        const confirmed = await app.request(`/api/payments/webhook/linepay/confirm?transactionId=1234&orderId=${paymentId}`);
        expect(confirmed.headers.get('location')).toContain('/payment/error');
        expect((await getPayment(paymentId)).status).toBe('PENDING');
        if (status === 'ACTIVE') {
          expect((await stripeCompleted(paymentId, 'cs_stale', 100)).status).toBe(500);
          expect((await getContract(contractId)).paidAmount).toBe('20.00');
          expect((await getPayment(paymentId)).status).toBe('PENDING');
        }
      }
      expect(capture).not.toHaveBeenCalled();
    } finally {
      capture.mockRestore();
    }
  });

  it('LINE Pay credits only a full capture and records concurrent confirmations once', async () => {
    const contractId = await createContract('5000', 'ACTIVE');
    const paymentId = await createCheckoutPayment(contractId, '5000');
    const transactionId = '1234567890';
    const body = JSON.stringify({ type: 'payment', result: { orderId: paymentId, transactionId, returnCode: '0000' } });
    const signature = crypto.createHmac('sha256', LINE_SECRET).update(body).digest('base64');
    const webhook = (value: string) => app.request('/api/payments/webhook/linepay', {
      method: 'POST', headers: { 'X-Line-Signature': value }, body,
    });
    // Stub the provider's outbound HTTP response; the app still verifies, captures and writes to Postgres.
    const captured = (amount: number) => Response.json({
      returnCode: '0000', info: { orderId: paymentId, payInfo: [{ amount }] },
    });
    const capture = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(captured(4999))
      .mockImplementation(async () => captured(5000));
    try {
      expect((await webhook('invalid')).status).toBe(401);
      const notifications = await Promise.all([webhook(signature), webhook(signature)]);
      expect(notifications.map(res => res.status)).toEqual([200, 200]);
      expect(capture).not.toHaveBeenCalled();
      expect(await getPayment(paymentId)).toMatchObject({ status: 'PENDING', receiptNo: null });

      const confirm = () => app.request(`/api/payments/webhook/linepay/confirm?transactionId=${transactionId}&orderId=${paymentId}`);
      expect((await confirm()).status).toBe(302);
      expect(capture).toHaveBeenCalledTimes(1);
      expect(await getPayment(paymentId)).toMatchObject({ status: 'PENDING', receiptNo: null, amount: '5000.00' });
      expect(await getContract(contractId)).toMatchObject({ status: 'ACTIVE', paidAmount: '0.00', paymentStatus: 'UNPAID' });

      const confirmations = await Promise.all([confirm(), confirm()]);
      const captureCalls = capture.mock.calls.length;
      for (const res of [...confirmations, await confirm()]) {
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toContain(`/payment/success?payment_id=${paymentId}`);
      }
      expect(captureCalls).toBe(2);
      expect(capture).toHaveBeenCalledTimes(captureCalls);
      expect(capture).toHaveBeenCalledWith(
        `https://linepay.example.test/v3/payments/${transactionId}/confirm`,
        expect.objectContaining({ method: 'POST', body: JSON.stringify({ amount: 5000, currency: 'TWD' }) }),
      );
      expect(await getPayment(paymentId)).toMatchObject({ status: 'COMPLETED', receiptNo: transactionId, amount: '5000.00' });
      expect(await db.select().from(payments).where(eq(payments.contractId, contractId))).toHaveLength(1);
      expect(await getContract(contractId)).toMatchObject({ status: 'ACTIVE', paidAmount: '5000.00', paymentStatus: 'PAID' });
    } finally {
      capture.mockRestore();
    }
  });

  it('webhook: credits an expired draft without activating it or the member', async () => {
    const contractId = await createContract('5000.00');
    const paymentId = await createCheckoutPayment(contractId, '5000.00');
    await db.update(contracts).set({ endDate: addDays(localToday(), -1) }).where(eq(contracts.id, contractId));
    const member = eq(members.id, TEST_MEMBER_ID);
    await db.update(members).set({ status: 'EXPIRED' }).where(member);
    const log = vi.spyOn(console, 'log');
    try {
      const res = await stripeCompleted(paymentId, 'cs_late', 5000);
      expect(res.status).toBe(200);
      expect(await getPayment(paymentId)).toMatchObject({ receiptNo: 'cs_late', status: 'COMPLETED' });
      expect(await getContract(contractId)).toMatchObject({ status: 'DRAFT', paymentStatus: 'PAID', paidAmount: '5000.00' });
      expect(await db.select({ status: members.status }).from(members).where(member)).toEqual([{ status: 'EXPIRED' }]);
      expect(log).not.toHaveBeenCalledWith(expect.stringContaining(`Contract ${contractId} activated`));
    } finally {
      log.mockRestore();
      await db.update(members).set({ status: 'ACTIVE' }).where(member);
    }
  });

  it('webhook: credits an unsigned draft without activating it, unless the gym does not require signatures', async () => {
    const api = createAuthClient(token);
    const requireSignature = async (requireContractSignature: boolean) =>
      expect((await api.patch('/api/tenant/settings', { system: { businessSettings: { requireContractSignature } } })).status).toBe(200);
    const payUnsigned = async () => {
      const contractId = await createContract('5000.00');
      await db.update(contracts).set({ contractPdf: null }).where(eq(contracts.id, contractId));
      const paymentId = await createCheckoutPayment(contractId, '5000.00');
      expect((await stripeCompleted(paymentId, `cs_${paymentId}`, 5000)).status).toBe(200);
      expect((await getPayment(paymentId)).status).toBe('COMPLETED');
      return getContract(contractId);
    };
    try {
      await requireSignature(true);
      expect(await payUnsigned()).toMatchObject({ status: 'DRAFT', paymentStatus: 'PAID', paidAmount: '5000.00' });
      await requireSignature(false);
      expect(await payUnsigned()).toMatchObject({ status: 'ACTIVE', paymentStatus: 'PAID' });
    } finally {
      await requireSignature(true);
    }
  });

  it('refuses an online payment of money that was written off, before LINE Pay captures it', async () => {
    const contractId = await createContract('100', 'ACTIVE');
    const paymentId = await createCheckoutPayment(contractId, '100');
    await db.insert(contractReceivables).values({ tenantId: TEST_TENANT_ID, contractId, dueDate: localToday(), amount: '100', writtenOffAmount: '40' });
    const capture = vi.spyOn(globalThis, 'fetch');
    try {
      const confirmed = await app.request(`/api/payments/webhook/linepay/confirm?transactionId=1234&orderId=${paymentId}`);
      expect(confirmed.headers.get('location')).toContain('/payment/error');
      expect(capture).not.toHaveBeenCalled();
      expect((await stripeCompleted(paymentId, 'cs_written_off', 100)).status).toBe(500);
      expect(await getContract(contractId)).toMatchObject({ paidAmount: '0.00' });
    } finally {
      capture.mockRestore();
    }
  });

  it('webhook: full payment marks the payment processed and activates the DRAFT contract', async () => {
    const contractId = await createContract('5000.00');
    const paymentId = await createCheckoutPayment(contractId, '5000.00');

    const res = await stripeCompleted(paymentId, 'cs_full', 5000);

    expect(res.status).toBe(200);
    expect(await getPayment(paymentId)).toMatchObject({ receiptNo: 'cs_full', status: 'COMPLETED' });
    expect(await getContract(contractId)).toMatchObject({
      status: 'ACTIVE',
      paymentStatus: 'PAID',
      paidAmount: '5000.00',
    });
  });

  it('webhook: replayed and concurrent duplicate webhooks are applied once', async () => {
    const contractId = await createContract('5000.00');
    const paymentId = await createCheckoutPayment(contractId, '5000.00');

    const responses = await Promise.all([
      stripeCompleted(paymentId, 'cs_dup', 5000),
      stripeCompleted(paymentId, 'cs_dup', 5000),
      stripeCompleted(paymentId, 'cs_dup', 5000),
    ]);
    const replay = await stripeCompleted(paymentId, 'cs_dup', 5000);
    // a different transaction for an already processed payment is not counted again
    const otherCharge = await stripeCompleted(paymentId, 'cs_other', 5000);

    expect([...responses, replay, otherCharge].map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(await getPayment(paymentId)).toMatchObject({ receiptNo: 'cs_dup', status: 'COMPLETED' });
    const paymentRows = await db.select().from(payments).where(eq(payments.contractId, contractId));
    expect(paymentRows).toHaveLength(1);
    expect(await getContract(contractId)).toMatchObject({ status: 'ACTIVE', paidAmount: '5000.00' });
  });

  it('webhook: never re-activates a contract that is not DRAFT', async () => {
    const contractId = await createContract('5000.00', 'PAUSED');
    const paymentId = await createCheckoutPayment(contractId, '5000.00');

    const res = await stripeCompleted(paymentId, 'cs_paused', 5000);

    expect(res.status).toBe(200);
    expect(await getContract(contractId)).toMatchObject({ status: 'PAUSED', paymentStatus: 'PAID' });
  });

  it('webhook: underpaid amount leaves the payment unprocessed and the contract untouched', async () => {
    const contractId = await createContract('5000.00');
    const paymentId = await createCheckoutPayment(contractId, '5000.00');

    const res = await stripeCompleted(paymentId, 'cs_under', 4999.99);

    expect(res.status).toBe(200);
    expect(await getPayment(paymentId)).toMatchObject({ receiptNo: null, status: 'PENDING' });
    expect(await getContract(contractId)).toMatchObject({
      status: 'DRAFT',
      paymentStatus: 'UNPAID',
      paidAmount: '0.00',
    });
  });

  it('webhook: a partial (deposit) payment records PARTIAL but does not activate', async () => {
    const contractId = await createContract('10000.00');
    const paymentId = await createCheckoutPayment(contractId, '3000.00');

    const res = await stripeCompleted(paymentId, 'cs_deposit', 3000);

    expect(res.status).toBe(200);
    expect(await getContract(contractId)).toMatchObject({
      status: 'DRAFT',
      paymentStatus: 'PARTIAL',
      paidAmount: '3000.00',
    });
  });

  it('webhook: an abandoned (unpaid) checkout row is not counted as paid', async () => {
    const contractId = await createContract('10000.00');
    const abandonedId = await createCheckoutPayment(contractId, '5000.00'); // abandoned, never paid
    const paymentId = await createCheckoutPayment(contractId, '3000.00');

    await stripeCompleted(paymentId, 'cs_after_abandoned', 3000);

    expect(await getContract(contractId)).toMatchObject({
      paymentStatus: 'PARTIAL',
      paidAmount: '3000.00',
    });
    expect((await getPayment(abandonedId)).status).toBe('PENDING');
    expect((await getPayment(paymentId)).status).toBe('COMPLETED');
  });

  it('POST /api/payments: an open (PENDING) checkout is not counted in the contract total', async () => {
    const contractId = await createContract('5000.00', 'ACTIVE');
    await createCheckoutPayment(contractId, '5000.00'); // checkout opened, never paid

    expect((await staffPayment(contractId, 2000)).status).toBe(201);

    expect(await getContract(contractId)).toMatchObject({ paidAmount: '2000.00', paymentStatus: 'PARTIAL' });
    const rows = await db.select().from(payments).where(eq(payments.contractId, contractId));
    expect(rows.map((r) => r.status).sort()).toEqual(['COMPLETED', 'PENDING']);
  });

  it('webhook: an open checkout becomes counted once the gateway completes it', async () => {
    const contractId = await createContract('5000.00', 'ACTIVE');
    const paymentId = await createCheckoutPayment(contractId, '5000.00');
    expect((await staffPayment(contractId, 0)).status).toBe(400);

    expect(await getContract(contractId)).toMatchObject({ paidAmount: '0.00', paymentStatus: 'UNPAID' });

    await stripeCompleted(paymentId, 'cs_later', 5000);

    expect(await getContract(contractId)).toMatchObject({ paidAmount: '5000.00', paymentStatus: 'PAID' });
  });

  it('webhook: an expired Stripe checkout is marked FAILED and never counted', async () => {
    const contractId = await createContract('5000.00');
    const expiredId = await createCheckoutPayment(contractId, '5000.00');
    const paidId = await createCheckoutPayment(contractId, '1000.00');
    await stripeCompleted(paidId, 'cs_paid_before_expiry', 1000);

    const res = await stripeEvent('checkout.session.expired', expiredId);
    // expiry of an already completed payment must not undo it
    const lateExpiry = await stripeEvent('checkout.session.expired', paidId);

    expect([res.status, lateExpiry.status]).toEqual([200, 200]);
    const expiredAudit = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, expiredId));
    expect(expiredAudit.find(row => row.action === 'update')).toMatchObject({
      actorType: 'system', metadata: { source: 'webhook:stripe' },
    });
    expect((await getPayment(expiredId)).status).toBe('FAILED');
    expect((await getPayment(paidId)).status).toBe('COMPLETED');
    expect(await getContract(contractId)).toMatchObject({ paidAmount: '1000.00', paymentStatus: 'PARTIAL' });
  });

  it('GET /api/payments/summary counts only completed payments', async () => {
    const summary = async () => {
      const res = await authRequest(`/api/payments/summary?branchId=${TEST_BRANCH_ID}`, { token });
      return (await res.json()).data.totalIncome as number;
    };
    const contractId = await createContract('9000.00');
    const before = await summary();

    const paymentId = await createCheckoutPayment(contractId, '4000.00');
    expect(await summary()).toBe(before);

    await stripeCompleted(paymentId, 'cs_summary', 4000);
    expect(await summary()).toBe(before + 4000);
  });

  it('GET /api/payments/summary: an endDate of today includes payments recorded today', async () => {
    const today = localToday(new Date());
    const summary = async () => {
      const res = await authRequest(
        `/api/payments/summary?branchId=${TEST_BRANCH_ID}&startDate=${today}&endDate=${today}`,
        { token },
      );
      expect(res.status).toBe(200);
      return (await res.json()).data.totalIncome as number;
    };
    const contractId = await createContract('9000.00', 'ACTIVE');
    const before = await summary();

    expect((await staffPayment(contractId, 1200)).status).toBe(201);

    expect(await summary()).toBe(before + 1200);
  });

  it('GET /api/payments filters by type, status, date range and search', async () => {
    const contractId = await createContract('9000.00', 'ACTIVE');
    const { contractNo } = await getContract(contractId);
    const pendingId = await createCheckoutPayment(contractId, '500.00');
    expect((await staffPayment(contractId, 3000)).status).toBe(201);
    const refund = await authRequest('/api/payments', {
      method: 'POST',
      token,
      body: JSON.stringify({
        contractId, memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, amount: 400,
        paymentMethod: 'BANK_TRANSFER', paymentType: 'REFUND', paymentDate: '2024-03-15',
      }),
    });
    expect(refund.status).toBe(201);

    const list = async (query: string) => {
      const res = await authRequest(`/api/payments?contractId=${contractId}&${query}`, { token });
      expect(res.status).toBe(200);
      const json = await res.json();
      return { ids: json.data.map((p: { id: string }) => p.id) as string[], json };
    };

    const all = await list('');
    expect(all.json.meta.total).toBe(3);
    // flat payment fields with the joined member/contract nested
    expect(all.json.data[0]).toMatchObject({
      contractId,
      member: { id: TEST_MEMBER_ID },
      contract: { id: contractId, contractNo },
    });

    const refunds = await list('type=REFUND');
    expect(refunds.json.data).toHaveLength(1);
    expect(refunds.json.data[0]).toMatchObject({ type: 'REFUND', amount: '400.00', paymentMethod: 'BANK_TRANSFER' });

    expect((await list('status=PENDING')).ids).toEqual([pendingId]);
    expect((await list('startDate=2024-03-15&endDate=2024-03-15')).ids).toEqual([refunds.json.data[0].id]);
    // Days are Taiwan days: 01:00 on 03-16 local is still 03-15 in UTC, yet belongs to 03-16
    const [late] = await db.insert(payments).values({
      contractId, memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID,
      amount: '1', paymentMethod: 'CASH', paymentDate: new Date('2024-03-16T01:00:00+08:00'),
    }).returning({ id: payments.id });
    expect((await list('startDate=2024-03-16&endDate=2024-03-16')).ids).toEqual([late!.id]);
    expect((await list('startDate=2024-03-15&endDate=2024-03-15')).ids).toEqual([refunds.json.data[0].id]);
    expect((await list(`search=${contractNo}`)).json.meta.total).toBe(4);
    expect((await list('search=no-such-member-or-contract')).json.meta.total).toBe(0);
  });

  // Webhooks are mounted ahead of the staff-auth payments router (src/app.ts)
  it('gateway webhooks are reachable through the full app without a staff session', async () => {
    const contractId = await createContract('5000.00');
    const paymentId = await createCheckoutPayment(contractId, '5000.00');
    const req = stripeCompletedRequest(paymentId, 'cs_full_app', 5000);

    const res = await app.request('/api/payments/webhook/stripe', {
      method: 'POST',
      headers: req.headers,
      body: await req.text(),
    });

    expect(res.status).toBe(200);
    expect((await getPayment(paymentId)).receiptNo).toBe('cs_full_app');
  });

  it('non-webhook /api/payments routes still require a staff session', async () => {
    for (const [method, path] of [
      ['GET', '/api/payments'],
      ['POST', '/api/payments'],
      ['GET', '/api/payments/webhook'],
      ['GET', '/api/payments/webhook/unknown'],
    ] as const) {
      const res = await app.request(path, { method });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });

  it('POST /api/payments: a retry with the same Idempotency-Key records nothing twice, and a refusal is not stored', async () => {
    const contractId = await createContract('1000.00', 'ACTIVE');
    const send = (amount: number, key: string, paymentType: 'INCOME' | 'REFUND' = 'INCOME') => authRequest('/api/payments', {
      method: 'POST', token, headers: { 'Idempotency-Key': key },
      body: JSON.stringify({ contractId, memberId: TEST_MEMBER_ID, branchId: TEST_BRANCH_ID, amount, paymentMethod: 'CASH', paymentType }),
    });
    for (const [amount, type] of [[300, 'INCOME'], [100, 'REFUND']] as const) {
      const [first, second] = await Promise.all([send(amount, `${contractId}-${type}`, type), send(amount, `${contractId}-${type}`, type)]);
      expect([first.status, second.status]).toEqual([201, 201]);
      expect(await second.json()).toEqual(await first.json());
    }
    expect(await db.select().from(payments).where(eq(payments.contractId, contractId))).toHaveLength(2);

    expect((await send(900, `${contractId}-over`)).status).toBe(400);
    await db.update(contracts).set({ totalAmount: '5000' }).where(eq(contracts.id, contractId));
    expect((await send(900, `${contractId}-over`)).status).toBe(201);
  });
});
