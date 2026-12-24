import { describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { db } from '../src/db/index.js';
import { errorForLog } from '../src/utils/error-log.js';

describe('errorForLog', () => {
  it('names the database error and its origin without the query parameters', async () => {
    const error = await db.execute(sql`select ${'x0912345678'}::text::int`).catch(e => e);
    expect(String(error.stack)).toContain('0912345678');
    const logged = errorForLog(error);
    expect(logged.code).toBe('22P02');
    expect(logged.stack).toContain('error-log.test.ts');
    expect(JSON.stringify(logged)).not.toContain('0912345678');
  });

  it('keeps the message of a programming error', () => {
    expect(errorForLog(new TypeError('x is not a function'))).toMatchObject({ name: 'TypeError', message: 'x is not a function' });
  });

  it('drops a JSON syntax error message, which quotes the body', () => {
    let error: unknown;
    try { JSON.parse('0912345678x'); } catch (e) { error = e; }
    expect(JSON.stringify(errorForLog(error))).not.toContain('0912345678');
  });

  it('accepts a thrown non-error', () => {
    expect(errorForLog('0912345678')).toEqual({ name: 'string' });
  });
});
