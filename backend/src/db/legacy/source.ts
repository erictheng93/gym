import postgres from 'postgres';
import { localToday } from '../../utils/report-dates.js';

/** timestamp and date columns stay text: the driver would read them in this machine's time zone. */
export const legacyTime = { to: 1114, from: [1114, 1082], serialize: (value: string) => value, parse: (value: string) => value };

/** Source times are UTC without saying so (D6). */
export const utc = (time: string) => new Date(time.replace(' ', 'T') + 'Z');
/** Birthdays and membership dates are calendar days, whatever time is attached. */
export const datePart = (time: string) => time.slice(0, 10);
export const taipeiDate = (time: string) => localToday(utc(time));

export type LegacySource = {
  /** The read-only transaction itself, for joins and aggregates. */
  sql: postgres.TransactionSql<{ legacyTime: string }>;
  /** Every table of the source schema and its row count. */
  counts: Map<string, number>;
  /** Names its columns so that secrets are never read. Ordered by the first two. */
  rows<T extends object>(table: string, columns: (keyof T & string)[]): Promise<T[]>;
};

/** One repeatable-read, read-only transaction for the whole run, so every count and row agree. */
export async function withLegacySource<T>(url: string, run: (source: LegacySource) => Promise<T>): Promise<T> {
  const client = postgres(url, { max: 1, types: { legacyTime }, connection: { DateStyle: 'ISO' }, onnotice: () => {} });
  try {
    return await client.begin('isolation level repeatable read read only', async sql => {
      // Unqualified names must not fall through to another schema.
      await sql`select set_config('search_path', quote_ident(current_schema()), true)`;
      const tables = await sql<{ name: string }[]>`select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = current_schema() and c.relkind in ('r', 'p') and not c.relispartition order by c.relname collate "C"`;
      const counts = new Map<string, number>();
      for (const { name } of tables) {
        const [row] = await sql<{ n: number }[]>`select count(*)::int as n from ${sql(name)}`;
        counts.set(name, row!.n);
      }
      return run({
        sql, counts,
        rows: async <R extends object>(table: string, columns: (keyof R & string)[]) =>
          [...await sql<R[]>`select ${sql(columns as readonly string[])} from ${sql(table)} order by ${sql.unsafe(columns.length > 1 ? '1, 2' : '1')}`] as R[],
      });
    }) as T;
  } finally {
    await client.end({ timeout: 1 });
  }
}
