import { runAsSystem } from '../services/audit-context.js';
import { Hono } from 'hono';
import { db, payments, contracts } from '../db/index.js';
import { eq, and, gte, sum } from 'drizzle-orm';
import { localToday } from '../utils/report-dates.js';
import { activateMemberForContract } from '../services/member-status.js';
import {
  isGatewayEnabled,
  verifyStripeWebhook,
  verifyECPayWebhook,
  verifyLinePayWebhook,
  confirmLinePayPayment,
} from '../services/payment.js';
import { recalculateContractPayment, toCents } from '../services/contract-payment.js';
import { collectibleCents, instalmentsOf } from '../services/contract-receivables.js';
import { awaitsSignature } from '../services/contract-review.js';

// =============================================================================
// PAYMENT WEBHOOK ROUTES
// =============================================================================
// Handles callbacks from payment gateways

const PAYMENT_SUCCESS_SELECT = {
  amount: payments.amount,
  contractId: payments.contractId,
  tenantId: payments.tenantId,
  receiptNo: payments.receiptNo,
  status: payments.status,
};

const app = new Hono();

// -----------------------------------------------------------------------------
// POST /api/payments/webhook/stripe - Stripe Webhook
// -----------------------------------------------------------------------------

app.post('/stripe', (_, next) => runAsSystem('webhook:stripe', next), async (c) => {
  const signature = c.req.header('stripe-signature');
  if (!signature) {
    return c.json({ error: 'Missing signature' }, 400);
  }

  const rawBody = await c.req.text();

  if (!verifyStripeWebhook(rawBody, signature)) {
    return c.json({ error: 'Invalid signature' }, 401);
  }

  try {
    const event = JSON.parse(rawBody) as {
      type: string;
      data: {
        object: {
          id?: string;
          metadata?: { payment_id?: string; contract_id?: string };
          payment_status?: string;
          status?: string;
          amount_total?: number | null;
        };
      };
    };

    console.log(`[Stripe Webhook] Received event: ${event.type}`);

    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object;
        const paymentId = session.metadata?.payment_id;

        if (paymentId && session.payment_status === 'paid') {
          // Payment was successful
          // amount_total is in the smallest currency unit; checkout sessions are
          // stored as minor units by Stripe (1 TWD = 100 minor units)
          await handlePaymentSuccess(paymentId, {
            gateway: 'stripe',
            transactionId: session.id ?? '',
            paidAmount: typeof session.amount_total === 'number' ? session.amount_total / 100 : NaN,
          });
        }
        break;
      }

      case 'checkout.session.expired': {
        const session = event.data.object;
        const paymentId = session.metadata?.payment_id;

        if (paymentId) {
          // The checkout can no longer be paid: close the open row. Only a PENDING
          // row changes, so a completed payment is never touched by this event.
          await db.transaction(tx => tx
            .update(payments)
            .set({ status: 'FAILED' })
            .where(and(eq(payments.id, paymentId), eq(payments.status, 'PENDING'))));
          console.log(`[Stripe Webhook] Session expired for payment ${paymentId}`);
        }
        break;
      }

      case 'payment_intent.succeeded': {
        // Handle direct payment intent (for future use)
        console.log(`[Stripe Webhook] Payment intent succeeded: ${event.data.object.id}`);
        break;
      }

      case 'payment_intent.payment_failed': {
        // Handle failed payment
        console.log(`[Stripe Webhook] Payment intent failed: ${event.data.object.id}`);
        break;
      }

      default:
        console.log(`[Stripe Webhook] Unhandled event type: ${event.type}`);
    }

    return c.json({ received: true });

  } catch (error) {
    console.error('[Stripe Webhook] Error:', error);
    return c.json({ error: 'Webhook processing failed' }, 500);
  }
});

// -----------------------------------------------------------------------------
// POST /api/payments/webhook/ecpay - ECPay Webhook
// -----------------------------------------------------------------------------

app.post('/ecpay', (_, next) => runAsSystem('webhook:ecpay', next), async (c) => {
  const contentType = c.req.header('content-type');
  let params: Record<string, string>;

  if (contentType?.includes('application/x-www-form-urlencoded')) {
    const body = await c.req.parseBody();
    params = Object.fromEntries(
      Object.entries(body).map(([k, v]) => [k, String(v)])
    );
  } else {
    // Try to parse as JSON
    try {
      params = await c.req.json();
    } catch {
      return c.text('0|ErrorMessage=Invalid content type', 200);
    }
  }

  // CheckMacValue is computable by anyone when HashKey/HashIV are unset
  if (!isGatewayEnabled('ecpay') || !verifyECPayWebhook(params)) {
    console.error('[ECPay Webhook] Invalid CheckMacValue');
    return c.text('0|ErrorMessage=Invalid CheckMacValue', 200);
  }

  try {
    const rtnCode = params.RtnCode;
    const rtnMsg = params.RtnMsg;
    const tradeNo = params.TradeNo;
    const merchantTradeNo = params.MerchantTradeNo;
    const paymentId = params.CustomField1;
    // CustomField2 contains contractId for reference

    console.log(`[ECPay Webhook] TradeNo: ${tradeNo}, RtnCode: ${rtnCode}, RtnMsg: ${rtnMsg}`);

    if (params.SimulatePaid === '1') {
      // Simulated payment triggered from the ECPay merchant dashboard - no money received
      console.log(`[ECPay Webhook] Ignoring simulated payment for ${merchantTradeNo}`);
    } else if (rtnCode === '1') {
      // Payment successful
      if (paymentId) {
        await handlePaymentSuccess(paymentId, {
          gateway: 'ecpay',
          transactionId: tradeNo || merchantTradeNo,
          paidAmount: Number(params.TradeAmt),
        });
      }
    } else {
      // Payment failed
      console.log(`[ECPay Webhook] Payment failed: ${rtnMsg}`);
    }

    // ECPay requires "1|OK" response for successful processing
    return c.text('1|OK', 200);

  } catch (error) {
    console.error('[ECPay Webhook] Error:', error);
    return c.text('0|ErrorMessage=Processing failed', 200);
  }
});

// -----------------------------------------------------------------------------
// GET|POST /api/payments/webhook/linepay/confirm - LINE Pay Confirm
// -----------------------------------------------------------------------------
// LINE Pay redirects the user's browser here (GET) with ?transactionId&orderId
// after they approve the payment. orderId is our payment id.

class CaptureRejected extends Error {}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

app.on(['GET', 'POST'], '/linepay/confirm', (_, next) => runAsSystem('webhook:linepay', next), async (c) => {
  const frontendUrl = process.env.FRONTEND_URL;
  const transactionId = c.req.query('transactionId');
  const orderId = c.req.query('orderId');

  if (!transactionId || !orderId || !/^\d+$/.test(transactionId) || !UUID_RE.test(orderId)) {
    return c.redirect(`${frontendUrl}/payment/error?message=Missing parameters`);
  }

  const successUrl = `${frontendUrl}/payment/success?payment_id=${orderId}`;

  try {
    const paid = await handlePaymentSuccess(orderId, { gateway: 'linepay', transactionId });
    return c.redirect(paid ? successUrl : `${frontendUrl}/payment/error?message=Processing failed`);
  } catch (error) {
    console.error('[LINE Pay Webhook] Error:', error);
    const message = error instanceof CaptureRejected ? error.message : 'Processing failed';
    return c.redirect(`${frontendUrl}/payment/error?message=${encodeURIComponent(message)}`);
  }
});

// -----------------------------------------------------------------------------
// POST /api/payments/webhook/linepay - LINE Pay Webhook (for async notifications)
// -----------------------------------------------------------------------------

app.post('/linepay', (_, next) => runAsSystem('webhook:linepay', next), async (c) => {
  const signature = c.req.header('X-Line-Signature');
  const rawBody = await c.req.text();

  if (!signature || !verifyLinePayWebhook(signature, rawBody)) {
    return c.json({ error: 'Invalid or missing signature' }, 401);
  }

  try {
    const event = JSON.parse(rawBody) as {
      type: string;
      result: {
        transactionId?: string;
        orderId?: string;
        returnCode?: string;
      };
    };

    console.log(`[LINE Pay Webhook] Received event: ${event.type}`);

    // Handle different event types
    switch (event.type) {
      case 'payment':
        if (event.result.returnCode === '0000') {
          console.log(`[LINE Pay Webhook] Payment confirmed: ${event.result.transactionId}`);
        }
        break;

      case 'refund':
        console.log(`[LINE Pay Webhook] Refund completed: ${event.result.transactionId}`);
        break;

      default:
        console.log(`[LINE Pay Webhook] Unhandled event: ${event.type}`);
    }

    return c.json({ received: true });

  } catch (error) {
    console.error('[LINE Pay Webhook] Error:', error);
    return c.json({ error: 'Webhook processing failed' }, 500);
  }
});

// -----------------------------------------------------------------------------
// Helper Functions
// -----------------------------------------------------------------------------

interface PaymentSuccessDetails {
  gateway: string;
  /** Gateway transaction id; stored in payments.receiptNo as the processed marker */
  transactionId: string;
  /** Amount reported by the gateway, in the same unit as payments.amount */
  paidAmount?: number;
}

/**
 * Record a successful gateway payment and update its contract.
 *
 * Runs in one transaction with the payment row locked (SELECT ... FOR UPDATE),
 * so retried and concurrent duplicate webhooks are serialized. Gateway rows are
 * created at checkout as status PENDING with receiptNo = NULL; success sets
 * status COMPLETED and receiptNo to the gateway transaction id. A payment that
 * is already COMPLETED (or carries a transaction id) is never processed again,
 * and only COMPLETED rows count towards the contract's paid total.
 */
async function handlePaymentSuccess(paymentId: string, details: PaymentSuccessDetails): Promise<boolean> {
  if (!details.transactionId) {
    console.warn(`[Payment Success] Payment ${paymentId} via ${details.gateway} has no transaction id; ignored`);
    return false;
  }

  try {
    return await db.transaction(async (tx) => {
      const [payment] = await tx
        .select(PAYMENT_SUCCESS_SELECT)
        .from(payments)
        .where(eq(payments.id, paymentId))
        .limit(1)
        .for('update');

      if (!payment) {
        console.warn(`[Payment Success] Payment ${paymentId} not found`);
        return false;
      }

      if (payment.status === 'COMPLETED' || payment.receiptNo) {
        if (payment.receiptNo === details.transactionId) {
          console.log(
            `[Payment Success] Payment ${paymentId} already processed ` +
            `(transaction ${details.transactionId}); duplicate webhook ignored`,
          );
        } else {
          // Possibly a second charge for the same payment - needs manual reconciliation
          console.error(
            `[Payment Success] Payment ${paymentId} already processed with transaction ` +
            `${payment.receiptNo}; ignoring different transaction ${details.transactionId} ` +
            `via ${details.gateway} (not counted, reconcile manually)`,
          );
        }
        return payment.receiptNo === details.transactionId;
      }

      let amount = details.paidAmount;
      if (details.gateway === 'linepay') {
        if (payment.status !== 'PENDING') return false;
        // Serialize the capture with front-desk collections and cancellations.
        if (payment.contractId) {
          const [contract] = await tx.select({ status: contracts.status, total: contracts.totalAmount })
            .from(contracts).where(and(eq(contracts.id, payment.contractId), eq(contracts.tenantId, payment.tenantId)))
            .limit(1).for('update');
          if (!contract || contract.status !== 'ACTIVE') return false;
          const [ledger] = await tx.select({ total: sum(payments.amount) }).from(payments)
            .where(and(eq(payments.contractId, payment.contractId), eq(payments.tenantId, payment.tenantId),
              eq(payments.type, 'INCOME'), eq(payments.status, 'COMPLETED')));
          if (toCents(payment.amount) > collectibleCents(contract.total, await instalmentsOf(tx, payment.contractId)) - toCents(ledger?.total)) return false;
        }
        const result = await confirmLinePayPayment(details.transactionId, Number(payment.amount));
        if (!result.success) throw new CaptureRejected(result.error || 'Confirm failed');
        if (result.orderId !== paymentId) throw new Error('Payment order mismatch');
        amount = result.paidAmount;
      }

      const paidCents = toCents(amount ?? NaN);
      // ECPay reports TotalAmount in whole TWD
      const expectedCents = details.gateway === 'ecpay'
        ? toCents(Math.round(Number(payment.amount)))
        : toCents(payment.amount);

      // A missing amount (NaN) also fails this check
      if (paidCents !== expectedCents) {
        console.warn(
          `[Payment Success] Payment ${paymentId} amount mismatch via ${details.gateway}: ` +
          `paid ${amount}, expected ${payment.amount}`,
        );
        return false;
      }

      // Mark the payment processed with the gateway transaction details
      await tx
        .update(payments)
        .set({
          status: 'COMPLETED',
          paymentDate: new Date(),
          receiptNo: details.transactionId,
          notes: `Paid via ${details.gateway} - Transaction: ${details.transactionId}`,
        })
        .where(eq(payments.id, paymentId));

      if (payment.contractId) {
        const summary = await recalculateContractPayment(tx, payment.contractId, payment.tenantId);

        if (summary && toCents(summary.paidAmount) > collectibleCents(summary.totalAmount, await instalmentsOf(tx, payment.contractId))) {
          throw new Error(`Payment ${paymentId} exceeds the contract balance; reconcile gateway transaction ${details.transactionId}`);
        }

        // Partial payments (deposits/instalments) never auto-activate; staff do that manually
        // A verified whole-TWD ECPay charge also settles its checkout's fractional face value.
        const settledCents = details.gateway === 'ecpay' ? Math.max(paidCents, toCents(payment.amount)) : paidCents;
        if (summary && await awaitsSignature(summary, payment.tenantId, tx)) {
          console.warn(`[Payment Success] Contract ${payment.contractId} not activated: not signed yet`);
        } else if (summary && settledCents >= toCents(summary.totalAmount)) {
          // Only DRAFT -> ACTIVE; never re-activate paused/expired/cancelled contracts
          const [activated] = await tx
            .update(contracts)
            .set({ status: 'ACTIVE' })
            .where(and(
              eq(contracts.id, payment.contractId),
              eq(contracts.tenantId, payment.tenantId),
              eq(contracts.status, 'DRAFT'),
              gte(contracts.endDate, localToday()),
            ))
            .returning({ memberId: contracts.memberId });
          if (activated) {
            await activateMemberForContract(tx, activated.memberId);
            console.log(`[Payment Success] Contract ${payment.contractId} activated`);
          }
        } else {
          console.warn(
            `[Payment Success] Contract ${payment.contractId} not activated: ` +
            `paid ${amount} does not cover contract total`,
          );
        }
      }

      console.log(`[Payment Success] Payment ${paymentId} completed via ${details.gateway}`);
      return true;
    });
  } catch (error) {
    console.error('[Payment Success] Error:', error);
    throw error;
  }
}

export default app;
