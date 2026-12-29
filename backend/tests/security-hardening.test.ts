import { randomBytes } from 'node:crypto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { generateCsv, type ExportColumn } from '../src/services/export.js';
import { generateOtp } from '../src/services/otp.js';

it('requires MEMBER_APP_URL before the production API listens', async () => {
  const serve = vi.fn();
  vi.doMock('@hono/node-server', () => ({ serve }));
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('ENABLE_CRON', 'false');
  vi.stubEnv('PERSONAL_DATA_KEY', randomBytes(32).toString('hex'));
  vi.stubEnv('MEMBER_JWT_SECRET', 'm'.repeat(40));
  vi.stubEnv('COACH_JWT_SECRET', 'c'.repeat(40));
  vi.stubEnv('CHECKIN_QR_SECRET', 'q'.repeat(40));
  try {
    vi.stubEnv('MEMBER_APP_URL', '  ');
    vi.resetModules();
    await expect(import('../src/app.js')).rejects.toThrow('MEMBER_APP_URL');
    expect(serve).not.toHaveBeenCalled();
    vi.stubEnv('MEMBER_APP_URL', 'https://members.example.test');
    vi.resetModules();
    await import('../src/app.js');
    expect(serve).toHaveBeenCalledOnce();
  } finally {
    vi.doUnmock('@hono/node-server');
    vi.unstubAllEnvs();
    vi.resetModules();
  }
});

// Regression tests for security issues #7 (OTP), #9 (JWT secrets), #10 (CSV injection)

describe('CSV formula injection (#10)', () => {
  const columns: ExportColumn[] = [{ header: 'v', key: 'v' }];
  const body = (v: unknown) =>
    generateCsv(columns, [{ v }]).buffer!.toString('utf-8').replace('﻿', '').split('\r\n')[1];

  it.each(['=1+1', '@SUM(A1)', '+1+1', '-2+3', '\tcmd', '\rcmd'])('neutralizes %j', value => {
    expect(body(value).replace(/^"|"$/g, '')).toMatch(/^'/);
  });

  it('keeps the prefixed quote and still quotes special chars', () => {
    expect(body('=1,2')).toBe(`"'=1,2"`);
  });

  it('does not mangle numeric values or plain text', () => {
    expect(body(-50)).toBe('-50');
    expect(body('-50.5')).toBe('-50.5');
    expect(body('Alice')).toBe('Alice');
  });

  it('neutralizes headers too', () => {
    const csv = generateCsv([{ header: '=evil()', key: 'v' }], []).buffer!.toString('utf-8');
    expect(csv).toContain("'=evil()");
  });
});

describe('OTP generation (#7)', () => {
  it('uses a CSPRNG, not Math.random, and yields 6 digits', () => {
    const spy = vi.spyOn(Math, 'random');
    for (let i = 0; i < 200; i++) {
      expect(generateOtp()).toMatch(/^[1-9]\d{5}$/);
    }
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('JWT secrets in production (#9)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  const good = 'x'.repeat(40);
  const modules = [
    ['../src/services/member-jwt.js', 'MEMBER_JWT_SECRET'],
    ['../src/services/coach-jwt.js', 'COACH_JWT_SECRET'],
  ] as const;

  it.each(modules)('%s throws without %s in production', async (mod, name) => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('JWT_SECRET', good); // shared secret must not be used as fallback
    vi.stubEnv(name, '');
    vi.resetModules();
    await expect(import(mod)).rejects.toThrow(name);
  });

  it.each(modules)('%s rejects default and short secrets in production', async (mod, name) => {
    vi.stubEnv('NODE_ENV', 'production');
    for (const bad of ['dev-secret-change-in-production', 'change-me-in-production', 'short']) {
      vi.stubEnv(name, bad);
      vi.resetModules();
      await expect(import(mod)).rejects.toThrow(name);
    }
  });

  it('loads with a strong secret in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MEMBER_JWT_SECRET', good);
    vi.resetModules();
    await expect(import('../src/services/member-jwt.js')).resolves.toBeDefined();
  });

  it('rejects a coach secret equal to the member secret in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MEMBER_JWT_SECRET', good);
    vi.stubEnv('COACH_JWT_SECRET', good);
    vi.resetModules();
    await expect(import('../src/services/coach-jwt.js')).rejects.toThrow('must differ');
    vi.stubEnv('COACH_JWT_SECRET', 'y'.repeat(40));
    vi.resetModules();
    await expect(import('../src/services/coach-jwt.js')).resolves.toBeDefined();
  });
});

describe('public error responses', () => {
  it('returns only public errors when PDF and check-in queries fail', async () => {
    const { createTestFixtures, cleanupTestFixtures, authRequest, getAuthToken, TEST_MEMBER_ID } = await import('./helpers.js');
    const { db } = await import('../src/db/index.js');
    await createTestFixtures();
    try {
      const token = await getAuthToken();
      // Fail the report query while keeping authentication and tenant lookups real.
      const select = db.select.bind(db);
      const failure = vi.spyOn(db, 'select').mockImplementation(fields => {
        if (fields && ('contractNo' in fields || 'receiptNo' in fields || 'checkIn' in fields)) {
          throw new Error('synthetic internal query failure');
        }
        return select(fields);
      });
      try {
        for (const [path, error] of [
          [`/api/pdf/contracts/${TEST_MEMBER_ID}/pdf`, 'PDF 產生失敗'],
          [`/api/pdf/invoices/${TEST_MEMBER_ID}/pdf`, 'PDF 產生失敗'],
          [`/api/check-ins?memberId=${TEST_MEMBER_ID}`, '查詢入場紀錄失敗'],
          ['/api/check-ins?startDate=2026-12-10', '查詢入場紀錄失敗'],
        ]) {
          const response = await authRequest(path, { token });
          expect(response.status, path).toBe(500);
          expect(await response.json(), path).toEqual({ success: false, error });
        }
      } finally {
        failure.mockRestore();
      }
    } finally {
      await cleanupTestFixtures();
    }
  });

  it('keeps the database failure out of the health response', async () => {
    const { default: app } = await import('../src/app.js');
    const { db } = await import('../src/db/index.js');
    const failure = vi.spyOn(db, 'execute').mockRejectedValueOnce(new Error('synthetic database connection failure'));
    try {
      const response = await app.request('/health');
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        status: 'unhealthy', timestamp: expect.any(String), services: { api: 'up', database: 'down' },
      });
    } finally {
      failure.mockRestore();
    }
  });

  it('returns a generic failure for both export formats', async () => {
    const { generateExcel } = await import('../src/services/export.js');
    const rows = [{ get value() { throw new Error('synthetic internal export failure'); } }];
    const columns = [{ header: 'Value', key: 'value' }];
    for (const generate of [generateCsv, generateExcel]) {
      expect(await generate(columns, rows)).toEqual({ success: false, error: '匯出失敗' });
    }
  });
});
