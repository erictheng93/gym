import { createHash } from 'node:crypto';
import type { Context } from 'hono';
import { and, eq, lt, sql } from 'drizzle-orm';
import { db, idempotencyRequests } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

const replayCutoff = sql`now() - interval '7 days'`;

export async function purgeExpiredIdempotencyRequests() {
  await db.transaction(async tx => tx.delete(idempotencyRequests).where(lt(idempotencyRequests.createdAt, replayCutoff)));
}

/** Commit a successful mutation and its replay response in the same transaction. */
export function runIdempotent(c: Context, actor: string, payload: unknown, action: (tx: DbTransaction) => Promise<Response>) {
  const key = c.req.header('Idempotency-Key');
  if (key === undefined) return db.transaction(action);
  if (!key.trim() || key.length > 255) return c.json({ success: false, error: '無效的 Idempotency-Key' }, 400);

  const id = digest([actor, key]);
  const fingerprint = digest([c.req.method, c.req.path, payload]);
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${id}, 0))`);
    await tx.delete(idempotencyRequests).where(and(eq(idempotencyRequests.id, id), lt(idempotencyRequests.createdAt, replayCutoff)));
    const [prior] = await tx.select().from(idempotencyRequests).where(eq(idempotencyRequests.id, id));
    if (prior) {
      if (prior.fingerprint !== fingerprint) return c.json({ success: false, error: '此 Idempotency-Key 已用於其他請求' }, 409);
      return new Response(prior.responseBody, { status: prior.status, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
    }
    const response = await action(tx);
    if (response.ok) {
      await tx.insert(idempotencyRequests).values({ id, fingerprint, status: response.status, responseBody: await response.clone().text() });
    }
    return response;
  });
}
