import { randomUUID } from 'node:crypto';
import { getTableName, is, Table } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, expect, it } from 'vitest';
import { connectionString } from '../src/db/index.js';
import * as schema from '../src/db/schema.js';
import { AUDITED_TABLES, UNAUDITED_TABLES } from '../src/db/audit-tables.js';

const sql = postgres(connectionString);
afterAll(() => sql.end());

it('classifies every schema table exactly once and installs all row triggers', async () => {
  const tables = Object.values(schema).filter(t => is(t, Table)).map(getTableName);
  expect([...Object.keys(AUDITED_TABLES), ...UNAUDITED_TABLES].sort()).toEqual(tables.sort());
  const installed = await sql`select tgrelid::regclass::text as name from pg_trigger
    where tgfoid = 'audit_row_change()'::regprocedure and tgenabled = 'O' and tgtype = 29`;
  expect(installed.map(t => t.name).sort()).toEqual(Object.keys(AUDITED_TABLES).sort());
});

it('records direct changes, skips noise and preserves history after branch deletion', async () => {
  const id = randomUUID(), tenant = randomUUID(), branch = randomUUID();
  await sql.begin(async tx => {
    await tx`insert into branches(id,name,code) values (${branch},'audit','audit')`;
    await tx`insert into members(id,member_code,full_name,phone,branch_id,tenant_id,join_date)
      values (${id},${id.slice(0,18)},'A','0912345678',${branch},${tenant},current_date)`;
    await tx`update members set updated_at=clock_timestamp() where id=${id}`;
    await tx`update members set full_name='B' where id=${id}`;
    await tx`delete from members where id=${id}`;
    await tx`delete from branches where id=${branch}`;
  });
  const rows = await sql`select * from audit_logs where resource_id=${id}`;
  expect(rows).toHaveLength(3);
  expect(new Set(rows.map(r => r.operation_id)).size).toBe(1);
  for (const r of rows) expect(r).toMatchObject({ actor_type: 'direct_db', severity: 'warning', branch_id: branch, tenant_id: tenant, operation_id: expect.any(String) });
  expect(rows.find(r => r.action === 'update')).toMatchObject({ old_values: { full_name: 'A' }, new_values: { full_name: 'B' } });
  expect(rows.find(r => r.action === 'update')?.new_values).toEqual({ full_name: 'B' });
  expect(rows.find(r => r.action === 'create')?.new_values.full_name).toBe('A');
  expect(rows.find(r => r.action === 'delete')?.old_values.full_name).toBe('B');
});

it('keeps actor attribution and records a redacted password change', async () => {
  const id = randomUUID(), operationId = randomUUID();
  await sql.begin(async tx => {
    await tx`select set_config('app.audit',${JSON.stringify({ operationId, actorType: 'staff', userId: id })},true)`;
    await tx`insert into users(id,email,role,password_hash) values (${id},${id},'admin','old')`;
    await tx`update users set password_hash='new' where id=${id}`;
    await tx`delete from users where id=${id}`;
  });
  const rows = await sql`select * from audit_logs where resource_id=${id}`;
  expect(rows).toHaveLength(3);
  for (const r of rows) {
    expect(r).toMatchObject({ actor_type: 'staff', user_id: id, operation_id: operationId });
    expect(r.old_values ?? {}).not.toHaveProperty('password_hash');
    expect(r.new_values ?? {}).not.toHaveProperty('password_hash');
  }
  expect(rows.find(r => r.action === 'update')?.metadata.redacted).toContain('password_hash');
});

it('rolls back audit entries with the business write', async () => {
  const id = randomUUID();
  await expect(sql.begin(async tx => {
    await tx`insert into branches(id,name,code) values (${id},'rollback','audit')`;
    throw Error('roll back fixture');
  })).rejects.toThrow('roll back fixture');
  expect(await sql`select id from audit_logs where resource_id=${id}`).toHaveLength(0);
});

it.each(['update audit_logs set action=action where false', 'delete from audit_logs where false', 'truncate audit_logs'])('rejects %s', async query => {
  // Keep even an unexpectedly successful TRUNCATE inside a rolled-back transaction.
  await expect(sql.begin(async tx => {
    await tx.unsafe(query);
    throw Error('guard missing');
  })).rejects.toThrow(/audit_logs.*immutable/i);
});

it('covers every sensitive column in the installed policy and excludes it from stored snapshots', async () => {
  const columns = await sql`select table_name, column_name from information_schema.columns
    where table_schema='public' and column_name ~ '(password|hash|token|secret)' and column_name <> 'token_version'`;
  for (const { table_name, column_name } of columns) {
    const policy = AUDITED_TABLES[table_name];
    if (policy) expect(policy.redact).toContain(column_name);
  }
  const leaked = await sql`select distinct resource_type, key from audit_logs
    cross join lateral jsonb_object_keys(coalesce(old_values,'{}') || coalesce(new_values,'{}')) key
    where operation_id is not null and key ~ '(password|hash|token|secret)' and key <> 'token_version'`;
  expect(leaked).toEqual([]);
});

it('preserves the original tenant, employee and branch identifiers after their deletion', async () => {
  const tenant = randomUUID(), branch = randomUUID(), job = randomUUID(), employee = randomUUID();
  await sql.begin(async tx => {
    await tx`insert into tenants(id,name,slug,email) values (${tenant},'audit',${tenant},'audit@example.test')`;
    await tx`insert into branches(id,tenant_id,name,code) values (${branch},${tenant},'audit','audit')`;
    await tx`insert into job_titles(id,name,code) values (${job},'audit','audit')`;
    await tx`select set_config('app.audit',${JSON.stringify({ operationId: randomUUID(), employeeId: employee, actorType: 'staff' })},true)`;
    await tx`insert into employees(id,tenant_id,branch_id,job_title_id,employee_code,full_name,employment_type,hire_date)
      values (${employee},${tenant},${branch},${job},'audit','audit','FULL_TIME',current_date)`;
    await tx`delete from employees where id=${employee}`;
    await tx`delete from tenants where id=${tenant}`;
    await tx`delete from job_titles where id=${job}`;
  });
  expect(await sql`select tenant_id,employee_id,branch_id from audit_logs where resource_id=${employee} and action='create'`)
    .toEqual([{ tenant_id: tenant, employee_id: employee, branch_id: branch }]);
});
