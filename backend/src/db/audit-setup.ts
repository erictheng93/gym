import { getTableColumns, getTableName, is, sql, Table } from 'drizzle-orm';
import type postgres from 'postgres';
import { db } from './index.js';
import * as schema from './schema.js';
import { AUDITED_TABLES } from './audit-tables.js';

/** Row access only: the API's login must not be able to disable audit triggers or rewrite audit_logs. */
export async function createAppRole(client: postgres.Sql, user: string, password: string) {
  const [row] = await client`select current_user = ${user} as owner, format('DO %L;', format($f$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = %1$L) THEN
        ALTER ROLE %1$I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD %2$L;
      ELSE CREATE ROLE %1$I LOGIN PASSWORD %2$L; END IF;
    END
  $f$, ${user}::text, ${password}::text)) || format($f$
    GRANT USAGE ON SCHEMA public TO %1$I;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %1$I;
    REVOKE UPDATE, DELETE ON public.audit_logs FROM %1$I;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %1$I;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %1$I;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %1$I;
  $f$, ${user}::text) as statements`;
  if (row!.owner) throw new Error('APP_DB_USER must differ from the role that owns the schema');
  await client.unsafe(row!.statements);
}

/** Audited tables whose enabled row trigger is absent, plus audit_logs if it is not immutable. */
export async function missingAuditTriggers() {
  const rows = await db.execute<{ name: string }>(sql`select c.relname as name from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where t.tgenabled = 'O' and ((t.tgname = 'audit_change' and t.tgfoid = to_regprocedure('public.audit_row_change()'))
      or (t.tgname = 'audit_immutable' and c.relname = 'audit_logs'))`);
  const installed = new Set(rows.map(r => r.name));
  return [...Object.keys(AUDITED_TABLES), 'audit_logs'].filter(table => !installed.has(table));
}

/** Columns the code expects that the database lacks: a schema change deployed without its migration. */
export async function missingSchemaColumns() {
  const rows = await db.execute<{ name: string }>(sql`select table_name || '.' || column_name as name
    from information_schema.columns where table_schema = 'public'`);
  const present = new Set(rows.map(r => r.name));
  return Object.values(schema).filter(t => is(t, Table)).flatMap(table =>
    Object.values(getTableColumns(table)).map(column => getTableName(table) + '.' + column.name)).filter(name => !present.has(name));
}
