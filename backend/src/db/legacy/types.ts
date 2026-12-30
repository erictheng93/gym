import type { DbTransaction } from '../../services/contract-payment.js';
import type { LEGACY_DISPOSITION } from '../schema.js';
import type { ReviewSheets } from './review.js';
import type { LegacySource } from './source.js';

export type Disposition = typeof LEGACY_DISPOSITION[number];

export type LegacyRow = {
  table: string;
  /** The source id, or `A|B` for the two join tables. */
  key: string;
  disposition: Disposition;
  targetTable?: string;
  targetId?: string;
  /** Whitelisted fields only. Never passwords, tokens, ID numbers, contract text, or anything medical (doctorId included). */
  data: Record<string, unknown>;
};

export type ImportContext = {
  tx: DbTransaction;
  source: LegacySource;
  tenantId: string;
  batchId: string;
  /** YYYY-MM-DD, the first day the new system is in use. */
  cutover: string;
  review: ReviewSheets;
  /** Call exactly once per source row; rows are written together at the end of the run. */
  record(row: LegacyRow): void;
  /** The id a source row was imported as. */
  target(table: string, key: string): string | undefined;
  /** Blocks --commit. Name the file, key and column, never the value. */
  refuse(reason: string): void;
  /** Goes into the report without blocking. Counts and `table:key` only. */
  note(message: string, keys?: string[]): void;
  /** Remembers the current source row, so an unexpected error can name it. */
  at(table: string, key: string): void;
};

export type Importer = {
  /** Source tables this importer accounts for completely. */
  tables: string[];
  /** Audited tables it writes to: their row audit is replaced by one batch event (decision 86). */
  targets: string[];
  run(ctx: ImportContext): Promise<void>;
};
