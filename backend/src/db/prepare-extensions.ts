import postgres from 'postgres';
import { connectionString } from './index.js';

const client = postgres(connectionString, { max: 1 });
try {
  await client`CREATE EXTENSION IF NOT EXISTS pg_trgm`;
} finally {
  await client.end();
}
