import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, expect, it } from 'vitest';
import { connectionString } from '../src/db/index.js';
import { createAppRole, missingAuditTriggers, missingSchemaColumns } from '../src/db/audit-setup.js';
import { createFirstAdmin } from '../src/db/first-admin.js';
import { createTestFixtures } from './helpers.js';

const owner = postgres(connectionString, { max: 1 });
const role = 'app_' + randomUUID().replaceAll('-', '').slice(0, 12), password = randomUUID() + "$$'#/?@%";
const url = new URL(connectionString);
url.username = role;
url.password = encodeURIComponent(password);
const app = postgres(url.href, { max: 1 });
afterAll(async () => {
  await app.end();
  await owner.unsafe(`drop owned by ${role}; drop role ${role}`);
  await owner.end();
});

it('reports no missing audit triggers on a prepared database', async () => {
  expect(await missingAuditTriggers()).toEqual([]);
});

it('finds no schema drift on a prepared database', async () => {
  expect(await missingSchemaColumns()).toEqual([]);
});

it('refuses to bootstrap once any account exists', async () => {
  await createTestFixtures();
  await expect(createFirstAdmin({ tenantName: 'X', tenantSlug: 'x-gym', adminEmail: 'a@example.com', platformEmail: 'p@example.com' }))
    .rejects.toThrow(/already exist/);
  // One address for both logins is refused before anything is looked up.
  await expect(createFirstAdmin({ tenantName: 'X', tenantSlug: 'x-gym', adminEmail: 'a@example.com', platformEmail: 'A@example.com' }))
    .rejects.toThrow(/must differ/);
});

it('gives the API role row access without control over auditing', async () => {
  await createAppRole(owner, role, password);
  await createAppRole(owner, role, password); // every deploy repeats it
  const id = randomUUID();
  await app`insert into branches(id,name,code) values (${id},'role','role')`;
  expect(await app`select actor_type from audit_logs where resource_id=${id}`).toHaveLength(1);
  await app`delete from branches where id=${id}`;

  await expect(app`alter table branches disable trigger audit_change`).rejects.toThrow(/must be owner/);
  await expect(app`drop trigger audit_immutable on audit_logs`).rejects.toThrow(/must be owner/);
  await expect(app`update audit_logs set action='x' where resource_id=${id}`).rejects.toThrow(/permission denied/);
  await expect(app`delete from audit_logs where resource_id=${id}`).rejects.toThrow(/permission denied/);
  await expect(app`truncate audit_logs`).rejects.toThrow(/permission denied/);
  const [{ current_user: ownerName }] = await owner`select current_user`;
  await expect(createAppRole(owner, ownerName, password)).rejects.toThrow(/must differ/);
});
