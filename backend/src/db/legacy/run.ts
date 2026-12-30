import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { recordAuditEvent, runAsSystem } from '../../services/audit-context.js';
import type { DbTransaction } from '../../services/contract-payment.js';
import { nextEmployeeCode } from '../../services/employee-code.js';
import { nextMemberCode } from '../../services/member-code.js';
import { isIsoDate } from '../../utils/report-dates.js';
import { db, LEGACY_DISPOSITION, legacyRecords, tenants } from '../index.js';
import { insertRows } from './insert.js';
import { members } from './members.js';
import { nextOldContractNumber, packages } from './packages.js';
import { people } from './people.js';
import { ReviewSheets } from './review.js';
import { withLegacySource, type LegacySource } from './source.js';
import type { Disposition, Importer, ImportContext, LegacyRow } from './types.js';

export const IMPORTERS: Importer[] = [people, members, packages];

const parameters = z.object({
  tenantId: z.uuid(),
  sourceSystem: z.string().trim().min(1).max(50),
  cutover: z.string().refine(isIsoDate),
});

type Tally = { source: number } & Record<Disposition, number>;
export type ImportReport = { batchId: string; committed: boolean; reasons: string[]; notes: string[]; tables: Record<string, Tally> };

/** The only errors that leave the importer: driver and unexpected errors carry row values, these do not. */
export class LegacyImportError extends Error {}
class RolledBack extends Error {}

function safeError(error: unknown, at: string) {
  if (error instanceof LegacyImportError) return error;
  const where = at && `（${at}）`;
  for (let e = error as { code?: unknown; table_name?: string; constraint_name?: string; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
    if (typeof e.code === 'string') return new LegacyImportError(['錯誤代碼', e.code, e.table_name, e.constraint_name].filter(Boolean).join(' ') + where);
  }
  return new LegacyImportError('未預期的錯誤' + where);
}

/** Two addresses can lead to one database, so ask the databases: a lock held in one is visible only there. */
async function isSameDatabase(source: LegacySource, tx: DbTransaction) {
  const key = randomBytes(8).readBigInt64BE().toString();
  const [held] = await source.sql<{ schema: string }[]>`select pg_advisory_xact_lock(${key}::bigint)::text, current_schema() as schema`;
  const [target] = await tx.execute<{ free: boolean; schema: string }>(sql`select pg_try_advisory_xact_lock(${key}::bigint) as free, current_schema() as schema`);
  return !target!.free && target!.schema === held!.schema;
}

/**
 * Runs every importer in one transaction. A dry run, or a commit with any reason against it, ends by rolling back;
 * until then both do exactly the same work, so the sheets and the report never depend on the mode.
 */
export async function importLegacy(options: {
  sourceUrl: string; tenantId: string; sourceSystem: string; cutover: string; commit: boolean; reviewDir: string; importers?: Importer[];
}): Promise<ImportReport> {
  const parsed = parameters.safeParse(options);
  if (!parsed.success) throw new LegacyImportError('參數錯誤：' + parsed.error.issues.map(issue => issue.path.join('.')).join('、'));
  const { tenantId, sourceSystem, cutover } = parsed.data;
  const importers = options.importers ?? IMPORTERS;
  const report: ImportReport = { batchId: randomUUID(), committed: false, reasons: [], notes: [], tables: {} };
  const refuse = (reason: string) => { report.reasons.push(reason); };
  const note = (message: string, keys?: string[]) => {
    if (!keys) report.notes.push(message);
    else if (keys.length) report.notes.push(`${message}（${keys.length} 筆）：${keys.join('、')}`);
  };
  let at = '';
  try {
    const review = new ReviewSheets(options.reviewDir, refuse, note);
    if (!cutover.endsWith('-01')) refuse('切換日必須是每月 1 日');
    await withLegacySource(options.sourceUrl, source => runAsSystem('import:legacy', async () => {
      try {
        await db.transaction(async tx => {
          await importAll({ tx, source, tenantId, sourceSystem, cutover, importers, review, report, refuse, note, setAt: value => { at = value; } });
          if (!options.commit || report.reasons.length) throw new RolledBack();
        });
        report.committed = true;
      } catch (error) {
        if (!(error instanceof RolledBack)) throw error;
      }
    }));
    review.write('report.txt', formatReport(report));
  } catch (error) {
    // The data is in: a failure to close the source or save the report must not read as a failed import.
    if (!report.committed) throw safeError(error, at);
    note('正式匯入已完成，但收尾時發生錯誤，report.txt 可能沒有更新');
  }
  return report;
}

async function importAll({ tx, source, tenantId, sourceSystem, cutover, importers, review, report, refuse, note, setAt }: {
  tx: DbTransaction; source: LegacySource; tenantId: string; sourceSystem: string; cutover: string; importers: Importer[]; review: ReviewSheets;
  report: ImportReport; refuse: ImportContext['refuse']; note: ImportContext['note']; setAt: (at: string) => void;
}) {
  // Without these there is nothing meaningful to try.
  const stop = (reason: string): never => { refuse(reason); throw new RolledBack(); };
  if (await isSameDatabase(source, tx)) stop('來源與目標是同一個資料庫');
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('legacy-import'), hashtext(${tenantId}))`);
  await tx.execute(sql`set local lock_timeout = '5s'`);
  const [tenant] = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId));
  if (!tenant) stop('找不到指定的場館');
  const [imported] = await tx.select({ id: legacyRecords.id }).from(legacyRecords)
    .where(and(eq(legacyRecords.tenantId, tenantId), eq(legacyRecords.sourceSystem, sourceSystem))).limit(1);
  if (imported) stop('這個來源已匯入過，不可重複匯入');
  const supported = new Set(importers.flatMap(importer => importer.tables));
  const missing = [...supported].filter(table => !source.counts.has(table));
  if (missing.length) stop('來源缺少資料表 ' + missing.join('、'));

  // The API takes these locks before writing; taking them after our table locks would deadlock with it.
  await nextEmployeeCode(tx, tenantId);
  await nextMemberCode(tx);
  await nextOldContractNumber(tx);
  const targets = [...new Set(importers.flatMap(importer => importer.targets))].sort();
  const setAudit = async (action: 'disable' | 'enable') => {
    for (const table of targets) {
      await tx.execute(sql`alter table ${sql.identifier(table)} ${sql.raw(action)} trigger audit_change, ${sql.raw(action)} trigger audit_truncate`);
    }
  };
  await setAudit('disable');

  const rows: LegacyRow[] = [];
  const targetIds = new Map<string, string>();
  const ctx: ImportContext = {
    tx, source, tenantId, batchId: report.batchId, cutover, review, refuse, note,
    record(row) {
      rows.push(row);
      if (row.targetId) targetIds.set(row.table + ':' + row.key, row.targetId);
    },
    target: (table, key) => targetIds.get(table + ':' + key),
    at: (table, key) => setAt(table + ':' + key),
  };
  for (const importer of importers) {
    setAt(importer.tables.join('、'));
    await importer.run(ctx);
  }
  setAt('');
  await insertRows(ctx, legacyRecords, rows.map(({ table, key, ...row }) => ({ table, key,
    values: { ...row, tenantId, sourceSystem, sourceTable: table, sourceKey: key, batchId: report.batchId } })));

  for (const [table, count] of source.counts) {
    if (!supported.has(table)) {
      if (count) refuse(`來源表 ${table} 有 ${count} 筆資料，但尚未支援匯入`);
      continue;
    }
    const tally = report.tables[table] = { source: count, IMPORTED: 0, ARCHIVED: 0, REVIEW: 0, EXCLUDED: 0 };
    for (const row of rows) if (row.table === table) tally[row.disposition]++;
    const handled = LEGACY_DISPOSITION.reduce((sum, disposition) => sum + tally[disposition], 0);
    if (handled !== count) refuse(`${table} 對帳不符：來源 ${count} 筆，處理 ${handled} 筆`);
  }
  await setAudit('enable');
  await recordAuditEvent(tx, { action: 'import', resourceType: 'legacy_records', tenantId,
    metadata: { batchId: report.batchId, sourceSystem, tables: report.tables } });
  // Before the commit: if the sheets cannot be saved, nothing is imported.
  review.save();
}

export function formatReport({ batchId, committed, reasons, notes, tables }: ImportReport): string {
  const section = (title: string, lines: string[]) => lines.length ? ['', title, ...lines.map(line => '- ' + line)] : [];
  return [
    committed ? `正式匯入完成，批次 ${batchId}` : '沒有寫入任何資料（試跑，或正式匯入被拒絕）',
    ...section('各來源表筆數', Object.entries(tables).map(([table, t]) =>
      `${table}：來源 ${t.source}，匯入 ${t.IMPORTED}，只歸檔 ${t.ARCHIVED}，待核 ${t.REVIEW}，排除 ${t.EXCLUDED}`)),
    ...section('提醒', notes),
    ...section(`不能正式匯入的原因（${reasons.length}）`, reasons),
    '',
  ].join('\n');
}
