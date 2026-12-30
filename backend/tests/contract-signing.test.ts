import { randomUUID } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { db, branches, employees, contracts, contractTemplates, members, membershipPlans, files } from '../src/db/index.js';
import * as pdf from '../src/services/pdf.js';
import { fileService } from '../src/services/files.js';
import { guardianRequired } from '../src/services/contract-terms.js';
import * as dates from '../src/utils/report-dates.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { cleanupTestFixtures, createTestFixtures, createAuthClient, getAuthToken, memberAuthRequest, signatureBody,
  SIGNATURE_PNG as image, TEST_CONTRACT_ID as id, TEST_TENANT_ID as tenantId, TEST_MEMBER_ID as memberId,
  TEST_BRANCH_ID as branchId, TEST_EMPLOYEE_ID, TEST_PLAN_ID } from './helpers.js';

vi.hoisted(() => { vi.stubEnv('R2_ACCESS_KEY_ID', ''); });
const path = '/api/contracts/' + id;
const today = localToday();
const minor = (Number(today.slice(0, 4)) - 17) + '-01-01';
const guardian = { name: '測試家長', phone: '0912345678', image };
let token: string, api: ReturnType<typeof createAuthClient>;
const getContract = async () => (await db.select().from(contracts).where(eq(contracts.id, id)))[0]!;
const saved = () => db.select({ id: files.id }).from(files).where(eq(files.tenantId, tenantId));
const birth = (birthday: string | null) => db.update(members).set({ birthday }).where(eq(members.id, memberId));
const read = async () => (await (await api.get(path + '/terms')).json()).data;
const sign = async (overrides?: object) => api.post(path + '/signature', await signatureBody(id, token, overrides));

beforeEach(async () => {
  await createTestFixtures();
  token = await getAuthToken();
  api = createAuthClient(token);
  await db.update(contracts).set({ status: 'DRAFT', signDate: addDays(today, -3), termsAccepted: false }).where(eq(contracts.id, id));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(files).where(eq(files.tenantId, tenantId));
  await cleanupTestFixtures();
});
afterAll(async () => { vi.unstubAllEnvs(); await pdf.closeBrowser(); });

it('rejects an undelivered contract before parsing signatures or storing files', async () => {
  const response = await api.post(path + '/signature', {});
  expect(response.status).toBe(400);
  expect((await response.json()).error).toBe('請先交付合約給會員審閱');
  expect(await saved()).toHaveLength(0);
});

it.each([0, 3, 4])('enforces the review boundary %i days after delivery', async days => {
  await db.update(contracts).set({ reviewDeliveredOn: addDays(today, -days) }).where(eq(contracts.id, id));
  const response = await sign();
  if (days === 4) {
    expect(response.status).toBe(200);
  } else {
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('審閱期未滿，最早 ' + addDays(today, 4 - days) + ' 可簽名');
    expect(await saved()).toHaveLength(0);
  }
});

it('rejects old consent after redelivery even once the new review period is over', async () => {
  await db.update(contracts).set({ reviewDeliveredOn: addDays(today, -6), startDate: addDays(today, 10) }).where(eq(contracts.id, id));
  const body = await signatureBody(id, token);
  expect((await api.post(path + '/review-delivery', {})).status).toBe(200);
  expect((await api.post(path + '/signature', body)).status).toBe(400);
  await db.update(contracts).set({ reviewDeliveredOn: addDays(today, -4) }).where(eq(contracts.id, id));
  expect((await api.post(path + '/signature', body)).status).toBe(409);
  expect(await saved()).toHaveLength(0);
});

it('uses the actual draft signing date and ignores an adult guardian', async () => {
  expect((await read()).terms.text).toContain(today);
  expect((await sign({ guardian })).status).toBe(200);
  expect(await getContract()).toMatchObject({ signDate: today, termsAccepted: true, templateId: expect.any(String),
    guardianSignature: null, guardianPhone: null, guardianName: null });
  expect(await saved()).toHaveLength(2);
});

it('keeps a pinned draft signable after publication and serves the exact signed file', async () => {
  const draft = await api.post('/api/contracts', { memberId, branchId, planId: TEST_PLAN_ID, startDate: today, totalAmount: 1000 });
  expect(draft.status).toBe(201);
  const draftId = (await draft.json()).data.id;
  const body = await signatureBody(draftId, token);
  const publish = (baseVersion: number) => api.post('/api/contract-templates', {
    name: '新測試版本', planType: 'TIME_BASED', baseVersion, body: '新條款 ' + baseVersion,
  });
  expect((await publish(1)).status).toBe(201);
  const signed = await api.post('/api/contracts/' + draftId + '/signature', body);
  expect(signed.status).toBe(200);
  const archived = await fileService.getContent((await signed.json()).data.contractPdf, tenantId);
  expect((await publish(2)).status).toBe(201);
  const download = await api.get('/api/pdf/contracts/' + draftId + '/pdf');
  expect(download.status).toBe(200);
  expect(Buffer.from(await download.arrayBuffer()).equals(archived!.data)).toBe(true);
});

it.each(['ACTIVE', 'PAUSED'] as const)('dates a late %s signature today without moving the contract term', async status => {
  await db.update(contracts).set({ status }).where(eq(contracts.id, id));
  const { startDate, endDate } = await getContract();
  expect((await read()).terms.text).toContain(today);
  expect((await sign()).status).toBe(200);
  expect(await getContract()).toMatchObject({ signDate: today, startDate, endDate });
});

it('requires affirmative consent and a digest before uploading', async () => {
  const upload = vi.spyOn(fileService, 'upload');
  for (const invalid of [{ termsAccepted: undefined }, { termsAccepted: false }, { termsDigest: undefined }]) {
    expect((await sign(invalid)).status).toBe(400);
  }
  expect(upload).not.toHaveBeenCalled();
});

it('keeps consent after logout, internal notes or a payment that leaves the printed amount unchanged', async () => {
  const body = await signatureBody(id, token);
  await db.update(members).set({ tokenVersion: 1, notes: '已聯絡' }).where(eq(members.id, memberId));
  await db.update(contracts).set({ paidAmount: '500', notes: '內部備註' }).where(eq(contracts.id, id));
  expect((await api.post(path + '/signature', body)).status).toBe(200);
});

it('requires fresh consent when the price changes outside the terms text', async () => {
  await db.update(contractTemplates).set({ body: '虛構條款' }).where(eq(contractTemplates.tenantId, tenantId));
  const body = await signatureBody(id, token);
  await db.update(contracts).set({ totalAmount: '800' }).where(eq(contracts.id, id));
  expect((await api.post(path + '/signature', body)).status).toBe(409);
  const { terms } = await read();
  expect(terms.text).toBe('虛構條款');
  expect(terms.summary).toContainEqual({ label: '合約金額', value: 'NT$ 800' });
  expect(await saved()).toHaveLength(0);
});

it.each(['member', 'contract', 'template', 'text', 'sign date'])('refuses stale consent after a %s change', async change => {
  if (change === 'text' || change === 'sign date') {
    await db.update(contractTemplates).set({ body: '聯絡地址：{{地址}}' }).where(eq(contractTemplates.tenantId, tenantId));
  }
  if (change === 'sign date') await db.update(contracts).set({ status: 'ACTIVE' }).where(eq(contracts.id, id));
  const body = await signatureBody(id, token);
  if (change === 'text') await db.update(members).set({ address: '新地址' }).where(eq(members.id, memberId));
  if (change === 'sign date') {
    const yesterday = await pdf.loadContractDocument(id, tenantId, [branchId], addDays(today, -1));
    body.termsDigest = yesterday!.terms!.digest;
  }
  if (change === 'member') await db.update(members).set({ fullName: '新名字' }).where(eq(members.id, memberId));
  if (change === 'contract') await db.update(contracts).set({ endDate: addDays(today, 99) }).where(eq(contracts.id, id));
  if (change === 'template') {
    const [template] = await db.select().from(contractTemplates).where(eq(contractTemplates.tenantId, tenantId));
    const updated = await api.post('/api/contract-templates', { name: '新版', planType: 'TIME_BASED', baseVersion: 1, body: template!.body });
    expect(updated.status).toBe(201);
  }
  const result = await api.post(path + '/signature', body);
  expect(result.status).toBe(409);
  expect((await result.json()).error).toBe('條款或會員資料已變更，請重新閱讀後簽名');
  expect(await getContract()).toMatchObject({ termsAccepted: false, digitalSignature: null });
  expect(await saved()).toHaveLength(0);
});

it('requires a known birthday and a published template', async () => {
  await birth(null);
  expect((await read()).guardianRequired).toBeNull();
  const missingBirthday = await sign();
  expect(missingBirthday.status).toBe(400);
  expect((await missingBirthday.json()).error).toBe('請先補上會員生日再簽約');
  await db.delete(contractTemplates).where(eq(contractTemplates.tenantId, tenantId));
  const missingTemplate = await sign();
  expect(missingTemplate.status).toBe(400);
  expect((await missingTemplate.json()).error).toBe('尚未設定合約範本，請管理員先完成設定');
  expect(await saved()).toHaveLength(0);
});

it('requires a guardian until the eighteenth birthday including leap-day births', () => {
  expect(guardianRequired('2008-06-10', '2026-06-10')).toBe(false);
  expect(guardianRequired('2008-06-11', '2026-06-10')).toBe(true);
  expect(guardianRequired('2008-02-29', '2026-02-28')).toBe(true);
  expect(guardianRequired('2008-02-29', '2026-03-01')).toBe(false);
});

it('checks every guardian field and signature before the first upload', async () => {
  await birth(minor);
  expect((await read()).guardianRequired).toBe(true);
  const upload = vi.spyOn(fileService, 'upload');
  const missing = await sign();
  expect(missing.status).toBe(400);
  expect((await missing.json()).error).toBe('會員未滿 18 歲，須由法定代理人一起簽名');
  const corrupt = Buffer.from(image.split(',')[1]!, 'base64');
  corrupt.fill(0, 16, 24);
  for (const invalid of [{ name: undefined }, { name: '  ' }, { phone: undefined }, { phone: 'abc' }, { image: undefined },
    { image: 'data:image/png;base64,AA==' }, { image: 'data:image/png;base64,' + corrupt.toString('base64') }, { image: largePng(401) }]) {
    expect((await sign({ guardian: { ...guardian, ...invalid } })).status).toBe(400);
  }
  const stale = await sign({ termsDigest: 'stale', guardian: { ...guardian, name: '' } });
  expect(stale.status).toBe(409);
  expect(upload).not.toHaveBeenCalled();
  expect(await saved()).toHaveLength(0);
});

// Add a valid ancillary text chunk before IEND so the browser still decodes the PNG.
function largePng(kib: number) {
  const png = Buffer.from(image.split(',')[1]!, 'base64');
  const chunk = Buffer.alloc(kib * 1024 - png.length, 65);
  chunk.writeUInt32BE(chunk.length - 12);
  chunk.write('tEXtTest\0', 4);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return 'data:image/png;base64,' + Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]).toString('base64');
}

it.each([
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGP4DwQACfsD/fteaysAAAAASUVORK5CYII=',
])('rejects a transparent or white guardian signature before upload (#%#)', async blank => {
  await birth(minor);
  const upload = vi.spyOn(fileService, 'upload');
  expect((await sign({ guardian: { ...guardian, image: 'data:image/png;base64,' + blank } })).status).toBe(400);
  expect(upload).not.toHaveBeenCalled();
});

it('accepts three 390 KiB PNGs in one request', async () => {
  await birth(minor);
  const large = largePng(390);
  expect((await sign({ image: large, representativeImage: large, guardian: { ...guardian, image: large } })).status).toBe(200);
  expect(await saved()).toHaveLength(3);
});

it('archives all three signatures, protects guardian details and removes old files on adult re-signing', async () => {
  await birth(minor);
  const render = vi.spyOn(pdf, 'renderContractPdf');
  expect((await sign({ guardian })).status).toBe(200);
  const contract = await getContract();
  expect(contract).toMatchObject({ guardianName: guardian.name, guardianPhone: guardian.phone, guardianSignature: expect.any(String) });
  expect(render).toHaveBeenCalledWith(expect.anything(), { member: image, representative: image, guardian });
  const html = pdf.generateContractHtml({ ...render.mock.calls[0]![0].data, signatureDataUri: image, representativeDataUri: image, guardian });
  expect(html.match(/<img class="signature-image"/g)).toHaveLength(3);
  for (const text of ['法定代理人', guardian.name, guardian.phone]) expect(html).toContain(text);
  expect((await api.delete('/api/files/' + contract.guardianSignature)).status).toBe(409);
  const detail = (await (await api.get(path)).json()).data.contract;
  expect(detail).toMatchObject({ guardianName: guardian.name, guardianPhone: guardian.phone });
  expect(detail).not.toHaveProperty('guardianSignature');
  for (const response of [await api.get('/api/contracts'), await api.get('/api/members/' + memberId + '/contracts'),
    await memberAuthRequest('/api/member/contracts')]) {
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain(id);
    expect(text).not.toMatch(/guardian/i);
    expect(text).not.toContain(guardian.name);
  }
  const old = await saved();
  expect(old).toHaveLength(3);
  await birth('1990-01-01');
  expect((await sign()).status).toBe(200);
  expect(await getContract()).toMatchObject({ guardianName: null, guardianPhone: null, guardianSignature: null });
  const current = await saved();
  expect(current).toHaveLength(2);
  for (const file of old) expect(current).not.toContainEqual(file);
});

it('checks the recipient age on a transferred contract', async () => {
  const recipient = randomUUID();
  await db.update(contracts).set({ status: 'ACTIVE' }).where(eq(contracts.id, id));
  await db.update(membershipPlans).set({ allowTransfer: true }).where(eq(membershipPlans.id, TEST_PLAN_ID));
  await db.insert(members).values({ id: recipient, fullName: '未成年受讓人', phone: '0988123456', memberCode: 'MINOR',
    birthday: minor, status: 'ACTIVE', joinDate: today, tenantId, branchId });
  const result = await api.post(path + '/transfer', { toMemberId: recipient });
  expect(result.status).toBe(201);
  const next = (await result.json()).data.contract.id;
  const nextPath = '/api/contracts/' + next;
  const before = (await (await api.get(nextPath)).json()).data.contract;
  const delivery = await api.post(nextPath + '/review-delivery', {});
  expect(delivery.status).toBe(200);
  expect((await delivery.json()).data).toMatchObject({ startDate: before.startDate, endDate: before.endDate, originalEndDate: before.originalEndDate });
  const early = await api.post(nextPath + '/signature', await signatureBody(next, token));
  expect(early.status).toBe(400);
  expect((await early.json()).error).toContain('審閱期未滿');
  await db.update(contracts).set({ reviewDeliveredOn: addDays(today, -4) }).where(eq(contracts.id, next));
  await db.update(contracts).set({ signDate: addDays(today, -7) }).where(eq(contracts.id, next));
  const rejected = await api.post(nextPath + '/signature', await signatureBody(next, token));
  expect(rejected.status).toBe(400);
  expect((await rejected.json()).error).toContain('法定代理人');
  expect(await saved()).toHaveLength(0);
  const signed = await api.post(nextPath + '/signature', await signatureBody(next, token, { guardian }));
  expect(signed.status).toBe(200);
  expect((await signed.json()).data).toMatchObject({ signDate: today, reviewDeliveredOn: addDays(today, -4),
    startDate: before.startDate, endDate: before.endDate });
});

it('logs the PDF failure without database parameters', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  await db.update(contracts).set({ contractPdf: randomUUID() }).where(eq(contracts.id, id));
  vi.spyOn(fileService, 'getContent').mockRejectedValueOnce(new Error('Failed query: sensitive-parameter'));
  const result = await pdf.generateContractPdf(id, tenantId, [branchId]);
  expect(result.success).toBe(false);
  expect(log).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ name: 'Error' }));
  expect(log.mock.calls[0]![1]).not.toBeInstanceOf(Error);
  expect(JSON.stringify(log.mock.calls)).not.toContain('sensitive-parameter');
});

it('leaves no files when rendering fails', async () => {
  await birth(minor);
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(pdf, 'renderContractPdf').mockRejectedValueOnce(new Error('PDF unavailable'));
  expect((await sign({ guardian })).status).toBe(503);
  expect(log).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ message: 'PDF unavailable' }));
  expect(await saved()).toHaveLength(0);
});

it.each(['contract', 'member', 'template', 'branch', 'plan', 'salesperson', 'midnight'])('rolls back files if the signing snapshot becomes stale during upload (%s)', async change => {
  await birth(minor);
  if (change === 'salesperson') {
    await db.update(contracts).set({ salesPersonId: TEST_EMPLOYEE_ID }).where(eq(contracts.id, id));
    await db.update(contractTemplates).set({ body: '{{銷售人員}}' }).where(eq(contractTemplates.tenantId, tenantId));
  }
  vi.spyOn(pdf, 'renderContractPdf').mockImplementationOnce(async () => {
    if (change === 'midnight') vi.spyOn(dates, 'localToday').mockReturnValue(addDays(today, 1));
    await db.transaction(async tx => {
      if (change === 'branch') await tx.update(branches).set({ address: '新地址' }).where(eq(branches.id, branchId));
      if (change === 'plan') await tx.update(membershipPlans).set({ name: '新方案名稱' }).where(eq(membershipPlans.id, TEST_PLAN_ID));
      if (change === 'salesperson') await tx.update(employees).set({ fullName: '新姓名' }).where(eq(employees.id, TEST_EMPLOYEE_ID));
      if (change === 'contract') await tx.update(contracts).set({ notes: '已修改' }).where(eq(contracts.id, id));
      if (change === 'member') await tx.update(members).set({ birthday: '1990-01-01' }).where(eq(members.id, memberId));
      if (change === 'template') {
        await tx.update(contractTemplates).set({ isActive: false }).where(eq(contractTemplates.tenantId, tenantId));
        await tx.insert(contractTemplates).values({ tenantId, planType: 'TIME_BASED', name: '新版', version: 2, body: '新版測試' });
      }
    });
    return Buffer.from('%PDF-test');
  });
  expect((await sign({ guardian })).status).toBe(409);
  expect(await saved()).toHaveLength(0);
  expect((await getContract()).contractPdf).toBeNull();
});

it('rejects incomplete guardian data at the database boundary', async () => {
  await expect(db.update(contracts).set({ guardianName: guardian.name }).where(eq(contracts.id, id)))
    .rejects.toMatchObject({ cause: { code: '23514', constraint_name: 'contracts_guardian_complete' } });
});
