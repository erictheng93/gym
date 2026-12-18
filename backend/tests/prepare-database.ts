// Creates the test database if it is missing and pushes the schema into it, as CI does.
import { spawnSync } from 'node:child_process';
import postgres from 'postgres';
import { testDatabaseUrl } from './test-database.js';

const url = new URL(testDatabaseUrl);
const name = decodeURIComponent(url.pathname.slice(1));
url.pathname = '/postgres';
const admin = postgres(url.href, { max: 1 });
try {
  const [found] = await admin`select 1 from pg_database where datname = ${name}`;
  if (!found) await admin.unsafe(`create database "${name.replaceAll('"', '""')}"`);
} finally {
  await admin.end();
}
const push = spawnSync('bun', ['run', 'db:push'], { env: { ...process.env, DATABASE_URL: testDatabaseUrl }, stdio: ['ignore', 'inherit', 'inherit'] });
process.exit(push.status ?? 1);
