import { mockProvider } from './oauth-provider-fixture.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import app from '../src/app.js';
import { auditLogs, db, tenants, branches, members, memberSocialAccounts, otpTokens, otpSendLogs } from '../src/db/index.js';

// Emails are stored lowercased; OTP login and OAuth email matching must accept
// any casing the client sends (consistent with password login, #140) without
// matching members of another email.

const id = () => randomUUID();
const T = id();
const B = id();
const M = id();
const MOTHER = id();
const T2 = id();
const B2 = id();
const M2 = id();
const suffix = T.slice(0, 8);
const EMAIL = `case.${suffix}@test.test`; // stored lowercase
const MIXED = `Case.${suffix}@TEST.Test`;
const OTHER_EMAIL = `other.${suffix}@test.test`;
const MLONG = id();
// ~200 chars: past otp_tokens/otp_send_logs.identifier varchar(100), within the 254 the login schema allows
const LONG_EMAIL = `long.${suffix}.${'x'.repeat(59)}@${'y'.repeat(60)}.${'z'.repeat(60)}.test`;

const post = (path: string, body: unknown) =>
  app.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

beforeAll(async () => {
  await db.insert(tenants).values({ id: T, name: 'Case Gym', slug: `case-${suffix}`, email: `c-${suffix}@test.test` });
  await db.insert(branches).values({ id: B, name: 'Case 店', code: 'CS', tenantId: T });
  await db.insert(tenants).values({ id: T2, name: 'Case Gym 2', slug: `case2-${suffix}`, email: `c2-${suffix}@test.test` });
  await db.insert(branches).values({ id: B2, name: 'Other', code: 'CS2', tenantId: T2 });
  await db.insert(members).values([
    { id: M2, fullName: '同信箱', phone: '0922200033', email: EMAIL, memberCode: `CS3${suffix}`, branchId: B2, tenantId: T2, status: 'BANNED', joinDate: '2026-01-01' },
    { id: M, fullName: '大小寫', phone: '0922200001', email: EMAIL, memberCode: `CS1${suffix}`, branchId: B, tenantId: T, status: 'ACTIVE', joinDate: '2026-01-01' },
    { id: MOTHER, fullName: '另一位', phone: '0922200002', email: OTHER_EMAIL, memberCode: `CS2${suffix}`, branchId: B, tenantId: T, status: 'ACTIVE', joinDate: '2026-01-01' },
    { id: MLONG, fullName: '長信箱', phone: '0922200004', email: LONG_EMAIL, memberCode: `CS4${suffix}`, branchId: B, tenantId: T, status: 'ACTIVE', joinDate: '2026-01-01' },
  ]);
});

afterAll(async () => {
  await db.delete(otpTokens).where(inArray(otpTokens.identifier, [EMAIL, MIXED, MIXED.toLowerCase(), LONG_EMAIL]));
  await db.delete(otpSendLogs).where(eq(otpSendLogs.identifier, LONG_EMAIL));
  await db.delete(memberSocialAccounts).where(inArray(memberSocialAccounts.memberId, [M, MOTHER, M2, MLONG]));
  await db.delete(members).where(inArray(members.id, [M, MOTHER, M2, MLONG]));
  await db.delete(branches).where(inArray(branches.id, [B, B2]));
  await db.delete(tenants).where(inArray(tenants.id, [T, T2]));
});

describe('OTP login with a mixed-case email', () => {
  it('sends to and verifies against the lowercase member email', async () => {
    const send = await post('/api/member/otp/send', { type: 'email', identifier: MIXED, tenantSlug: `case-${suffix}` });
    expect(send.status).toBe(200);
    const code = (await send.json())._devCode as string;
    expect(code).toMatch(/^\d{6}$/); // a member was matched, so a code was issued

    // the code is stored under the normalized identifier
    const stored = await db.select().from(otpTokens).where(inArray(otpTokens.identifier, [EMAIL, MIXED]));
    expect(stored.map(t => t.identifier)).toEqual([EMAIL]);

    const verify = await post('/api/member/otp/verify', { type: 'email', identifier: MIXED.toUpperCase(), code, tenantSlug: `case-${suffix}` });
    expect(verify.status).toBe(200);
    const body = await verify.json();
    expect(body.success).toBe(true);
    expect(body.data.member.id).toBe(M);
    const history = await db.select().from(auditLogs).where(eq(auditLogs.userId, M));
    expect(history).toContainEqual(expect.objectContaining({ action: 'login', requestPath: '/api/member/otp/verify', tenantId: T }));
  });

  it('audits wrong and exhausted OTP attempts without auditing a missing token', async () => {
    const marker = randomUUID();
    const verify = (code: string) => app.request('/api/member/otp/verify', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': marker },
      body: JSON.stringify({ type: 'email', identifier: MIXED, code, tenantSlug: 'case-' + suffix }) });
    expect((await (await verify('999999')).json()).code).toBe('INVALID_OTP');
    const sent = await post('/api/member/otp/send', { type: 'email', identifier: MIXED, tenantSlug: 'case-' + suffix });
    const correct = (await sent.json())._devCode;
    await db.update(otpTokens).set({ maxAttempts: 1 }).where(eq(otpTokens.identifier, EMAIL));
    const wrong = correct === '999999' ? '111111' : '999999';
    expect((await (await verify(wrong)).json()).code).toBe('WRONG_CODE');
    expect((await (await verify(wrong)).json()).code).toBe('MAX_ATTEMPTS');
    const rows = await db.select().from(auditLogs).where(eq(auditLogs.userAgent, marker));
    expect(rows.map(r => r.action)).toEqual(['login_failed', 'login_failed']);
    expect(rows.every(r => r.tenantId === T && r.userId === null)).toBe(true);
  });

  it('logs in with a long (~200-char) address', async () => {
    expect(LONG_EMAIL.length).toBe(200);
    const send = await post('/api/member/otp/send', { type: 'email', identifier: LONG_EMAIL.toUpperCase(), tenantSlug: `case-${suffix}` });
    expect(send.status).toBe(200);
    const code = (await send.json())._devCode as string;
    expect(code).toMatch(/^\d{6}$/);

    const verify = await post('/api/member/otp/verify', { type: 'email', identifier: LONG_EMAIL, code, tenantSlug: `case-${suffix}` });
    expect(verify.status).toBe(200);
    expect((await verify.json()).data.member.id).toBe(MLONG);
  });

  it('still does not match a different email', async () => {
    const send = await post('/api/member/otp/send', { type: 'email', identifier: `nobody.${suffix}@test.test`, tenantSlug: `case-${suffix}` });
    expect(send.status).toBe(200);
    expect((await send.json())._devCode).toBeUndefined();
  });
});

describe('OAuth email matching', () => {
  const providerUserId = `g-${suffix}`;

  beforeAll(() => {
    process.env.GOOGLE_CLIENT_ID = 'test-client';
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
  });

  const initState = async (tenantSlug = `case-${suffix}`) =>
    (await (await app.request(`/api/member/oauth/google/init?tenantSlug=${tenantSlug}`)).json()).data as { state: string; browserVerifier: string };

  it.each([
    ['with a verified provider but unverified local email', `case-${suffix}`, true, 409, 'LOGIN_TO_LINK'],
    ['without a gym', '', true, 409, 'LOGIN_TO_LINK'],
    ['without provider verification', `case-${suffix}`, false, 409, 'LOGIN_TO_LINK'],
    ['for a banned account at another gym', `case2-${suffix}`, true, 409, 'LOGIN_TO_LINK'],
  ] as const)('refuses to link by email %s', async (_, slug, verified, status, code) => {
    const userId = id();
    const spy = mockProvider(userId, MIXED, verified);
    try {
      const res = await post('/api/member/oauth/google/callback', { code: 'abc', ...await initState(slug) });
      expect(res.status).toBe(status);
      expect((await res.json()).code).toBe(code);
      expect(await db.select().from(memberSocialAccounts).where(eq(memberSocialAccounts.providerUserId, userId))).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('rejects a linked account when logging into another gym', async () => {
    await db.insert(memberSocialAccounts).values({ memberId: M, provider: 'google', providerUserId });
    const spy = mockProvider(providerUserId, MIXED);
    try {
      const res = await post('/api/member/oauth/google/callback', { code: 'abc', ...await initState(`case2-${suffix}`) });
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe('WRONG_TENANT');
      const path = '/api/member/oauth/google/callback';
      expect((await post(path, { code: 'abc', ...await initState() })).status).toBe(200);
      const history = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, M));
      expect(history).toContainEqual(expect.objectContaining({ action: 'login_failed', requestPath: path, tenantId: T, userId: null }));
      expect(history).toContainEqual(expect.objectContaining({ action: 'login', requestPath: path, tenantId: T, userId: M }));
    } finally {
      spy.mockRestore();
    }
  });

  it('reports needsRegistration for an unknown email (no member created)', async () => {
    const spy = mockProvider(`g2-${suffix}`, `Nobody.${suffix}@Test.Test`);
    try {
      const body = await (await post('/api/member/oauth/google/callback', { code: 'abc', ...await initState() })).json();
      expect(body.data.needsRegistration).toBe(true);
      expect(body.data.member).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });
});
