import { createHash } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { hash } from '@node-rs/argon2';
import { eq } from 'drizzle-orm';
import app from '../src/app.js';
import { db, users, sessions, tenants } from '../src/db/index.js';
import { createStaffSession } from '../src/auth/staff-session.js';
import { whileUncommitted } from './blocked-by.js';
import { createTestFixtures, cleanupTestFixtures, TEST_USER_ID, TEST_USER_EMAIL, TEST_USER_PASSWORD, TEST_TENANT_ID } from './helpers.js';

// Contract for staff sessions: cookie format, Bearer fallback, expiry, sliding renewal, tenant clamp and rotation.
const ORIGIN = 'http://localhost:3001';
const BLANK = 'gym_session=; HttpOnly; Max-Age=0; Path=/; SameSite=Lax';
const issued = (token: string) => `gym_session=${token}; HttpOnly; Max-Age=34560000; Path=/; SameSite=Lax`;

async function login() {
  const res = await app.request('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: TEST_USER_EMAIL, password: TEST_USER_PASSWORD }),
  });
  expect(res.status).toBe(200);
  const { data } = await res.json();
  return { token: data.token as string, cookie: res.headers.get('Set-Cookie') };
}
const me = (headers: Record<string, string>) => app.request('/api/auth/me', { headers });
const byCookie = (token: string) => me({ Cookie: `gym_session=${token}` });
const byBearer = (token: string) => me({ Authorization: `Bearer ${token}` });
const onlyRow = async () => {
  const rows = await db.select().from(sessions).where(eq(sessions.userId, TEST_USER_ID));
  expect(rows).toHaveLength(1);
  return rows[0]!;
};
const setExpiry = (minutesFromNow: number) =>
  db.update(sessions).set({ expiresAt: new Date(Date.now() + minutesFromNow * 60_000) }).where(eq(sessions.userId, TEST_USER_ID));
const setSessionTimeout = (sessionTimeout: number) =>
  db.update(tenants).set({ settings: { system: { securitySettings: { sessionTimeout } } } }).where(eq(tenants.id, TEST_TENANT_ID));
const near = (date: Date, minutesFromNow: number) =>
  expect(Math.abs(date.getTime() - Date.now() - minutesFromNow * 60_000)).toBeLessThan(5000);

describe('Staff session contract', () => {
  let originalSettings: unknown;

  beforeAll(async () => {
    await createTestFixtures();
    [{ settings: originalSettings }] = await db.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, TEST_TENANT_ID));
  });

  beforeEach(async () => {
    await db.delete(sessions).where(eq(sessions.userId, TEST_USER_ID));
    await setSessionTimeout(60);
  });

  afterAll(async () => {
    await db.update(tenants).set({ settings: originalSettings as never }).where(eq(tenants.id, TEST_TENANT_ID));
    await cleanupTestFixtures();
  });

  it('login sets the gym_session cookie and both cookie and Bearer authenticate', async () => {
    const { token, cookie } = await login();
    expect(cookie).toBe(issued(token));
    near((await onlyRow()).expiresAt, 60);

    for (const res of [await byCookie(token), await byBearer(token)]) {
      expect(res.status).toBe(200);
      expect(res.headers.get('Set-Cookie')).toBeNull();
      expect((await res.json()).data.user).toMatchObject({ id: TEST_USER_ID, email: TEST_USER_EMAIL, role: 'admin', tenantId: TEST_TENANT_ID });
    }
  });

  it('stores only the SHA-256 of the token, and the stored id is not a credential', async () => {
    const { token } = await login();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const { id } = await onlyRow();
    expect(id).not.toBe(token);
    expect(id).toBe(createHash('sha256').update(token).digest('hex'));
    expect((await byBearer(id)).status).toBe(401);
    expect((await byCookie(id)).status).toBe(401);
    await onlyRow();
  });

  it('logout via cookie deletes the session, blanks the cookie, and the token cannot be replayed', async () => {
    const { token } = await login();
    const out = await app.request('/api/auth/logout', { method: 'POST', headers: { Cookie: `gym_session=${token}`, Origin: ORIGIN } });
    expect(out.status).toBe(200);
    expect(out.headers.get('Set-Cookie')).toBe(BLANK);
    expect(await db.select().from(sessions).where(eq(sessions.userId, TEST_USER_ID))).toHaveLength(0);

    const replay = await byCookie(token);
    expect(replay.status).toBe(401);
    expect(replay.headers.get('Set-Cookie')).toBe(BLANK);
    expect((await byBearer(token)).status).toBe(401);
  });

  it('rejects an unknown token with a blank cookie', async () => {
    const res = await byCookie('not-a-real-session-token');
    expect(res.status).toBe(401);
    expect(res.headers.get('Set-Cookie')).toBe(BLANK);
  });

  it('rejects an expired session and deletes its row', async () => {
    const { token } = await login();
    await setExpiry(-1 / 60);
    const res = await byBearer(token);
    expect(res.status).toBe(401);
    expect(res.headers.get('Set-Cookie')).toBe(BLANK);
    expect(await db.select().from(sessions).where(eq(sessions.userId, TEST_USER_ID))).toHaveLength(0);
  });

  it('extends the session only once less than half its lifetime remains', async () => {
    const { token } = await login();
    await setExpiry(31);
    const early = await byCookie(token);
    expect(early.status).toBe(200);
    expect(early.headers.get('Set-Cookie')).toBeNull();
    near((await onlyRow()).expiresAt, 31);

    await setExpiry(29);
    const late = await byCookie(token);
    expect(late.status).toBe(200);
    expect(late.headers.get('Set-Cookie')).toBe(issued(token));
    near((await onlyRow()).expiresAt, 60);
  });

  it('clamps an existing session down when the tenant shortens its timeout', async () => {
    const { token } = await login();
    await setSessionTimeout(40);
    const res = await byBearer(token);
    expect(res.status).toBe(200);
    expect(res.headers.get('Set-Cookie')).toBeNull();
    near((await onlyRow()).expiresAt, 40);
  });

  it('change-password ends every session of the user and issues a new one', async () => {
    const a = await login();
    const b = await login();
    try {
      const res = await app.request('/api/auth/change-password', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${a.token}` },
        body: JSON.stringify({ currentPassword: TEST_USER_PASSWORD, newPassword: TEST_USER_PASSWORD + '2' }),
      });
      expect(res.status).toBe(200);
      const next = res.headers.get('Set-Cookie')!.match(/^gym_session=([^;]+);/)![1]!;
      expect(res.headers.get('Set-Cookie')).toBe(issued(next));
      expect((await byBearer(a.token)).status).toBe(401);
      expect((await byBearer(b.token)).status).toBe(401);
      expect((await byBearer(next)).status).toBe(200);
      await onlyRow();
    } finally {
      await db.update(users).set({ passwordHash: await hash(TEST_USER_PASSWORD) }).where(eq(users.id, TEST_USER_ID));
    }
  });

  it('refresh issues a new token and invalidates the old one', async () => {
    const { token } = await login();
    const res = await app.request('/api/auth/refresh', { method: 'POST', headers: { Cookie: `gym_session=${token}`, Origin: ORIGIN } });
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.token).not.toBe(token);
    expect(res.headers.get('Set-Cookie')).toBe(issued(data.token));
    near(new Date(data.expiresAt), 60);
    expect((await byBearer(token)).status).toBe(401);
    expect((await byBearer(data.token)).status).toBe(200);
    await onlyRow();
  });

  const account = async () => (await db.select().from(users).where(eq(users.id, TEST_USER_ID)))[0]!;
  const rowCount = async () => (await db.select().from(sessions).where(eq(sessions.userId, TEST_USER_ID))).length;
  const changePassword = (token: string, currentPassword: string, address = '192.0.2.1') => app.request('/api/auth/change-password', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Forwarded-For': address },
    body: JSON.stringify({ currentPassword, newPassword: 'Another123!' }),
  });

  it('issues no session for a deactivated account', async () => {
    const user = await account();
    await db.update(users).set({ isActive: false }).where(eq(users.id, TEST_USER_ID));
    try {
      expect(await createStaffSession(user)).toBeNull();
      expect(await rowCount()).toBe(0);
    } finally {
      await db.update(users).set({ isActive: true }).where(eq(users.id, TEST_USER_ID));
    }
  });

  it('waits for a password reset in progress and then issues no session', async () => {
    const user = await account();
    const session = await whileUncommitted(
      tx => tx.update(users).set({ tokenVersion: user.tokenVersion + 1 }).where(eq(users.id, TEST_USER_ID)),
      () => createStaffSession(user));
    expect(session).toBeNull();
    expect(await rowCount()).toBe(0);
  });

  it('two concurrent refreshes give one new session', async () => {
    const { token } = await login();
    const refresh = () => app.request('/api/auth/refresh', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
    // The row lock holds both requests until each has validated the old session.
    const replies = await whileUncommitted(
      tx => tx.update(users).set({ updatedAt: new Date() }).where(eq(users.id, TEST_USER_ID)),
      async () => {
        const both = [refresh(), refresh()];
        await new Promise(resolve => setTimeout(resolve, 300));
        return both;
      }).then(both => Promise.all(both));
    expect(replies.map(r => r.status).sort()).toEqual([200, 401]);
    await onlyRow();
  });

  it('change-password never overwrites a reset committed after the current password was checked', async () => {
    const { token } = await login();
    const before = await account();
    const reset = await hash('AdminReset123!');
    try {
      const res = await whileUncommitted(
        tx => tx.update(users).set({ passwordHash: reset }).where(eq(users.id, TEST_USER_ID)),
        () => changePassword(token, TEST_USER_PASSWORD));
      expect(res.status).toBe(401);
      expect((await account()).passwordHash).toBe(reset);
    } finally {
      await db.update(users).set({ passwordHash: before.passwordHash }).where(eq(users.id, TEST_USER_ID));
    }
  });

  it('counts change-password guesses per account, whatever the client address', async () => {
    const { token } = await login();
    vi.stubEnv('TRUST_PROXY', '1');
    try {
      const first = await changePassword(token, 'Wrong-guess1', '192.0.2.1');
      const second = await changePassword(token, 'Wrong-guess2', '198.51.100.7');
      expect(Number(second.headers.get('X-RateLimit-Remaining'))).toBe(Number(first.headers.get('X-RateLimit-Remaining')) - 1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
