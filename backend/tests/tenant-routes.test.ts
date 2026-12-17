import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import app from '../src/app.js';
import { db, tenants, users } from '../src/db/index.js';
import { getSystemSettings, readSystemSettings } from '../src/services/system-settings.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  getAuthToken,
  TEST_TENANT_ID,
  TEST_USER_ID,
} from './helpers.js';

// =============================================================================
// Tenant Route Tests
// Endpoints:
//   GET /api/tenant
//   GET /api/tenant/quota
//   GET /api/tenant/quota/check/:resource
// =============================================================================

describe('Tenant Routes', () => {
  // ---------------------------------------------------------------------------
  // Auth Rejection 
  // ---------------------------------------------------------------------------

  describe('auth rejection', () => {
    it('GET /api/tenant should reject unauthenticated request', async () => {
      const res = await app.request('/api/tenant', { method: 'GET' });
      expect(res.status).toBe(401);
    });

    it('GET /api/tenant/quota should reject unauthenticated request', async () => {
      const res = await app.request('/api/tenant/quota', { method: 'GET' });
      expect(res.status).toBe(401);
    });

    it('GET /api/tenant/quota/check/members should reject unauthenticated request', async () => {
      const res = await app.request('/api/tenant/quota/check/members', { method: 'GET' });
      expect(res.status).toBe(401);
    });
  });

  // ---------------------------------------------------------------------------
  // Integration Tests 
  // ---------------------------------------------------------------------------

  describe('integration', () => {
    let token: string;

    beforeAll(async () => {
      await createTestFixtures();
      token = await getAuthToken();
    });

    afterAll(async () => {
      await cleanupTestFixtures();
    });

    describe('GET /api/tenant', () => {
      it('should return tenant information', async () => {

        const res = await app.request('/api/tenant', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Tenant-Id': TEST_TENANT_ID,
          },
        });

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(data.data).toHaveProperty('id');
        expect(data.data).toHaveProperty('name');
        expect(data.data.id).toBe(TEST_TENANT_ID);
        expect(data.data.name).toBe('Test Gym');
      });
    });

    it('merges validated tenant settings and preserves valid fields in older data', async () => {
      const [tenant] = await db.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, TEST_TENANT_ID));
      const patch = (system: unknown) => app.request('/api/tenant/settings', {
        method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ system }),
      });
      try {
        expect(readSystemSettings({ system: { securitySettings: { passwordMinLength: 99, maxLoginAttempts: 3 } } }).securitySettings)
          .toMatchObject({ passwordMinLength: 8, maxLoginAttempts: 3 });
        expect((await getSystemSettings(TEST_TENANT_ID)).bookingSettings).toMatchObject({ advanceBookingDays: 14, deductNoShow: false });
        expect((await patch({ bookingSettings: { advanceBookingDays: 0 } })).status).toBe(400);
        expect((await patch({ bookingSettings: { advanceBookingDays: 91 } })).status).toBe(400);
        expect((await patch({ bookingSettings: { advanceBookingDays: 8, deductNoShow: true } })).status).toBe(200);
        expect((await patch({ securitySettings: { passwordMinLength: 10 } })).status).toBe(200);
        expect((await patch({ notificationSettings: { contractExpiryDays: [21, 7] } })).status).toBe(200);
        expect((await patch({ securitySettings: { passwordMinLength: 99 } })).status).toBe(400);
        expect((await patch({ notificationSettings: { classReminderHours: [2, 2] } })).status).toBe(400);
        expect((await patch({ unused: {} })).status).toBe(400);
        expect(await getSystemSettings(TEST_TENANT_ID)).toMatchObject({
          bookingSettings: { advanceBookingDays: 8, deductNoShow: true },
          securitySettings: { passwordMinLength: 10 }, notificationSettings: { contractExpiryDays: [21, 7], classReminderHours: [24, 2] },
        });
      } finally {
        await db.update(tenants).set({ settings: tenant.settings }).where(eq(tenants.id, TEST_TENANT_ID));
      }
    });

    it('lets a manager change only the system settings', async () => {
      const [tenant] = await db.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, TEST_TENANT_ID));
      const initialDays = (await getSystemSettings(TEST_TENANT_ID)).bookingSettings.advanceBookingDays;
      const patch = (body: unknown) => app.request('/api/tenant/settings', {
        method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const system = { bookingSettings: { advanceBookingDays: 9 } };
      await db.update(users).set({ role: 'manager' }).where(eq(users.id, TEST_USER_ID));
      try {
        expect((await patch({ branding: { primaryColor: '#000000' } })).status).toBe(403);
        expect((await patch({ system, branding: { primaryColor: '#000000' } })).status).toBe(403);
        expect((await patch({ system, custom: true })).status).toBe(403);
        expect((await getSystemSettings(TEST_TENANT_ID)).bookingSettings.advanceBookingDays).toBe(initialDays);
        expect((await patch({ system })).status).toBe(200);
        expect((await getSystemSettings(TEST_TENANT_ID)).bookingSettings.advanceBookingDays).toBe(9);
      } finally {
        await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
        await db.update(tenants).set({ settings: tenant.settings }).where(eq(tenants.id, TEST_TENANT_ID));
      }
    });

    describe('GET /api/tenant/quota', () => {
      it('should return quota usage', async () => {

        const res = await app.request('/api/tenant/quota', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Tenant-Id': TEST_TENANT_ID,
          },
        });

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(data.data).toHaveProperty('members');
        expect(data.data).toHaveProperty('employees');
        expect(data.data).toHaveProperty('branches');
        expect(data.data).toHaveProperty('storage');
        expect(data.data.members).toHaveProperty('current');
        expect(data.data.members).toHaveProperty('limit');
        expect(data.data.members).toHaveProperty('available');
      });
    });

    describe('GET /api/tenant/quota/check/:resource', () => {
      it('should check members quota', async () => {

        const res = await app.request('/api/tenant/quota/check/members', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Tenant-Id': TEST_TENANT_ID,
          },
        });

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(data.data.resource).toBe('members');
        expect(data.data).toHaveProperty('canCreate');
        expect(data.data).toHaveProperty('current');
        expect(data.data).toHaveProperty('limit');
      });

      it('should check employees quota', async () => {

        const res = await app.request('/api/tenant/quota/check/employees', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Tenant-Id': TEST_TENANT_ID,
          },
        });

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.data.resource).toBe('employees');
      });

      it('should check branches quota', async () => {

        const res = await app.request('/api/tenant/quota/check/branches', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Tenant-Id': TEST_TENANT_ID,
          },
        });

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.data.resource).toBe('branches');
      });

      it('should reject invalid resource type', async () => {

        const res = await app.request('/api/tenant/quota/check/invalid', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Tenant-Id': TEST_TENANT_ID,
          },
        });

        expect(res.status).toBe(400);
        const data = await res.json();
        expect(data.success).toBe(false);
      });
    });
  });
});
