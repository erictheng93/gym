import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import postgres from 'postgres';
import { connectionString } from './index.js';
import { AUDITED_TABLES } from './audit-tables.js';
import { createAppRole } from './audit-setup.js';

const client = postgres(connectionString, { max: 1 });
try {
  const functions = await readFile(new URL('./audit-triggers.sql', import.meta.url), 'utf8');
  await client.begin(async tx => {
    await tx`set local lock_timeout = '5s'`;
    await tx.unsafe(functions);
    for (const [table, { redact, ignore, scope = [] }] of Object.entries(AUDITED_TABLES)) {
      // Trigger DDL accepts literal arguments, so quote the checked-in policy via PostgreSQL.
      const [ddl] = await tx`select format(
        'CREATE OR REPLACE TRIGGER audit_change AFTER INSERT OR UPDATE OR DELETE ON public.%I
         FOR EACH ROW EXECUTE FUNCTION public.audit_row_change(%L, %L, %L);
         CREATE OR REPLACE TRIGGER audit_truncate AFTER TRUNCATE ON public.%I
         FOR EACH STATEMENT EXECUTE FUNCTION public.audit_row_change()',
         ${table}::text, ${redact.join(',')}::text, ${ignore.join(',')}::text,
         ${scope.map(pair => pair.join(':')).join('>')}::text, ${table}::text) as statement`;
      await tx.unsafe(ddl!.statement);
    }
  });
  const { APP_DB_USER, APP_DB_PASSWORD } = process.env;
  if (APP_DB_USER && APP_DB_PASSWORD) await createAppRole(client, APP_DB_USER, APP_DB_PASSWORD);
} finally {
  await client.end();
}
