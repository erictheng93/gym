import { sql } from 'drizzle-orm';
import { db, listenAuthChanges } from '../db/index.js';

// Cache only successful read authorizations. Writes and token refresh always consult PostgreSQL.
const positive = new Map<string, number>();
const READ_TTL_MS = 3_000;
const MAX_ENTRIES = 2048;
let generation = 0;
let listening: Promise<boolean> | undefined;

function clear() {
  generation++;
  positive.clear();
}

export async function invalidateAuthChecks() {
  clear();
  try {
    await db.execute(sql`select pg_notify('gym_auth_changed', '')`);
  } catch (error) {
    console.error('[auth] Notification failed; other readers will expire within 3 seconds', error);
  }
}

export async function validAccount(key: string, allowCache: boolean, check: () => Promise<boolean>) {
  if (!allowCache) return check();
  listening ??= listenAuthChanges(clear).then(() => true, () => {
    listening = undefined;
    return false;
  });
  if (!await listening) return check();
  const now = Date.now();
  if ((positive.get(key) ?? 0) > now) return true;
  const before = generation;
  const valid = await check();
  if (valid && generation === before) {
    if (positive.size >= MAX_ENTRIES) positive.delete(positive.keys().next().value!);
    positive.set(key, now + READ_TTL_MS);
  }
  return valid;
}
