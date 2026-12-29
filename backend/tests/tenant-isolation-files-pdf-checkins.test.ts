import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import app from '../src/app.js';
import { eq } from 'drizzle-orm';
import { db, files, leads, members, payments } from '../src/db/index.js';
import { fileService } from '../src/services/files.js';
import { closeBrowser, escapeHtml, isAllowedPdfRequest } from '../src/services/pdf.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  memberAuthRequest,
  getAuthToken,
  TEST_BRANCH_ID,
  TEST_TENANT_ID,
  TEST_TENANT_B_ID,
  TEST_BRANCH_B_ID,
  TEST_MEMBER_ID,
  TEST_MEMBER_B_ID,
  TEST_CONTRACT_B_ID,
  TEST_CONTRACT_ID,
} from './helpers.js';

describe('escapeHtml', () => {
  it('escapes script tags and quotes', () => {
    expect(escapeHtml('<script>alert("x")</script>')).toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(escapeHtml(`a&b'c`)).toBe('a&amp;b&#39;c');
  });

  it('handles null and undefined', () => {
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
  });
});

describe('PDF request allowlist', () => {
  it('only allows inline PNGs and about:blank', () => {
    expect(isAllowedPdfRequest('data:image/png;base64,AA==')).toBe(true);
    expect(isAllowedPdfRequest('data:text/html,hi')).toBe(false);
    expect(isAllowedPdfRequest('about:blank')).toBe(true);
    expect(isAllowedPdfRequest('http://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isAllowedPdfRequest('file:///etc/passwd')).toBe(false);
  });
});

describe('Tenant isolation: files, pdf, check-ins, member issues', () => {
  let authToken: string;

  beforeAll(async () => {
    await createTestFixtures();
    authToken = await getAuthToken();
  });

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  it('rejects unauthenticated GET /api/files with 401', async () => {
    const res = await app.request('/api/files');
    expect(res.status).toBe(401);
  });

  it('rejects unauthenticated POST /api/files with 401', async () => {
    const form = new FormData();
    form.set('file', new File(['hello'], 'a.txt', { type: 'text/plain' }));
    const res = await app.request('/api/files', { method: 'POST', body: form });
    expect(res.status).toBe(401);
  });

  it('GET /api/files/stats reaches the stats handler, not GET /:id (#108)', async () => {
    const res = await authRequest('/api/files/stats', { token: authToken });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(typeof body.data.totalFiles).toBe('number');
  });

  it('serves the original signature bytes through the protected download route without R2', async () => {
    const data = Uint8Array.from([137, 80, 78, 71]);
    const stored = await fileService.upload({ name: 'signature.png', type: 'image/png', size: data.length, data: data.buffer },
      { tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, folder: 'contract-signatures' });
    expect(stored).toBeTruthy();
    try {
      const [row] = await db.select({ localContent: files.localContent }).from(files).where(eq(files.id, stored!.id));
      expect(row?.localContent).toMatch(/^v1\./);
      expect(await fileService.getContent(stored!.id, TEST_TENANT_B_ID)).toBeNull();
      const res = await authRequest(stored!.url, { token: authToken });
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toContain('no-store');
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(data);
    } finally {
      await fileService.delete(stored!.id, TEST_TENANT_ID);
    }
  });

  it('rejects ciphertext transplanted from another file row', async () => {
    const dataA = Uint8Array.from([137, 80, 78, 71, 1, 2, 3, 4]);
    const dataB = Uint8Array.from([137, 80, 78, 71, 5, 6, 7, 8]);
    const fileA = await fileService.upload({ name: 'a.png', type: 'image/png', size: dataA.length, data: dataA.buffer },
      { tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, folder: 'contract-signatures' });
    const fileB = await fileService.upload({ name: 'b.png', type: 'image/png', size: dataB.length, data: dataB.buffer },
      { tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, folder: 'contract-signatures' });
    expect(fileA && fileB).toBeTruthy();
    try {
      const [rowA] = await db.select({ localContent: files.localContent }).from(files).where(eq(files.id, fileA!.id));
      await db.update(files).set({ localContent: rowA!.localContent }).where(eq(files.id, fileB!.id));
      expect(await fileService.getContent(fileB!.id, TEST_TENANT_ID)).toBeNull();
      const res = await authRequest(fileB!.url, { token: authToken });
      expect(res.status).toBe(500);
    } finally {
      await fileService.delete(fileA!.id, TEST_TENANT_ID);
      await fileService.delete(fileB!.id, TEST_TENANT_ID);
    }
  });

  it('downloads a rendered contract and invoice for the active branch', async () => {
    const [payment] = await db.insert(payments).values({
      tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, memberId: TEST_MEMBER_ID,
      contractId: TEST_CONTRACT_ID, amount: '100', paymentMethod: 'CASH',
    }).returning({ id: payments.id });
    try {
      for (const path of [`contracts/${TEST_CONTRACT_ID}`, `invoices/${payment.id}`]) {
        const res = await authRequest(`/api/pdf/${path}/pdf`, { token: authToken });
        expect(res.status).toBe(200);
        expect(res.headers.get('Content-Type')).toBe('application/pdf');
        expect(Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
      }
      await db.update(payments).set({ status: 'VOIDED' }).where(eq(payments.id, payment.id));
      const voided = await authRequest(`/api/pdf/invoices/${payment.id}/pdf`, { token: authToken });
      expect(voided.status).toBe(409);
      expect(await voided.json()).toMatchObject({ error: '此筆付款已作廢' });
    } finally {
      await closeBrowser();
      await db.delete(payments).where(eq(payments.id, payment.id));
    }
  });

  it('returns 404 for another tenant contract PDF', async () => {
    const res = await authRequest(`/api/pdf/contracts/${TEST_CONTRACT_B_ID}/pdf`, { token: authToken });
    expect(res.status).toBe(404);
  });

  it('returns 404 for a payment PDF of another tenant', async () => {
    const [foreign] = await db.insert(payments).values({
      tenantId: TEST_TENANT_B_ID, branchId: TEST_BRANCH_B_ID, memberId: TEST_MEMBER_B_ID,
      contractId: TEST_CONTRACT_B_ID, amount: '100', paymentMethod: 'CASH',
    }).returning({ id: payments.id });
    try {
      const res = await authRequest(`/api/pdf/invoices/${foreign!.id}/pdf`, { token: authToken });
      expect(res.status).toBe(404);
    } finally {
      await db.delete(payments).where(eq(payments.id, foreign!.id));
    }
  });

  it('returns 404 when checking in a member of another tenant', async () => {
    const res = await authRequest('/api/check-ins', {
      method: 'POST',
      token: authToken,
      body: JSON.stringify({ memberId: TEST_MEMBER_B_ID, branchId: TEST_BRANCH_ID }),
    });
    expect(res.status).toBe(404);
  });

  it('returns 404 when checking in with another tenant contract', async () => {
    const res = await authRequest('/api/check-ins', {
      method: 'POST',
      token: authToken,
      body: JSON.stringify({
        memberId: TEST_MEMBER_ID,
        branchId: TEST_BRANCH_ID,
        contractId: TEST_CONTRACT_B_ID,
      }),
    });
    expect(res.status).toBe(404);
  });

  it('returns 404 when a member reports an issue against another tenant branch', async () => {
    const res = await memberAuthRequest('/api/member/issues', {
      method: 'POST',
      body: JSON.stringify({
        branchId: TEST_BRANCH_B_ID,
        type: 'EQUIPMENT',
        title: 'Broken treadmill',
        content: 'The treadmill is broken and needs repair.',
      }),
    });
    expect(res.status).toBe(404);
  });
  it('lead conversion stamps the new member with the tenant', async () => {
    const phone = `09${Date.now().toString().slice(-8)}`;
    const created = await authRequest('/api/leads', {
      method: 'POST',
      token: authToken,
      body: JSON.stringify({ fullName: 'Lead Tenant Test', phone, branchId: TEST_BRANCH_ID }),
    });
    expect(created.status).toBe(201);
    const leadId = (await created.json()).data.id as string;

    const res = await authRequest(`/api/leads/${leadId}/convert`, { method: 'POST', token: authToken });
    expect(res.status).toBe(200);
    const memberId = (await res.json()).data.member.id as string;

    try {
      const [member] = await db.select({ tenantId: members.tenantId }).from(members).where(eq(members.id, memberId));
      expect(member.tenantId).toBe(TEST_TENANT_ID);
    } finally {
      await db.delete(leads).where(eq(leads.id, leadId));
      await db.delete(members).where(eq(members.id, memberId));
    }
  });
});
