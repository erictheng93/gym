import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { db, auditLogs, bookings, checkIns, contractLogs, contracts, coupons, couponUsages, employees, jobTitles, leadActivities, leads, members, membershipPlans, notifications, payments, ptSessions, users } from '../src/db/index.js';
import { runAsSystem } from '../src/services/audit-context.js';
import { lockMemberBookings } from '../src/services/booking-reservations.js';
import { joinPtGroup } from '../src/services/personal-training.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { whileUncommitted } from './blocked-by.js';
import { createTestFixtures, cleanupTestFixtures, getAuthToken, authRequest, TEST_BRANCH_ID, TEST_COUNT_PLAN_ID, TEST_EMPLOYEE_ID, TEST_JOB_TITLE_ID, TEST_PLAN_ID, TEST_SESSION_ID, TEST_TENANT_ID } from './helpers.js';

const today = localToday();
let token: string;
const people: string[] = [];
beforeAll(async () => {
  await createTestFixtures();
  token = await getAuthToken();
  await db.update(membershipPlans).set({ allowTransfer: true }).where(eq(membershipPlans.id, TEST_PLAN_ID));
});
afterAll(async () => {
  await db.delete(leads).where(eq(leads.branchId, TEST_BRANCH_ID));
  if (people.length) {
    const owned = db.select({ id: contracts.id }).from(contracts).where(inArray(contracts.memberId, people));
    await db.delete(checkIns).where(inArray(checkIns.memberId, people));
    await db.delete(notifications).where(inArray(notifications.targetMemberId, people));
    await db.delete(bookings).where(inArray(bookings.memberId, people));
    await db.delete(payments).where(inArray(payments.memberId, people));
    await db.delete(contractLogs).where(inArray(contractLogs.contractId, owned));
    await db.update(contracts).set({ transferredFromContractId: null }).where(inArray(contracts.memberId, people));
    await db.delete(contracts).where(inArray(contracts.memberId, people));
    await db.delete(members).where(inArray(members.id, people));
  }
  await cleanupTestFixtures();
});

async function person(status: 'ACTIVE' | 'INACTIVE' | 'EXPIRED' = 'ACTIVE') {
  const id = randomUUID();
  await db.insert(members).values({ id, tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, memberCode: 'R' + id.slice(0, 8), fullName: '還原測試' + id.slice(0, 4),
    phone: '09' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0'), joinDate: today, status });
  people.push(id);
  return id;
}
async function contract(memberId: string, values: Partial<typeof contracts.$inferInsert> = {}) {
  const [row] = await db.insert(contracts).values({ contractNo: 'RV' + randomUUID().slice(0, 8), memberId, planId: TEST_PLAN_ID, branchId: TEST_BRANCH_ID,
    tenantId: TEST_TENANT_ID, startDate: addDays(today, -10), originalEndDate: addDays(today, 60), endDate: addDays(today, 60), status: 'ACTIVE',
    totalAmount: '3000', paidAmount: '0', paymentStatus: 'UNPAID', ...values }).returning();
  return row!.id;
}
const one = async (id: string) => (await db.select().from(contracts).where(eq(contracts.id, id)))[0]!;
const memberStatus = async (id: string) => (await db.select().from(members).where(eq(members.id, id)))[0]?.status;
const paid = (contractId: string) => db.select().from(payments).where(eq(payments.contractId, contractId)).orderBy(payments.createdAt);

/** Performs the request and returns the operation it was recorded as. */
async function act(method: string, path: string, body: object = {}, as = token) {
  const marker = randomUUID();
  const response = await authRequest(path, { token: as, method, headers: { 'User-Agent': marker }, body: JSON.stringify(body) });
  expect(response.ok, await response.clone().text()).toBe(true);
  const [log] = await db.select().from(auditLogs).where(eq(auditLogs.userAgent, marker));
  return { op: log!.operationId!, data: (await response.json()).data };
}
const preview = async (op: string, as = token) => (await (await authRequest('/api/audit-logs/operations/' + op, { token: as })).json()).revert;
const revert = (op: string, as = token) => authRequest(`/api/audit-logs/operations/${op}/revert`, { token: as, method: 'POST', body: JSON.stringify({ reason: '測試還原' }) });
async function reverts(op: string) {
  const plan = await preview(op);
  expect(plan).toMatchObject({ revertible: true });
  const done = await revert(op);
  expect(done.status, await done.clone().text()).toBe(200);
  expect((await done.json()).effects).toEqual(plan.effects);
  return plan.effects.join('\n') as string;
}
async function refuses(op: string, text: string, status = 409) {
  expect(await preview(op)).toMatchObject({ revertible: false, reason: expect.stringContaining(text) });
  const response = await revert(op);
  expect(response.status).toBe(status);
  expect((await response.json()).error).toContain(text);
  expect(await db.select().from(auditLogs).where(eq(auditLogs.revertsOperationId, op))).toEqual([]);
}
const income = (memberId: string, contractId: string, amount: number, paymentType = 'INCOME') =>
  act('POST', '/api/payments', { contractId, memberId, branchId: TEST_BRANCH_ID, amount, paymentType, paymentMethod: 'CASH' });

it('previewing runs nothing for real', async () => {
  const owner = await person();
  const id = await contract(owner);
  const { op } = await act('POST', `/api/contracts/${id}/cancel`, {});
  const before = [await one(id), await memberStatus(owner), await db.select().from(contractLogs).where(eq(contractLogs.contractId, id))];
  expect((await preview(op)).effects.join()).toContain('恢復為啟用中');
  expect([await one(id), await memberStatus(owner), await db.select().from(contractLogs).where(eq(contractLogs.contractId, id))]).toEqual(before);
  expect(await db.select().from(auditLogs).where(eq(auditLogs.revertsOperationId, op))).toEqual([]);
});

it('undoes a cancellation: contract and member return, bookings are listed but stay cancelled', async () => {
  const owner = await person();
  const id = await contract(owner);
  const [seat] = await db.insert(bookings).values({ sessionId: TEST_SESSION_ID, memberId: owner, contractId: id, bookingStatus: 'CONFIRMED' }).returning();
  const { op } = await act('POST', `/api/contracts/${id}/cancel`, { reason: '誤按' });
  expect([(await one(id)).status, await memberStatus(owner)]).toEqual(['CANCELLED', 'EXPIRED']);
  expect(await reverts(op)).toContain('1 筆預約不會自動恢復');
  expect([(await one(id)).status, await memberStatus(owner)]).toEqual(['ACTIVE', 'ACTIVE']);
  expect((await db.select().from(bookings).where(eq(bookings.id, seat!.id)))[0]!.bookingStatus).toBe('CANCELLED');
  expect(await db.select().from(contractLogs).where(and(eq(contractLogs.contractId, id), eq(contractLogs.logType, 'REVERT')))).toHaveLength(1);
});

it('undoes a cancellation back to paused or draft, to expired once the end date passed, and never lifts a suspension', async () => {
  const owner = await person();
  const paused = await contract(owner, { status: 'PAUSED' });
  const draft = await contract(owner, { status: 'DRAFT' });
  const first = await act('POST', `/api/contracts/${draft}/cancel`), second = await act('POST', `/api/contracts/${paused}/cancel`);
  await reverts(first.op);
  expect([(await one(draft)).status, await memberStatus(owner)]).toEqual(['DRAFT', 'EXPIRED']);
  await db.update(members).set({ status: 'SUSPENDED' }).where(eq(members.id, owner));
  await reverts(second.op);
  expect([(await one(paused)).status, await memberStatus(owner)]).toEqual(['PAUSED', 'SUSPENDED']);

  const late = await person();
  const ended = await contract(late, { endDate: addDays(today, -1) });
  await reverts((await act('POST', `/api/contracts/${ended}/cancel`)).op);
  expect([(await one(ended)).status, await memberStatus(late)]).toEqual(['EXPIRED', 'EXPIRED']);
});

it('undoes refunds: alone, full, and as part of a cancellation', async () => {
  const owner = await person();
  const id = await contract(owner);
  await income(owner, id, 3000);
  const partial = await income(owner, id, 1000, 'REFUND');
  expect(await reverts(partial.op)).toContain('NT$ 1,000');
  expect((await paid(id)).map(p => [p.type, p.status])).toEqual([['INCOME', 'COMPLETED'], ['REFUND', 'VOIDED']]);

  const full = await income(owner, id, 3000, 'REFUND');
  expect(await one(id)).toMatchObject({ status: 'CANCELLED', paymentStatus: 'REFUNDED' });
  await reverts(full.op);
  expect(await one(id)).toMatchObject({ status: 'ACTIVE', paymentStatus: 'PAID', paidAmount: '3000.00' });
  expect(await memberStatus(owner)).toBe('ACTIVE');

  const { op } = await act('POST', `/api/contracts/${id}/cancel`, { refund: { amount: 3000, paymentMethod: 'CASH' } });
  const outcomes = await Promise.all([revert(op), revert(op)]);
  expect(outcomes.map(r => r.status).sort()).toEqual([200, 409]);
  expect(await one(id)).toMatchObject({ status: 'ACTIVE', paymentStatus: 'PAID' });
  // The money may be refunded again: the voided refunds no longer count.
  expect((await income(owner, id, 3000, 'REFUND')).data.status).toBe('COMPLETED');
});

it('voids a manual receipt but not one with a refund after it', async () => {
  const owner = await person();
  const id = await contract(owner);
  const receipt = await income(owner, id, 500);
  const refund = await income(owner, id, 100, 'REFUND');
  await refuses(receipt.op, '已有退款紀錄', 400);
  await reverts(refund.op);
  await reverts(receipt.op);
  expect(await one(id)).toMatchObject({ status: 'ACTIVE', paidAmount: '0.00', paymentStatus: 'UNPAID' });
});

it('returns an activated contract to draft with the member status, unless it was used', async () => {
  const owner = await person('INACTIVE');
  const id = await contract(owner, { status: 'DRAFT', digitalSignature: randomUUID(), contractPdf: randomUUID() });
  const { op } = await act('POST', `/api/contracts/${id}/activate`);
  const [visit] = await db.insert(checkIns).values({ memberId: owner, branchId: TEST_BRANCH_ID, contractId: id }).returning();
  await refuses(op, '入場紀錄');
  expect((await one(id)).status).toBe('ACTIVE');
  await db.delete(checkIns).where(eq(checkIns.id, visit!.id));
  await reverts(op);
  expect([(await one(id)).status, await memberStatus(owner)]).toEqual(['DRAFT', 'INACTIVE']);
});

it('returns a resumed contract to its pause and end date, until the member came back or the pause is over', async () => {
  const owner = await person();
  const id = await contract(owner);
  await act('POST', `/api/contracts/${id}/pause`, { startDate: today, endDate: addDays(today, 10) });
  const extended = (await one(id)).endDate;
  const { op } = await act('POST', `/api/contracts/${id}/resume`);
  expect((await one(id)).endDate).toBe(addDays(today, 60));
  // Ahead of now: the operation is stamped by the database clock, which may run a little ahead of this one.
  const [visit] = await db.insert(checkIns).values({ memberId: owner, branchId: TEST_BRANCH_ID, contractId: id, checkInTime: new Date(Date.now() + 60_000) }).returning();
  await refuses(op, '已入場或上課');
  await db.delete(checkIns).where(eq(checkIns.id, visit!.id));
  await reverts(op);
  expect(await one(id)).toMatchObject({ status: 'PAUSED', endDate: extended });

  const other = await contract(owner);
  await act('POST', `/api/contracts/${other}/pause`, { startDate: addDays(today, -5), endDate: addDays(today, -1) });
  await refuses((await act('POST', `/api/contracts/${other}/resume`)).op, '暫停期間已結束');
});

it('takes back exactly one extension and refuses while bookings lie beyond the new end date', async () => {
  const owner = await person();
  const id = await contract(owner, { endDate: today });
  const first = await act('POST', `/api/contracts/${id}/extend`, { days: 30 });
  const second = await act('POST', `/api/contracts/${id}/extend`, { days: 7 });
  await reverts(first.op);
  expect((await one(id)).endDate).toBe(addDays(today, 7));
  const [seat] = await db.insert(bookings).values({ sessionId: TEST_SESSION_ID, memberId: owner, contractId: id, bookingStatus: 'CONFIRMED' }).returning();
  await refuses(second.op, '還有預約');
  await db.update(bookings).set({ bookingStatus: 'CANCELLED' }).where(eq(bookings.id, seat!.id));
  await reverts(second.op);
  expect((await one(id)).endDate).toBe(today);

  const short = await contract(owner, { endDate: addDays(today, -5) });
  await refuses((await act('POST', `/api/contracts/${short}/extend`, { days: 7 })).op, '早於今天');
});

it('undoes a transfer with its fee and both members, unless the recipient used it', async () => {
  const [giver, taker] = [await person(), await person('INACTIVE')];
  const id = await contract(giver, { paidAmount: '3000', paymentStatus: 'PAID' });
  const { op, data } = await act('POST', `/api/contracts/${id}/transfer`, { toMemberId: taker, fee: 200, paymentMethod: 'CASH' });
  expect([await memberStatus(giver), await memberStatus(taker)]).toEqual(['EXPIRED', 'ACTIVE']);
  const [seat] = await db.insert(bookings).values({ sessionId: TEST_SESSION_ID, memberId: taker, contractId: data.contract.id, bookingStatus: 'CONFIRMED' }).returning();
  await refuses(op, '預約或上課紀錄');
  await db.delete(bookings).where(eq(bookings.id, seat!.id));
  expect(await reverts(op)).toContain('作廢轉讓手續費 NT$ 200');
  expect([(await one(id)).status, (await one(data.contract.id)).status]).toEqual(['ACTIVE', 'CANCELLED']);
  expect([await memberStatus(giver), await memberStatus(taker)]).toEqual(['ACTIVE', 'INACTIVE']);
  expect((await paid(data.contract.id)).map(p => p.status)).toEqual(['VOIDED']);
});

it('reverses a transfer through the API while its second owner joins the first owner’s group', async () => {
  const [giver, taker] = [await person(), await person()].sort() as [string, string];
  const sold = await contract(giver, { paidAmount: '3000', paymentStatus: 'PAID' });
  const pack = { planId: TEST_COUNT_PLAN_ID, soldCounts: 10, remainingCounts: 10 };
  const first = await contract(giver, pack);
  const second = await contract(taker, pack);
  const { op, data } = await act('POST', `/api/contracts/${sold}/transfer`, { toMemberId: taker });
  const groupId = randomUUID();
  await db.update(jobTitles).set({ code: 'COACH' }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
  try {
    await db.insert(ptSessions).values({
      tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_EMPLOYEE_ID, memberId: giver, contractId: first,
      groupId, groupSize: 2, sessionDate: addDays(today, 2), startTime: '09:00', endTime: '10:00', bookedBy: 'MEMBER',
    });
    // The reversal must wait for both owners before taking the coach lock needed by the join.
    const result = await runAsSystem('test:concurrent-group-join', () => whileUncommitted(tx => lockMemberBookings(tx, taker), () => revert(op), async tx => {
      const joined = await joinPtGroup(tx, { tenantId: TEST_TENANT_ID, memberId: taker, groupId, contractId: second });
      expect(joined).toMatchObject({ ok: true, session: { groupId, contractId: second } });
    }));
    expect(result.status, await result.clone().text()).toBe(200);
    expect([(await one(sold)).status, (await one(data.contract.id)).status]).toEqual(['ACTIVE', 'CANCELLED']);
    expect(await db.$count(ptSessions, and(eq(ptSessions.groupId, groupId), eq(ptSessions.status, 'BOOKED')))).toBe(2);
  } finally {
    await db.delete(ptSessions).where(eq(ptSessions.groupId, groupId));
    await db.update(jobTitles).set({ code: 'ADMIN' }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
  }
});

it('keeps the money of a contract that has been transferred', async () => {
  const [giver, taker] = [await person(), await person()];
  const id = await contract(giver);
  const { op } = await income(giver, id, 3000);
  const transfer = await act('POST', `/api/contracts/${id}/transfer`, { toMemberId: taker });
  await refuses(op, '請先還原轉讓');
  await reverts(transfer.op);
  await reverts(op);
  expect(await one(id)).toMatchObject({ status: 'ACTIVE', paidAmount: '0.00' });
});

it('does not allow audit reversal to remove a delivery', async () => {
  const id = await contract(await person(), { status: 'DRAFT' });
  const { op } = await act('POST', `/api/contracts/${id}/review-delivery`);
  await refuses(op, '交付日期是簽約依據，不可還原；需要更正時請重新交付', 400);
  expect((await one(id)).reviewDeliveredOn).toBe(today);
});

it('takes a coupon off an unsigned draft again, and never off a signed one', async () => {
  const owner = await person();
  const id = await contract(owner, { status: 'DRAFT' });
  const [coupon] = await db.insert(coupons).values({ tenantId: TEST_TENANT_ID, code: 'RV' + id.slice(0, 8).toUpperCase(), name: '還原券', discountType: 'FIXED',
    discountValue: '500', validFrom: today, validUntil: today }).returning();
  try {
    const deliver = () => act('POST', `/api/contracts/${id}/review-delivery`);
    await deliver();
    const { op } = await act('POST', `/api/coupons/${coupon!.id}/use`, { memberId: owner, contractId: id });
    expect((await one(id)).totalAmount).toBe('2500.00');
    expect((await one(id)).reviewDeliveredOn).toBeNull();
    const sign = await authRequest(`/api/contracts/${id}/signature`, { method: 'POST', token, body: '{}' });
    expect(sign.status).toBe(400);
    expect((await sign.json()).error).toBe('請先交付合約給會員審閱');
    await deliver();
    await db.update(contracts).set({ contractPdf: randomUUID() }).where(eq(contracts.id, id));
    await refuses(op, '已簽名');
    await db.update(contracts).set({ contractPdf: null }).where(eq(contracts.id, id));
    expect(await reverts(op)).toContain('NT$ 3,000');
    expect((await one(id)).reviewDeliveredOn).toBeNull();
    expect((await one(id)).totalAmount).toBe('3000.00');
    expect(await db.select().from(couponUsages).where(eq(couponUsages.contractId, id))).toEqual([]);

    await act('POST', `/api/coupons/${coupon!.id}/use`, { memberId: owner, contractId: id });
    await deliver();
    const cancelled = await act('POST', `/api/contracts/${id}/cancel`);
    expect(await reverts(cancelled.op)).toContain('優惠券已退回');
    expect((await one(id)).reviewDeliveredOn).toBeNull();
    expect(await one(id)).toMatchObject({ status: 'DRAFT', totalAmount: '3000.00' });

    // A full discount reads PAID; the restored full price must not.
    await db.update(coupons).set({ discountValue: '3000' }).where(eq(coupons.id, coupon!.id));
    await act('POST', `/api/coupons/${coupon!.id}/use`, { memberId: owner, contractId: id });
    expect((await one(id)).paymentStatus).toBe('PAID');
    await db.update(contracts).set({ contractPdf: randomUUID() }).where(eq(contracts.id, id));
    const signed = await act('POST', `/api/contracts/${id}/cancel`);
    expect(await one(id)).toMatchObject({ totalAmount: '3000.00', paymentStatus: 'UNPAID' });
    await refuses(signed.op, '與已簽署的文件不符');
    expect(await db.select().from(couponUsages).where(eq(couponUsages.contractId, id))).toEqual([]);
  } finally {
    await db.delete(coupons).where(eq(coupons.id, coupon!.id));
  }
});

it('cancels a renewal draft, restores edits and keeps signatures', async () => {
  const owner = await person();
  const id = await contract(owner);
  const renewal = await act('POST', `/api/contracts/${id}/renew`);
  await reverts(renewal.op);
  expect((await db.select().from(contracts).where(eq(contracts.memberId, owner))).map(c => c.status).sort()).toEqual(['ACTIVE', 'CANCELLED']);

  const [seller] = await db.insert(employees).values({ tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, jobTitleId: TEST_JOB_TITLE_ID, fullName: '前銷售',
    employeeCode: 'RV' + id.slice(0, 6), hireDate: today, employmentType: 'FULL_TIME', status: 'ACTIVE' }).returning();
  try {
    await db.update(contracts).set({ salesPersonId: seller!.id, notes: '舊' }).where(eq(contracts.id, id));
    const { op } = await act('PATCH', `/api/contracts/${id}`, { salesPersonId: null, notes: '新' });
    await db.update(employees).set({ status: 'RESIGNED' }).where(eq(employees.id, seller!.id));
    await refuses(op, '已離職');
    await db.update(employees).set({ status: 'ACTIVE' }).where(eq(employees.id, seller!.id));
    await reverts(op);
    expect(await one(id)).toMatchObject({ salesPersonId: seller!.id, notes: '舊' });
  } finally {
    await db.update(contracts).set({ salesPersonId: null }).where(eq(contracts.id, id));
    await db.delete(employees).where(eq(employees.id, seller!.id));
  }
});

it('removes a contract log added by hand', async () => {
  const id = await contract(await person());
  const { op } = await act('POST', '/api/contract-logs', { contractId: id, logType: 'EXTEND', startDate: today, endDate: today, days: 1, reason: '補登' });
  await reverts(op);
  expect(await db.select().from(contractLogs).where(eq(contractLogs.contractId, id))).toEqual([]);
});

it('undoes a lead edit and conversion, keeping the timeline', async () => {
  const [lead] = await db.insert(leads).values({ branchId: TEST_BRANCH_ID, fullName: '名單', phone: '0987000111', status: 'NEW' }).returning();
  await reverts((await act('PATCH', '/api/leads/' + lead!.id, { status: 'LOST' })).op);
  const current = async () => (await db.select().from(leads).where(eq(leads.id, lead!.id)))[0]!;
  expect((await current()).status).toBe('NEW');

  const { op, data } = await act('POST', `/api/leads/${lead!.id}/convert`);
  const id = data.member.id as string;
  people.push(id);
  const contractId = await contract(id);
  await refuses(op, '已被其他紀錄使用');
  expect(await memberStatus(id)).toBe('INACTIVE');
  await db.delete(contracts).where(eq(contracts.id, contractId));
  await reverts(op);
  expect(await memberStatus(id)).toBeUndefined();
  expect(await current()).toMatchObject({ status: 'NEW', convertedMemberId: null });
  expect(await db.select().from(leadActivities).where(eq(leadActivities.leadId, lead!.id))).toHaveLength(4);
});

it('removes a newly created record only while nothing uses it', async () => {
  const { op, data } = await act('POST', '/api/members', { fullName: '新會員', phone: '0987000222', branchId: TEST_BRANCH_ID });
  people.push(data.id);
  const contractId = await contract(data.id);
  await refuses(op, '已被其他紀錄使用');
  await db.delete(contracts).where(eq(contracts.id, contractId));
  await reverts(op);
  expect(await memberStatus(data.id)).toBeUndefined();
});

it('deletes the member of an undone conversion only for a manager who may delete members', async () => {
  const [lead] = await db.insert(leads).values({ branchId: TEST_BRANCH_ID, fullName: '名單', phone: '0987000333', status: 'NEW' }).returning();
  const { op, data } = await act('POST', `/api/leads/${lead!.id}/convert`);
  const id = data.member.id as string;
  people.push(id);
  const [user] = await db.select().from(users).where(eq(users.email, 'test@gym-nexus.test'));
  const [employee] = await db.select().from(employees).where(eq(employees.id, user!.employeeId!));
  const allow = { read: true, create: true, update: true };
  await db.update(users).set({ role: 'manager' }).where(eq(users.id, user!.id));
  try {
    await db.update(employees).set({ customPermissions: { members: { ...allow, delete: false } } }).where(eq(employees.id, employee!.id));
    expect((await revert(op)).status).toBe(403);
    expect(await memberStatus(id)).toBeDefined();
    await db.update(employees).set({ customPermissions: { members: { ...allow, delete: true } } }).where(eq(employees.id, employee!.id));
    expect((await revert(op)).status).toBe(200);
    expect(await memberStatus(id)).toBeUndefined();
  } finally {
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, user!.id));
    await db.update(employees).set({ customPermissions: employee!.customPermissions }).where(eq(employees.id, employee!.id));
  }
});

it('gives a manager the rights of their own module permissions, no more', async () => {
  const owner = await person();
  const id = await contract(owner);
  const { op } = await act('POST', `/api/contracts/${id}/cancel`);
  const [user] = await db.select().from(users).where(eq(users.email, 'test@gym-nexus.test'));
  const [employee] = await db.select().from(employees).where(eq(employees.id, user!.employeeId!));
  const allow = { read: true, create: true, update: true, delete: true };
  await db.update(users).set({ role: 'manager' }).where(eq(users.id, user!.id));
  try {
    await db.update(employees).set({ customPermissions: { members: allow } }).where(eq(employees.id, employee!.id));
    expect((await revert(op)).status).toBe(403);
    expect((await one(id)).status).toBe('CANCELLED');
    await db.update(employees).set({ customPermissions: { contracts: allow } }).where(eq(employees.id, employee!.id));
    expect((await revert(op)).status).toBe(200);
    expect((await one(id)).status).toBe('ACTIVE');
  } finally {
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, user!.id));
    await db.update(employees).set({ customPermissions: employee!.customPermissions }).where(eq(employees.id, employee!.id));
  }
});

it('lists cancelled PT lessons when reverting a pause and cancels in-window PT lessons when reverting a resume', async () => {
  const { ptSessions } = await import('../src/db/index.js');
  const owner = await person();
  const id = await contract(owner);
  const pauseEnd = addDays(today, 20);
  const [inPause] = await db.insert(ptSessions).values({
    tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_EMPLOYEE_ID,
    memberId: owner, contractId: id, sessionDate: addDays(today, 5),
    startTime: '19:00', endTime: '20:00', status: 'BOOKED', bookedBy: 'COACH',
  }).returning();

  try {
    const paused = await act('POST', `/api/contracts/${id}/pause`, { startDate: today, endDate: pauseEnd, reason: '出國' });
    expect((await db.select().from(ptSessions).where(eq(ptSessions.id, inPause!.id)))[0]!.status).toBe('CANCELLED');

    // Revert pause -> effects list the cancelled PT lesson, lesson stays CANCELLED
    const revertPause = await revert(paused.op);
    expect(revertPause.status).toBe(200);
    const pauseEffects = (await revertPause.json()).effects as string[];
    expect(pauseEffects.join('\n')).toContain('不會自動恢復');
    expect((await db.select().from(ptSessions).where(eq(ptSessions.id, inPause!.id)))[0]!.status).toBe('CANCELLED');

    // Pause again, resume, book a PT lesson inside pause window and one after, then revert resume
    await act('POST', `/api/contracts/${id}/pause`, { startDate: today, endDate: pauseEnd, reason: '二次暫停' });
    const resumed = await act('POST', `/api/contracts/${id}/resume`);
    const [inside, after] = await db.insert(ptSessions).values([
      { tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_EMPLOYEE_ID, memberId: owner, contractId: id, sessionDate: addDays(today, 7), startTime: '19:00', endTime: '20:00', status: 'BOOKED', bookedBy: 'COACH' },
      { tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, coachId: TEST_EMPLOYEE_ID, memberId: owner, contractId: id, sessionDate: addDays(pauseEnd, 3), startTime: '19:00', endTime: '20:00', status: 'BOOKED', bookedBy: 'COACH' },
    ]).returning();

    const revertResume = await revert(resumed.op);
    expect(revertResume.status).toBe(200);
    const resumeEffects = (await revertResume.json()).effects as string[];
    expect(resumeEffects.join('\n')).toContain('1 堂教練課');
    expect((await db.select().from(ptSessions).where(eq(ptSessions.id, inside!.id)))[0]!.status).toBe('CANCELLED');
    expect((await db.select().from(ptSessions).where(eq(ptSessions.id, after!.id)))[0]!.status).toBe('BOOKED');
  } finally {
    await db.delete(ptSessions).where(eq(ptSessions.contractId, id));
  }
});
