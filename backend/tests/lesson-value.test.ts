import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { bookings, classSessions, contractLogs, contracts, db, members, membershipPlans, ptSessions, salaryRecords, tenants } from '../src/db/index.js';
import { cancelClassSession, markBookingAttendance } from '../src/services/booking.js';
import { markPtAttendance, scanPtAttendance } from '../src/services/personal-training.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { authRequest, cleanupCoachTestFixtures, coachRequest, createCoachTestFixtures, getAuthToken, getCoachToken, TEST_BRANCH_ID as branchId,
  TEST_COACH_CLASS_ID, TEST_COACH_EMPLOYEE_ID as coachId, TEST_COUNT_PLAN_ID, TEST_MEMBER_ID as memberId, TEST_PLAN_ID,
  TEST_TENANT_ID as tenantId } from './helpers.js';

const day = localToday();
const at = new Date(day + 'T12:00:00+08:00');
let token: string, coachToken: string, serial = 0;

async function person() {
  serial += 1;
  const [row] = await db.insert(members).values({ tenantId, branchId, fullName: '學員' + serial, memberCode: 'LV' + serial,
    phone: '09770000' + String(serial).padStart(2, '0'), joinDate: day, status: 'ACTIVE' }).returning();
  return row!.id;
}
async function sell(total: string, sold: number | null, patch: Partial<typeof contracts.$inferInsert> = {}) {
  serial += 1;
  const [row] = await db.insert(contracts).values({ tenantId, branchId, memberId, planId: sold === null ? TEST_PLAN_ID : TEST_COUNT_PLAN_ID,
    contractNo: 'LV-' + serial, startDate: day, endDate: '2099-01-01', originalEndDate: '2099-01-01', status: 'ACTIVE',
    totalAmount: total, soldCounts: sold, remainingCounts: sold, ...patch }).returning();
  return row!;
}
type Contract = { id: string; memberId: string };
let hour = 0;
async function lesson(contract: Contract, patch: Partial<typeof ptSessions.$inferInsert> = {}) {
  hour = hour % 10 + 1; // the window is checked against `at`, noon
  const [row] = await db.insert(ptSessions).values({ tenantId, branchId, coachId, memberId: contract.memberId, contractId: contract.id,
    sessionDate: day, startTime: String(hour).padStart(2, '0') + ':00', endTime: String(hour + 1).padStart(2, '0') + ':00',
    bookedBy: 'COACH', ...patch }).returning();
  return row!.id;
}
/** `recorded` is when the front desk entered the pause, which may be later than the day it starts. */
async function pause(contract: Contract, recorded: string, startDate = day) {
  await db.insert(contractLogs).values({ contractId: contract.id, tenantId, branchId, logType: 'PAUSE', startDate, endDate: addDays(day, 7),
    daysAffected: 7, dateCreated: new Date(`${day}T${recorded}:00+08:00`) });
  await db.update(contracts).set({ status: 'PAUSED' }).where(eq(contracts.id, contract.id));
}
async function groupClass(...seats: { memberId: string; contractId: string | null }[]) {
  const [session] = await db.insert(classSessions).values({ classId: TEST_COACH_CLASS_ID, branchId, instructorId: coachId, sessionDate: day,
    startTime: '10:00', endTime: '11:00', maxCapacity: 10, currentCount: seats.length }).returning();
  const rows = await db.insert(bookings).values(seats.map(seat => ({ ...seat, sessionId: session!.id }))).returning();
  return { session: session!, ids: seats.map(seat => rows.find(row => row.memberId === seat.memberId)!.id) };
}
const seat = (contract: Contract) => ({ memberId: contract.memberId, contractId: contract.id });
const mark = (id: string, attended: boolean, reason?: string) =>
  db.transaction(tx => markPtAttendance(tx, id, { attended, reason, coachId, now: at }));
const markBooking = (id: string, attended: boolean, reason?: string) =>
  db.transaction(tx => markBookingAttendance(tx, id, { attended, reason, coachId, now: at }));
const pt = async (id: string) => (await db.select().from(ptSessions).where(eq(ptSessions.id, id)))[0]!;
const booking = async (id: string) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0]!;
const amounts = (ids: string[]) => Promise.all(ids.map(async id => (await pt(id)).recognizedAmount));
const left = async (id: string) => (await db.select().from(contracts).where(eq(contracts.id, id)))[0]!.remainingCounts;
const chargeNoShow = (deductNoShow: boolean) => db.update(tenants)
  .set({ settings: { system: { bookingSettings: { groupClassesEnabled: true, deductNoShow }, payrollSettings: { coachBonus: 300 } } } })
  .where(eq(tenants.id, tenantId));
async function attend(contract: Contract, times: number) {
  const ids = [];
  for (let i = 0; i < times; i++) {
    const id = await lesson(contract);
    expect(await mark(id, true)).toMatchObject({ ok: true });
    ids.push(id);
  }
  return ids;
}
const sum = (values: (string | null)[]) => values.reduce((total, value) => total + Math.round(Number(value ?? 0) * 100), 0) / 100;
async function bonus() {
  const result = await authRequest('/api/payroll/generate', { token, method: 'POST', body: JSON.stringify({ period: day.slice(0, 7), employee_ids: [coachId] }) });
  expect(result.status).toBe(200);
  return (await db.select().from(salaryRecords).where(eq(salaryRecords.employeeId, coachId)))[0]!.bonus;
}

beforeAll(async () => {
  await createCoachTestFixtures();
  token = await getAuthToken();
  coachToken = await getCoachToken();
});
beforeEach(async () => {
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, tenantId));
  await db.delete(classSessions).where(eq(classSessions.branchId, branchId));
  await chargeNoShow(false);
});
afterAll(async () => {
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, tenantId));
  await db.delete(salaryRecords).where(eq(salaryRecords.tenantId, tenantId));
  await cleanupCoachTestFixtures();
});

it('splits 1,000 over three lessons, the last one taking the remainder, whatever the plan costs later', async () => {
  const contract = await sell('1000', 3);
  const [first] = await attend(contract, 1);
  const [plan] = await db.update(membershipPlans).set({ price: '9999', classCounts: 50 }).where(eq(membershipPlans.id, TEST_COUNT_PLAN_ID)).returning();
  expect(plan!.price).toBe('9999.00');
  expect(await amounts([first!, ...await attend(contract, 2)])).toEqual(['333.33', '333.33', '333.34']);
});

it('rounds the unit price down, never to the nearest cent', async () => {
  expect(await amounts(await attend(await sell('2000', 3), 3))).toEqual(['666.66', '666.66', '666.68']);
});

it('knows the remainder already went to a group class of the same contract', async () => {
  const contract = await sell('1000', 3);
  const ids = await attend(contract, 2);
  const { ids: [last] } = await groupClass(seat(contract));
  await markBooking(last!, true);
  expect((await booking(last!)).recognizedAmount).toBe('333.34');
  await mark(ids[0]!, false, '點錯人');
  expect(await amounts(await attend(contract, 1))).toEqual(['333.33']);
  expect(await left(contract.id)).toBe(0);
});

it('gives the remainder out once when an earlier lesson is corrected and taken again', async () => {
  const contract = await sell('1000', 3);
  const ids = await attend(contract, 3);
  expect(await mark(ids[0]!, false, '點錯人')).toMatchObject({ ok: true });
  ids.push(...await attend(contract, 1));
  expect(await amounts(ids)).toEqual([null, '333.33', '333.34', '333.33']);
  expect(sum(await amounts(ids))).toBe(1000);
  expect(await left(contract.id)).toBe(0);
});

it('gives the remainder to the next last lesson when the one holding it is corrected', async () => {
  const contract = await sell('1000', 3);
  const ids = await attend(contract, 3);
  await mark(ids[2]!, false, '點錯人');
  ids.push(...await attend(contract, 1));
  expect(await amounts(ids)).toEqual(['333.33', '333.33', null, '333.34']);
});

it.each([[false, 1, '0.00'], [true, 0, '300.00']])('clears the amount of a corrected lesson, charging no-shows: %s', async (charge, change, paid) => {
  await chargeNoShow(charge);
  const contract = await sell('3000', 10);
  const [id] = await attend(contract, 1);
  expect((await pt(id!)).recognizedAmount).toBe('300.00');
  expect(await bonus()).toBe('300.00');
  const before = await left(contract.id);
  expect(await mark(id!, false, '學員臨時請假')).toMatchObject({ ok: true });
  expect(await pt(id!)).toMatchObject({ status: 'NO_SHOW', recognizedAmount: null, attendanceCorrectionReason: '學員臨時請假' });
  expect(await left(contract.id)).toBe(before! + change);
  expect(await bonus()).toBe(paid);
  // The same correction sent again changes nothing
  const saved = await pt(id!);
  expect(await mark(id!, false, '再送一次')).toMatchObject({ ok: true });
  expect(await pt(id!)).toEqual(saved);
  expect(await left(contract.id)).toBe(before! + change);
});

it('recognises a charged no-show once it is corrected to attended, without charging again', async () => {
  await chargeNoShow(true);
  const contract = await sell('1000', 1);
  const id = await lesson(contract);
  await mark(id, false);
  expect(await pt(id)).toMatchObject({ recognizedAmount: null, attendanceCorrectionReason: null, countDeducted: true });
  await mark(id, true, '其實有到');
  expect(await pt(id)).toMatchObject({ status: 'COMPLETED', recognizedAmount: '1000.00', attendanceCorrectionReason: '其實有到' });
  expect(await left(contract.id)).toBe(0);
});

it('notes the scan as the reason when a QR turns a no-show into attendance', async () => {
  const id = await lesson(await sell('3000', 10));
  await mark(id, false);
  expect(await db.transaction(tx => scanPtAttendance(tx, id, { memberId, now: at }))).toMatchObject({ ok: true });
  expect(await pt(id)).toMatchObject({ recognizedAmount: '300.00', attendanceCorrectionReason: '學員掃描 QR' });
});

it('recognises each group class member by their own contract and nothing for a booking or a monthly plan', async () => {
  const contractsSold = [await sell('3000', 10, { memberId: await person() }), await sell('5000', 10, { memberId: await person() }),
    await sell('500', 1, { memberId: await person() }), await sell('1000', null, { memberId: await person() })];
  const { ids } = await groupClass(...contractsSold.map(seat));
  for (const i of [0, 1, 3]) expect(await markBooking(ids[i]!, true)).toMatchObject({ ok: true });
  const values = await Promise.all(ids.map(async id => (await booking(id)).recognizedAmount));
  expect(values).toEqual(['300.00', '500.00', null, null]);
  expect(sum(values)).toBe(800);
});

it('clears a corrected group class booking, keeps the reason and ignores a repeat', async () => {
  const contract = await sell('3000', 10);
  const { ids: [id] } = await groupClass(seat(contract));
  await markBooking(id!, true);
  expect(await booking(id!)).toMatchObject({ recognizedAmount: '300.00', attendanceCorrectionReason: null });
  for (const reason of ['點錯人', '再送一次']) {
    expect(await markBooking(id!, false, reason)).toMatchObject({ ok: true });
    expect(await booking(id!)).toMatchObject({ bookingStatus: 'NO_SHOW', recognizedAmount: null, attendanceCorrectionReason: '點錯人' });
    expect(await left(contract.id)).toBe(10);
  }
});

it('recognises both members of a small group by their own contract and pays the coach once', async () => {
  const group = { groupId: crypto.randomUUID(), groupSize: 2, startTime: '09:00', endTime: '10:00' };
  const ids = [await lesson(await sell('3000', 10), group), await lesson(await sell('5000', 10, { memberId: await person() }), group)];
  for (const id of ids) await mark(id, true);
  expect(await amounts(ids)).toEqual(['300.00', '500.00']);
  expect(await bonus()).toBe('300.00');
});

it('keeps the original unit price after a transfer and gives the remainder out once in the chain', async () => {
  const original = await sell('3000', 10);
  await attend(original, 4);
  const receive = async (from: Contract, sold: number) => {
    await db.update(contracts).set({ status: 'TRANSFERRED' }).where(eq(contracts.id, from.id));
    return sell('0', sold, { memberId: await person(), transferredFromContractId: from.id });
  };
  const second = await receive(original, 6);
  expect(await amounts(await attend(second, 1))).toEqual(['300.00']);

  const uneven = await sell('1000', 3);
  const ids = await attend(uneven, 1);
  const middle = await receive(uneven, 2);
  ids.push(...await attend(middle, 1));
  const last = await receive(middle, 1);
  ids.push(...await attend(last, 1));
  expect(await amounts(ids)).toEqual(['333.33', '333.33', '333.34']);
  // Taken again after a correction: a lesson of an earlier contract may already hold it
  await mark(ids[2]!, false, '點錯人');
  await db.update(ptSessions).set({ recognizedAmount: '333.34' }).where(eq(ptSessions.id, ids[0]!));
  expect(await amounts(await attend(last, 1))).toEqual(['333.33']);
});

it('knows the remainder already went to a lesson of the received contract itself', async () => {
  const original = await sell('1000', 3);
  await attend(original, 1);
  await db.update(contracts).set({ status: 'TRANSFERRED' }).where(eq(contracts.id, original.id));
  const received = await sell('0', 2, { memberId: await person(), transferredFromContractId: original.id });
  const ids = await attend(received, 2);
  expect(await amounts(ids)).toEqual(['333.33', '333.34']);
  await mark(ids[0]!, false, '點錯人');
  expect(await amounts(await attend(received, 1))).toEqual(['333.33']);
  expect(await left(received.id)).toBe(0);
});

it('recognises a free contract as zero, and nothing when the lessons sold are unknown', async () => {
  expect(await amounts(await attend(await sell('0', 5), 1))).toEqual(['0.00']);
  expect(await amounts(await attend(await sell('1000', null, { planId: TEST_COUNT_PLAN_ID, remainingCounts: 3 }), 1))).toEqual([null]);
});

it('adds up to the price when the last two lessons are marked at the same time', async () => {
  for (let round = 0; round < 5; round++) {
    await db.delete(classSessions).where(eq(classSessions.branchId, branchId));
    const contract = await sell('1000', 3);
    const ids = await attend(contract, 1);
    const id = await lesson(contract);
    const { ids: [group] } = await groupClass(seat(contract));
    const results = await Promise.all([mark(id, true), markBooking(group!, true)]);
    expect(results.map(result => result.ok)).toEqual([true, true]);
    expect(sum([...await amounts([...ids, id]), (await booking(group!)).recognizedAmount])).toBe(1000);
  }
});

it('gives the remainder once when two charged no-shows are corrected at the same time', async () => {
  await chargeNoShow(true);
  const contract = await sell('1000', 3);
  const ids = [...await attend(contract, 1), await lesson(contract), await lesson(contract)];
  for (const id of ids.slice(1)) await mark(id, false);
  expect(await left(contract.id)).toBe(0);
  let second!: ReturnType<typeof mark>;
  // The second correction starts while the first is still uncommitted, so only the contract lock can make it wait.
  await db.transaction(async tx => {
    await markPtAttendance(tx, ids[1]!, { attended: true, reason: '其實有到', coachId, now: at });
    second = mark(ids[2]!, true, '其實有到');
    await Promise.race([second, new Promise(resolve => setTimeout(resolve, 300))]);
  });
  expect(await second).toMatchObject({ ok: true });
  expect(await amounts(ids)).toEqual(['333.33', '333.34', '333.33']);
});

it.each(['coach', 'desk'] as const)('charges a class taken before the contract was paused when the %s marks it, now or as a correction', async who => {
  const contract = await sell('1000', 3);
  const { ids: [id] } = await groupClass(seat(contract));
  const roll = (attended: boolean, reason?: string, now = at) => db.transaction(tx => markBookingAttendance(tx, id!, { attended, reason, now,
    ...who === 'coach' ? { coachId } : { branchIds: [branchId] } }));
  await pause(contract, '10:00');
  expect(await roll(true, undefined, new Date(day + 'T09:45:00+08:00'))).toMatchObject({ code: 'CHARGE_UNAVAILABLE' });
  expect(await roll(true, undefined, new Date(day + 'T10:00:00+08:00'))).toMatchObject({ ok: true, remainingCounts: 2 });
  expect(await booking(id!)).toMatchObject({ bookingStatus: 'ATTENDED', countDeducted: true, recognizedAmount: '333.33' });
  expect(await roll(false, '點錯人')).toMatchObject({ ok: true });
  expect(await left(contract.id)).toBe(3);
  expect(await roll(true, '其實有到')).toMatchObject({ ok: true, remainingCounts: 2 });
  expect((await booking(id!)).recognizedAmount).toBe('333.33');
});

it('still refuses a paused contract for a QR scan, a charged no-show or a class outside its dates', async () => {
  await chargeNoShow(true);
  const contract = await sell('1000', 3);
  await pause(contract, '11:30');
  const { ids: [id] } = await groupClass(seat(contract));
  const scan = () => db.transaction(tx => markBookingAttendance(tx, id!, { attended: true, scanningMemberId: contract.memberId, now: at }));
  expect(await scan()).toMatchObject({ code: 'CHARGE_UNAVAILABLE' });
  expect(await markBooking(id!, false)).toMatchObject({ code: 'CHARGE_UNAVAILABLE' });
  await db.update(contracts).set({ startDate: '2098-01-01' }).where(eq(contracts.id, contract.id));
  expect(await markBooking(id!, true)).toMatchObject({ code: 'CHARGE_UNAVAILABLE' });
  expect(await booking(id!)).toMatchObject({ bookingStatus: 'CONFIRMED', recognizedAmount: null });
  expect(await left(contract.id)).toBe(3);
});

it.each([
  ['before the class', ['09:59'], false],
  ['after the class but dated back to the day before', ['11:30', addDays(day, -1)], true],
  ['before the class, whatever day it was given', ['09:00', addDays(day, 1)], false],
] as const)('charges a paused member by when the pause was recorded: %s', async (_, [recorded, startDate], charged) => {
  const contract = await sell('1000', 3);
  const { ids: [id] } = await groupClass(seat(contract));
  await pause(contract, recorded, startDate);
  expect(await markBooking(id!, true)).toMatchObject(charged ? { ok: true } : { code: 'CHARGE_UNAVAILABLE' });
  expect(await booking(id!)).toMatchObject(charged ? { bookingStatus: 'ATTENDED', recognizedAmount: '333.33' }
    : { bookingStatus: 'CONFIRMED', countDeducted: false, recognizedAmount: null });
  expect(await left(contract.id)).toBe(charged ? 2 : 3);
});

it('goes by the latest pause of a contract resumed and paused again', async () => {
  const [late, early] = [await sell('1000', 3), await sell('1000', 3, { memberId: await person() })];
  const { ids: [first, second] } = await groupClass(seat(late), seat(early));
  for (const time of ['11:30', '08:00']) await pause(late, time); // inserted out of order: time decides, not insertion
  for (const time of ['08:00', '09:00']) await pause(early, time);
  expect(await markBooking(first!, true)).toMatchObject({ ok: true });
  expect(await markBooking(second!, true)).toMatchObject({ code: 'CHARGE_UNAVAILABLE' });
});

it('goes by the pause, not by a later extension of the paused contract', async () => {
  const contract = await sell('1000', 3);
  const { ids: [id] } = await groupClass(seat(contract));
  await pause(contract, '09:00');
  await db.insert(contractLogs).values({ contractId: contract.id, tenantId, branchId, logType: 'EXTEND', daysAffected: 7, dateCreated: new Date(day + 'T11:30:00+08:00') });
  expect(await markBooking(id!, true)).toMatchObject({ status: 400, code: 'CHARGE_UNAVAILABLE' });
  expect(await booking(id!)).toMatchObject({ bookingStatus: 'CONFIRMED', countDeducted: false, recognizedAmount: null });
  expect(await left(contract.id)).toBe(3);
});

it('leaves the days a pause adds alone when a class is marked during it', async () => {
  await db.update(membershipPlans).set({ allowPause: true }).where(eq(membershipPlans.id, TEST_COUNT_PLAN_ID));
  const [marked, untouched] = [await sell('1000', 3), await sell('1000', 3)];
  const { session, ids: [id] } = await groupClass(seat(marked));
  await db.update(classSessions).set({ startTime: '00:00', endTime: '01:00' }).where(eq(classSessions.id, session.id)); // the API records the pause now
  const send = async (contract: Contract, action: string, body = {}) => expect((await authRequest(`/api/contracts/${contract.id}/${action}`,
    { token, method: 'POST', body: JSON.stringify(body) })).status).toBe(200);
  const ends = async (contract: Contract) => (await db.select().from(contracts).where(eq(contracts.id, contract.id)))[0]!.endDate;
  for (const contract of [marked, untouched]) await send(contract, 'pause', { startDate: day, endDate: addDays(day, 7), reason: '出國' });
  expect(await markBooking(id!, true)).toMatchObject({ ok: true });
  expect(await ends(marked)).toBe('2099-01-08');
  for (const contract of [marked, untouched]) await send(contract, 'resume');
  expect(await ends(marked)).toBe(await ends(untouched));
});

it('clears the amounts when the whole class is cancelled', async () => {
  const contract = await sell('3000', 10);
  const free = await sell('1000', null, { memberId: await person() });
  const { session, ids } = await groupClass(seat(contract), seat(free));
  for (const id of ids) await markBooking(id, true);
  await db.transaction(tx => cancelClassSession(tx, session, tenantId, null, '停電'));
  for (const id of ids) expect(await booking(id)).toMatchObject({ bookingStatus: 'CANCELLED', recognizedAmount: null });
  expect(await left(contract.id)).toBe(10);
});

it('refuses a correction without a reason on all three roll calls', async () => {
  const contract = await sell('3000', 10);
  const now = Number(new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei' }).slice(0, 2));
  const slot = { startTime: String(now).padStart(2, '0') + ':00', endTime: now === 23 ? '23:59' : String(now + 1).padStart(2, '0') + ':00' };
  const id = await lesson(contract, slot);
  const { session, ids: [booked] } = await groupClass(seat(contract));
  await db.update(classSessions).set(slot).where(eq(classSessions.id, session.id));
  const paths = [
    { send: coachRequest, token: coachToken, path: `/api/coach/pt/sessions/${id}/attendance` },
    { send: coachRequest, token: coachToken, path: `/api/coach/classes/${booked}/attendance` },
    { send: authRequest, token, path: `/api/bookings/${booked}/attend` },
  ];
  const post = (i: number, body: object) => paths[i]!.send(paths[i]!.path, { token: paths[i]!.token, method: 'POST', body: JSON.stringify(body) });
  const first = await post(0, { attended: true });
  expect(first.status).toBe(200);
  expect((await first.json()).data).not.toHaveProperty('recognizedAmount');
  expect((await post(1, { attended: true })).status).toBe(200);
  const rows = async () => [await pt(id), await booking(booked!), await left(contract.id)];
  const before = await rows();
  for (const i of [0, 1, 2]) {
    for (const reason of [undefined, '  ', '長'.repeat(501)]) expect((await post(i, { attended: false, reason })).status).toBe(400);
  }
  expect(await rows()).toEqual(before);
  for (const i of [0, 2]) expect((await post(i, { attended: false, reason: ' 點錯人 ' })).status).toBe(200);
  expect((await post(1, { attended: true, reason: '有到' })).status).toBe(200);
  expect(await pt(id)).toMatchObject({ recognizedAmount: null, attendanceCorrectionReason: '點錯人' });
  expect(await booking(booked!)).toMatchObject({ recognizedAmount: '300.00', attendanceCorrectionReason: '有到' });
});

it('lets the database refuse an amount on anything but an attended lesson', async () => {
  const contract = await sell('3000', 10);
  const id = await lesson(contract);
  const { ids: [booked] } = await groupClass(seat(contract));
  const refused = (constraint_name: string) => ({ cause: expect.objectContaining({ constraint_name }) });
  await expect(db.update(ptSessions).set({ recognizedAmount: '1' }).where(eq(ptSessions.id, id))).rejects.toMatchObject(refused('pt_sessions_recognized_amount_attended'));
  await expect(db.update(bookings).set({ recognizedAmount: '1' }).where(inArray(bookings.id, [booked!]))).rejects.toMatchObject(refused('bookings_recognized_amount_attended'));
});
