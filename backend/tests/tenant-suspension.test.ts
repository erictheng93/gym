import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import app from '../src/app.js';
import { db, tenants, users } from '../src/db/index.js';
import { invalidateAuthChecks } from '../src/services/auth-cache.js';
import {
  createCoachTestFixtures, cleanupCoachTestFixtures, getAuthToken, getCoachToken, coachRequest, memberAuthRequest,
  TEST_TENANT_ID, TEST_EMPLOYEE_ID, TEST_USER_ID, TEST_USER_EMAIL, TEST_USER_PASSWORD,
} from './helpers.js';

const staffGet = (token: string) => app.request('/api/members', { headers: { Authorization: `Bearer ${token}` } });
const login = () => app.request('/api/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: TEST_USER_EMAIL, password: TEST_USER_PASSWORD }),
});
const setStatus = async (status: 'active' | 'suspended' | 'cancelled') => {
  await db.update(tenants).set({ tenantStatus: status }).where(eq(tenants.id, TEST_TENANT_ID));
  await invalidateAuthChecks();
};

describe('Suspended tenants lose access', () => {
  let token: string;

  let coachToken: string;

  beforeAll(async () => {
    await createCoachTestFixtures();
    token = await getAuthToken();
    coachToken = await getCoachToken();
  });
  afterEach(async () => {
    await setStatus('active');
    await db.update(users).set({ role: 'admin', tenantId: TEST_TENANT_ID, employeeId: TEST_EMPLOYEE_ID }).where(eq(users.id, TEST_USER_ID));
  });
  afterAll(cleanupCoachTestFixtures);

  const coachGet = () => coachRequest('/api/coach/profile', { token: coachToken });

  it('blocks staff sessions, staff login, coach and member tokens while suspended or cancelled', async () => {
    expect((await staffGet(token)).status).toBe(200);
    expect((await memberAuthRequest('/api/member/check-in/stats')).status).toBe(200);
    expect((await coachGet()).status).toBe(200);

    for (const status of ['suspended', 'cancelled'] as const) {
      await setStatus(status);
      const res = await staffGet(token);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { code: string }).code).toBe('TENANT_SUSPENDED');
      expect((await login()).status).toBe(403);
      expect((await memberAuthRequest('/api/member/check-in/stats')).status).toBe(401);
      expect((await coachGet()).status).toBe(401);
    }

    await setStatus('active');
    expect((await staffGet(token)).status).toBe(200);
  });

  it('takes effect at once when the platform suspends a gym through the API', async () => {
    // warm the read cache, then suspend without touching it from the test
    expect((await memberAuthRequest('/api/member/check-in/stats')).status).toBe(200);
    await db.update(users).set({ role: 'super_admin', tenantId: null, employeeId: null }).where(eq(users.id, TEST_USER_ID));
    const res = await app.request(`/api/admin/tenants/${TEST_TENANT_ID}/status`, {
      method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'suspended' }),
    });
    expect(res.status).toBe(200);
    expect((await memberAuthRequest('/api/member/check-in/stats')).status).toBe(401);
  });

  it('keeps platform admins in so they can reactivate the gym', async () => {
    await db.update(users).set({ role: 'super_admin', tenantId: null, employeeId: null }).where(eq(users.id, TEST_USER_ID));
    await setStatus('suspended');
    expect((await app.request('/api/admin/tenants', { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
    expect((await staffGet(token)).status).toBe(403);
    expect((await login()).status).toBe(200);
  });
});
