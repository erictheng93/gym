import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { assertPersonalDataKey } from '../services/personal-data.js';
import { closeDb } from './index.js';
import { formatReport, importLegacy, LegacyImportError } from './legacy/run.js';

const USAGE = '用法：bun run import:legacy -- --tenant <uuid> --source-system <名稱> --cutover <YYYY-MM-01> [--commit]';

function readOptions() {
  let values;
  try {
    ({ values } = parseArgs({ args: process.argv.slice(2).filter(arg => arg !== '--'), options: {
      tenant: { type: 'string' }, 'source-system': { type: 'string' }, cutover: { type: 'string' }, commit: { type: 'boolean', default: false },
    } }));
  } catch { throw new LegacyImportError(USAGE); }
  const { tenant, 'source-system': sourceSystem, cutover, commit = false } = values;
  if (!tenant || !sourceSystem || !cutover) throw new LegacyImportError(USAGE);
  const sourceUrl = process.env.LEGACY_DATABASE_URL;
  if (!sourceUrl) throw new LegacyImportError('請設定 LEGACY_DATABASE_URL');
  // Outside production the encryption falls back to a public development key, which the live API could never read.
  if (commit && !process.env.PERSONAL_DATA_KEY) throw new LegacyImportError('正式匯入必須設定 PERSONAL_DATA_KEY，且與正式環境相同');
  return { tenantId: tenant, sourceSystem, cutover, commit, sourceUrl };
}

try {
  const options = readOptions();
  if (options.commit) {
    await assertPersonalDataKey().catch(() => { throw new LegacyImportError('無法以 PERSONAL_DATA_KEY 讀取資料庫現有的個資'); });
  }
  const report = await importLegacy({ ...options, reviewDir: fileURLToPath(new URL('../../../db/import-review', import.meta.url)) });
  console.log(formatReport(report));
  if (options.commit && !report.committed) process.exitCode = 1;
} catch (error) {
  console.error('匯入失敗：' + (error instanceof LegacyImportError ? error.message : '未預期的錯誤'));
  process.exitCode = 1;
} finally {
  await closeDb();
}
