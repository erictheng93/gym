import type { PgTable } from 'drizzle-orm/pg-core';
import type { ImportContext } from './types.js';

const CHUNK = 500;

export async function insertRows<T extends PgTable>(ctx: Pick<ImportContext, 'tx' | 'at'>, target: T,
  rows: { table: string; key: string; values: T['$inferInsert'] }[]) {
  for (let start = 0; start < rows.length; start += CHUNK) {
    const chunk = rows.slice(start, start + CHUNK);
    try {
      await ctx.tx.transaction(async tx => { await tx.insert(target).values(chunk.map(row => row.values)); });
    } catch (error) {
      // The database does not say which row failed: repeat one by one to name its source key.
      for (const row of chunk) {
        ctx.at(row.table, row.key);
        await ctx.tx.transaction(async tx => { await tx.insert(target).values(row.values); });
      }
      throw error;
    }
  }
}
