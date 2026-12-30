import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db, files, users, auditLogs, contractTemplates } from '../src/db/index.js';
import { closeBrowser } from '../src/services/pdf.js';
import { cleanupTestFixtures, createTestFixtures, createAuthClient, getAuthToken,
  TEST_USER_ID, TEST_TENANT_ID, TEST_TENANT_B_ID } from './helpers.js';

const path = '/api/contract-templates';
const first = { name: ' 測試版 ', planType: 'COUNT_BASED', body: ' <script>{{ 會員姓名 }}</script> ', baseVersion: null };
let api: ReturnType<typeof createAuthClient>;
beforeAll(async () => {
  await createTestFixtures();
  api = createAuthClient(await getAuthToken());
});
afterAll(cleanupTestFixtures);
afterAll(closeBrowser);
beforeEach(async () => {
  await db.delete(contractTemplates).where(eq(contractTemplates.tenantId, TEST_TENANT_ID));
});

it('publishes immutable versions, preserves literal markup, and audits replacement', async () => {
  const published = await api.post(path, first);
  expect(published.status).toBe(201);
  expect(await published.json()).toMatchObject({ success: true, data: { version: 1, name: '測試版' } });
  expect((await api.post(path, { ...first, body: '新版', baseVersion: 1 })).status).toBe(201);
  const result = await (await api.get(path)).json();
  expect(result.success).toBe(true);
  const { templates, fields } = result.data;
  expect(fields).toHaveLength(14);
  expect(templates).toMatchObject([
    { version: 2, isActive: true, body: '新版', createdBy: TEST_USER_ID },
    { version: 1, isActive: false, name: '測試版', body: '<script>{{ 會員姓名 }}</script>' },
  ]);
  const logs = await db.select().from(auditLogs).where(inArray(auditLogs.resourceId, [templates[0].id, templates[1].id]));
  expect(logs.filter(l => l.operationId === logs.find(row => row.resourceId === templates[0].id)?.operationId)
    .map(l => l.action).sort()).toEqual(['create', 'update']);
});

it('keeps both plan types active and isolates templates by tenant', async () => {
  await db.insert(contractTemplates).values({ tenantId: TEST_TENANT_B_ID, name: '別館', body: '測試', planType: 'TIME_BASED', version: 1 });
  for (const planType of ['TIME_BASED', 'COUNT_BASED']) expect((await api.post(path, { ...first, planType })).status).toBe(201);
  const { templates } = (await (await api.get(path)).json()).data;
  expect(templates).toHaveLength(2);
  for (const row of templates) expect(row).toMatchObject({ isActive: true, tenantId: TEST_TENANT_ID, version: 1 });
});

it.each(['manager', 'staff', 'hr', 'marketing'] as const)('restricts %s access at the route', async role => {
  await db.update(users).set({ role }).where(eq(users.id, TEST_USER_ID));
  try {
    expect((await api.get(path)).status).toBe(role === 'manager' ? 200 : 403);
    expect((await api.post(path, first)).status).toBe(403);
    expect((await api.post(path + '/preview', { ...first, format: 'text' })).status).toBe(403);
  } finally {
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
  }
});

it('rejects unknown fields, malformed braces, blank and oversized content without publishing', async () => {
  for (const body of ['{{會員性名}}', '{{會員姓名', '{{會員姓名}}}', '{文字}', '   ', '甲'.repeat(20001)]) {
    const response = await api.post(path, { ...first, body });
    expect(response.status).toBe(400);
    if (body === '{{會員性名}}') expect((await response.json()).error).toBe('不認得的欄位：{{會員性名}}');
  }
  expect((await (await api.get(path)).json()).data.templates).toEqual([]);
});

it('rejects a future base version without deactivating the current template', async () => {
  expect((await api.post(path, first)).status).toBe(201);
  const response = await api.post(path, { ...first, baseVersion: 2 });
  expect(response.status).toBe(409);
  expect(await db.select().from(contractTemplates).where(eq(contractTemplates.tenantId, TEST_TENANT_ID)))
    .toMatchObject([{ version: 1, isActive: true }]);
});

it.each([null, 1])('publishes exactly once when racing from base %s', async baseVersion => {
  if (baseVersion) await api.post(path, first);
  const responses = await Promise.all(['甲', '乙'].map(body => api.post(path, { ...first, baseVersion, body })));
  expect(responses.map(r => r.status).sort()).toEqual([201, 409]);
  expect((await responses.find(r => r.status === 409)!.json()).error).toBe('範本已被更新，請重新載入');
  const { templates } = (await (await api.get(path)).json()).data;
  expect(templates.filter((t: { isActive: boolean }) => t.isActive)).toMatchObject([{ version: (baseVersion ?? 0) + 1 }]);
});

it('previews text and PDF from fictional data without saving either', async () => {
  const countFiles = () => db.select({ id: files.id }).from(files).where(eq(files.tenantId, TEST_TENANT_ID));
  const before = await countFiles();
  const preview = (format: string, body = first.body) => api.post(path + '/preview', { planType: first.planType, body, format });
  expect((await preview('text', '{{錯字}}')).status).toBe(400);
  const result = await preview('text');
  expect(result.status).toBe(200);
  const body = await result.json();
  expect(body.success).toBe(true);
  const { text } = body.data;
  expect([text.slice(0, 8), text.slice(-9)]).toEqual(['<script>', '</script>']);
  expect(text.slice(8, -9)).toMatch(/^[^{}]+$/);
  const pdf = await preview('pdf');
  expect(pdf.headers.get('content-type')).toBe('application/pdf');
  expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
  expect(await countFiles()).toEqual(before);
  expect((await (await api.get(path)).json()).data.templates).toEqual([]);
});
