import { sql } from 'drizzle-orm';
import { expect, vi } from 'vitest';
import { db } from '../src/db/index.js';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Runs `request` while `change` is still uncommitted on another connection, and commits once the request waits on it. */
export async function whileUncommitted<T>(change: (tx: Tx) => Promise<unknown>, request: () => T | Promise<T>,
  whileBlocked?: (tx: Tx) => Promise<unknown>): Promise<T> {
  let pending!: Promise<T>;
  await db.transaction(async tx => {
    const [holder] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
    await change(tx);
    pending = Promise.resolve(request());
    await vi.waitFor(async () => {
      const [waiter] = await tx.execute(sql`
        select pid from pg_locks where not granted and ${holder!.pid}::int = any(pg_blocking_pids(pid))`);
      expect(waiter).toBeDefined();
    }, { timeout: 5000 });
    await whileBlocked?.(tx);
  });
  return pending;
}
