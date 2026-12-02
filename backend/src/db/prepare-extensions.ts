import { readFile } from 'node:fs/promises';
import postgres from 'postgres';
import { connectionString } from './index.js';

const client = postgres(connectionString, { max: 1 });
try {
  await client.unsafe(await readFile(new URL('./check-hono-layout.sql', import.meta.url), 'utf8'));
  await client`CREATE EXTENSION IF NOT EXISTS pg_trgm`;
} finally {
  await client.end();
}
