import { and, desc, eq, sql } from 'drizzle-orm';
import { contractLogs, type auditLogs } from '../../db/index.js';
import type { User } from '../../auth/staff-session.js';
import type { DbTransaction } from '../contract-payment.js';

export type Change = typeof auditLogs.$inferSelect;
type Row = Record<string, unknown>;

export interface RevertContext {
  tx: DbTransaction;
  /** Oldest first, unredacted by role. */
  changes: Change[];
  tenantId: string;
  branchIds: string[];
  user: User;
  reason: string;
  /** Values of the `:id` and `*` segments of the matched route. */
  params: string[];
}

/** `effects` tells the user what happens; `after` runs once the transaction has committed. */
export interface RevertOutcome { effects: string[]; after?: () => Promise<unknown> }

export type RevertFlow = { deny: string } | { adminOnly?: boolean; run: (ctx: RevertContext) => Promise<RevertOutcome> };

/** Keyed by the request that made the operation, `METHOD /api/path/:id`, or `SYSTEM <source>` for a job. */
export type RevertFlows = Record<string, RevertFlow>;

type Conflict = { resourceType: string; resourceId: string | null; fields: string[] };
export class RevertError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409, message: string, readonly conflicts: Conflict[] = []) { super(message); }
}

/** The operation can no longer be undone as things stand now. */
export function blocked(message: string): never {
  throw new RevertError(409, message);
}

export function conflict(row: Pick<Change, 'resourceType' | 'resourceId'>, fields: string[] = []): never {
  throw new RevertError(409, '資料已變更或違反資料表限制', [{ resourceType: row.resourceType, resourceId: row.resourceId, fields }]);
}

export function databaseCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return;
  if ('code' in error && typeof error.code === 'string') return error.code;
  return 'cause' in error ? databaseCode(error.cause) : undefined;
}

/** One entry per row of `table` the operation touched: its values before the first and after the last change. */
export function netChanges(changes: Change[], table: string) {
  const rows = new Map<string, { id: string; created: boolean; deleted: boolean; before: Row; after: Row }>();
  for (const change of changes) {
    if (change.resourceType !== table || !change.resourceId) continue;
    const row = rows.get(change.resourceId) ?? { id: change.resourceId, created: change.action === 'create', deleted: false, before: {}, after: {} };
    row.before = { ...change.oldValues as Row | null, ...row.before };
    row.after = { ...row.after, ...change.newValues as Row | null };
    row.deleted = change.action === 'delete';
    rows.set(change.resourceId, row);
  }
  return [...rows.values()];
}

/** The rows of `table` still hold what the operation left, except the `ignore` columns. Lock them first when the order matters. */
export async function assertUnchanged(ctx: Pick<RevertContext, 'tx' | 'changes'>, table: string, ignore: string[] = []) {
  for (const row of netChanges(ctx.changes, table)) {
    if (row.deleted) continue;
    const skip = JSON.stringify(['updated_at', ...ignore]);
    const [live] = await ctx.tx.execute<{ fields: string[] }>(sql`
      select array(select key from jsonb_each(${JSON.stringify(row.after)}::jsonb)
        where to_jsonb(t)->key is distinct from value and not ${skip}::jsonb ? key order by key) as fields
      from ${sql.identifier(table)} t where id=${row.id}`);
    if (!live || live.fields.length) conflict({ resourceType: table, resourceId: row.id }, live?.fields);
  }
}

/** Newest log of a contract, to tell whether anything was recorded on it after the operation. */
export async function latestContractLog(tx: DbTransaction, contractId: string) {
  const [log] = await tx.select({ id: contractLogs.id }).from(contractLogs).where(and(eq(contractLogs.contractId, contractId)))
    .orderBy(desc(contractLogs.dateCreated), desc(contractLogs.id)).limit(1);
  return log?.id;
}
