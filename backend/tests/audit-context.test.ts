import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { attendances, auditLogs, contractLogs, db } from '../src/db/index.js';
import { authRequest, createCoachTestFixtures, cleanupCoachTestFixtures, TEST_BRANCH_ID,
  TEST_CONTRACT_ID, TEST_EMPLOYEE_ID, TEST_TENANT_ID } from './helpers.js';

beforeAll(createCoachTestFixtures);
afterAll(cleanupCoachTestFixtures);

it('attributes the pause log to the contract branch and resolves absent branch columns from parents', async () => {
  const response = await authRequest(`/api/contracts/${TEST_CONTRACT_ID}/pause`, {
    method: 'POST', body: JSON.stringify({ startDate: '2026-12-10', endDate: '2026-12-12' }),
  });
  expect(response.status).toBe(200);
  const [pause] = await db.select().from(contractLogs).where(and(eq(contractLogs.contractId, TEST_CONTRACT_ID), eq(contractLogs.logType, 'PAUSE')));
  const [record] = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, pause!.id));
  expect(record?.branchId).toBe(TEST_BRANCH_ID);

  await db.transaction(async tx => {
    const id = randomUUID();
    await tx.insert(attendances).values({ id, employeeId: TEST_EMPLOYEE_ID });
    await tx.update(contractLogs).set({ branchId: null }).where(eq(contractLogs.id, pause!.id));
    const [attendance] = await tx.select().from(auditLogs).where(eq(auditLogs.resourceId, id));
    const [log] = await tx.select().from(auditLogs).where(and(eq(auditLogs.resourceId, pause!.id), eq(auditLogs.action, 'update')));
    for (const row of [attendance, log]) expect(row).toMatchObject({ branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID });
    await tx.delete(attendances).where(eq(attendances.id, id));
  });
});
