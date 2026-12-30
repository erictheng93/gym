import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, members, ptSessions } from '../src/db/index.js';
import { createTestFixtures, cleanupTestFixtures, TEST_TENANT_ID, TEST_BRANCH_ID, TEST_EMPLOYEE_ID, TEST_MEMBER_ID, TEST_CONTRACT_ID } from './helpers.js';

beforeAll(createTestFixtures);
afterAll(async () => {
  await db.delete(ptSessions).where(eq(ptSessions.contractId, TEST_CONTRACT_ID));
  await cleanupTestFixtures();
});

it.each([[null, 2], [crypto.randomUUID(), 1], [crypto.randomUUID(), 5]] as const)(
  'rejects inconsistent group id %s and size %s', async (groupId, groupSize) => {
    await expect(db.insert(ptSessions).values({
      tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_EMPLOYEE_ID,
      memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID, sessionDate: '2026-12-12',
      startTime: '09:00', endTime: '10:00', bookedBy: 'MEMBER', groupId, groupSize,
    })).rejects.toMatchObject({ cause: { code: '23514', constraint_name: 'pt_sessions_group_valid' } });
  });

it('allows different members at the same time but only one live seat per member', async () => {
  const [partner] = await db.insert(members).values({ tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID,
    fullName: '夥伴', memberCode: 'M000097', phone: '0912000097', joinDate: '2026-01-01' }).returning();
  const seat = { tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_EMPLOYEE_ID,
    memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID, sessionDate: '2026-12-13', groupId: crypto.randomUUID(),
    groupSize: 2, startTime: '10:00', endTime: '11:00', bookedBy: 'COACH' as const };
  try {
    const [first] = await db.insert(ptSessions).values([seat, { ...seat, memberId: partner!.id }]).returning();
    await expect(db.insert(ptSessions).values(seat)).rejects.toMatchObject({
      cause: { code: '23505', constraint_name: 'uq_pt_sessions_group_member' },
    });
    await db.update(ptSessions).set({ status: 'CANCELLED' }).where(eq(ptSessions.id, first!.id));
    await db.insert(ptSessions).values(seat);
  } finally {
    await db.delete(members).where(eq(members.id, partner!.id));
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
