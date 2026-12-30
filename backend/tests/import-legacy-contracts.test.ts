import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { auditLogs, contracts, db, jobTitles, legacyContractDocuments, legacyRecords } from '../src/db/index.js';
import { formatReport, importLegacy } from '../src/db/legacy/run.js';
import { readTerm, titleSessions } from '../src/db/legacy/wording.js';
import { decryptField } from '../src/services/personal-data.js';
import { authRequest, cleanupTestFixtures, createTestFixtures, getAuthToken, TEST_TENANT_ID as tenantId } from './helpers.js';
import { createLegacySource, fillSheet, sheetRows, type LegacySourceFixture } from './legacy-source-fixture.js';

// An encryption that cannot be undone, or not to the same text.
const damage = vi.hoisted(() => ({ field: '', mode: '' }));
vi.mock('../src/services/personal-data.js', async original => {
  const real = await original<typeof import('../src/services/personal-data.js')>();
  return { ...real, encryptField: (context: string, value: string) => !damage.field || !context.startsWith('legacy_contract_documents.' + damage.field) ? real.encryptField(context, value)
    : damage.mode === 'key' ? real.encryptField(context + 'x', value) : real.encryptField(context, value + ' ') };
});

let source: LegacySourceFixture, reviewDir: string;
beforeAll(async () => { source = await createLegacySource(); });
beforeEach(async () => {
  damage.field = '';
  await cleanupTestFixtures();
  await createTestFixtures();
  await source.clear();
  reviewDir = await mkdtemp(join(tmpdir(), 'legacy-'));
  await db.insert(jobTitles).values({ name: '教練', code: 'COACH', tenantId });
  await source.insert('Branch', { id: 'b1', name: 'Test Branch' });
  for (const id of ['c1', 'c2']) {
    await source.insert('Customer', { id, name: '虛構學員' + id, phoneNumber: '091100010' + id[1] });
    await source.insert('_BranchToCustomer', { A: 'b1', B: id });
  }
  await run();
  fillSheet(reviewDir, 'branches.csv', { 'Branch:b1': { confirmed_branch: 'TST001' } });
});
afterAll(async () => { await source.drop(); await cleanupTestFixtures(); });

const run = (commit = false) => importLegacy({ sourceUrl: source.url, tenantId, sourceSystem: 'old', cutover: '2027-01-01', commit, reviewDir });
// Kangxi radicals (⽇, ⾄) and full-width digits, as the originals have them. The neighbours have periods of their own.
const BEFORE = '■  一、信託：本公司自 2020 年 1 月 1 日至 2020 年 12 月 31 日，履約保證 99 堂。\n';
const AFTER = '\n■  二、價金保管：自 2030 年 1 月 1 日至 2030 年 12 月 31 日。含所贈與服務堂數 2 堂。專項服務，自 2031 年 1 月 1 日至 2031 年 2 月 1 日另計。';
const text = (count: number | string, start = '2026 年 3 月 1 ⽇', end = '2026 年 5 月 ２4 ⽇') => `${BEFORE}■  一、專項服務，堂數與期限： ${count} 堂，自 ${start}⾄ ${end}。${AFTER}`;
const BLANK = '     年    月    日';
const STROKES = '[[{"x":-12.5,"y":3},{"x":4,"y":-0.25}], [{"x":1,"y":1}]]';
const contract = (id: string, contentSnapshot: string, values: Record<string, unknown> = {}) => source.insert('Contract', { id, title: '教練課合約 - 虛構標題 - 12堂', contentSnapshot, signatureData: STROKES,
  signedAt: '2026-02-28 17:00:00', createdAt: '2026-02-28 17:00:01', updatedAt: '2026-03-05 01:00:00', customerId: 'c1', ...values });
const pack = (id: string, values: Record<string, unknown> = {}) => source.insert('Package', { id, customerId: 'c1', totalPrice: 100, totalSessions: 12, remainingSessions: 0, singleSessionValue: 10,
  packageType: '小班（一對二）', status: 'Depleted', purchaseDate: '2026-03-01 03:00:00', ...values });
const recordOf = async (table: string, key: string) => (await db.select().from(legacyRecords).where(and(eq(legacyRecords.tenantId, tenantId), eq(legacyRecords.sourceTable, table), eq(legacyRecords.sourceKey, key))))[0]!;
const documentOf = async (key: string) => (await db.select().from(legacyContractDocuments).where(eq(legacyContractDocuments.id, (await recordOf('Contract', key)).targetId!)))[0]!;
const contractOf = async (key: string) => (await db.select().from(contracts).where(eq(contracts.id, (await recordOf('Package', key)).targetId!)))[0]!;

it('reads only the sentence that sells the sessions', () => {
  expect(readTerm(text(12))).toEqual({ sessions: 12, start: '2026-03-01', end: '2026-05-24', complete: true });
  expect(readTerm(text('      '))).toEqual({ sessions: undefined, start: '2026-03-01', end: '2026-05-24', complete: false });
  expect(readTerm(text('      ', undefined, BLANK))).toMatchObject({ sessions: undefined, end: undefined, complete: false });
  expect(readTerm(text(12, undefined, '2026 年 2 月 30 日'))).toMatchObject({ sessions: 12, end: undefined, complete: false });
  expect(readTerm(text(12, undefined, '2026 年 2 月 28 日')).complete).toBe(false);
  expect(readTerm(BEFORE + AFTER)).toMatchObject({ sessions: undefined, start: undefined, end: undefined, complete: false });
  // Two such sentences: nothing says which one counts.
  expect(readTerm(text(12) + text(10)).complete).toBe(false);
  expect(['教練課合約 - 虛構 - 12堂', '教練課合約 - 虛構 - １2 堂 ', '虛構'].map(titleSessions)).toEqual(['12', '12', '']);
});

it('stores contracts word for word, encrypted, and shows them to a manager', async () => {
  await source.insert('User', { id: 'u1', name: '虛構教練', email: 'coach@old.test' });
  // More than one batch, each with its own text.
  for (let i = 10; i < 32; i++) await contract('k' + i, text(12) + i, { coachId: 'u1' });
  await run();
  fillSheet(reviewDir, 'staff.csv', { 'User:u1': { confirmed_main_branch: 'Test Branch', confirmed_job_title: 'COACH', confirmed_role: 'coach', confirmed_employment_type: 'FULL_TIME', confirmed_hire_date: '2025-01-01' } });
  const report = await run(true);
  expect(report).toMatchObject({ committed: true, reasons: [], tables: { Contract: { source: 22, IMPORTED: 22 } } });
  for (const i of [10, 31]) {
    const row = await documentOf('k' + i);
    expect(row).toMatchObject({ title: '教練課合約 - 虛構標題 - 12堂', contractId: null, linkReason: null, signedAt: new Date('2026-02-28T17:00:00Z'), createdAt: new Date('2026-02-28T17:00:01Z'), updatedAt: new Date('2026-03-05T01:00:00Z') });
    expect(row.coachEmployeeId).not.toBeNull();
    expect(decryptField('legacy_contract_documents.content:' + row.id, row.content)).toBe(text(12) + i);
    expect(decryptField('legacy_contract_documents.signature:' + row.id, row.signature)).toBe(STROKES);
  }
  const { id, memberId } = await documentOf('k10');
  const shown = await (await authRequest(`/api/members/${memberId}/legacy-contracts/${id}`, { token: await getAuthToken() })).json();
  expect(shown.data).toMatchObject({ content: text(12) + 10, signature: JSON.parse(STROKES), coachName: '虛構教練', linked: false });

  const traces = [JSON.stringify(await db.select().from(legacyRecords).where(eq(legacyRecords.tenantId, tenantId))), formatReport(report),
    JSON.stringify((await db.select().from(auditLogs).where(and(eq(auditLogs.tenantId, tenantId), eq(auditLogs.action, 'import'))))),
    ...await Promise.all((await readdir(reviewDir)).map(file => readFile(join(reviewDir, file), 'utf8')))].join('\n');
  expect(traces).not.toMatch(/虛構標題|專項|信託|-12\.5/);
});

it('suggests a package only when both sides have one candidate', async () => {
  await pack('p1');
  // Two days before the signing in Taipei; three days is too far.
  await pack('p2', { totalSessions: 20, purchaseDate: '2026-02-26 16:00:00' });
  await pack('p3', { totalSessions: 30, purchaseDate: '2026-02-26 15:59:00' });
  for (const id of ['p4', 'p5']) await pack(id, { totalSessions: 40 });
  await pack('p6', { totalSessions: 50 });
  await pack('p7', { customerId: 'c2', totalSessions: 60 });
  await contract('k1', text(12));
  for (const [id, count] of [['k2', 20], ['k3', 30], ['k4', 40], ['k5', 50], ['k6', 50], ['k7', 60], ['k8', '   ']] as const) await contract(id, text(count));
  await contract('k9', text(14), { packageId: 'p1' });
  const report = await run(true);
  // Nothing was confirmed, so nothing is linked, and that does not block.
  expect(report).toMatchObject({ committed: true, reasons: [] });
  expect(report.notes).toContain('來源已指定套票，仍須在 contract-links.csv 確認（1 筆）：Contract:k9');
  const sheet = sheetRows(reviewDir, 'contract-links.csv');
  expect(Object.values(sheet).map(row => row.suggested_package)).toEqual(['p1', 'p2', '', '', '', '', '', '', '']);
  expect(sheet['Contract:k1']).toMatchObject({ name: '虛構學員c1', signed_on: '2026-03-01', sessions: '12', title_sessions: '12', packages: expect.stringContaining('p1 小班(一對二) 2026-03-01 12堂; ') });
  expect((await documentOf('k1')).contractId).toBeNull();
  // A week per session, not the date in the unconfirmed contract.
  expect((await contractOf('p2')).originalEndDate).toBe('2026-07-17');
});

it('takes the end date of a confirmed contract, and refuses doubtful links', async () => {
  await pack('p1');
  await pack('p2', { customerId: 'c2' });
  await contract('k1', text(12, undefined, '2026 年 9 月 9 日'));
  await contract('k2', text(12, undefined, '2026 年 9 月 10 日'));
  await contract('k3', text('  ', undefined, BLANK));
  await run();
  const link = (answers: Record<string, string>) => fillSheet(reviewDir, 'contract-links.csv', Object.fromEntries(Object.entries(answers).map(([key, value]) => ['Contract:' + key, { confirmed_package: value }])));
  const wrong = (key: string, why: string) => `contract-links.csv Contract:${key} confirmed_package：${why}`;
  const ends = (why: string) => 'contract-terms.csv Contract:k3 confirmed_end_date：' + why;
  link({ k1: 'p2', k2: 'p9' });
  expect((await run(true)).reasons).toEqual([wrong('k1', '是另一位學員的套票'), wrong('k2', '沒有這張套票')]);
  link({ k1: 'p1', k2: 'p1' });
  expect((await run(true)).reasons).toEqual(['Contract:k1、Contract:k2 連結同一張套票，但期限不同']);
  link({ k2: '', k3: 'p1' });
  expect((await run(true)).reasons).toEqual([ends('已連結套票，必須填寫')]);
  expect(Object.keys(sheetRows(reviewDir, 'contract-terms.csv'))).toEqual(['Contract:k3']);
  const end = (value: string) => fillSheet(reviewDir, 'contract-terms.csv', { 'Contract:k3': { confirmed_end_date: value } });
  end('2026-02-30');
  expect((await run(true)).reasons).toEqual([ends('不是有效日期')]);
  link({ k1: '' });
  end('2026/2/1');
  expect((await run(true)).reasons).toEqual(['Package:p1 連結的歷史合約期限早於購買日']);
  link({ k1: 'p1' });
  end('2026/9/9');
  expect(await run(true)).toMatchObject({ committed: true, reasons: [] });
  const target = await contractOf('p1');
  expect(target).toMatchObject({ originalEndDate: '2026-09-09', endDate: '2026-09-09' });
  for (const key of ['k1', 'k3']) expect(await documentOf(key)).toMatchObject({ contractId: target.id, linkReason: '匯入舊資料時，由店長在核對表確認' });
  expect((await documentOf('k2')).contractId).toBeNull();
  expect((await contractOf('p2')).originalEndDate).toBe('2026-05-24');
});

it('lets the confirmed contract decide the end date of an active package', async () => {
  // A week per session would end p1 after the cutover and p2 before it; their contracts say the opposite.
  await pack('p1', { status: 'Active', remainingSessions: 5, purchaseDate: '2026-12-01 03:00:00' });
  await pack('p2', { status: 'Active', remainingSessions: 7, customerId: 'c2' });
  await contract('k1', text(12, '2026 年 12 月 1 日', '2026 年 12 月 31 日'));
  await contract('k2', text(12, undefined, '2027 年 1 月 1 日'), { customerId: 'c2' });
  await run();
  fillSheet(reviewDir, 'contract-links.csv', { 'Contract:k1': { confirmed_package: 'p1' }, 'Contract:k2': { confirmed_package: 'p2' } });
  const report = await run(true);
  expect(report).toMatchObject({ committed: true, reasons: [] });
  expect(report.notes).toContain('使用中但期限已過的套票，剩餘共 5 堂（1 筆）：Package:p1');
  expect(await contractOf('p1')).toMatchObject({ status: 'ACTIVE', remainingCounts: 5, originalEndDate: '2026-12-31', endDate: '2026-12-31' });
  expect(await contractOf('p2')).toMatchObject({ status: 'ACTIVE', remainingCounts: 7, originalEndDate: '2027-01-01', endDate: '2027-01-01' });
});

it.each([['content', 'key'], ['content', 'text'], ['signature', 'key'], ['signature', 'text']])('imports nothing when a contract cannot be read back (%s, %s)', async (field, mode) => {
  await pack('p1');
  await contract('k1', text(12));
  Object.assign(damage, { field, mode });
  await expect(run(true)).rejects.toThrow(/^Contract:k1 加密後與來源不符$/);
  expect(await db.select().from(legacyContractDocuments).where(eq(legacyContractDocuments.tenantId, tenantId))).toEqual([]);
  expect(await db.select().from(legacyRecords).where(eq(legacyRecords.tenantId, tenantId))).toEqual([]);
});

it('holds back contracts that would be misleading', async () => {
  await contract('k1', text(12), { status: 'DRAFT' });
  await contract('k2', text(12), { signatureData: '' });
  await contract('k3', text(12), { title: '虛'.repeat(256) });
  await contract('k4', text(12), { customerId: 'nobody' });
  const report = await run(true);
  expect(report).toMatchObject({ committed: false, tables: { Contract: { source: 4, REVIEW: 4 } } });
  expect(report.reasons).toEqual(['Contract:k1 的狀態不是已簽署', 'Contract:k2 沒有內文或簽名', 'Contract:k3 的標題過長', '歷史合約的會員沒有匯入：Contract:k4']);
});
