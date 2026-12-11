import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { db } from '../src/db/index.js';

it('omits the retired employees.supervisor_id column (decision 32)', async () => {
  const rows = await db.execute(sql`
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'employees' and column_name = 'supervisor_id'`);
  expect(rows).toHaveLength(0);
});
