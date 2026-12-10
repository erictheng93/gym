import { describe, it, expect, afterEach, vi } from 'vitest';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { accountLoginLimiter, limitMax, rateLimiter } from '../src/middleware/rate-limiter.js';
import { getClientIp, isPublicAddress, trustedProxyHops } from '../src/middleware/client-ip.js';

describe('limitMax', () => {
  it('uses the production budget by default', () => {
    expect(limitMax(5, { NODE_ENV: 'development' })).toBe(5);
  });

  it('relaxes the budget under NODE_ENV=test', () => {
    expect(limitMax(5, { NODE_ENV: 'test' })).toBe(100);
  });

  it('relaxes the budget for the E2E stack via RELAX_RATE_LIMITS', () => {
    expect(limitMax(5, { NODE_ENV: 'development', RELAX_RATE_LIMITS: 'true' })).toBe(100);
  });

  it('ignores RELAX_RATE_LIMITS in production', () => {
    expect(limitMax(5, { NODE_ENV: 'production', RELAX_RATE_LIMITS: 'true' })).toBe(5);
  });
});

describe('rateLimiter client address', () => {
  // The limiter store is module-wide and keyed `rate:<ip>`, so every test uses
  // its own socket / proxy addresses.
  function limitedApp(max: number) {
    const app = new Hono();
    app.post('/login', rateLimiter({ max, windowMs: 60_000 }), (c) => c.text('ok'));
    return app;
  }
  // @hono/node-server exposes the TCP peer as env.incoming.socket
  const socket = (remoteAddress: string) => ({ incoming: { socket: { remoteAddress, remotePort: 40000, remoteFamily: 'IPv4' } } });
  const post = (app: Hono, xff: string, peer: string) =>
    app.request('/login', { method: 'POST', headers: { 'X-Forwarded-For': xff, 'X-Real-IP': xff } }, socket(peer));

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('keeps independent middleware budgets for the same client', async () => {
    const app = limitedApp(1);
    app.post('/refresh', rateLimiter({ max: 1 }), (c) => c.text('ok'));

    expect((await post(app, '1.1.1.1', '10.0.0.25')).status).toBe(200);
    expect((await post(app, '1.1.1.1', '10.0.0.25')).status).toBe(429);
    expect((await app.request('/refresh', { method: 'POST' }, socket('10.0.0.25'))).status).toBe(200);
  });

  it('ignores a spoofed X-Forwarded-For when TRUST_PROXY is off', async () => {
    vi.stubEnv('TRUST_PROXY', '');
    const app = limitedApp(2);

    expect((await post(app, '1.1.1.1', '10.0.0.1')).status).toBe(200);
    expect((await post(app, '2.2.2.2', '10.0.0.1')).status).toBe(200);
    // Rotating the header does not make the same socket a new client
    expect((await post(app, '3.3.3.3', '10.0.0.1')).status).toBe(429);
  });

  it('limits by socket address when TRUST_PROXY is off', async () => {
    vi.stubEnv('TRUST_PROXY', 'false');
    const app = limitedApp(1);

    expect((await post(app, '1.1.1.1', '10.0.0.2')).status).toBe(200);
    expect((await post(app, '1.1.1.1', '10.0.0.3')).status).toBe(200);
    expect((await post(app, '1.1.1.1', '10.0.0.2')).status).toBe(429);
  });

  it('uses the address the trusted proxy appended, not the client-supplied first entry', async () => {
    vi.stubEnv('TRUST_PROXY', '1');
    const app = limitedApp(2);

    // The client rotates a fake left-most entry; the proxy appends the real 203.0.113.7
    expect((await post(app, '1.1.1.1, 203.0.113.7', '10.0.0.4')).status).toBe(200);
    expect((await post(app, '2.2.2.2, 203.0.113.7', '10.0.0.4')).status).toBe(200);
    expect((await post(app, '3.3.3.3, 203.0.113.7', '10.0.0.4')).status).toBe(429);
    // Another visitor behind the same proxy (same socket) has its own budget
    expect((await post(app, '198.51.100.4', '10.0.0.4')).status).toBe(200);
  });

  it('counts TRUST_PROXY hops from the right', () => {
    const ctx = (xff: string) =>
      ({ req: { header: (name: string) => (name === 'x-forwarded-for' ? xff : undefined) }, env: undefined }) as unknown as Context;

    expect(getClientIp(ctx('6.6.6.6, 203.0.113.7, 172.18.0.3'), { TRUST_PROXY: '2' })).toBe('203.0.113.7');
    expect(getClientIp(ctx('6.6.6.6, 203.0.113.7'), { TRUST_PROXY: 'true' })).toBe('203.0.113.7');
    expect(getClientIp(ctx('203.0.113.7'), { TRUST_PROXY: '3' })).toBe('203.0.113.7');
    // No trust and no socket (app.request without env): one shared bucket
    expect(getClientIp(ctx('6.6.6.6'), {})).toBe('unknown');
  });

  it('parses TRUST_PROXY', () => {
    expect(trustedProxyHops({})).toBe(0);
    expect(trustedProxyHops({ TRUST_PROXY: 'false' })).toBe(0);
    expect(trustedProxyHops({ TRUST_PROXY: 'yes' })).toBe(0);
    expect(trustedProxyHops({ TRUST_PROXY: 'true' })).toBe(1);
    expect(trustedProxyHops({ TRUST_PROXY: '2' })).toBe(2);
  });
});

describe('rateLimiter store cap', () => {
  // Keys can be attacker-chosen (e.g. the OTP identifier on the unauthenticated
  // /api/member/otp/send), so the store must not grow without bound.
  async function freshLimiter(cap: string) {
    vi.resetModules();
    vi.stubEnv('RATE_LIMIT_MAX_KEYS', cap);
    const mod = await import('../src/middleware/rate-limiter.js');
    const app = new Hono();
    app.post('/:key', mod.rateLimiter({ max: 2, windowMs: 60_000, keyGenerator: (c) => c.req.param('key') ?? '' }), (c) => c.text('ok'));
    return (key: string) => app.request(`/${key}`, { method: 'POST' });
  }

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('refuses new keys once full instead of evicting existing counters', async () => {
    const hit = await freshLimiter('3');
    expect((await hit('a')).status).toBe(200);
    expect((await hit('a')).status).toBe(200);
    expect((await hit('b')).status).toBe(200);
    expect((await hit('c')).status).toBe(200);

    const refused = await hit('d');
    expect(refused.status).toBe(429);
    expect(refused.headers.get('Retry-After')).toBeTruthy();

    // 'a' kept its count: flooding new keys cannot reset a brute-force counter
    expect((await hit('a')).status).toBe(429);
  });

  it('admits new keys again once expired entries can be pruned', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const hit = await freshLimiter('2');
    expect((await hit('a')).status).toBe(200);
    expect((await hit('b')).status).toBe(200);
    expect((await hit('c')).status).toBe(429);

    vi.setSystemTime(1_000_000 + 60_001);
    expect((await hit('c')).status).toBe(200);
  });

  it('does not rescan a full store before any entry can have expired', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const hit = await freshLimiter('2');
    expect((await hit('a')).status).toBe(200);
    expect((await hit('b')).status).toBe(200);
    const entries = vi.spyOn(Map.prototype, 'entries');
    for (const key of ['c', 'd', 'e']) expect((await hit(key)).status).toBe(429);
    expect(entries).not.toHaveBeenCalled();
    entries.mockRestore();
  });
});

describe('isPublicAddress', () => {
  // A non-public "client" address means TRUST_PROXY is off by a hop and the
  // per-IP OTP cap would put every member in one bucket.
  it.each(['203.0.113.9', '8.8.8.8', '2001:db8::1', '::ffff:1.2.3.4'])('%s is a visitor', ip => {
    expect(isPublicAddress(ip)).toBe(true);
  });
  it.each(['unknown', '', '10.0.0.5', '172.17.0.2', '192.168.1.10', '127.0.0.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.5'])('%s is not', ip => {
    expect(isPublicAddress(ip)).toBe(false);
  });
});

it('shares a source budget across equivalent phone identifiers and isolates other sources', async () => {
  const app = new Hono();
  app.post('/login', accountLoginLimiter(['account', 'phone'], 5), c => c.text('ok'));
  const hit = (key: string, value: string, ip: string) => app.request('/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
    body: JSON.stringify({ [key]: value }),
  });
  vi.stubEnv('TRUST_PROXY', '1');
  try {
    for (let i = 0; i < limitMax(5); i++) expect((await hit('phone', '0912345678', '192.0.2.1')).status).toBe(200);
    expect((await hit('account', '+886912345678', '192.0.2.1')).status).toBe(429);
    expect((await hit('account', '+886912345678', '192.0.2.2')).status).toBe(200);
    expect((await hit('phone', '0912345679', '192.0.2.2')).status).toBe(200);
  } finally {
    vi.unstubAllEnvs();
  }
});

it.each([
  [['account', 'phone', 'email'], '1-staff@example.test', '1staff@example.test'],
  [['email', 'employee_code'], '12-345678', '12345678'],
] as const)('enforces the account window without merging distinct %s identifiers', async (fields, account, other) => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.useFakeTimers({ now: 0 });
  try {
    const app = new Hono().post('/login',
      accountLoginLimiter([...fields], 20, { perSource: false, windowMs: 15 * 60_000 }), c => c.text('ok'));
    const hit = (email: string, source: string) => app.request('/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [fields[fields.length - 1]]: email }),
    }, { incoming: { socket: { remoteAddress: source, remotePort: 40000, remoteFamily: 'IPv4' } } });
    for (let i = 0; i < 20; i++) expect((await hit(account, '192.0.2.1')).status).toBe(200);
    vi.setSystemTime(15 * 60_000 - 1);
    expect((await hit(` ${account.toUpperCase()} `, '192.0.2.2')).status).toBe(429);
    expect((await hit(other, '192.0.2.2')).status).toBe(200);
    vi.setSystemTime(15 * 60_000);
    expect((await hit(account, '192.0.2.2')).status).toBe(200);
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  }
});

it('shares the resolved credential budget for different login identifiers', async () => {
  const { resolvedLoginLimit } = await import('../src/middleware/rate-limiter.js');
  vi.stubEnv('NODE_ENV', 'production');
  try {
    const aliases = new Map([['coach@example.test', 'one'], ['COACH001', 'one'], ['COACH002', 'two']]);
    const app = new Hono().get('/:identifier', c => {
      const id = aliases.get(c.req.param('identifier'))!;
      return resolvedLoginLimit(c, 'user', id) ?? c.text('ok');
    });
    for (let i = 0; i < 20; i++) expect((await app.request('/coach@example.test')).status).toBe(200);
    const limited = await app.request('/COACH001');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBeTruthy();
    const other = await app.request('/COACH002');
    expect(other.status).toBe(200);
    expect(other.headers.has('X-RateLimit-Remaining')).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
});
