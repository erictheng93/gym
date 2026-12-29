import { digest, jwk, key, mockProvider } from './oauth-provider-fixture.js';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { generateKeyPair, SignJWT } from 'jose';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import app from '../src/app.js';
import { db, tenants, branches, members, memberCredentials, memberSocialAccounts } from '../src/db/index.js';
import { generateMemberTokens, oauthCodeVerifier } from '../src/services/member-jwt.js';

// OAuth state: link states are bound to the authenticated member, provider,
// a 10 minute lifetime and a single use (account-linking CSRF), and the login
// callback requires a state issued by /init.

const id = () => randomUUID();
const T = id();
const B = id();
const A = id();
const V = id();
const suffix = T.slice(0, 8);

const tokenFor = (memberId: string, code: string) =>
  generateMemberTokens({ id: memberId, memberCode: code, branchId: B, tenantId: T }).accessToken;
let tokenA: string;
let tokenV: string;

const getState = async (provider: string, token: string) =>
  (await (await app.request(`/api/member/oauth/${provider}/link-init`, { headers: { 'X-Member-Token': token } })).json()).data.state as string;
const link = (token: string, body: Record<string, unknown>) =>
  app.request('/api/member/oauth/link', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Member-Token': token },
    body: JSON.stringify({ provider: 'google', code: 'abc', ...body }),
  });

beforeAll(async () => {
  process.env.GOOGLE_CLIENT_ID = 'test-client';
  process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
  process.env.LINE_CHANNEL_ID = 'test-line';
  process.env.APPLE_CLIENT_ID = 'test-apple';
  await db.insert(tenants).values({ id: T, name: 'State Gym', slug: `state-${suffix}`, email: `s-${suffix}@test.test` });
  await db.insert(branches).values({ id: B, name: 'State 店', code: 'ST', tenantId: T });
  await db.insert(members).values([
    { id: A, fullName: '攻擊者', phone: '0933300001', memberCode: `ST1${suffix}`, branchId: B, tenantId: T, status: 'ACTIVE', joinDate: '2026-01-01' },
    { id: V, fullName: '受害者', phone: '0933300002', memberCode: `ST2${suffix}`, branchId: B, tenantId: T, status: 'ACTIVE', joinDate: '2026-01-01' },
  ]);
  tokenA = tokenFor(A, `ST1${suffix}`);
  tokenV = tokenFor(V, `ST2${suffix}`);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(memberSocialAccounts).where(inArray(memberSocialAccounts.memberId, [A, V]));
});

afterAll(async () => {
  await db.delete(memberSocialAccounts).where(inArray(memberSocialAccounts.memberId, [A, V]));
  await db.delete(members).where(inArray(members.id, [A, V]));
  await db.delete(branches).where(inArray(branches.id, [B]));
  await db.delete(tenants).where(inArray(tenants.id, [T]));
});

describe('POST /api/member/oauth/link state', () => {
  it('link-init requires a member session', async () => {
    expect((await app.request('/api/member/oauth/google/link-init')).status).toBe(401);
  });

  it('links with a state issued to this member for this provider', async () => {
    mockProvider(`g-ok-${suffix}`);
    const res = await link(tokenA, { state: await getState('google', tokenA) });
    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);
    const [saved] = await db.select().from(memberSocialAccounts).where(inArray(memberSocialAccounts.memberId, [A]));
    expect(saved).toMatchObject({ provider: 'google', providerUserId: `g-ok-${suffix}` });
  });

  it('refuses a missing or invented state without calling the provider', async () => {
    const spy = mockProvider(`g-nostate-${suffix}`);
    expect((await link(tokenV, {})).status).toBe(400);
    expect((await link(tokenV, { state: 'made-up' })).status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
  });

  it('refuses a state issued to another member (the CSRF case)', async () => {
    const spy = mockProvider(`g-attacker-${suffix}`);
    const attackerState = await getState('google', tokenA);
    const res = await link(tokenV, { state: attackerState });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('INVALID_STATE');
    expect(spy).not.toHaveBeenCalled();
    const rows = await db.select().from(memberSocialAccounts).where(inArray(memberSocialAccounts.memberId, [V]));
    expect(rows).toHaveLength(0);
  });

  it('refuses a state issued for another provider', async () => {
    mockProvider(`l-${suffix}`);
    const lineState = await getState('line', tokenV);
    const res = await link(tokenV, { provider: 'google', state: lineState });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('INVALID_STATE');
  });

  it('refuses a reused state', async () => {
    mockProvider(`g-reuse-${suffix}`);
    const state = await getState('google', tokenV);
    expect((await link(tokenV, { state })).status).toBe(200);
    const again = await link(tokenV, { state });
    expect(again.status).toBe(400);
    expect((await again.json()).code).toBe('INVALID_STATE');
  });

  it('refuses an expired state', async () => {
    const state = await getState('google', tokenA);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 11 * 60 * 1000);
    const res = await link(tokenA, { state });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('INVALID_STATE');
  });
});

describe('linked social accounts belong to one member', () => {
  it('neither links nor unlinks another member\'s account', async () => {
    mockProvider(`g-owned-${suffix}`);
    expect((await link(tokenV, { state: await getState('google', tokenV) })).status).toBe(200);
    const rows = () => db.select({ memberId: memberSocialAccounts.memberId }).from(memberSocialAccounts)
      .where(inArray(memberSocialAccounts.memberId, [A, V]));

    const taken = await link(tokenA, { state: await getState('google', tokenA) });
    expect(taken.status).toBe(400);
    expect((await taken.json()).code).toBe('LINKED_TO_OTHER');

    const unlink = (token: string) => app.request('/api/member/oauth/google', { method: 'DELETE', headers: { 'X-Member-Token': token } });
    expect((await unlink(tokenA)).status).toBe(404);
    expect(await rows()).toEqual([{ memberId: V }]);
    expect((await unlink(tokenV)).status).toBe(200);
    expect(await rows()).toEqual([]);
  });
});

describe('POST /api/member/oauth/:provider/callback state', () => {
  const callback = (body: Record<string, unknown>) =>
    app.request('/api/member/oauth/google/callback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'abc', ...body }),
    });

  const init = async (provider: string) => (await (await app.request(`/api/member/oauth/${provider}/init`)).json()).data;

  it('requires a state', async () => {
    const spy = mockProvider(`g-cb-${suffix}`);
    expect((await callback({})).status).toBe(400);
    expect((await callback({ state: 'nope' })).status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
  });

  it('does not accept a link state for login', async () => {
    mockProvider(`g-cb2-${suffix}`);
    const res = await callback({ state: await getState('google', tokenA) });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('INVALID_STATE');
  });

  it('does not accept a state issued for another provider', async () => {
    mockProvider(`g-cb3-${suffix}`);
    const { state, browserVerifier } = await init('line');
    const res = await callback({ state, browserVerifier });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('INVALID_STATE');
  });

  it('accepts only the initiating browser and consumes once even under concurrent callbacks', async () => {
    const provider = mockProvider(`g-cb4-${suffix}`);
    const original = await init('google');
    const other = await init('google');
    expect(original.browserVerifier).toMatch(/^[a-f0-9]{32}$/);
    expect(original.authUrl).not.toContain(original.browserVerifier);
    expect(original.browserVerifier).not.toBe(other.browserVerifier);
    expect((await callback({ state: original.state })).status).toBe(400);
    expect((await callback({ state: original.state, browserVerifier: other.browserVerifier })).status).toBe(400);
    expect(provider).not.toHaveBeenCalled();
    const results = await Promise.all([callback(original), callback(original)]);
    expect(results.map(result => result.status).sort()).toEqual([200, 400]);
    const successful = results.find(result => result.status === 200)!;
    expect(await successful.text()).not.toContain('provider-private');
    const authorize = new URL(original.authUrl).searchParams;
    const verifier = oauthCodeVerifier(original.state);
    expect(authorize.get('nonce')).toBe(digest('oauth-nonce:' + verifier));
    expect(authorize.get('code_challenge')).toBe(digest(verifier));
    expect(authorize.get('code_challenge_method')).toBe('S256');
    const exchange = provider.mock.calls.filter(([url]) => String(url).endsWith('/token'));
    expect(exchange).toHaveLength(1);
    expect(new URLSearchParams(String(exchange[0][1]?.body)).get('code_verifier')).toBe(verifier);
  });

  it.each(['valid', 'signature', 'issuer', 'audience', 'nonce', 'expired'])('checks Apple token %s', async variant => {
    const start = await init('apple');
    const nonce = new URL(start.authUrl).searchParams.get('nonce');
    const signer = variant === 'signature' ? await generateKeyPair('RS256') : key;
    const token = await new SignJWT({ nonce: variant === 'nonce' ? 'wrong' : nonce })
      .setProtectedHeader({ alg: 'RS256', kid: 'test' }).setSubject('apple-user')
      .setIssuer(variant === 'issuer' ? 'wrong' : 'https://appleid.apple.com')
      .setAudience(variant === 'audience' ? 'wrong' : 'test-apple')
      .setIssuedAt().setExpirationTime(variant === 'expired' ? 1 : '5m').sign(signer.privateKey);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => Response.json(
      String(input).endsWith('/auth/keys') ? { keys: [jwk] } : { id_token: token },
    ));
    const response = await app.request('/api/member/oauth/apple/callback', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...start, code: 'apple-code' }),
    });
    expect(response.status).toBe(variant === 'valid' ? 200 : 400);
  });

  it('refuses to initiate a redirect that would lose the originating browser storage', async () => {
    const res = await app.request('/api/member/oauth/google/init?redirect=https://other.example/auth/callback/google');
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('REDIRECT_MISMATCH');
  });
});

it('unlinks the last social account of a member without a phone only when a password is set', async () => {
  const unlink = () => app.request('/api/member/oauth/google', { method: 'DELETE', headers: { 'X-Member-Token': tokenA } });
  await db.update(members).set({ phone: '' }).where(eq(members.id, A));
  await db.insert(memberSocialAccounts).values({ memberId: A, provider: 'google', providerUserId: `g-unlink-${suffix}` });
  try {
    const refused = await unlink();
    expect(refused.status).toBe(400);
    expect((await refused.json()).code).toBe('NO_OTHER_LOGIN_METHOD');
    expect(await db.select().from(memberSocialAccounts).where(eq(memberSocialAccounts.memberId, A))).toHaveLength(1);

    // What /forgot-password leaves behind until the reset is completed
    await db.insert(memberCredentials).values({ memberId: A, passwordHash: '', passwordResetTokenHash: `reset-${suffix}` });
    expect((await unlink()).status).toBe(400);

    await db.update(memberCredentials).set({ passwordHash: 'x' }).where(eq(memberCredentials.memberId, A));
    expect((await unlink()).status).toBe(200);
    expect(await db.select().from(memberSocialAccounts).where(eq(memberSocialAccounts.memberId, A))).toEqual([]);
  } finally {
    await db.delete(memberCredentials).where(eq(memberCredentials.memberId, A));
    await db.update(members).set({ phone: '0933300001' }).where(eq(members.id, A));
  }
});
