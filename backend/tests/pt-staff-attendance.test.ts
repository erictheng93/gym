import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { auditLogs, bookings, branches, classSessions, contractLogs, contracts, db, employees, members, payments, ptSessions, ptSessionSignatures,
  salaryRecords, tenants, users } from '../src/db/index.js';
import { closeOverduePtSessions } from '../src/cron/pt-attendance.js';
import { markBookingAttendance } from '../src/services/booking.js';
import { markPtAttendance, scanPtAttendance, signPtAttendance, staffMarkPtAttendance } from '../src/services/personal-training.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { clearTenantCache } from '../src/utils/tenant-cache.js';
import { whileUncommitted } from './blocked-by.js';
import { cleanupCoachTestFixtures, coachRequest, createAuthClient, createCoachTestFixtures, getAuthToken, getCoachToken,
  TEST_BOOKING_ID, TEST_BRANCH_ID as branchId, TEST_COACH_EMPLOYEE_ID as coachId, TEST_COACH_SESSION_ID, TEST_CONTRACT_ID as contractId,
  TEST_COUNT_PLAN_ID, TEST_EMPLOYEE_ID as employeeId, TEST_MEMBER_ID as memberId, TEST_TENANT_ID as tenantId, TEST_USER_ID as userId } from './helpers.js';

const today = localToday(), day = addDays(today, -2), period = day.slice(0, 7);
const at = new Date(day + 'T12:00:00+08:00');
const farBranch = crypto.randomUUID(), partner = crypto.randomUUID(), partnerContract = crypto.randomUUID();
const closed = `教練 ${period} 的薪資單已核准，無法更改點名；請先由管理員還原薪資核准`;
const paidOut = `教練 ${period} 的薪資單已發放，無法更改點名；請先由管理員還原薪資發放，再還原薪資核准`;
const ended = '合約已取消，無法補點名；確定要補點，請先在操作紀錄還原取消或退款';
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
let api: ReturnType<typeof createAuthClient>, coachToken: string;

async function lesson(patch: Partial<typeof ptSessions.$inferInsert> = {}) {
  const [row] = await db.insert(ptSessions).values({ tenantId, branchId, coachId, memberId, contractId, sessionDate: day,
    startTime: '10:00', endTime: '11:00', bookedBy: 'COACH', ...patch }).returning();
  return row!.id;
}
const noShow = (patch = {}) => lesson({ status: 'NO_SHOW', attendanceMethod: 'MANUAL', ...patch });
const mark = async (id: string, attended: unknown = true, reason: unknown = '教練忘記點名') => {
  const response = await api.post(`/api/pt-sessions/${id}/attendance`, { attended, reason });
  return { status: response.status, body: await response.json() };
};
const byManager = (tx: Tx, id: string) => staffMarkPtAttendance(tx, id, { tenantId, branchIds: [branchId], attended: true, reason: '有上課' });
const byCoach = (id: string, attended: boolean, exec: Pick<typeof db, 'transaction'> = db) =>
  exec.transaction(tx => markPtAttendance(tx, id, { coachId, attended, reason: '點錯人', now: at }));
const row = async (id: string) => (await db.select().from(ptSessions).where(eq(ptSessions.id, id)))[0]!;
const left = async (id = contractId) => (await db.select().from(contracts).where(eq(contracts.id, id)))[0]!.remainingCounts;
const charges = async () => (await db.select().from(contractLogs).where(eq(contractLogs.contractId, contractId))).map(log => log.logType);
const slip = (status: 'PENDING' | 'APPROVED' | 'PAID', tx: Pick<typeof db, 'insert'> = db) => tx.insert(salaryRecords)
  .values({ employeeId: coachId, branchId, tenantId, period, baseSalary: '0', netSalary: '0', status });
const generate = async () => {
  expect((await api.post('/api/payroll/generate', { period, employee_ids: [coachId] })).status).toBe(200);
  return (await db.select().from(salaryRecords).where(eq(salaryRecords.employeeId, coachId)))[0]!;
};
const role = (role: 'admin' | 'manager' | 'staff' | 'vice_manager') => db.update(users).set({ role }).where(eq(users.id, userId));
const worksAt = async (branch: string) => { await db.update(employees).set({ branchId: branch }).where(eq(employees.id, employeeId)); clearTenantCache(); };

beforeAll(async () => {
  await createCoachTestFixtures();
  api = createAuthClient(await getAuthToken());
  coachToken = await getCoachToken();
  await db.update(employees).set({ hireDate: '2020-01-01' }).where(eq(employees.tenantId, tenantId));
  await db.insert(branches).values({ id: farBranch, name: '虛構二店', code: 'STAFF-PT', tenantId });
  const pack = { planId: TEST_COUNT_PLAN_ID, totalAmount: '3000', soldCounts: 10, startDate: addDays(today, -30), endDate: addDays(today, 60) };
  await db.update(contracts).set(pack).where(eq(contracts.id, contractId));
  const [first] = await db.select().from(contracts).where(eq(contracts.id, contractId));
  await db.insert(members).values({ id: partner, memberCode: 'STAFF-P', fullName: '夥伴', phone: '', branchId, tenantId, joinDate: day, status: 'ACTIVE' });
  await db.insert(contracts).values({ ...first!, id: partnerContract, memberId: partner, contractNo: 'C-STAFF-P', remainingCounts: 3 });
});
beforeEach(async () => {
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, tenantId));
  await db.delete(contractLogs).where(eq(contractLogs.tenantId, tenantId));
  await db.update(members).set({ status: 'ACTIVE' }).where(inArray(members.id, [memberId, partner])); // cancelling expires them
  // The fixture's class would hold a credit and wait for its own roll call.
  await db.update(classSessions).set({ sessionDate: today, sessionStatus: 'COMPLETED' }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
  await db.update(bookings).set({ bookingStatus: 'NO_SHOW', countDeducted: false, recognizedAmount: null, attendedAt: null, attendanceCorrectionReason: null }).where(eq(bookings.id, TEST_BOOKING_ID));
  await db.delete(payments).where(eq(payments.tenantId, tenantId));
  await db.delete(salaryRecords).where(eq(salaryRecords.tenantId, tenantId));
  await db.update(contracts).set({ remainingCounts: 3, status: 'ACTIVE', paymentStatus: 'UNPAID' }).where(inArray(contracts.id, [contractId, partnerContract]));
  await db.update(tenants).set({ settings: { system: { bookingSettings: { groupClassesEnabled: true }, payrollSettings: { coachBonus: 300 } } } })
    .where(eq(tenants.id, tenantId));
});
afterEach(async () => { vi.restoreAllMocks(); await role('admin'); await worksAt(branchId); });
afterAll(async () => {
  await db.delete(salaryRecords).where(eq(salaryRecords.tenantId, tenantId));
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, tenantId));
  await db.delete(payments).where(eq(payments.tenantId, tenantId));
  await db.delete(contracts).where(eq(contracts.id, partnerContract));
  await db.delete(members).where(eq(members.id, partner));
  await db.delete(branches).where(eq(branches.id, farBranch));
  await cleanupCoachTestFixtures();
});

// --- what a manager may do ----------------------------------------------------

it('turns the no-show the system recorded into attendance, charged and recognised like any other', async () => {
  const id = await lesson();
  await closeOverduePtSessions();
  expect(await row(id)).toMatchObject({ status: 'NO_SHOW', countDeducted: false });
  expect(await mark(id)).toMatchObject({ status: 200, body: { success: true, data: { id, status: 'COMPLETED' } } });
  expect(await row(id)).toMatchObject({ status: 'COMPLETED', countDeducted: true, recognizedAmount: '300.00', attendanceMethod: 'MANUAL',
    attendanceCorrectionReason: '教練忘記點名', attendanceCorrectedAt: expect.any(Date) });
  expect([await left(), await charges()]).toEqual([2, ['CLASS_USED']]);
  expect(await mark(id, false)).toMatchObject({ status: 400, body: { code: 'INVALID_STATUS' } }); // one correction only
  expect([await left(), (await row(id)).status]).toEqual([2, 'COMPLETED']);
});

it.each([[true, 'COMPLETED', 2, '300.00'], [false, 'NO_SHOW', 3, null]] as const)(
  'marks a lesson nobody marked, long after the coach’s window (attended: %s), without using up its correction', async (attended, status, credits, amount) => {
    const id = await lesson();
    expect((await mark(id, attended)).status).toBe(200);
    expect(await row(id)).toMatchObject({ status, recognizedAmount: amount, attendanceMethod: 'MANUAL', attendanceCorrectedAt: null,
      attendanceCorrectionReason: '教練忘記點名' });
    expect(await left()).toBe(credits);
    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, id), eq(auditLogs.requestPath, `/api/pt-sessions/${id}/attendance`)));
    expect(logs).toMatchObject([{ action: 'update', userId, employeeId, branchId, newValues: { status, attendance_correction_reason: '教練忘記點名' } }]);
    expect((await mark(id, !attended, '再查證後更正')).status).toBe(200);
    expect(await left()).toBe(attended ? 3 : 2);
  });

it('charges a no-show as the gym’s setting says', async () => {
  await db.update(tenants).set({ settings: { system: { bookingSettings: { deductNoShow: true } } } }).where(eq(tenants.id, tenantId));
  const id = await lesson();
  expect((await mark(id, false)).status).toBe(200);
  expect(await row(id)).toMatchObject({ status: 'NO_SHOW', countDeducted: true, recognizedAmount: null });
  expect(await left()).toBe(2);
});

it('lists what the dialog needs to say how many lessons it charges', async () => {
  const id = await noShow();
  const listed = async () => (await (await api.get(`/api/pt-sessions?from=${day}&to=${day}`)).json()).data[0];
  expect(await listed()).toMatchObject({ id, countDeducted: false, attendanceCorrected: false, deductNoShow: false });
  await db.update(tenants).set({ settings: { system: { bookingSettings: { deductNoShow: true } } } }).where(eq(tenants.id, tenantId));
  expect((await mark(id)).status).toBe(200);
  expect(await listed()).toMatchObject({ status: 'COMPLETED', countDeducted: true, attendanceCorrected: true, deductNoShow: true });
});

it('refuses a lesson not started, cancelled or without a reason, changing nothing', async () => {
  const future = await lesson({ sessionDate: addDays(today, 1) });
  expect(await mark(future)).toMatchObject({ status: 400, body: { code: 'ATTENDANCE_CLOSED', error: '課程尚未開始，無法補點名' } });
  const cancelled = await lesson({ status: 'CANCELLED' });
  expect(await mark(cancelled)).toMatchObject({ status: 400, body: { code: 'INVALID_STATUS' } });
  const id = await lesson({ startTime: '08:00', endTime: '09:00' });
  for (const [attended, reason] of [[true, undefined], [true, '  '], [true, null], [true, 'x'.repeat(501)], ['yes', '有上課'], [null, '有上課']]) {
    expect((await api.post(`/api/pt-sessions/${id}/attendance`, { attended, reason })).status).toBe(400);
  }
  expect((await mark('not-an-id')).status).toBe(400);
  expect((await row(future)).status).toBe('BOOKED');
  expect(await row(id)).toMatchObject({ status: 'BOOKED', attendanceCorrectionReason: null });
  expect([await left(), await charges()]).toEqual([3, []]);
});

it('starts at the minute the lesson does', async () => {
  const id = await lesson();
  const staff = (now: string) => db.transaction(tx => staffMarkPtAttendance(tx, id, { tenantId, branchIds: [branchId], attended: true, reason: '有上課',
    now: new Date(`${day}T${now}+08:00`) }));
  expect(await staff('09:59:59')).toMatchObject({ code: 'ATTENDANCE_CLOSED' });
  expect(await staff('10:00:00')).toMatchObject({ ok: true });
});

it('is for managers of the branch only', async () => {
  const id = await lesson();
  for (const denied of ['staff', 'vice_manager'] as const) {
    await role(denied);
    expect((await mark(id)).status).toBe(403);
  }
  expect((await coachRequest(`/api/pt-sessions/${id}/attendance`, { token: coachToken, method: 'POST', body: JSON.stringify({ attended: true, reason: 'x' }) })).status).toBe(401);
  await role('manager');
  await worksAt(farBranch);
  expect((await mark(id)).status).toBe(404);
  expect((await row(id)).status).toBe('BOOKED');
  await worksAt(branchId);
  expect((await mark(id)).status).toBe(200);
});

it('marks one seat of a small group and pays the coach once for the lesson', async () => {
  const group = { groupId: crypto.randomUUID(), groupSize: 2 };
  const id = await lesson(group), other = await lesson({ ...group, memberId: partner, contractId: partnerContract });
  expect((await mark(id)).status).toBe(200);
  expect(await row(other)).toMatchObject({ status: 'BOOKED', countDeducted: false });
  expect([await left(), await left(partnerContract)]).toEqual([2, 3]);
  expect((await generate()).bonus).toBe('300.00');
  expect((await mark(other)).status).toBe(200);
  expect((await generate()).bonus).toBe('300.00');
});

it('can be undone from the audit log', async () => {
  const id = await lesson();
  await mark(id);
  const [log] = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, id), eq(auditLogs.requestPath, `/api/pt-sessions/${id}/attendance`)));
  const undo = () => api.post(`/api/audit-logs/operations/${log!.operationId}/revert`, { reason: '點錯了' });
  await slip('APPROVED');
  const refused = await undo();
  expect(refused.status).toBe(409);
  expect((await refused.json()).error).toContain(closed);
  await db.delete(salaryRecords).where(eq(salaryRecords.employeeId, coachId));
  expect((await undo()).status).toBe(200);
  expect(await row(id)).toMatchObject({ status: 'NO_SHOW', recognizedAmount: null });
  expect(await left()).toBe(3);
});

// --- once the payslip is approved -----------------------------------------------

it.each([['APPROVED', closed], ['PAID', paidOut]] as const)('refuses every correction once the payslip is %s, changing nothing', async (status, error) => {
  const missed = await noShow(), taken = await lesson({ startTime: '12:00', endTime: '13:00' }), open = await lesson({ startTime: '14:00', endTime: '15:00' });
  await byCoach(taken, true);
  await slip(status);
  const before = [await row(missed), await row(taken), await row(open), await left(), await charges()];
  const strokes = [[{ x: 1, y: 1 }, { x: 2, y: 2 }]];
  const refused = { ok: false, status: 409, code: 'PAYROLL_CLOSED', error };
  expect(await byCoach(missed, true)).toEqual(refused);
  expect(await byCoach(taken, false)).toEqual(refused);
  expect(await db.transaction(tx => scanPtAttendance(tx, missed, { memberId, now: at }))).toEqual(refused);
  expect(await db.transaction(tx => signPtAttendance(tx, missed, { coachId, strokes, now: at }))).toEqual(refused);
  for (const id of [missed, open]) expect(await mark(id)).toEqual({ status: 409, body: { success: false, code: 'PAYROLL_CLOSED', error } });
  expect(await mark(taken, false)).toMatchObject({ status: 409 });
  expect([await row(missed), await row(taken), await row(open), await left(), await charges()]).toEqual(before);
  expect(await db.select().from(ptSessionSignatures).where(eq(ptSessionSignatures.tenantId, tenantId))).toEqual([]);
});

it('tells the coach why through the API', async () => {
  const id = await noShow({ sessionDate: today, startTime: '00:00', endTime: '23:59' });
  await db.insert(salaryRecords).values({ employeeId: coachId, branchId, tenantId, period: today.slice(0, 7), baseSalary: '0', netSalary: '0', status: 'APPROVED' });
  const response = await coachRequest(`/api/coach/pt/sessions/${id}/attendance`, { token: coachToken, method: 'POST', body: JSON.stringify({ attended: true, reason: '有到' }) });
  expect(response.status).toBe(409);
  expect((await response.json()).error).toBe(`教練 ${today.slice(0, 7)} 的薪資單已核准，無法更改點名；請先由管理員還原薪資核准`);
});

it('still takes the first roll call, by hand, QR or signature, and still closes lessons nobody marked', async () => {
  await slip('APPROVED');
  const ids = [await lesson(), await lesson({ startTime: '12:00', endTime: '13:00' }), await lesson({ startTime: '13:00', endTime: '14:00' })];
  expect(await byCoach(ids[0]!, true)).toMatchObject({ ok: true });
  expect(await db.transaction(tx => scanPtAttendance(tx, ids[1]!, { memberId, now: at }))).toMatchObject({ ok: true });
  expect(await db.transaction(tx => signPtAttendance(tx, ids[2]!, { coachId, strokes: [[{ x: 1, y: 1 }, { x: 2, y: 2 }]], now: new Date(day + 'T13:30:00+08:00') })))
    .toMatchObject({ ok: true });
  expect(await left()).toBe(0);
  const forgotten = await lesson({ startTime: '16:00', endTime: '17:00' });
  await closeOverduePtSessions();
  expect((await row(forgotten)).status).toBe('NO_SHOW');
});

it('leaves corrections alone while the payslip is pending or belongs to another month or coach', async () => {
  await slip('PENDING');
  await db.insert(salaryRecords).values([
    { employeeId: coachId, branchId, tenantId, period: '2020-01', baseSalary: '0', netSalary: '0', status: 'APPROVED' },
    { employeeId, branchId, tenantId, period, baseSalary: '0', netSalary: '0', status: 'APPROVED' }]);
  expect(await byCoach(await noShow(), true)).toMatchObject({ ok: true });
  expect((await mark(await noShow({ startTime: '08:00', endTime: '09:00' }))).status).toBe(200);
});

it('does not limit group classes, whose bonus ignores attendance', async () => {
  await db.update(classSessions).set({ sessionDate: day, startTime: '10:00', endTime: '11:00' }).where(eq(classSessions.id, TEST_COACH_SESSION_ID));
  await db.update(bookings).set({ contractId, bookingStatus: 'NO_SHOW', countDeducted: false }).where(eq(bookings.id, TEST_BOOKING_ID));
  await slip('APPROVED');
  expect(await db.transaction(tx => markBookingAttendance(tx, TEST_BOOKING_ID, { attended: true, reason: '有到', branchIds: [branchId], now: at })))
    .toMatchObject({ ok: true });
});

// --- at the same moment ---------------------------------------------------------

/** The locks approval takes, in its order. */
const approve = async (tx: Tx) => {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('payroll'), hashtext(${coachId} || ${period}))`);
  await tx.update(salaryRecords).set({ status: 'APPROVED' }).where(eq(salaryRecords.employeeId, coachId));
};

it.each([['the coach corrects', (id: string) => byCoach(id, true)], ['a manager marks', async (id: string) => (await mark(id)).body]] as const)(
  'sees an approval still being saved when %s', async (_, change) => {
    const id = await noShow();
    await slip('PENDING');
    expect(await whileUncommitted(approve, () => change(id))).toMatchObject({ code: 'PAYROLL_CLOSED', error: closed });
    expect([await left(), (await row(id)).status]).toEqual([3, 'NO_SHOW']);
  });

it.each([['generated before', true], ['generated during', false]] as const)(
  'makes the approval of a payslip %s the correction check the bonus again', async (_, early) => {
    const id = await noShow();
    const existing = early ? (await generate()).id : null;
    const response = await whileUncommitted(async tx => { expect(await byCoach(id, true, tx)).toMatchObject({ ok: true }); }, async () => {
      const slipId = existing ?? (await generate()).id;
      return api.post(`/api/payroll/salary-records/${slipId}/approve`, {});
    });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain('請先重新計算再核准');
    expect((await generate())).toMatchObject({ status: 'PENDING', bonus: '300.00' });
  });

it('charges once when the coach and a manager mark at the same moment', async () => {
  const first = await lesson();
  expect((await whileUncommitted(tx => byCoach(first, true, tx), () => mark(first))).status).toBe(200);
  expect([await left(), await charges(), (await row(first)).attendanceCorrectedAt]).toEqual([2, ['CLASS_USED'], null]);
  const second = await lesson({ startTime: '12:00', endTime: '13:00' });
  expect(await whileUncommitted(tx => byManager(tx, second), () => byCoach(second, true))).toMatchObject({ ok: true });
  expect([await left(), await charges(), (await row(second)).attendanceCorrectedAt]).toEqual([1, ['CLASS_USED', 'CLASS_USED'], null]);
});

it('corrects two lessons of one coach at the same moment, one after the other', async () => {
  await slip('PENDING');
  const own = await noShow(), other = await noShow({ startTime: '12:00', endTime: '13:00', memberId: partner, contractId: partnerContract });
  expect(await whileUncommitted(tx => byCoach(own, true, tx), () => byCoach(other, true))).toMatchObject({ ok: true });
  expect([(await row(own)).status, (await row(other)).status, await left(), await left(partnerContract)]).toEqual(['COMPLETED', 'COMPLETED', 2, 2]);
});

it.each([['uncharged', false], ['already charged', true]])('waits for the contract before it takes the payslip (%s no-show)', async (_, countDeducted) => {
  await slip('PENDING');
  const id = await noShow({ countDeducted });
  const result = await whileUncommitted(tx => tx.select().from(contracts).where(eq(contracts.id, contractId)).for('no key update'), () => byCoach(id, true),
    async tx => { // as a payment does: contract first, then the payroll month
      expect(await tx.execute(sql`select pg_try_advisory_xact_lock(hashtext('payroll'), hashtext(${coachId} || ${period})) as free`)).toMatchObject([{ free: true }]);
      await tx.execute(sql`select id from salary_records where employee_id=${coachId} for update nowait`);
    });
  expect(result).toMatchObject({ ok: true });
});

const paid = () => db.insert(payments).values({ contractId, memberId, branchId, tenantId, amount: '3000', type: 'INCOME', status: 'COMPLETED', paymentMethod: 'CASH' });
const cancel = () => api.post(`/api/contracts/${contractId}/cancel`, { reason: '會員退費', refund: { amount: 3000, paymentMethod: 'CASH' } });
const refund = () => api.post('/api/payments', { contractId, memberId, branchId, amount: 3000, paymentMethod: 'CASH', paymentType: 'REFUND' });

it.each([['cancellation', cancel], ['full refund', refund]] as const)('is kept by a %s that waited for it', async (_, end) => {
  const id = await noShow();
  await paid();
  const response = await whileUncommitted(async tx => { expect(await byManager(tx, id)).toMatchObject({ ok: true }); }, end);
  expect(response.ok, await response.clone().text()).toBe(true);
  // The refund is the amount typed in: it does not look at the lessons taken. The lesson and its income stay.
  expect(await row(id)).toMatchObject({ status: 'COMPLETED', countDeducted: true, recognizedAmount: '300.00' });
  expect(await left()).toBe(2);
});

it.each([['cancellation', cancel], ['full refund', refund]] as const)('takes nothing after a %s until that is undone', async (_, end) => {
  const id = await noShow();
  await paid();
  const over = await end();
  expect(over.ok, await over.clone().text()).toBe(true);
  expect(await mark(id)).toEqual({ status: 409, body: { success: false, code: 'CONTRACT_CANCELLED', error: ended } });
  expect(await row(id)).toMatchObject({ status: 'NO_SHOW', countDeducted: false, recognizedAmount: null });
  expect([await left(), (await charges()).includes('CLASS_USED')]).toEqual([3, false]);

  const [log] = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, contractId), eq(auditLogs.resourceType, 'contracts')))
    .orderBy(desc(auditLogs.createdAt)).limit(1);
  const undone = await api.post(`/api/audit-logs/operations/${log!.operationId}/revert`, { reason: '誤登' });
  expect(undone.status, await undone.clone().text()).toBe(200);
  expect((await mark(id)).status).toBe(200);
  expect(await left()).toBe(2);
});

it('sees a cancellation still being saved', async () => {
  const id = await noShow();
  const cancelling = (tx: Tx) => tx.update(contracts).set({ status: 'CANCELLED' }).where(eq(contracts.id, contractId));
  expect(await whileUncommitted(cancelling, () => mark(id))).toMatchObject({ status: 409, body: { error: ended } });
  expect([await left(), (await row(id)).status]).toEqual([3, 'NO_SHOW']);
});
