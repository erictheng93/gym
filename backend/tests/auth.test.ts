import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import app from '../src/app.js';
import { eq } from 'drizzle-orm';
import { db, users, tenants, loginFailures } from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  TEST_USER_ID,
  TEST_USER_EMAIL,
  TEST_USER_PASSWORD,
  TEST_TENANT_ID,
} from './helpers.js';

describe('Auth API', () => {
  beforeAll(async () => {
    await createTestFixtures();
  });

  afterEach(async () => {
    await db.delete(loginFailures).where(eq(loginFailures.userId, TEST_USER_ID));
  });

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  describe('POST /api/auth/login', () => {
    it('should login successfully with valid credentials', async () => {
      const response = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: TEST_USER_EMAIL,
          password: TEST_USER_PASSWORD,
        }),
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data).toHaveProperty('token');
      expect(data.data).toHaveProperty('user');
      expect(data.data.user.email).toBe(TEST_USER_EMAIL);
      expect(data.data.user.role).toBe('admin');
      expect(data.data).toHaveProperty('employee');
    });

    it('applies the gym password length, session lifetime and failed login policy', async () => {
      const post = (path: string, body: object, token?: string) => app.request('/api/auth/' + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
        body: JSON.stringify(body),
      });
      const login = (password: string, source = '192.0.2.1') => app.request('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': source },
        body: JSON.stringify({ email: TEST_USER_EMAIL, password, tenantSlug: 'test-gym' }),
      });
      vi.stubEnv('TRUST_PROXY', '1');
      const [tenant] = await db.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, TEST_TENANT_ID));
      await db.update(tenants).set({ settings: { system: { securitySettings: {
        maxLoginAttempts: 3, lockoutMinutes: 2, sessionTimeout: 45, passwordMinLength: 16,
      } } } }).where(eq(tenants.id, TEST_TENANT_ID));
      try {
        const valid = await login(TEST_USER_PASSWORD);
        const { data } = await valid.json();
        expect(Math.abs(Date.parse(data.expiresAt) - Date.now() - 45 * 60_000)).toBeLessThan(5000);
        const changed = await post('change-password', { currentPassword: TEST_USER_PASSWORD, newPassword: 'ShortPass123' }, data.token);
        expect(changed.status).toBe(400);
        expect((await changed.json()).error).toContain('16');
        for (const status of [401, 401, 401]) expect((await login('incorrect')).status).toBe(status);
        expect((await login(TEST_USER_PASSWORD)).status).toBe(401);
        expect((await login(TEST_USER_PASSWORD, '192.0.2.2')).status).toBe(200);
        expect((await login(TEST_USER_PASSWORD)).status).toBe(401);
        expect((await (await login(TEST_USER_PASSWORD)).json()).retrySeconds).toBeGreaterThan(115);
        const [locked] = await db.select({ until: loginFailures.lockedUntil }).from(loginFailures).where(eq(loginFailures.userId, TEST_USER_ID));
        expect(Math.abs(locked.until!.getTime() - Date.now() - 120_000)).toBeLessThan(5000);
        await db.update(loginFailures).set({ lockedUntil: new Date(Date.now() - 1) }).where(eq(loginFailures.userId, TEST_USER_ID));
        expect((await login('incorrect')).status).toBe(401);
        expect((await login(TEST_USER_PASSWORD)).status).toBe(200);
      } finally {
        vi.unstubAllEnvs();
        await db.delete(loginFailures).where(eq(loginFailures.userId, TEST_USER_ID));
        await db.update(tenants).set({ settings: tenant.settings }).where(eq(tenants.id, TEST_TENANT_ID));
      }
    });

    it('should reject invalid email', async () => {
      const response = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'nonexistent@test.test',
          password: TEST_USER_PASSWORD,
        }),
      });

      expect(response.status).toBe(401);

      const data = await response.json();
      expect(data.success).toBe(false);
    });

    it('should reject invalid password', async () => {
      const response = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: TEST_USER_EMAIL,
          password: 'wrongpassword',
        }),
      });

      expect(response.status).toBe(401);

      const data = await response.json();
      expect(data.success).toBe(false);
    });

    it('should validate email format', async () => {
      const response = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'not-an-email',
          password: TEST_USER_PASSWORD,
        }),
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
    });
  });

  describe('GET /api/auth/me', () => {
    it('should return current user with valid token', async () => {
      // Login first
      const loginResponse = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: TEST_USER_EMAIL,
          password: TEST_USER_PASSWORD,
        }),
      });

      const loginData = await loginResponse.json();
      const token = loginData.data.token;

      // Get current user
      const response = await app.request('/api/auth/me', {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`,
          'X-Tenant-Id': TEST_TENANT_ID,
        },
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.user.email).toBe(TEST_USER_EMAIL);
    });

    it('identifies a disabled account that still presents an existing session', async () => {
      const response = await app.request('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: TEST_USER_EMAIL, password: TEST_USER_PASSWORD }),
      });
      const { data } = await response.json();
      await db.update(users).set({ isActive: false }).where(eq(users.id, TEST_USER_ID));
      try {
        const denied = await app.request('/api/auth/me', { headers: { Authorization: `Bearer ${data.token}` } });
        expect(denied.status).toBe(403);
        expect((await denied.json()).code).toBe('ACCOUNT_DISABLED');
      } finally {
        await db.update(users).set({ isActive: true }).where(eq(users.id, TEST_USER_ID));
      }
    });

    it('should reject request without token', async () => {
      const response = await app.request('/api/auth/me', {
        method: 'GET',
      });

      expect(response.status).toBe(401);
    });

    it('should reject request with invalid token', async () => {
      const response = await app.request('/api/auth/me', {
        method: 'GET',
        headers: {
          'Authorization': 'Bearer invalid-token',
        },
      });

      expect(response.status).toBe(401);
    });
  });

  describe('POST /api/auth/logout', () => {
    it('should logout successfully', async () => {
      // Login first
      const loginResponse = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: TEST_USER_EMAIL,
          password: TEST_USER_PASSWORD,
        }),
      });

      const loginData = await loginResponse.json();
      const token = loginData.data.token;

      // Logout
      const response = await app.request('/api/auth/logout', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'X-Tenant-Id': TEST_TENANT_ID,
        },
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);

      // Verify token is invalidated
      const meResponse = await app.request('/api/auth/me', {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`,
        },
      });

      expect(meResponse.status).toBe(401);
    });
  });
});
