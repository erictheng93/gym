import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { db } from '../src/db/index.js';

it('omits the retired LINE message log table', async () => {
  const [row] = await db.execute(sql`select to_regclass('public.line_message_logs') as table_name`);
  expect(row?.table_name).toBeNull();
});
