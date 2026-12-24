import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'crypto';

// =============================================================================
// Mock global fetch for gateway API calls
// =============================================================================

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

import {
  initPaymentService,
  isGatewayEnabled,
  verifyStripeWebhook,
  verifyECPayWebhook,
  verifyLinePayWebhook,
  confirmLinePayPayment,
  parseLinePayJson,
  describeGatewayModes,
} from '../src/services/payment.js';

// =============================================================================
// TESTS
// =============================================================================

/** Mock a LINE Pay API response (the service reads response.text()) */
function mockLinePayResponse(body: string | Record<string, unknown>) {
  mockFetch.mockResolvedValueOnce({
    ok: true,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  });
}

describe('Payment Service', () => {
  beforeEach(() => {
    // resetAllMocks clears calls, results AND the mockReturnValueOnce queue
    // clearAllMocks only clears calls/results, leaving queued values that leak between tests
    vi.resetAllMocks();

    // Reset to clean state — re-init with empty config
    initPaymentService({
      stripe: { secretKey: '', publishableKey: '', webhookSecret: '' },
      ecpay: { merchantId: '', hashKey: '', hashIv: '' },
      linepay: { channelId: '', channelSecret: '', apiUrl: 'https://api-pay.line.me' },
    });
  });

  // ---------------------------------------------------------------------------
  // initPaymentService
  // ---------------------------------------------------------------------------

  describe('initPaymentService', () => {
    it('應該支援只初始化部分閘道', () => {
      initPaymentService({
        stripe: { secretKey: 'sk_test_123' },
      });

      expect(isGatewayEnabled('stripe')).toBe(true);
      expect(isGatewayEnabled('ecpay')).toBe(false);
      expect(isGatewayEnabled('linepay')).toBe(false);
    });

    it('應該支援同時初始化多個閘道', () => {
      initPaymentService({
        stripe: { secretKey: 'sk_test_123' },
        ecpay: { merchantId: 'M123', hashKey: 'key', hashIv: 'iv' },
        linepay: { channelId: 'ch123', channelSecret: 'secret' },
      });

      expect(isGatewayEnabled('stripe')).toBe(true);
      expect(isGatewayEnabled('ecpay')).toBe(true);
      expect(isGatewayEnabled('linepay')).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // isGatewayEnabled
  // ---------------------------------------------------------------------------

  describe('isGatewayEnabled', () => {
    it('Stripe: 有 secretKey 時應該為 true', () => {
      initPaymentService({ stripe: { secretKey: 'sk_test_123' } });
      expect(isGatewayEnabled('stripe')).toBe(true);
    });

    it('Stripe: 沒有 secretKey 時應該為 false', () => {
      expect(isGatewayEnabled('stripe')).toBe(false);
    });

    it('ECPay: 需要 merchantId、hashKey、hashIv 三者皆有', () => {
      initPaymentService({
        ecpay: { merchantId: 'M123', hashKey: 'key', hashIv: 'iv' },
      });
      expect(isGatewayEnabled('ecpay')).toBe(true);
    });

    it('ECPay: 缺少任何一個欄位應該為 false', () => {
      initPaymentService({
        ecpay: { merchantId: 'M123', hashKey: 'key' },
      });
      expect(isGatewayEnabled('ecpay')).toBe(false);
    });

    it('LINE Pay: 需要 channelId 和 channelSecret', () => {
      initPaymentService({
        linepay: { channelId: 'ch123', channelSecret: 'secret' },
      });
      expect(isGatewayEnabled('linepay')).toBe(true);
    });

    it('LINE Pay: 缺少 channelSecret 應該為 false', () => {
      initPaymentService({
        linepay: { channelId: 'ch123' },
      });
      expect(isGatewayEnabled('linepay')).toBe(false);
    });

    it('Manual: 永遠為 true', () => {
      expect(isGatewayEnabled('manual')).toBe(true);
    });

    it('未知閘道應該為 false', () => {
      expect(isGatewayEnabled('unknown' as any)).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // verifyStripeWebhook
  // ---------------------------------------------------------------------------

  describe('verifyStripeWebhook', () => {
    const webhookSecret = 'whsec_test_secret';

    beforeEach(() => {
      initPaymentService({
        stripe: { secretKey: 'sk_test', webhookSecret },
      });
    });

    it('應該驗證有效的 Stripe webhook 簽名', () => {
      const payload = '{"type":"checkout.session.completed"}';
      const timestamp = Math.floor(Date.now() / 1000).toString();

      const signedPayload = `${timestamp}.${payload}`;
      const expectedSig = crypto
        .createHmac('sha256', webhookSecret)
        .update(signedPayload)
        .digest('hex');

      const signature = `t=${timestamp},v1=${expectedSig}`;

      expect(verifyStripeWebhook(payload, signature)).toBe(true);
    });

    function signStripe(payload: string, timestamp: string, secret = webhookSecret) {
      return crypto.createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
    }

    it('應該拒絕時間戳記超過 300 秒容許範圍的有效簽名 (replay)', () => {
      const payload = '{"type":"checkout.session.completed"}';
      const staleTimestamp = (Math.floor(Date.now() / 1000) - 301).toString();
      const signature = `t=${staleTimestamp},v1=${signStripe(payload, staleTimestamp)}`;

      expect(verifyStripeWebhook(payload, signature)).toBe(false);
    });

    it('應該拒絕未來超過 300 秒的時間戳記', () => {
      const payload = '{}';
      const futureTimestamp = (Math.floor(Date.now() / 1000) + 301).toString();
      const signature = `t=${futureTimestamp},v1=${signStripe(payload, futureTimestamp)}`;

      expect(verifyStripeWebhook(payload, signature)).toBe(false);
    });

    it('時間戳記在容許範圍內但簽名錯誤 (同長度) 應該拒絕', () => {
      const payload = '{}';
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const wrongSig = signStripe(payload, timestamp, 'whsec_other_secret');

      expect(verifyStripeWebhook(payload, `t=${timestamp},v1=${wrongSig}`)).toBe(false);
    });

    it('多個 v1 簽名中只要有一個有效就應該接受 (secret rotation)', () => {
      const payload = '{"type":"checkout.session.completed"}';
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const oldSig = signStripe(payload, timestamp, 'whsec_old_secret');
      const signature = `t=${timestamp},v1=${oldSig},v1=${signStripe(payload, timestamp)}`;

      expect(verifyStripeWebhook(payload, signature)).toBe(true);
    });

    it('非數字的時間戳記應該拒絕', () => {
      const payload = '{}';
      const signature = `t=abc,v1=${signStripe(payload, 'abc')}`;

      expect(verifyStripeWebhook(payload, signature)).toBe(false);
    });

    it('應該拒絕被竄改的 payload', () => {
      const originalPayload = '{"type":"checkout.session.completed"}';
      const timestamp = Math.floor(Date.now() / 1000).toString();

      const signedPayload = `${timestamp}.${originalPayload}`;
      const expectedSig = crypto
        .createHmac('sha256', webhookSecret)
        .update(signedPayload)
        .digest('hex');

      const signature = `t=${timestamp},v1=${expectedSig}`;
      const tamperedPayload = '{"type":"payment_intent.succeeded","amount":999999}';

      expect(verifyStripeWebhook(tamperedPayload, signature)).toBe(false);
    });

    it('應該拒絕缺少 timestamp 的簽名', () => {
      const payload = '{}';
      const signature = 'v1=somesignature';

      expect(verifyStripeWebhook(payload, signature)).toBe(false);
    });

    it('應該拒絕缺少 v1 的簽名', () => {
      const payload = '{}';
      const signature = 't=123456';

      expect(verifyStripeWebhook(payload, signature)).toBe(false);
    });

    it('未設定 webhookSecret 時應該返回 false', () => {
      initPaymentService({
        stripe: { secretKey: 'sk_test', webhookSecret: '' },
      });

      // A current timestamp signed with the empty key: anyone could compute this
      const t = Math.floor(Date.now() / 1000).toString();
      const forged = crypto.createHmac('sha256', '').update(`${t}.{}`).digest('hex');

      expect(verifyStripeWebhook('{}', `t=${t},v1=${forged}`)).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // verifyECPayWebhook
  // ---------------------------------------------------------------------------

  describe('verifyECPayWebhook', () => {
    beforeEach(() => {
      initPaymentService({
        ecpay: {
          merchantId: '2000132',
          hashKey: '5294y06JbISpM5x9',
          hashIv: 'v77hoKGq4kWxNNIS',
        },
      });
    });

    it('驗證綠界官方付款通知範例並拒絕竄改金額', () => {
      // Official callback: https://developers.ecpay.com.tw/2878/
      // Public sandbox credentials: https://developers.ecpay.com.tw/2856/
      initPaymentService({
        ecpay: { merchantId: '3002607', hashKey: 'pwFHCqoQZGmho4w6', hashIv: 'EkRm7iFT261dpevs' },
      });
      const params = {
        CustomField1: '',
        CustomField2: '',
        CustomField3: '',
        CustomField4: '',
        MerchantID: '3002607',
        MerchantTradeNo: 'D9RMXNrihUYM',
        PaymentDate: '2024/12/31 12:26:09',
        PaymentType: 'Credit_CreditCard',
        PaymentTypeChargeFee: '10',
        RtnCode: '1',
        RtnMsg: '交易成功',
        SimulatePaid: '0',
        StoreID: '',
        TradeAmt: '402',
        TradeDate: '2024/12/31 12:25:43',
        TradeNo: '2412311225437371',
        CheckMacValue: '85D927637935683EA756CDEF76498FEB9F5D098A7A1AC4F0CB3B3609A9D4116A',
      };

      expect(verifyECPayWebhook(params)).toBe(true);
      expect(verifyECPayWebhook({ ...params, TradeAmt: '1' })).toBe(false);
    });

    it('應該拒絕無效的 CheckMacValue', () => {
      const params: Record<string, string> = {
        MerchantID: '2000132',
        RtnCode: '1',
        TradeNo: '123',
        CheckMacValue: 'INVALID_MAC_VALUE',
      };

      expect(verifyECPayWebhook(params)).toBe(false);
    });

    it('應該拒絕缺少 CheckMacValue 的請求', () => {
      const params: Record<string, string> = {
        MerchantID: '2000132',
        RtnCode: '1',
      };

      expect(verifyECPayWebhook(params)).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // verifyLinePayWebhook
  // ---------------------------------------------------------------------------

  describe('verifyLinePayWebhook', () => {
    const channelSecret = 'linepay_test_secret';

    beforeEach(() => {
      initPaymentService({
        linepay: { channelId: 'ch123', channelSecret },
      });
    });

    it('應該驗證有效的 LINE Pay webhook 簽名', () => {
      const body = '{"type":"payment","result":{"returnCode":"0000"}}';

      const expectedSig = crypto
        .createHmac('sha256', channelSecret)
        .update(body)
        .digest('base64');

      expect(verifyLinePayWebhook(expectedSig, body)).toBe(true);
    });

    it('應該拒絕無效的簽名', () => {
      const body = '{"type":"payment"}';

      expect(verifyLinePayWebhook('invalid_signature', body)).toBe(false);
    });

    it('應該拒絕被竄改的 body', () => {
      const originalBody = '{"type":"payment","amount":1000}';
      const expectedSig = crypto
        .createHmac('sha256', channelSecret)
        .update(originalBody)
        .digest('base64');

      const tamperedBody = '{"type":"payment","amount":99999}';

      expect(verifyLinePayWebhook(expectedSig, tamperedBody)).toBe(false);
    });

    it('未設定 channelSecret 時應該返回 false', () => {
      initPaymentService({
        linepay: { channelId: 'ch123', channelSecret: '' },
      });

      const forged = crypto.createHmac('sha256', '').update('body').digest('base64');

      expect(verifyLinePayWebhook(forged, 'body')).toBe(false);
    });
  });

  describe('describeGatewayModes', () => {
    it('應該依金鑰前綴與 API 網址區分 LIVE / TEST / off', () => {
      initPaymentService({
        stripe: { secretKey: 'sk_test_x' },
        ecpay: { merchantId: 'm', hashKey: 'k', hashIv: 'i', apiUrl: 'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5' },
        linepay: { channelId: 'c', channelSecret: 's', apiUrl: 'https://sandbox-api-pay.line.me' },
      });
      expect(describeGatewayModes()).toBe('stripe=TEST ecpay=TEST linepay=TEST');

      initPaymentService({
        stripe: { secretKey: 'rk_live_x' },
        ecpay: { merchantId: 'm', hashKey: 'k', hashIv: 'i', apiUrl: 'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5' },
        linepay: { channelId: 'c', channelSecret: 's', apiUrl: 'https://api-pay.line.me' },
      });
      expect(describeGatewayModes()).toBe('stripe=LIVE ecpay=LIVE linepay=LIVE');

      initPaymentService({ stripe: {}, ecpay: {}, linepay: {} });
      expect(describeGatewayModes()).toBe('stripe=off ecpay=off linepay=off');
    });
  });

  // ---------------------------------------------------------------------------
  // parseLinePayJson
  // ---------------------------------------------------------------------------

  describe('parseLinePayJson', () => {
    it('19 位數 transactionId 應該保留為完整字串（不損失精度）', () => {
      const parsed = parseLinePayJson<{ transactionId: string }>(
        '{"returnCode":"0000","returnMessage":"ok","info":{"transactionId":2023042201206549310}}',
      );

      expect(parsed.info?.transactionId).toBe('2023042201206549310');
    });

    it('19 位數 refundTransactionId 應該保留為完整字串', () => {
      const parsed = parseLinePayJson<{ refundTransactionId: string }>(
        '{"returnCode":"0000","returnMessage":"ok","info":{"refundTransactionId":2023042201206549999}}',
      );

      expect(parsed.info?.refundTransactionId).toBe('2023042201206549999');
    });

    it('其他欄位應該維持原本的 JSON 型別', () => {
      const parsed = parseLinePayJson<{ payInfo: { amount: number }[] }>(
        '{"returnCode":"0000","returnMessage":"ok","info":{"payInfo":[{"amount":5000}]}}',
      );

      expect(parsed.returnCode).toBe('0000');
      expect(parsed.info?.payInfo[0]!.amount).toBe(5000);
    });
  });

  // ---------------------------------------------------------------------------
  // confirmLinePayPayment
  // ---------------------------------------------------------------------------

  describe('confirmLinePayPayment', () => {
    beforeEach(() => {
      initPaymentService({ linepay: { channelId: 'ch', channelSecret: 'secret' } });
    });

    it('LINE Pay 未設定應該回傳失敗', async () => {
      initPaymentService({ linepay: { channelId: '', channelSecret: '' } });

      const result = await confirmLinePayPayment('2023042201206549310', 5000);

      expect(result).toEqual({ success: false, error: 'LINE Pay not configured' });
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('transactionId 非純數字應該回傳失敗且不呼叫 LINE Pay', async () => {
      const result = await confirmLinePayPayment('../refund', 5000);

      expect(result).toEqual({ success: false, error: 'Invalid transaction id' });
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('應該使用設定的 sandbox apiUrl 並送出 amount 與 currency', async () => {
      initPaymentService({
        linepay: { channelId: 'ch', channelSecret: 'secret', apiUrl: 'https://sandbox-api-pay.line.me' },
      });
      mockLinePayResponse({ returnCode: '0000', returnMessage: 'Success', info: { orderId: 'o-1' } });

      const result = await confirmLinePayPayment('2023042201206549310', 5000);

      expect(result.success).toBe(true);
      expect(mockFetch).toHaveBeenCalledWith(
        'https://sandbox-api-pay.line.me/v3/payments/2023042201206549310/confirm',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({ 'X-LINE-ChannelId': 'ch' }),
        }),
      );
      const [, init] = mockFetch.mock.calls[0]!;
      expect(JSON.parse(init.body)).toEqual({ amount: 5000, currency: 'TWD' });
      // LINE Pay v3 rejects the call unless it is signed: HMAC(secret, secret + uri + body + nonce)
      const nonce = init.headers['X-LINE-Authorization-Nonce'];
      expect(init.headers['X-LINE-Authorization']).toBe(crypto.createHmac('sha256', 'secret')
        .update('secret/v3/payments/2023042201206549310/confirm' + init.body + nonce).digest('base64'));
    });

    it('paidAmount 應該加總 payInfo 並回傳 orderId', async () => {
      mockLinePayResponse({
        returnCode: '0000',
        returnMessage: 'Success',
        info: { orderId: 'order-1', payInfo: [{ amount: 3000 }, { amount: 2000 }] },
      });

      const result = await confirmLinePayPayment('2023042201206549310', 5000);

      expect(result).toEqual({ success: true, orderId: 'order-1', paidAmount: 5000 });
    });

    it('沒有 payInfo 時 paidAmount 應該退回使用 amount', async () => {
      mockLinePayResponse({ returnCode: '0000', returnMessage: 'Success', info: {} });

      const result = await confirmLinePayPayment('2023042201206549310', 4200);

      expect(result.success).toBe(true);
      expect(result.paidAmount).toBe(4200);
    });

    it('returnCode 非 0000 應該回傳 LINE Pay 的錯誤訊息', async () => {
      mockLinePayResponse({ returnCode: '1172', returnMessage: 'Transaction expired' });

      const result = await confirmLinePayPayment('2023042201206549310', 5000);

      expect(result).toEqual({ success: false, error: 'Transaction expired' });
    });
  });
});
