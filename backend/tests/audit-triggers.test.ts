import { randomUUID } from 'node:crypto';
import { getTableName, is, Table } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, expect, it } from 'vitest';
import { encryptField } from '../src/services/personal-data.js';
import { cleanupTestFixtures, createTestFixtures, legacyContractRow, TEST_BRANCH_ID, TEST_MEMBER_ID, TEST_TENANT_ID } from './helpers.js';
import { connectionString, db, legacyContractDocuments } from '../src/db/index.js';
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
  const truncate = await sql`select tgrelid::regclass::text as name from pg_trigger
    where tgname = 'audit_truncate' and tgfoid = 'audit_row_change()'::regprocedure and tgenabled = 'O' and tgtype = 32`;
  expect(truncate.map(t => t.name).sort()).toEqual(Object.keys(AUDITED_TABLES).sort());
});

it('records direct changes, skips noise and preserves history after branch deletion', async () => {
  const id = randomUUID(), tenant = randomUUID(), branch = randomUUID();
  await sql.begin(async tx => {
    await tx`insert into branches(id,name,code) values (${branch},'audit','audit')`;
    await tx`insert into members(id,member_code,full_name,phone,branch_id,tenant_id,join_date,id_number)
      values (${id},${id.slice(0,18)},'A','0912345678',${branch},${tenant},current_date,${encryptField('members.id_number:' + id, 'A123456789')})`;
    await tx`update members set updated_at=clock_timestamp() where id=${id}`;
    expect(await tx`select id from audit_logs where resource_id=${id} and action='update'`).toHaveLength(0);
    await tx`update members set full_name='B', id_number=${encryptField('members.id_number:' + id, 'B123456789')} where id=${id}`;
    await tx`delete from members where id=${id}`;
    await tx`delete from branches where id=${branch}`;
  });
  const rows = await sql`select * from audit_logs where resource_id=${id}`;
  for (const row of rows) {
    expect(row.old_values ?? {}).not.toHaveProperty('id_number');
    expect(row.new_values ?? {}).not.toHaveProperty('id_number');
    expect(row.metadata.redacted).toContain('id_number');
  }
  const [connection] = await sql`select session_user as db_user`;
  for (const row of rows) expect(row.metadata.db_user).toBe(connection!.db_user);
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
    await tx`update users set last_login_at=now(), failed_attempts=3, locked_until=now(), updated_at=now() where id=${id}`;
    expect(await tx`select id from audit_logs where resource_id=${id} and action='update'`).toHaveLength(0);
    await tx`update users set password_hash='new' where id=${id}`;
    await tx`delete from users where id=${id}`;
  });
  const rows = await sql`select * from audit_logs where resource_id=${id}`;
  expect(rows).toHaveLength(3);
  for (const r of rows) {
    expect(r).toMatchObject({ actor_type: 'staff', user_id: id, operation_id: operationId, branch_id: null });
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
    where table_schema='public' and column_name ~ '(password|hash|token|secret|private_key)' and column_name <> 'token_version'`;
  for (const { table_name, column_name } of columns) {
    const policy = AUDITED_TABLES[table_name];
    if (policy) expect(policy.redact).toContain(column_name);
  }
  const leaked = await sql`select distinct resource_type, key from audit_logs
    cross join lateral jsonb_object_keys(coalesce(old_values,'{}') || coalesce(new_values,'{}')) key
    where operation_id is not null and key ~ '(password|hash|token|secret|private_key)' and key <> 'token_version'`;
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
    const [leave] = await tx`insert into leave_requests(employee_id,leave_type,start_date,end_date)
      values (${employee},'annual',now(),now()) returning id`;
    const [approval] = await tx`insert into leave_approval_logs(leave_request_id,action_by,action,new_status)
      values (${leave!.id},${employee},'approve','approved') returning id`;
    expect(await tx`select branch_id,tenant_id from audit_logs where resource_id=${approval!.id}`)
      .toEqual([{ branch_id: branch, tenant_id: tenant }]);
    await tx`delete from leave_approval_logs where id=${approval!.id}`;
    await tx`delete from leave_requests where id=${leave!.id}`;
    await tx`delete from employees where id=${employee}`;
    await tx`delete from tenants where id=${tenant}`;
    await tx`delete from job_titles where id=${job}`;
  });
  expect(await sql`select tenant_id,employee_id,branch_id from audit_logs where resource_id=${employee} and action='create'`)
    .toEqual([{ tenant_id: tenant, employee_id: employee, branch_id: branch }]);
});

it('redacts Mitake passwords on insert, rotation and delete', async () => {
  await sql.begin(async tx => {
    const branch = randomUUID(), id = randomUUID();
    await tx`insert into branches(id,name,code) values (${branch},'Audit','audit')`;
    await tx`insert into branch_notification_config(id,branch_id,mitake_password)
      values (${id},${branch},${encryptField('branch_notification_config.mitake_password:' + branch, 'test-password-one')})`;
    await tx`update branch_notification_config set mitake_password=${encryptField('branch_notification_config.mitake_password:' + branch, 'test-password-two')} where id=${id}`;
    await tx`delete from branches where id=${branch}`;
    const rows = await tx`select action,old_values,new_values,metadata from audit_logs where resource_id=${id}`;
    expect(rows).toHaveLength(3);
    expect(rows.find(r => r.action === 'create')?.metadata.redacted).toEqual(['mitake_password']);
    for (const row of rows) {
      expect(row.old_values ?? {}).not.toHaveProperty('mitake_password');
      expect(row.new_values ?? {}).not.toHaveProperty('mitake_password');
      expect(row.metadata.redacted).toContain('mitake_password');
    }
  });
});

it('keeps locally stored file contents out of the audit log', async () => {
  await expect(sql.begin(async tx => {
    const id = randomUUID();
    await tx`insert into files(id,filename,storage_key,local_content) values (${id},'sig.png','audit/sig.png',${encryptField('files.local_content:' + id, 'aGVsbG8=')})`;
    const [row] = await tx`select new_values,metadata from audit_logs where resource_id=${id} and action='create'`;
    expect(row!.new_values).not.toHaveProperty('local_content');
    expect(row!.metadata.redacted).toContain('local_content');
    throw Error('roll back fixture');
  })).rejects.toThrow('roll back fixture');
});

it('uses the row tenant first, then the context tenant for an unassigned row', async () => {
  const tenant = randomUUID(), contextTenant = randomUUID(), branch = randomUUID();
  await sql.begin(async tx => {
    await tx`select set_config('app.audit',${JSON.stringify({ tenantId: contextTenant })},true)`;
    await tx`insert into tenants(id,name,slug,email) values (${tenant},'audit',${tenant},'audit@example.test')`;
    await tx`insert into branches(id,name,code) values (${branch},'Audit','audit')`;
    await tx`update branches set tenant_id=${tenant} where id=${branch}`;
    await tx`delete from tenants where id=${tenant}`;
    const rows = await tx`select action,tenant_id,branch_id from audit_logs where resource_id=${branch}`;
    for (const row of rows) expect(row.branch_id).toBe(branch);
    expect(rows.find(r => r.action === 'create')?.tenant_id).toBe(contextTenant);
    expect(rows.find(r => r.action === 'update')?.tenant_id).toBe(tenant);
    expect(rows.find(r => r.action === 'delete')?.tenant_id).toBe(tenant);
  });
});

it.each([
  ['malformed JSON', '{', 'direct_db'],
  ['malformed UUIDs', JSON.stringify({ actorType: 'staff', operationId: 'x', employeeId: 'x',
    userId: 'x', tenantId: 'x', revertsOperationId: 'x' }), 'staff'],
  ['malformed actor', JSON.stringify({ actorType: 'x'.repeat(21) }), 'direct_db'],
])('records the business write despite %s in app.audit', async (_, setting, actor) => {
  const id = randomUUID();
  await sql.begin(async tx => {
    await tx`select set_config('app.audit',${setting},true)`;
    await tx`insert into branches(id,name,code) values (${id},'Audit','audit')`;
    await tx`delete from branches where id=${id}`;
  });
  const rows = await sql`select * from audit_logs where resource_id=${id}`;
  expect(rows).toHaveLength(2);
  for (const row of rows) expect(row).toMatchObject({ actor_type: actor, tenant_id: null,
    user_id: null, employee_id: null, reverts_operation_id: null, operation_id: expect.any(String) });
  expect(rows[0].operation_id).toBe(rows[1].operation_id);
});

it('attributes cross-branch bookings to the session and measurements to the member', async () => {
  const tenant = randomUUID(), home = randomUUID(), venue = randomUUID(), member = randomUUID();
  await expect(sql.begin(async tx => {
    await tx`insert into tenants(id,name,slug,email) values (${tenant},'audit',${tenant},'audit@example.test')`;
    await tx`insert into branches(id,name,code,tenant_id) values
      (${home},'home','home',${tenant}), (${venue},'venue','venue',${tenant})`;
    await tx`insert into members(id,member_code,full_name,phone,branch_id,tenant_id,join_date)
      values (${member},${member.slice(0,18)},'audit','0912345678',${home},${tenant},current_date)`;
    const [course] = await tx`insert into classes(name,branch_id) values ('audit',${venue}) returning id`;
    const [session] = await tx`insert into class_sessions(class_id,branch_id,session_date,start_time,end_time,max_capacity)
      values (${course!.id},${venue},current_date,'09:00','10:00',1) returning id`;
    await tx`select set_config('app.audit',${JSON.stringify({ tenantId: randomUUID() })},true)`;
    const [booking] = await tx`insert into bookings(session_id,member_id) values (${session!.id},${member}) returning id`;
    const [measurement] = await tx`insert into body_measurements(member_id,date,source)
      values (${member},current_date,'manual') returning id`;
    expect(await tx`select tenant_id,branch_id from audit_logs where resource_id=${booking!.id}`)
      .toEqual([{ tenant_id: tenant, branch_id: venue }]);
    expect(await tx`select tenant_id,branch_id from audit_logs where resource_id=${measurement!.id}`)
      .toEqual([{ tenant_id: tenant, branch_id: home }]);

    await tx`delete from bookings where id=${booking!.id}`;
    await tx`delete from members where id=${member}`;
    expect(await tx`select branch_id from audit_logs where action='delete' and resource_id=${member}`)
      .toEqual([{ branch_id: home }]);
    expect(await tx`select branch_id from audit_logs where action='delete' and resource_id=${measurement!.id}`)
      .toEqual([{ branch_id: null }]);
    throw Error('roll back scope fixture');
  })).rejects.toThrow('roll back scope fixture');
});

it('logs each truncate once at critical severity', async () => {
  const operation = randomUUID();
  await expect(sql.begin(async tx => {
    await tx`select set_config('app.audit',${JSON.stringify({ operationId: operation })},true)`;
    await tx`truncate body_measurements`;
    expect(await tx`select action,resource_type,resource_id,severity,metadata from audit_logs where operation_id=${operation}`)
      .toEqual([{ action: 'delete', resource_type: 'body_measurements', resource_id: null,
        severity: 'critical', metadata: { truncate: true, db_user: expect.any(String) } }]);
    throw Error('roll back truncate');
  })).rejects.toThrow('roll back truncate');
});

it('configures valid scope paths and only the seven shared tables', async () => {
  const columns = await sql`select table_name,column_name from information_schema.columns where table_schema='public'`;
  const names = new Set(columns.map(c => c.table_name + '.' + c.column_name));
  for (const [table, policy] of Object.entries(AUDITED_TABLES)) {
    let source = table;
    expect(policy.scope?.length ?? 0).toBeLessThanOrEqual(3);
    for (const [fk, parent] of policy.scope ?? []) {
      // An empty key is skipped, so a hop may also start from the audited row itself.
      expect(names.has(source + '.' + fk) || names.has(table + '.' + fk)).toBe(true);
      expect(names.has(parent + '.id')).toBe(true);
      source = parent;
    }
  }
  expect(Object.keys(AUDITED_TABLES).filter(t => AUDITED_TABLES[t]?.tenantLevel).sort()).toEqual([
    'campaigns', 'contract_templates', 'coupons', 'job_titles', 'kpi_templates', 'membership_plans', 'shift_schedules', 'teaching_materials',
  ]);
});

it('keeps deleted members restorable when their sensitive field was empty', async () => {
  const branch = randomUUID(), id = randomUUID();
  await sql.begin(async tx => {
    await tx`insert into branches(id,name,code) values (${branch},'audit','audit')`;
    await tx`insert into members(id,member_code,full_name,phone,branch_id,tenant_id,join_date) values (${id},${id.slice(0,18)},'A','0912345678',${branch},${randomUUID()},current_date)`;
    await tx`delete from members where id=${id}`;
    await tx`delete from branches where id=${branch}`;
  });
  const rows = await sql`select metadata, old_values, new_values from audit_logs where resource_id=${id}`;
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.metadata.redacted ?? []).toEqual([]);
    expect({ ...row.old_values, ...row.new_values }).not.toHaveProperty('id_number');
  }
});

it('scopes legacy documents through the member without recording their title, content or ink', async () => {
  await createTestFixtures();
  try {
    const doc = legacyContractRow();
    await db.insert(legacyContractDocuments).values(doc);
    const [entry] = await sql`select * from audit_logs where resource_id = ${doc.id} and action = 'create'`;
    expect(entry).toMatchObject({ tenant_id: TEST_TENANT_ID, branch_id: TEST_BRANCH_ID, new_values: { member_id: TEST_MEMBER_ID } });
    for (const key of ['content', 'signature', 'title']) expect(entry!.new_values).not.toHaveProperty(key);
  } finally {
    await cleanupTestFixtures();
  }
});
