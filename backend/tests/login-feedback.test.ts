import { beforeAll, afterAll, afterEach, expect, it, vi } from 'vitest';
import { hash } from '@node-rs/argon2';
import { eq } from 'drizzle-orm';
import app from '../src/app.js';
import { db, memberCredentials, tenants } from '../src/db/index.js';
import { createCoachTestFixtures, cleanupCoachTestFixtures, TEST_TENANT_ID, TEST_MEMBER_ID, TEST_USER_EMAIL, TEST_COACH_EMAIL } from './helpers.js';

beforeAll(async () => {
  await createCoachTestFixtures();
  await db.insert(memberCredentials).values({ memberId: TEST_MEMBER_ID, passwordHash: await hash('MemberPass1') });
  vi.stubEnv('TRUST_PROXY', '1');
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await db.delete(memberCredentials).where(eq(memberCredentials.memberId, TEST_MEMBER_ID));
  await cleanupCoachTestFixtures();
});

afterEach(() => { vi.restoreAllMocks(); });

it.each([
  ['/api/auth/login', TEST_USER_EMAIL],
  ['/api/coach/auth/login', TEST_COACH_EMAIL],
  ['/api/member/auth/login', 'member@test.test'],
])('%s returns identical failures and countdowns for unknown and existing emails', async (path, existing) => {
  const unknown = crypto.randomUUID() + '@test.test';
  const source = '2001:db8::' + crypto.randomUUID().slice(0, 4);
  const login = (email: string) => app.request(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': source },
    body: JSON.stringify({ email, password: 'WrongPass1', tenantSlug: 'test-gym' }),
  });
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  for (let attempt = 1; attempt <= 6; attempt++) {
    if (attempt === 6) clock.mockReturnValue(now + 7_000);
    const [known, missing] = await Promise.all([login(existing), login(unknown)]);
    expect([known.status, missing.status]).toEqual([401, 401]);
    const body = await known.json();
    expect(await missing.json()).toEqual(body);
    expect(known.headers.get('Retry-After')).toEqual(missing.headers.get('Retry-After'));
    if (attempt < 5) {
      expect(body.retrySeconds).toBeUndefined();
      expect(body.message).not.toContain('鎖定');
    } else {
      expect(body.message).toContain('鎖定');
      expect(body.retrySeconds).toBe(attempt === 5 ? 300 : 293);
      expect(known.headers.get('Retry-After')).toBe(String(body.retrySeconds));
    }
  }
});

it('asks for a gym before lookup when lock policies differ, and uses the common policy without a slug', async () => {
  const settings = { system: { securitySettings: { maxLoginAttempts: 3, lockoutMinutes: 2 } } };
  const login = (path: string, email: string) => app.request(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '2001:db8::' + source },
    body: JSON.stringify({ email, password: 'WrongPass1' }),
  });
  const source = crypto.randomUUID().slice(0, 4);
  const originalTenants = await db.select({ id: tenants.id, settings: tenants.settings }).from(tenants);
  try {
    await db.update(tenants).set({ settings }).where(eq(tenants.id, TEST_TENANT_ID));
    for (const [path, email] of [['/api/auth/login', TEST_USER_EMAIL], ['/api/member/auth/login', 'member@test.test'],
      ['/api/coach/auth/login', TEST_COACH_EMAIL]]) {
      const known = await login(path, email);
      expect(known.status).toBe(400);
      const body = await known.json();
      expect(body.code).toBe('TENANT_REQUIRED');
      expect(await (await login(path, 'missing@test.test')).json()).toEqual(body);
    }
    await db.update(tenants).set({ settings });
    for (const email of [TEST_USER_EMAIL, 'missing@test.test']) {
      for (const seconds of [undefined, undefined, 120]) {
        const res = await login('/api/auth/login', email);
        expect(res.status).toBe(401);
        expect((await res.json()).retrySeconds).toBe(seconds);
      }
    }
  } finally {
    for (const t of originalTenants) {
      await db.update(tenants).set({ settings: t.settings }).where(eq(tenants.id, t.id));
    }
  }
});
