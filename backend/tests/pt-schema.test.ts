import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db, coachAvailability, coachTimeOff, ptSessions } from '../src/db/index.js';
import { createTestFixtures, cleanupTestFixtures, TEST_TENANT_ID, TEST_BRANCH_ID, TEST_EMPLOYEE_ID, TEST_MEMBER_ID, TEST_CONTRACT_ID } from './helpers.js';

beforeAll(createTestFixtures);
afterAll(async () => {
  await db.delete(ptSessions).where(eq(ptSessions.contractId, TEST_CONTRACT_ID));
  await cleanupTestFixtures();
});

it('creates all three training tables', async () => {
  for (const table of [coachAvailability, coachTimeOff, ptSessions]) {
    expect(table).toBeDefined();
    await db.select({ exists: sql`1` }).from(table).limit(1);
  }
});

it('only reserves the coach start time while a session is booked', async () => {
  const session = { tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_EMPLOYEE_ID,
    memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID, sessionDate: '2026-12-11',
    startTime: '09:00', endTime: '10:00', bookedBy: 'MEMBER' as const };
  const [booked] = await db.insert(ptSessions).values(session).returning();
  expect(booked!.status).toBe('BOOKED');
  await expect(db.insert(ptSessions).values(session)).rejects.toMatchObject({ cause: { code: '23505' } });
  await db.update(ptSessions).set({ status: 'CANCELLED' }).where(eq(ptSessions.id, booked!.id));
  const [replacement] = await db.insert(ptSessions).values(session).returning();
  expect(replacement!.id).not.toBe(booked!.id);
});
