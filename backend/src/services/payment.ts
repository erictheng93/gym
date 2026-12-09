import crypto from 'crypto';

type PaymentGateway = 'stripe' | 'ecpay' | 'linepay' | 'manual';

interface PaymentConfig {
  stripe: {
    secretKey: string | null;
    publishableKey: string | null;
    webhookSecret: string | null;
  };
  ecpay: {
    merchantId: string | null;
    hashKey: string | null;
    hashIv: string | null;
    apiUrl: string;
  };
  linepay: {
    channelId: string | null;
    channelSecret: string | null;
    apiUrl: string;
  };
}

// Loaded from env at startup; initPaymentService can still override (tests).
let config: PaymentConfig = {
  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY || null,
    publishableKey: process.env.STRIPE_PUBLISHABLE_KEY || null,
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || null,
  },
  ecpay: {
    merchantId: process.env.ECPAY_MERCHANT_ID || null,
    hashKey: process.env.ECPAY_HASH_KEY || null,
    hashIv: process.env.ECPAY_HASH_IV || null,
    apiUrl: process.env.ECPAY_API_URL || 'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5',
  },
  linepay: {
    channelId: process.env.LINEPAY_CHANNEL_ID || null,
    channelSecret: process.env.LINEPAY_CHANNEL_SECRET || null,
    // Sandbox: https://sandbox-api-pay.line.me
    apiUrl: process.env.LINEPAY_API_URL || 'https://api-pay.line.me',
  },
};

/**
 * Initialize payment service with gateway credentials
 */
export function initPaymentService(options: {
  stripe?: { secretKey?: string; publishableKey?: string; webhookSecret?: string };
  ecpay?: { merchantId?: string; hashKey?: string; hashIv?: string; apiUrl?: string };
  linepay?: { channelId?: string; channelSecret?: string; apiUrl?: string };
}): boolean {
  if (options.stripe) {
    config.stripe = {
      secretKey: options.stripe.secretKey || null,
      publishableKey: options.stripe.publishableKey || null,
      webhookSecret: options.stripe.webhookSecret || null,
    };
  }

  if (options.ecpay) {
    config.ecpay = {
      merchantId: options.ecpay.merchantId || null,
      hashKey: options.ecpay.hashKey || null,
      hashIv: options.ecpay.hashIv || null,
      apiUrl: options.ecpay.apiUrl || config.ecpay.apiUrl,
    };
  }

  if (options.linepay) {
    config.linepay = {
      channelId: options.linepay.channelId || null,
      channelSecret: options.linepay.channelSecret || null,
      apiUrl: options.linepay.apiUrl || config.linepay.apiUrl,
    };
  }

  console.log('[PaymentService] Initialized');
  return true;
}

/**
 * Check if a specific gateway is configured
 */
export function isGatewayEnabled(gateway: PaymentGateway): boolean {
  switch (gateway) {
    case 'stripe':
      return !!config.stripe.secretKey;
    case 'ecpay':
      return !!config.ecpay.merchantId && !!config.ecpay.hashKey && !!config.ecpay.hashIv;
    case 'linepay':
      return !!config.linepay.channelId && !!config.linepay.channelSecret;
    case 'manual':
      return true;
    default:
      return false;
  }
}

/**
 * One-line summary of which gateways are live vs test, for ops to verify after
 * a deploy (no secrets are logged).
 */
export function describeGatewayModes(): string {
  const mode = (enabled: boolean, test: boolean) => (!enabled ? 'off' : test ? 'TEST' : 'LIVE');
  return [
    `stripe=${mode(isGatewayEnabled('stripe'), !config.stripe.secretKey?.includes('_live_'))}`, // sk_live_ / rk_live_
    `ecpay=${mode(isGatewayEnabled('ecpay'), config.ecpay.apiUrl.includes('-stage.'))}`,
    `linepay=${mode(isGatewayEnabled('linepay'), config.linepay.apiUrl.includes('sandbox'))}`,
  ].join(' ');
}

if (process.env.NODE_ENV !== 'test') {
  console.log(`[PaymentService] Gateways: ${describeGatewayModes()}`);
}

function generateECPayCheckMac(params: Record<string, string>): string {
  // ECPay sorts parameter names without regard to case.
  const sortedKeys = Object.keys(params).sort((a, b) => {
    const left = a.toLowerCase();
    const right = b.toLowerCase();
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const queryString = sortedKeys.map(key => `${key}=${params[key]}`).join('&');

  // Add HashKey and HashIV
  const rawString = `HashKey=${config.ecpay.hashKey}&${queryString}&HashIV=${config.ecpay.hashIv}`;

  // ECPay's URL encoding differs from encodeURIComponent for these characters.
  const encoded = encodeURIComponent(rawString)
    .replace(/%20/g, '+')
    .replace(/~/g, '%7e')
    .replace(/'/g, '%27')
    .toLowerCase();

  // SHA256 hash
  const hash = crypto.createHash('sha256').update(encoded).digest('hex').toUpperCase();

  return hash;
}

function generateLinePaySignature(uri: string, body: string, nonce: string): string {
  const message = config.linepay.channelSecret + uri + body + nonce;
  return crypto.createHmac('sha256', config.linepay.channelSecret!).update(message).digest('base64');
}

interface LinePayResponse<T> {
  returnCode: string;
  returnMessage: string;
  info?: T;
}

/**
 * Parse a LINE Pay response keeping transaction ids as strings: they are
 * 19-digit numbers, beyond Number.MAX_SAFE_INTEGER, so JSON.parse would
 * silently change them.
 */
export function parseLinePayJson<T>(text: string): LinePayResponse<T> {
  return JSON.parse(
    text.replace(/"(transactionId|refundTransactionId)"\s*:\s*(\d+)/g, '"$1":"$2"'),
  ) as LinePayResponse<T>;
}

/** Signed POST to the LINE Pay v3 API (production or sandbox per LINEPAY_API_URL) */
async function linePayRequest<T>(uri: string, body: unknown): Promise<LinePayResponse<T>> {
  const json = JSON.stringify(body);
  const nonce = crypto.randomUUID();
  const response = await fetch(`${config.linepay.apiUrl}${uri}`, {
    signal: AbortSignal.timeout(10_000),
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-LINE-ChannelId': config.linepay.channelId!,
      'X-LINE-Authorization-Nonce': nonce,
      'X-LINE-Authorization': generateLinePaySignature(uri, json, nonce),
    },
    body: json,
  });
  return parseLinePayJson<T>(await response.text());
}

export interface LinePayConfirmResult {
  success: boolean;
  error?: string;
  orderId?: string;
  paidAmount?: number;
}

/**
 * Confirm (capture) a LINE Pay payment after the user approved it.
 * LINE Pay rejects the confirm if `amount` differs from the reserved amount.
 */
export async function confirmLinePayPayment(
  transactionId: string,
  amount: number,
): Promise<LinePayConfirmResult> {
  if (!isGatewayEnabled('linepay')) {
    return { success: false, error: 'LINE Pay not configured' };
  }
  if (!/^\d+$/.test(transactionId)) {
    return { success: false, error: 'Invalid transaction id' };
  }

  const data = await linePayRequest<{ orderId?: string; payInfo?: { amount?: number }[] }>(
    `/v3/payments/${transactionId}/confirm`,
    { amount, currency: 'TWD' },
  );

  if (data.returnCode !== '0000') {
    return { success: false, error: data.returnMessage || `LINE Pay error ${data.returnCode}` };
  }

  const payInfo = data.info?.payInfo;
  return {
    success: true,
    orderId: data.info?.orderId,
    paidAmount: payInfo?.length
      ? payInfo.reduce((total, p) => total + Number(p.amount), 0)
      : amount,
  };
}

/** Stripe's default tolerance for the signed timestamp (seconds) */
const STRIPE_WEBHOOK_TOLERANCE_SECONDS = 300;

export function verifyStripeWebhook(payload: string, signature: string): boolean {
  if (!config.stripe.webhookSecret) return false;

  try {
    const parts = signature.split(',');
    const timestamp = parts.find(s => s.startsWith('t='))?.slice(2);
    // Stripe may send several v1 signatures (e.g. during secret rotation)
    const receivedSigs = parts.filter(s => s.startsWith('v1=')).map(s => s.slice(3));

    if (!timestamp || receivedSigs.length === 0) return false;

    const timestampSeconds = Number(timestamp);
    if (
      !Number.isFinite(timestampSeconds) ||
      Math.abs(Math.floor(Date.now() / 1000) - timestampSeconds) > STRIPE_WEBHOOK_TOLERANCE_SECONDS
    ) {
      return false;
    }

    const signedPayload = `${timestamp}.${payload}`;
    const expectedSignature = Buffer.from(
      crypto
        .createHmac('sha256', config.stripe.webhookSecret)
        .update(signedPayload)
        .digest('hex'),
    );

    return receivedSigs.some((sig) => {
      const received = Buffer.from(sig);
      return received.length === expectedSignature.length &&
        crypto.timingSafeEqual(received, expectedSignature);
    });
  /* v8 ignore start -- defensive: standard crypto ops unlikely to throw */
  } catch {
    return false;
  }
  /* v8 ignore stop */
}

/**
 * Verify ECPay webhook CheckMacValue
 */
export function verifyECPayWebhook(params: Record<string, string>): boolean {
  const receivedMac = params.CheckMacValue;
  if (!receivedMac) return false;

  const paramsWithoutMac = { ...params };
  delete paramsWithoutMac.CheckMacValue;

  const expectedMac = generateECPayCheckMac(paramsWithoutMac);
  return receivedMac === expectedMac;
}

/**
 * Verify LINE Pay webhook
 */
export function verifyLinePayWebhook(signature: string, body: string): boolean {
  if (!config.linepay.channelSecret) return false;

  const expectedSig = crypto
    .createHmac('sha256', config.linepay.channelSecret)
    .update(body)
    .digest('base64');

  return signature === expectedSig;
}
