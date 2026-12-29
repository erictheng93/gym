import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { hash } from '@node-rs/argon2';
import { eq, inArray } from 'drizzle-orm';
import app from '../src/app.js';
import { db, branches, branchNotificationConfig, users } from '../src/db/index.js';
import { encryptField } from '../src/services/personal-data.js';
import { smsService } from '../src/services/sms.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  getAuthToken,
  authRequest,
  TEST_TENANT_ID,
  TEST_BRANCH_ID,
} from './helpers.js';

// =============================================================================
// GET /api/dashboard/sms-coverage
// Phone OTP answers an unregistered-looking 200 when a member's branch has no
// SMS account, so admins are told which branches silently get no codes.
// =============================================================================

const SMS_BRANCH_ID = '00000000-0000-4000-8000-0000000000f1'; // tenant A, has its own Mitake account
const ARCHIVED_BRANCH_ID = '00000000-0000-4000-8000-0000000000f2'; // tenant A, archived, no account
const STAFF_ID = '00000000-0000-4000-8000-0000000000f3';
const STAFF_EMAIL = 'sms-coverage-staff@gym-nexus.test';
const STAFF_PASSWORD = 'StaffPass123!';

const getCoverage = (token: string) => authRequest('/api/dashboard/sms-coverage', { method: 'GET', token });

async function coverageOf(token: string) {
  const res = await getCoverage(token);
  expect(res.status).toBe(200);
  return (await res.json()).data.smsCoverage;
}

function giveBranchSms(branchId: string) {
  return db.insert(branchNotificationConfig).values({
    branchId, smsEnabled: true, mitakeUsername: 'user',
    mitakePassword: encryptField(`branch_notification_config.mitake_password:${branchId}`, 'pass'),
  });
}

describe('GET /api/dashboard/sms-coverage', () => {
  let adminToken: string;
  let staffToken: string;

  beforeAll(async () => {
    await createTestFixtures();
    await db.insert(branches).values([
      { id: SMS_BRANCH_ID, name: 'SMS 分店', code: 'SMS1', tenantId: TEST_TENANT_ID },
      { id: ARCHIVED_BRANCH_ID, name: '已封存分店', code: 'SMS2', tenantId: TEST_TENANT_ID, status: 'archived' },
    ]).onConflictDoNothing();
    await db.insert(users).values({
      id: STAFF_ID, email: STAFF_EMAIL, passwordHash: await hash(STAFF_PASSWORD),
      role: 'staff', tenantId: TEST_TENANT_ID, isActive: true, emailVerified: true,
    }).onConflictDoNothing();
    adminToken = await getAuthToken();
    const login = await authRequest('/api/auth/login', {
      method: 'POST', body: JSON.stringify({ email: STAFF_EMAIL, password: STAFF_PASSWORD }),
    });
    staffToken = (await login.json()).data.token;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.delete(branchNotificationConfig)
      .where(inArray(branchNotificationConfig.branchId, [SMS_BRANCH_ID, TEST_BRANCH_ID]));
  });

  afterAll(async () => {
    await db.delete(users).where(eq(users.id, STAFF_ID));
    await db.delete(branches).where(inArray(branches.id, [SMS_BRANCH_ID, ARCHIVED_BRANCH_ID]));
    await cleanupTestFixtures();
  });

  it('requires a signed-in admin', async () => {
    expect((await app.request('/api/dashboard/sms-coverage')).status).toBe(401);
    expect((await getCoverage(staffToken)).status).toBe(403);
  });

  it('lists the active branches without an SMS account when only some branches have one', async () => {
    vi.spyOn(smsService, 'isSmsEnabled').mockReturnValue(false);
    await giveBranchSms(SMS_BRANCH_ID);

    const coverage = await coverageOf(adminToken);
    expect(coverage.complete).toBe(false);
    // Archived branches, SMS branches and other tenants' branches are not listed
    expect(coverage.branchesWithoutSms).toEqual([{ id: TEST_BRANCH_ID, name: expect.any(String) }]);
  });

  it('treats a disabled or credential-less branch config as no SMS account', async () => {
    vi.spyOn(smsService, 'isSmsEnabled').mockReturnValue(false);
    await giveBranchSms(SMS_BRANCH_ID);
    await db.insert(branchNotificationConfig).values({ branchId: TEST_BRANCH_ID, smsEnabled: true, mitakeUsername: 'user' });

    const coverage = await coverageOf(adminToken);
    expect(coverage.branchesWithoutSms.map((b: { id: string }) => b.id)).toEqual([TEST_BRANCH_ID]);

    // Full credentials but switched off
    await db.update(branchNotificationConfig).set({
      smsEnabled: false,
      mitakePassword: encryptField(`branch_notification_config.mitake_password:${TEST_BRANCH_ID}`, 'pass'),
    })
      .where(eq(branchNotificationConfig.branchId, TEST_BRANCH_ID));
    expect((await coverageOf(adminToken)).branchesWithoutSms.map((b: { id: string }) => b.id)).toEqual([TEST_BRANCH_ID]);
  });

  it('decrypts the branch Mitake password and rejects plaintext at the database boundary', async () => {
    await giveBranchSms(SMS_BRANCH_ID);
    const cfg = await smsService.getConfigForBranch(SMS_BRANCH_ID);
    expect(cfg.username).toBe('user');
    expect(cfg.password).toBe('pass');

    await expect(db.insert(branchNotificationConfig).values({
      branchId: TEST_BRANCH_ID, smsEnabled: true, mitakeUsername: 'user', mitakePassword: 'plain-password',
    })).rejects.toMatchObject({
      cause: { constraint_name: 'branch_notification_config_mitake_password_encrypted' },
    });
  });

  it('is complete when every active branch has its own SMS account', async () => {
    vi.spyOn(smsService, 'isSmsEnabled').mockReturnValue(false);
    await giveBranchSms(SMS_BRANCH_ID);
    await giveBranchSms(TEST_BRANCH_ID);

    expect(await coverageOf(adminToken)).toEqual({ complete: true, branchesWithoutSms: [] });
  });

  it('is complete when the server-wide MITAKE_* account covers every branch', async () => {
    vi.spyOn(smsService, 'isSmsEnabled').mockReturnValue(true);
    await giveBranchSms(SMS_BRANCH_ID);

    expect(await coverageOf(adminToken)).toEqual({ complete: true, branchesWithoutSms: [] });
  });

  it('reports nothing when no SMS account exists at all (phone OTP then answers 503 for everyone)', async () => {
    vi.spyOn(smsService, 'isSmsEnabled').mockReturnValue(false);
    vi.spyOn(smsService, 'isAnySmsConfigured').mockResolvedValue(false);

    expect(await coverageOf(adminToken)).toEqual({ complete: true, branchesWithoutSms: [] });
  });
});
