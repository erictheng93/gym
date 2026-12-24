import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { bookings, classes, classSessions, contracts, db, members, membershipPlans, tenants } from '../src/db/index.js';
import { createBooking, markBookingAttendance } from '../src/services/booking.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import {
  authRequest, cleanupTestFixtures, createTestFixtures, TEST_BRANCH_ID, TEST_CLASS_ID,
  TEST_COUNT_PLAN_ID, TEST_MEMBER_ID, TEST_PLAN_ID, TEST_TENANT_ID,
} from './helpers.js';

beforeAll(createTestFixtures);
afterAll(cleanupTestFixtures);

it('defaults new plans to included and preserves an explicit exclusion on unrelated edits', async () => {
  const create = await authRequest('/api/membership-plans', { method: 'POST', body: JSON.stringify({
    name: 'Group coverage', code: 'GROUP-COVER', planType: 'COUNT_BASED', price: 100, classCounts: 2,
  }) });
  expect(create.status).toBe(201);
  const { data: plan } = await create.json();
  expect(plan.includesGroupClasses).toBe(true);
  const patch = (body: object) => authRequest('/api/membership-plans/' + plan.id, { method: 'PATCH', body: JSON.stringify(body) });
  for (const change of [{ includesGroupClasses: false }, { price: 90 }]) {
    const response = await patch(change);
    expect(response.status).toBe(200);
    expect((await response.json()).data.includesGroupClasses).toBe(false);
  }
});

it('uses plan coverage, earliest available package, and the explicitly chosen contract at attendance', async () => {
  const day = localToday();
  const tomorrow = addDays(day, 1);
  const branchId = TEST_BRANCH_ID;
  const tenantId = TEST_TENANT_ID;
  const [member] = await db.insert(members).values({ fullName: 'Group member', phone: '', memberCode: 'GROUP-48', joinDate: day, tenantId, branchId }).returning();
  const [includedCount] = await db.insert(membershipPlans).values({
    name: 'Inclusive count', code: 'GROUP-FREE', planType: 'COUNT_BASED', classCounts: 1, price: '100', tenantId,
  }).returning();
  const common = { memberId: member.id, branchId, tenantId, startDate: day, totalAmount: '100', status: 'ACTIVE' as const };
  const [period, last, first, flagged] = await db.insert(contracts).values([
    { planId: TEST_PLAN_ID, remainingCounts: null, expiry: 6 },
    { planId: TEST_COUNT_PLAN_ID, remainingCounts: 1, expiry: 4 },
    { planId: TEST_COUNT_PLAN_ID, remainingCounts: 1, expiry: 2 },
    { planId: includedCount.id, remainingCounts: 1, expiry: 8 },
  ].map(({ expiry, ...row }) => ({ ...common, ...row, contractNo: 'GROUP-' + expiry,
    originalEndDate: addDays(day, expiry), endDate: addDays(day, expiry) }))).returning();
  // The historical class-level switch does not determine the credit cost.
  await db.update(classes).set({ requiresCount: false }).where(eq(classes.id, TEST_CLASS_ID));
  const sessions = await db.insert(classSessions).values(['08', '09', '10', '11'].map(hour => ({
    classId: TEST_CLASS_ID, branchId, sessionDate: tomorrow, startTime: hour + ':07', endTime: hour + ':37', maxCapacity: 3,
  }))).returning();
  const book = (index: number, contractId?: string) => createBooking({
    memberId: member.id, tenantId, branchIds: [branchId], sessionId: sessions[index]!.id, contractId,
  });
  const covered = await book(0);
  expect(covered).toMatchObject({ ok: true, booking: { contractId: period!.id } });
  if (!covered.ok) throw new Error(covered.error);
  await db.update(membershipPlans).set({ includesGroupClasses: false }).where(eq(membershipPlans.id, TEST_PLAN_ID));
  try {
    const attended = await db.transaction(tx => markBookingAttendance(tx, covered.booking.id, {
      attended: true, now: new Date(tomorrow + 'T08:07:00+08:00'), branchIds: [branchId],
    }));
    expect(attended).toMatchObject({ ok: true, status: 'ATTENDED' });
    const [row] = await db.select().from(bookings).where(eq(bookings.id, covered.booking.id));
    expect(row).toMatchObject({ bookingStatus: 'ATTENDED', countDeducted: false, deductedCounts: 0 });
    expect(await book(1, period!.id)).toMatchObject({ ok: false, code: 'NO_VALID_CONTRACT' });
    expect(await book(1)).toMatchObject({ ok: true, booking: { contractId: first!.id } });
    expect(await book(2)).toMatchObject({ ok: true, booking: { contractId: last!.id } });
    expect(await book(3, flagged!.id)).toMatchObject({ ok: true, booking: { contractId: flagged!.id } });
    // A class pack spends a credit even when its plan is flagged as including group classes.
    for (const [contractId, expectedCharge] of [[first!.id, 1], [flagged!.id, 1]] as const) {
      const [booking] = await db.select().from(bookings).where(eq(bookings.contractId, contractId));
      const result = await db.transaction(tx => markBookingAttendance(tx, booking.id, {
        attended: true, now: new Date(tomorrow + 'T12:00:00+08:00'), branchIds: [branchId],
      }));
      expect(result.ok).toBe(true);
      const [row] = await db.select().from(bookings).where(eq(bookings.id, booking.id));
      expect(row?.deductedCounts).toBe(expectedCharge);
      const [contract] = await db.select().from(contracts).where(eq(contracts.id, contractId));
      expect(contract?.remainingCounts).toBe(0);
    }
  } finally {
    await db.update(membershipPlans).set({ includesGroupClasses: true }).where(eq(membershipPlans.id, TEST_PLAN_ID));
  }
});

it('refuses a class pack with no credits remaining even when its plan includes group classes', async () => {
  const day = localToday();
  const tenantId = TEST_TENANT_ID;
  const branchId = TEST_BRANCH_ID;
  const [member] = await db.insert(members).values({
    memberCode: 'GROUP-QUEUE', fullName: 'Waiting member', phone: '', tenantId, branchId, joinDate: day,
  }).returning();
  const [plan] = await db.insert(membershipPlans).values({
    name: 'Inclusive waiting', code: 'GROUP-QUEUE', planType: 'COUNT_BASED', classCounts: 1, price: '100', tenantId,
  }).returning();
  const end = addDays(day, 30);
  const [contract] = await db.insert(contracts).values({
    memberId: member.id, contractNo: 'GROUP-QUEUE', planId: plan.id, remainingCounts: 0, tenantId, branchId,
    startDate: day, originalEndDate: end, endDate: end, status: 'ACTIVE', totalAmount: '100',
  }).returning();
  const [session] = await db.insert(classSessions).values({
    classId: TEST_CLASS_ID, branchId, sessionDate: addDays(day, 2), startTime: '18:17', endTime: '18:47', maxCapacity: 1,
  }).returning();
  const common = { tenantId, branchIds: [branchId], sessionId: session.id };
  const confirmed = await createBooking({ ...common, memberId: TEST_MEMBER_ID });
  expect(confirmed.ok).toBe(true);
  if (!confirmed.ok) throw new Error(confirmed.error);
  expect(await createBooking({ ...common, memberId: member.id, contractId: contract.id }))
    .toMatchObject({ ok: false, error: '合約可預約堂數不足' });
  expect(await db.select().from(bookings).where(eq(bookings.memberId, member.id))).toHaveLength(0);
});

it('reserves the credit of a booked class, rechecks it at promotion and spends it on attendance', async () => {
  const tenantId = TEST_TENANT_ID;
  const branchId = TEST_BRANCH_ID;
  const today = localToday();
  const tomorrow = addDays(today, 1);
  const [tenant] = await db.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, tenantId));
  await db.update(tenants).set({ settings: { system: { bookingSettings: { groupClassesEnabled: true, deductNoShow: true } } } }).where(eq(tenants.id, tenantId));
  try {
    const [member] = await db.insert(members).values({
      memberCode: 'GROUP-PENALTY', fullName: 'No show policy', phone: '', tenantId, branchId, joinDate: today,
    }).returning();
    const [plan] = await db.insert(membershipPlans).values({
      name: 'Normally included', code: 'GROUP-PENALTY', planType: 'COUNT_BASED', classCounts: 1, price: '100', tenantId,
    }).returning();
    const end = addDays(today, 30);
    const [contract] = await db.insert(contracts).values({
      memberId: member.id, contractNo: 'GROUP-PENALTY', planId: plan.id, remainingCounts: 1, tenantId, branchId,
      startDate: today, originalEndDate: end, endDate: end, status: 'ACTIVE', totalAmount: '100',
    }).returning();
    const sessions = await db.insert(classSessions).values(['14', '15', '16', '17'].map(hour => ({
      classId: TEST_CLASS_ID, branchId, sessionDate: tomorrow, startTime: hour + ':12', endTime: hour + ':42', maxCapacity: 1,
    }))).returning();
    const book = (index: number, id = member.id) => createBooking({ tenantId, branchIds: [branchId], memberId: id, sessionId: sessions[index]!.id });
    const blocker = await book(0, TEST_MEMBER_ID);
    if (!blocker.ok) throw new Error(blocker.error);
    expect(await book(0)).toMatchObject({ ok: true, booking: { bookingStatus: 'WAITLIST' } });
    const present = await book(1);
    if (!present.ok) throw new Error(present.error);
    expect(await book(2)).toMatchObject({ ok: false });
    const cancel = await authRequest('/api/bookings/' + blocker.booking.id + '/cancel', { method: 'POST', body: '{}' });
    expect(cancel.status).toBe(200);
    const [queued] = await db.select().from(bookings).where(and(eq(bookings.sessionId, sessions[0]!.id), eq(bookings.memberId, member.id)));
    expect(queued?.bookingStatus).toBe('WAITLIST');

    const mark = (id: string, attended: boolean) => db.transaction(tx => markBookingAttendance(tx, id, {
      attended, now: new Date(tomorrow + 'T17:00:00+08:00'), branchIds: [branchId],
    }));
    const balance = async () => (await db.select({ n: contracts.remainingCounts }).from(contracts).where(eq(contracts.id, contract.id)))[0]!.n;
    expect((await mark(present.booking.id, true)).ok).toBe(true);
    expect(await balance()).toBe(0);
    expect(await book(3)).toMatchObject({ ok: false, error: '合約可預約堂數不足' });
  } finally {
    await db.update(tenants).set({ settings: tenant!.settings }).where(eq(tenants.id, tenantId));
  }
});
