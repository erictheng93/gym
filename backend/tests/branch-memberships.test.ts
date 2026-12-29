import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLogs, branches, db, employeeBranches, employees, memberBranches, users } from '../src/db/index.js';
import { invalidateTenantBranchesCache } from '../src/utils/tenant-cache.js';
import {
  cleanupTestFixtures, createTestFixtures, TEST_BRANCH_ID, TEST_EMPLOYEE_ID, TEST_MEMBER_ID,
  TEST_TENANT_ID, TEST_USER_ID,
} from './helpers.js';

const other = crypto.randomUUID();

beforeAll(async () => {
  await createTestFixtures();
  await db.insert(branches).values({ id: other, tenantId: TEST_TENANT_ID, name: 'Other', code: 'OTHER' });
  invalidateTenantBranchesCache(TEST_TENANT_ID);
});

afterEach(async () => {
  await db.delete(employeeBranches).where(eq(employeeBranches.tenantId, TEST_TENANT_ID));
  await db.delete(memberBranches).where(eq(memberBranches.tenantId, TEST_TENANT_ID));
  await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
  await db.update(employees).set({ branchId: TEST_BRANCH_ID }).where(eq(employees.id, TEST_EMPLOYEE_ID));
});

afterAll(async () => {
  await cleanupTestFixtures();
  invalidateTenantBranchesCache(TEST_TENANT_ID);
});

describe('Membership audit scope', () => {
  it('files employee changes under the main branch and defaults teaching to off', async () => {
    const [row] = await db.insert(employeeBranches)
      .values({ tenantId: TEST_TENANT_ID, employeeId: TEST_EMPLOYEE_ID, otherBranchId: other }).returning();
    expect(row!.canTeach).toBe(false);
    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, row!.id));
    expect(log).toMatchObject({ resourceType: 'employee_branches', tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID });
  });

  it('files member changes under the main branch', async () => {
    const [row] = await db.insert(memberBranches)
      .values({ tenantId: TEST_TENANT_ID, memberId: TEST_MEMBER_ID, otherBranchId: other }).returning();
    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, row!.id));
    expect(log).toMatchObject({ resourceType: 'member_branches', tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID });
  });
});
