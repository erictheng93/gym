import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { hash, verify } from '@node-rs/argon2';
import { eq } from 'drizzle-orm';
import app from '../src/app.js';
import { db, jobTitles, users } from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  getAuthToken,
  TEST_JOB_TITLE_ID,
  TEST_USER_ID,
  TEST_USER_PASSWORD,
} from './helpers.js';

// =============================================================================
// Staff Auth Extended Tests
// Tests for endpoints NOT covered in auth.test.ts:
//   POST /api/auth/change-password
//   POST /api/auth/refresh
//   GET  /api/auth/me/permissions
// =============================================================================

describe('Staff Auth - Extended', () => {
  // ---------------------------------------------------------------------------
  // Auth rejection 
  // ---------------------------------------------------------------------------

  describe('auth rejection', () => {
    it('POST /change-password without auth should return 401', async () => {
      const res = await app.request('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: 'OldPass123!',
          newPassword: 'NewPass123!',
        }),
      });
      expect(res.status).toBe(401);
    });

    it('POST /refresh without auth should return 401', async () => {
      const res = await app.request('/api/auth/refresh', {
        method: 'POST',
      });
      expect(res.status).toBe(401);
    });

    it('GET /me/permissions without auth should return 401', async () => {
      const res = await app.request('/api/auth/me/permissions', {
        method: 'GET',
      });
      expect(res.status).toBe(401);
    });
  });

  // ---------------------------------------------------------------------------
  // Integration tests 
  // ---------------------------------------------------------------------------

  describe('integration', () => {
    let token: string;

    beforeAll(async () => {
      await createTestFixtures();
    });

    beforeEach(async () => {
      token = await getAuthToken();
    });

    afterAll(async () => {
      await cleanupTestFixtures();
    });

    const passwordIs = async (password: string) => {
      const [{ passwordHash }] = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, TEST_USER_ID));
      return verify(passwordHash!, password);
    };

    describe('POST /api/auth/change-password', () => {
      it('should reject wrong current password', async () => {

        const res = await app.request('/api/auth/change-password', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            currentPassword: 'WrongPassword123!',
            newPassword: 'BrandNew123!',
          }),
        });

        expect(res.status).toBe(401);
        expect(await res.json()).toEqual({ success: false, error: '目前密碼錯誤' });
        expect(await passwordIs(TEST_USER_PASSWORD)).toBe(true);
      });

      it('should validate request body', async () => {

        // Missing newPassword
        const res = await app.request('/api/auth/change-password', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            currentPassword: TEST_USER_PASSWORD,
          }),
        });

        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
        expect(await passwordIs(TEST_USER_PASSWORD)).toBe(true);
      });

      it('should change password successfully', async () => {
        try {
          const res = await app.request('/api/auth/change-password', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              currentPassword: TEST_USER_PASSWORD,
              newPassword: 'BrandNew123!',
            }),
          });

          expect(res.status).toBe(200);
          const data = await res.json();
          expect(data.success).toBe(true);
          expect(await passwordIs('BrandNew123!')).toBe(true);
          expect(await passwordIs(TEST_USER_PASSWORD)).toBe(false);
        } finally {
          // Restore password for subsequent tests
          const passwordHash = await hash(TEST_USER_PASSWORD);
          await db.update(users).set({ passwordHash }).where(eq(users.id, TEST_USER_ID));
        }
      });
    });

    describe('POST /api/auth/refresh', () => {
      it('should refresh session and return new token', async () => {
        const res = await app.request('/api/auth/refresh', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(data.data).toHaveProperty('token');
        expect(data.data).toHaveProperty('expiresAt');
        expect(data.data.token).not.toBe(token);
      });
    });

    describe('GET /api/auth/me/permissions', () => {
      it('should return permissions for authenticated user', async () => {
        const res = await app.request('/api/auth/me/permissions', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(data.data.employeeStatus).toBe('active');
        const [title] = await db.select().from(jobTitles).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
        expect(data.data.permissions).toEqual(title!.permissionsConfig);
      });
    });
  });
});
