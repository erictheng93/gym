import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { branches, contracts, contractTemplates, db, jobTitles, membershipPlans, users } from '../src/db/index.js';
import { signableOn } from '../src/services/contract-review.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { whileUncommitted } from './blocked-by.js';
import { cleanupTestFixtures, createAuthClient, createTestFixtures, getAuthToken, TEST_CONTRACT_ID as id,
  TEST_CONTRACT_B_ID, TEST_COUNT_PLAN_ID, TEST_JOB_TITLE_ID, TEST_TENANT_ID as tenantId, TEST_USER_ID } from './helpers.js';

it.each([
  ['2027-01-05', '2027-01-09'],
  ['2028-02-27', '2028-03-02'],
  ['2026-12-29', '2027-01-02'],
])('skips delivery day and three full days after %s', (delivery, first) => {
  expect(signableOn(delivery)).toBe(first);
});

let api: ReturnType<typeof createAuthClient>;
const today = localToday();
const day = (offset: number) => addDays(today, offset);
const path = '/api/contracts/' + id;
const deliver = (body?: object) => api.post(path + '/review-delivery', body);
const read = async () => (await (await api.get(path)).json()).data;
const saved = async () => (await db.select().from(contracts).where(eq(contracts.id, id)))[0]!;
const set = (values: Partial<typeof contracts.$inferInsert>) => db.update(contracts).set(values).where(eq(contracts.id, id));

beforeEach(async () => {
  await createTestFixtures();
  api = createAuthClient(await getAuthToken());
  await set({ status: 'DRAFT', startDate: today, endDate: day(70), originalEndDate: day(67) });
});
afterEach(cleanupTestFixtures);

it('uses the server date, shifts both custom ends equally, and does not shift twice', async () => {
  expect((await read()).review).toEqual({ deliveredOn: null, signableOn: day(4) });
  const expected = { reviewDeliveredOn: today, startDate: day(4), endDate: day(74), originalEndDate: day(71) };
  const response = await deliver({ reviewDeliveredOn: day(-4), deliveredOn: day(-4) });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ success: true, data: expected });
  expect((await read()).review).toEqual({ deliveredOn: today, signableOn: day(4) });
  expect((await deliver()).status).toBe(200);
  expect(await saved()).toMatchObject(expected);
});

it('keeps the full one-lesson term when renewing an exhausted pass', async () => {
  await db.update(membershipPlans).set({ classCounts: 1, daysPerCount: 7 }).where(eq(membershipPlans.id, TEST_COUNT_PLAN_ID));
  await set({ status: 'ACTIVE', planId: TEST_COUNT_PLAN_ID, remainingCounts: 0, soldCounts: 1 });
  const renewal = await api.post(path + '/renew', {});
  expect(renewal.status).toBe(201);
  const next = '/api/contracts/' + (await renewal.json()).data.id;
  const delivery = await api.post(next + '/review-delivery', {});
  expect(delivery.status).toBe(200);
  expect((await delivery.json()).data).toMatchObject({ reviewDeliveredOn: today, startDate: day(4), endDate: day(11), soldCounts: 1 });
  const early = await api.post(next + '/signature', {});
  expect(early.status).toBe(400);
  expect((await early.json()).error).toBe('審閱期未滿，最早 ' + day(4) + ' 可簽名');
});

it('rechecks the contract after waiting for a concurrent signature', async () => {
  const response = await whileUncommitted(
    tx => tx.update(contracts).set({ contractPdf: randomUUID() }).where(eq(contracts.id, id)),
    () => deliver(),
  );
  expect(response.status).toBe(400);
  expect(await saved()).toMatchObject({ reviewDeliveredOn: null, startDate: today, endDate: day(70) });
});

it('leaves a later draft unchanged and bases its review on delivery, not its start', async () => {
  await set({ startDate: day(30) });
  expect((await deliver()).status).toBe(200);
  expect(await saved()).toMatchObject({ reviewDeliveredOn: today, startDate: day(30), endDate: day(70), originalEndDate: day(67) });
  expect((await read()).review.signableOn).toBe(day(4));
});

it('starts review again on redelivery and shifts only the remaining day', async () => {
  await set({ reviewDeliveredOn: day(-1), startDate: day(3) });
  expect((await read()).review).toEqual({ deliveredOn: day(-1), signableOn: day(3), signableIfDeliveredToday: day(4) });
  expect((await deliver()).status).toBe(200);
  expect(await saved()).toMatchObject({ reviewDeliveredOn: today, startDate: day(4), endDate: day(71), originalEndDate: day(68) });
});

it.each(['ACTIVE', 'PAUSED'] as const)('delivers an unsigned %s contract without moving its dates', async status => {
  await set({ status });
  expect((await deliver()).status).toBe(200);
  expect(await saved()).toMatchObject({ startDate: today, endDate: day(70), originalEndDate: day(67) });
  expect((await read()).review).toEqual({ deliveredOn: today, signableOn: day(4) });
  await set({ contractPdf: randomUUID() });
  expect((await read()).review).toBeNull();
});

it.each(['CANCELLED', 'EXPIRED', 'TRANSFERRED', 'DRAFT', 'ACTIVE'] as const)('refuses a closed or signed %s contract', async status => {
  const signed = status === 'DRAFT' || status === 'ACTIVE';
  await set({ status, contractPdf: signed ? randomUUID() : null });
  const before = await saved();
  const response = await deliver();
  expect(response.status).toBe(400);
  expect((await response.json()).error).toBe('此合約已簽名或狀態不允許交付');
  expect(await saved()).toEqual(before);
  if (status !== 'DRAFT') expect((await read()).review).toBeNull();
});

it('requires a visible contract and a published template', async () => {
  expect((await api.post('/api/contracts/' + TEST_CONTRACT_B_ID + '/review-delivery', {})).status).toBe(404);
  await db.delete(contractTemplates).where(eq(contractTemplates.tenantId, tenantId));
  const response = await deliver();
  expect(response.status).toBe(400);
  expect((await response.json()).error).toBe('尚未設定合約範本，請管理員先完成設定');
  expect((await saved()).reviewDeliveredOn).toBeNull();
});

it('allows front desk issuers without update rights only in their own branch', async () => {
  await db.update(users).set({ role: 'staff' }).where(eq(users.id, TEST_USER_ID));
  const grant = (create: boolean) => db.update(jobTitles).set({ code: 'FRONT', permissionsConfig: {
    contracts: { read: true, create, update: false },
  } }).where(eq(jobTitles.id, TEST_JOB_TITLE_ID));
  await grant(false);
  expect((await deliver()).status).toBe(403);
  await grant(true);
  expect((await deliver()).status).toBe(200);
  const other = randomUUID();
  await db.insert(branches).values({ id: other, name: '別店', code: 'REV2', tenantId, status: 'published' });
  await set({ branchId: other });
  expect((await deliver()).status).toBe(404);
});

it('pins the version used at delivery even on a previously unpinned draft', async () => {
  expect((await saved()).templateId).toBeNull();
  expect((await deliver()).status).toBe(200);
  const published = await api.post('/api/contract-templates', { name: '測試新版', planType: 'TIME_BASED', baseVersion: 1, body: '新版' });
  expect(published.status).toBe(201);
  expect((await (await api.get(path + '/terms')).json()).data.terms.version).toBe(1);
});
