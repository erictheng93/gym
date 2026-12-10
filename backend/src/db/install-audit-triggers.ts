import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import postgres from 'postgres';
import { connectionString } from './index.js';
import { AUDITED_TABLES } from './audit-tables.js';

const client = postgres(connectionString, { max: 1 });
try {
  const functions = await readFile(new URL('./audit-triggers.sql', import.meta.url), 'utf8');
  await client.begin(async tx => {
    await tx.unsafe(functions);
    for (const [table, { redact, ignore }] of Object.entries(AUDITED_TABLES)) {
      // Trigger DDL accepts literal arguments, so quote the checked-in policy via PostgreSQL.
      const [ddl] = await tx`select format(
        'CREATE OR REPLACE TRIGGER audit_change AFTER INSERT OR UPDATE OR DELETE ON public.%I
         FOR EACH ROW EXECUTE FUNCTION public.audit_row_change(%L, %L)',
         ${table}::text, ${redact.join(',')}::text, ${ignore.join(',')}::text) as statement`;
      await tx.unsafe(ddl!.statement);
    }
  });
} finally {
  await client.end();
}
