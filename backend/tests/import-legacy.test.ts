import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { auditLogs, branches, connectionString, db, legacyRecords, members, notifications } from '../src/db/index.js';
import { AUDITED_TABLES } from '../src/db/audit-tables.js';
import { formatCsv, parseCsv, ReviewSheets } from '../src/db/legacy/review.js';
import { formatReport, importLegacy } from '../src/db/legacy/run.js';
import { insertRows } from '../src/db/legacy/insert.js';
import { datePart, taipeiDate, utc } from '../src/db/legacy/source.js';
import type { Importer } from '../src/db/legacy/types.js';
import { authRequest, cleanupTestFixtures, createTestFixtures, getAuthToken, TEST_TENANT_B_ID, TEST_TENANT_ID as tenantId } from './helpers.js';
import { createLegacySource, type LegacySourceFixture } from './legacy-source-fixture.js';

let source: LegacySourceFixture, reviewDir: string;
beforeAll(async () => { source = await createLegacySource(); });
beforeEach(async () => {
  await cleanupTestFixtures();
  await createTestFixtures();
  await source.clear();
  reviewDir = join(await mkdtemp(join(tmpdir(), 'legacy-')), 'review');
});
afterAll(async () => { await source.drop(); await cleanupTestFixtures(); });

// Stands in for a real importer: branches become branches, users are only archived.
const demo: Importer = {
  tables: ['Branch', 'User'], targets: ['branches'],
  async run(ctx) {
    const rows = await ctx.source.rows<{ id: string; name: string }>('Branch', ['id', 'name']);
    const confirmed = ctx.review.sheet('demo.csv', ['name', 'suggested_code', 'confirmed_code'],
      rows.map(row => ({ table: 'Branch', key: row.id, cells: { name: row.name, suggested_code: 'S1' } })));
    const created = rows.map(row => ({ table: 'Branch', key: row.id, values: { id: randomUUID(), tenantId: ctx.tenantId, name: row.name, code: confirmed('Branch', row.id, 'code') || 'NONE' } }));
    await insertRows(ctx, branches, created);
    for (const { key, values } of created) ctx.record({ table: 'Branch', key, disposition: 'IMPORTED', targetTable: 'branches', targetId: values.id, data: { name: values.name } });
    for (const user of await ctx.source.rows<{ id: string }>('User', ['id'])) ctx.record({ table: 'User', key: user.id, disposition: 'ARCHIVED', data: {} });
  },
};
const run = (options: Partial<Parameters<typeof importLegacy>[0]> = {}) => importLegacy({
  sourceUrl: source.url, tenantId, sourceSystem: 'old', cutover: '2027-01-01', commit: false, reviewDir, importers: [demo], ...options,
});
const records = (tenant = tenantId) => db.select().from(legacyRecords).where(eq(legacyRecords.tenantId, tenant));
async function counts() {
  const [row] = await db.execute(sql`select (select count(*) from branches) as branches, (select count(*) from employees) as employees,
    (select count(*) from members) as members, (select count(*) from legacy_records) as records, (select count(*) from audit_logs) as audit`);
  return row;
}
async function enabledAuditTriggers() {
  const [row] = await db.execute<{ n: number }>(sql`select count(*)::int as n from pg_trigger where tgname in ('audit_change', 'audit_truncate') and tgenabled = 'O'`);
  return row!.n;
}
const ALL_TRIGGERS = Object.keys(AUDITED_TABLES).length * 2;
const mode = async (path: string) => ((await stat(path)).mode & 0o777).toString(8);

it('leaves no row behind on a dry run but writes the sheets and the report', async () => {
  await source.insert('Branch', { id: 'b1', name: '虛構一店' });
  const before = await counts();
  const report = await run();
  expect(report).toMatchObject({ committed: false, reasons: [], tables: { Branch: { source: 1, IMPORTED: 1, ARCHIVED: 0, REVIEW: 0, EXCLUDED: 0 } } });
  expect(await counts()).toEqual(before);
  expect(await enabledAuditTriggers()).toBe(ALL_TRIGGERS);
  expect((await readdir(reviewDir)).sort()).toEqual(['demo.csv', 'report.txt']);
  expect(await readFile(join(reviewDir, 'report.txt'), 'utf8')).toBe(formatReport(report));
  expect([await mode(reviewDir), await mode(join(reviewDir, 'demo.csv')), await mode(join(reviewDir, 'report.txt'))]).toEqual(['700', '600', '600']);
});

it('commits once, traces every row and records one audit event for the batch', async () => {
  // The same ID in two source tables stays two traces.
  await source.insert('Branch', { id: 'same', name: '虛構一店' });
  await source.insert('User', { id: 'same', name: '虛構職員' });
  const other = await db.select().from(branches).where(eq(branches.tenantId, TEST_TENANT_B_ID));
  const [{ n: noticesBefore }] = await db.select({ n: sql<number>`count(*)::int` }).from(notifications);
  const auditBefore = await db.select({ id: auditLogs.id }).from(auditLogs);
  const report = await run({ commit: true });
  expect(report).toMatchObject({ committed: true, reasons: [] });

  const [branch] = await db.select().from(branches).where(and(eq(branches.tenantId, tenantId), eq(branches.name, '虛構一店')));
  const rows = await records();
  expect(rows).toHaveLength(2);
  expect(rows.find(r => r.sourceTable === 'Branch')).toMatchObject({ sourceSystem: 'old', sourceKey: 'same', targetTable: 'branches', targetId: branch!.id, disposition: 'IMPORTED', batchId: report.batchId, data: { name: '虛構一店' } });
  expect(rows.find(r => r.sourceTable === 'User')).toMatchObject({ sourceKey: 'same', targetTable: null, targetId: null, disposition: 'ARCHIVED' });

  const old = new Set(auditBefore.map(r => r.id));
  const audit = (await db.select().from(auditLogs)).filter(r => !old.has(r.id));
  expect(audit).toMatchObject([{ action: 'import', resourceType: 'legacy_records', tenantId, actorType: 'system',
    metadata: { batchId: report.batchId, sourceSystem: 'old', tables: { Branch: { source: 1, IMPORTED: 1 } } } }]);
  expect(JSON.stringify(audit)).not.toContain('虛構');
  expect(await enabledAuditTriggers()).toBe(ALL_TRIGGERS);
  expect(await db.select().from(branches).where(eq(branches.tenantId, TEST_TENANT_B_ID))).toEqual(other);
  expect(await records(TEST_TENANT_B_ID)).toEqual([]);
  expect(await db.select({ n: sql<number>`count(*)::int` }).from(notifications)).toEqual([{ n: noticesBefore }]);

  const after = await counts();
  const again = await run({ commit: true });
  expect(again).toMatchObject({ committed: false, reasons: [expect.stringContaining('已匯入過')] });
  expect(await counts()).toEqual(after);
});

it('shows the batch in the operation log and never offers to revert it', async () => {
  await source.insert('Branch', { id: 'b1', name: '虛構一店' });
  await run({ commit: true });
  const token = await getAuthToken();
  const list = await (await authRequest('/api/audit-logs?action=import', { token })).json();
  // The log is immutable: earlier tests left their batches further down.
  expect(list.data[0]).toMatchObject({ actor: { type: 'system', name: 'import:legacy' }, counts: [{ type: 'legacy_records', action: 'import', count: 1 }], reverted: false });
  const path = '/api/audit-logs/operations/' + list.data[0].operationId;
  const reason = '整批匯入無法從操作紀錄還原';
  expect((await (await authRequest(path, { token })).json()).revert).toEqual({ revertible: false, mode: null, reason, effects: [], conflicts: [] });
  const response = await authRequest(path + '/revert', { token, method: 'POST', body: JSON.stringify({ reason: '訂正' }) });
  expect([response.status, await response.json()]).toEqual([400, { error: reason }]);
  expect(await records()).toHaveLength(1);
});

it('rolls everything back when an importer fails halfway, without leaking values', async () => {
  await source.insert('Branch', { id: 'b1', name: '虛構一店' });
  const before = await counts();
  const MARKER = 'SECRET-MARKER';
  const failing = (fail: Importer['run']): Importer => ({ tables: ['User'], targets: ['employees'], run: fail });
  const branchesOnly: Importer = { ...demo, tables: ['Branch'] };
  const attempts: [Importer['run'], string][] = [
    [async ctx => { ctx.at('User', 'u1'); throw new Error(MARKER, { cause: new Error(MARKER) }); }, '未預期的錯誤（User:u1）'],
    // Driver errors carry the row in detail, parameters and query.
    [ctx => insertRows(ctx, branches, ['u1', 'u2'].map(key => ({ table: 'User', key, values: { name: MARKER, code: key === 'u2' ? MARKER.repeat(9) : 'ok', tenantId } }))), '錯誤代碼 22001（User:u2）'],
    [ctx => insertRows(ctx, members, [{ table: 'User', key: 'u3', values: { memberCode: 'M000001', fullName: MARKER, phone: '', branchId: randomUUID(), joinDate: '2026-01-01', tenantId } }]),
      '錯誤代碼 23505 members members_member_code_unique（User:u3）'],
  ];
  for (const [fail, message] of attempts) {
    const error = await run({ commit: true, importers: [branchesOnly, failing(fail)] }).then(() => null, (e: unknown) => e as Error);
    expect(error?.message).toBe(message);
    expect(inspect(error, { depth: 9, showHidden: true })).not.toContain(MARKER);
    expect(await counts()).toEqual(before);
    expect(await enabledAuditTriggers()).toBe(ALL_TRIGGERS);
  }
});

it('lets only one of two simultaneous imports commit', async () => {
  await source.insert('Branch', { id: 'b1', name: '虛構一店' });
  const reports = await Promise.all([run({ commit: true }), run({ commit: true })]);
  expect(reports.map(r => r.committed).sort()).toEqual([false, true]);
  expect(await records()).toHaveLength(1);
});

it('refuses a commit while any source table with rows has no importer', async () => {
  await source.insert('Branch', { id: 'b1', name: '虛構一店' });
  expect((await run()).reasons).toEqual([]);
  await source.insert('Purchase', { id: 'p1', sessionCount: 1, customerId: 'c1' });
  await source.insert('ContractTemplate', { id: 't1', name: '虛構範本', content: '虛構' });
  await source.insert('CourseDictionary', { id: 'd1', name: '虛構課程' });
  await source.sql`create table "Unknown" as select 1 as id`;
  try {
    const before = await counts();
    // Reading a table does not make it supported.
    const reading: Importer = { ...demo, async run(ctx) { await ctx.source.rows('CourseDictionary', ['id']); await demo.run(ctx); } };
    const report = await run({ commit: true, importers: [reading] });
    expect(report.committed).toBe(false);
    expect(report.reasons).toEqual(['ContractTemplate', 'CourseDictionary', 'Purchase', 'Unknown'].map(table => `來源表 ${table} 有 1 筆資料，但尚未支援匯入`));
    expect(await counts()).toEqual(before);
  } finally { await source.sql`drop table "Unknown"`; }
});

it('looks only at the source schema, not at others in the same database', async () => {
  await source.sql`create schema neon_auth`;
  try {
    await source.sql`create table neon_auth."user" as select 1 as id`;
    await source.insert('Branch', { id: 'b1', name: '虛構一店' });
    const report = await run({ commit: true });
    expect(report).toMatchObject({ committed: true, reasons: [] });
    expect(Object.keys(report.tables).sort()).toEqual(['Branch', 'User']);
  } finally { await source.sql`drop schema neon_auth cascade`; }
});

it('lists every reason at once', async () => {
  await source.insert('Branch', { id: 'b1', name: '虛構一店' }, { id: 'b2', name: '虛構二店' });
  await source.insert('Purchase', { id: 'p1', sessionCount: 1, customerId: 'c1' });
  const forgetful: Importer = { ...demo, async run(ctx) {
    ctx.record({ table: 'Branch', key: 'b1', disposition: 'EXCLUDED', data: {} });
    ctx.refuse('核對表未填');
  } };
  const report = await run({ commit: true, cutover: '2027-01-15', importers: [forgetful] });
  expect(report).toMatchObject({ committed: false, reasons: ['切換日必須是每月 1 日', '核對表未填',
    'Branch 對帳不符：來源 2 筆，處理 1 筆', '來源表 Purchase 有 1 筆資料，但尚未支援匯入'] });
});

it('refuses the target itself, an unknown gym and an incomplete source', async () => {
  const before = await counts();
  const target = new URL(connectionString);
  // Another spelling of the same address.
  target.hostname = '127.0.0.1';
  expect((await run({ commit: true, sourceUrl: target.href })).reasons).toEqual(['來源與目標是同一個資料庫']);
  expect((await run({ commit: true, tenantId: randomUUID() })).reasons).toEqual(['找不到指定的場館']);
  expect((await run({ commit: true, importers: [{ ...demo, tables: ['Branch', 'Missing'] }] })).reasons).toEqual(['來源缺少資料表 Missing']);
  await expect(run({ cutover: '2027-02-30' })).rejects.toThrow('參數錯誤：cutover');
  await expect(run({ tenantId: 'x', sourceSystem: '' })).rejects.toThrow('參數錯誤：tenantId、sourceSystem');
  expect(await counts()).toEqual(before);
});

it('cannot write to the source', async () => {
  await expect(run({ importers: [{ tables: ['Branch'], targets: [], run: async ctx => { await ctx.source.sql`delete from "Branch"`; } }] }))
    .rejects.toThrow('錯誤代碼 25006');
});

it('reads source times as UTC whatever the machine zone is', async () => {
  const zone = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    expect(new Date('2026-01-01T00:00:00').getTimezoneOffset()).toBe(300);
    await source.insert('User', { id: 'u1', createdAt: '2026-01-01 16:30:00.5', googleTokenExpiry: '1990-05-06 23:59:59.999' });
    let row!: { createdAt: string; googleTokenExpiry: string };
    await run({ importers: [{ tables: ['User'], targets: [], async run(ctx) {
      [row] = await ctx.source.rows<typeof row>('User', ['createdAt', 'googleTokenExpiry']) as [typeof row];
    } }] });
    expect(utc(row.createdAt).toISOString()).toBe('2026-01-01T16:30:00.500Z');
    expect(taipeiDate(row.createdAt)).toBe('2026-01-02');
    expect(datePart(row.googleTokenExpiry)).toBe('1990-05-06');
  } finally {
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  }
});

it('round-trips CSV cells and defuses formulas', () => {
  const rows = [['a', 'b'], ['=1+1', '+886'], ['-5', '@x'], ['\tx', '\rx'], ["'=1", "'plain"], ['a,"b"\r\nc', ''], ['虛構', ' 空白 ']];
  const text = formatCsv(rows);
  expect(text.startsWith('\uFEFFa,b\r\n')).toBe(true);
  expect(text).toContain("'=1+1,'+886\r\n");
  expect(parseCsv(text)).toEqual(rows);
  expect(parseCsv('a,b\n1,\n\n"x\ny",2')).toEqual([['a', 'b'], ['1', ''], ['x\ny', '2']]);
  for (const broken of ['a,"b', 'a,"b"c']) expect(() => parseCsv(broken)).toThrow();
});

it('keeps answers across runs, uses only confirmed columns and tightens permissions', async () => {
  await source.insert('Branch', { id: 'b1', name: '虛構一店' }, { id: 'b2', name: '虛構二店' });
  await run();
  const file = join(reviewDir, 'demo.csv');
  const sheet = parseCsv(await readFile(file, 'utf8'));
  expect(sheet).toEqual([['source_table', 'source_key', 'name', 'suggested_code', 'confirmed_code'],
    ['Branch', 'b1', '虛構一店', 'S1', ''], ['Branch', 'b2', '虛構二店', 'S1', '']]);
  // As Excel saves it: another row order, an added column, LF line ends.
  await writeFile(file, '\uFEFFsource_table,source_key,name,suggested_code,confirmed_code,備註\nBranch,b2,改掉的店名,X9,TWO,虛構備註\nBranch,gone,舊列,,KEEP,\nBranch,b1,,,,\n');
  await chmod(file, 0o644);
  await chmod(reviewDir, 0o755);
  const report = await run({ commit: true });
  expect(report).toMatchObject({ committed: true, notes: ['demo.csv 有 1 列已填寫，但來源沒有對應資料'] });
  expect(parseCsv(await readFile(file, 'utf8'))).toEqual([['source_table', 'source_key', 'name', 'suggested_code', 'confirmed_code', '備註'],
    ['Branch', 'b1', '虛構一店', 'S1', '', ''], ['Branch', 'b2', '虛構二店', 'S1', 'TWO', '虛構備註'], ['Branch', 'gone', '舊列', '', 'KEEP', '']]);
  expect([await mode(reviewDir), await mode(file)]).toEqual(['700', '600']);
  const created = await db.select({ name: branches.name, code: branches.code }).from(branches).where(and(eq(branches.tenantId, tenantId), inArray(branches.name, ['虛構一店', '虛構二店']))).orderBy(branches.code);
  expect(created).toEqual([{ name: '虛構一店', code: 'NONE' }, { name: '虛構二店', code: 'TWO' }]);
});

it('never overwrites a sheet it cannot read or that changed during the run', async () => {
  await source.insert('Branch', { id: 'b1', name: '虛構一店' });
  await run();
  const file = join(reviewDir, 'demo.csv');
  const header = 'source_table,source_key,confirmed_code\n';
  for (const content of [Buffer.from([0xa4, 0xa4, 0x2c]), Buffer.from(header + 'Branch,"b1'), Buffer.from('key,confirmed_code\nb1,A\n'), Buffer.from(header + 'Branch,b1,A\nBranch,b1,B\n')]) {
    await writeFile(file, content);
    expect((await run({ commit: true })).reasons).toEqual([expect.stringMatching(/^demo\.csv /)]);
    expect(await readFile(file)).toEqual(content);
  }
  await writeFile(file, header + 'Branch,b1,A\n');
  const reasons: string[] = [];
  const review = new ReviewSheets(reviewDir, reason => reasons.push(reason), () => {});
  review.sheet('demo.csv', ['confirmed_code'], [{ table: 'Branch', key: 'b1', cells: {} }]);
  await writeFile(file, header + 'Branch,b1,LATER\n');
  review.save();
  expect(reasons).toEqual(['demo.csv 在執行期間被修改，請重新執行']);
  expect(await readFile(file, 'utf8')).toBe(header + 'Branch,b1,LATER\n');
  await rm(reviewDir, { recursive: true });
});

it('explains itself on the command line without echoing values', () => {
  const cli = (args: string[], env: Record<string, string> = {}) => spawnSync('bun', ['run', '--silent', 'import:legacy', '--', ...args],
    { encoding: 'utf8', env: { ...process.env, DATABASE_URL: connectionString, LEGACY_DATABASE_URL: '', PERSONAL_DATA_KEY: '', ...env } });
  const args = ['--tenant', tenantId, '--source-system', 'old', '--cutover', '2027-01-01'];
  const usage = cli([]);
  expect([usage.status, usage.stdout]).toEqual([1, '']);
  expect(usage.stderr).toContain('--tenant');
  expect(cli(args).stderr).toContain('LEGACY_DATABASE_URL');
  expect(cli([...args, '--commit'], { LEGACY_DATABASE_URL: source.url }).stderr).toContain('PERSONAL_DATA_KEY');
  const unreachable = cli(args, { LEGACY_DATABASE_URL: 'postgresql://someone:SECRET-MARKER@127.0.0.1:1/old' });
  expect([unreachable.status, unreachable.stderr.trim()]).toEqual([1, '匯入失敗：錯誤代碼 ECONNREFUSED']);
  expect(unreachable.stdout + usage.stderr).not.toContain('SECRET-MARKER');
}, 60000);
