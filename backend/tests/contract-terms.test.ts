import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, contracts, contractTemplates, members, membershipPlans, users, branches } from '../src/db/index.js';
import { renderTerms, TERM_FIELDS, type TermValues } from '../src/services/contract-terms.js';
import { generateContractHtml, loadContractDocument } from '../src/services/pdf.js';
import { encryptField } from '../src/services/personal-data.js';
import { localToday } from '../src/utils/report-dates.js';
import { cleanupTestFixtures, createTestFixtures, createAuthClient, getAuthToken, TEST_BRANCH_ID as branchId,
  TEST_TENANT_ID as tenantId, TEST_CONTRACT_ID as id, TEST_MEMBER_ID as memberId, TEST_PLAN_ID, TEST_COUNT_PLAN_ID,
  TEST_CONTRACT_B_ID, TEST_USER_ID } from './helpers.js';

let api: ReturnType<typeof createAuthClient>;
beforeEach(async () => {
  await createTestFixtures();
  api = createAuthClient(await getAuthToken());
  await db.delete(contractTemplates).where(eq(contractTemplates.tenantId, tenantId));
});
afterEach(cleanupTestFixtures);

const getTerms = (contractId: string) => api.get('/api/contracts/' + contractId + '/terms');
const read = async (contractId: string) => (await getTerms(contractId)).json();
async function publish(body: string, baseVersion: number | null = null, planType = 'COUNT_BASED') {
  const result = await api.post('/api/contract-templates', { name: '測試', body, baseVersion, planType });
  expect(result.status).toBe(201);
  return (await result.json()).template.id;
}
async function create() {
  const result = await api.post('/api/contracts', { memberId, branchId, planId: TEST_COUNT_PLAN_ID, startDate: localToday(), totalAmount: 9999 });
  expect(result.status).toBe(201);
  return (await result.json()).data.id;
}

it('renders all 14 fields exactly once, including literal replacements and missing values', () => {
  const values = Object.fromEntries(TERM_FIELDS.map(field => [field, field])) as TermValues;
  expect(renderTerms(TERM_FIELDS.map(f => '{{ ' + f + ' }}').join('|'), values)).toBe(TERM_FIELDS.join('|'));
  for (const name of ['{{總金額}}', 'A$&B']) {
    expect(renderTerms('{{會員姓名}} {{地址}} {{銷售人員}}', { ...values, 會員姓名: name, 地址: null, 銷售人員: null })).toBe(name + ' — —');
  }
});

it('shares literal terms between API and escaped HTML, masks ID and rounds unit prices', async () => {
  const number = 'A123456789';
  await db.update(members).set({ fullName: '王<b>', idNumber: encryptField('members.id_number:' + memberId, number) }).where(eq(members.id, memberId));
  await publish('{{會員姓名}} {{身分證末四碼}} {{售出堂數}} {{單堂價}} {{總金額}} {{地址}} {{銷售人員}}\n<script>');
  const draft = await create();
  const response = await read(draft);
  expect(response.terms.text).toBe('王<b> ****6789 10 NT$ 1,000 NT$ 9,999 — —\n<script>');
  expect(JSON.stringify(response)).not.toContain(number);
  const doc = await loadContractDocument(draft, tenantId, [branchId]);
  const html = generateContractHtml(doc!.data, doc!.terms);
  expect(html).toContain('王&lt;b&gt; ****6789 10 NT$ 1,000 NT$ 9,999 — —\n&lt;script&gt;');
  expect(html).not.toContain(number);
});

it('pins each draft and uses the active version only when no template was saved', async () => {
  const old = await create();
  expect((await read(old)).terms).toBeNull();
  const doc = await loadContractDocument(old, tenantId, [branchId]);
  expect(generateContractHtml(doc!.data, doc!.terms)).toContain('尚未設定合約條款，本文件不可用於簽約');
  await publish('甲');
  const pinned = await create();
  await publish('乙', 1);
  expect((await read(pinned)).terms).toMatchObject({ version: 1, text: '甲' });
  expect((await read(old)).terms).toMatchObject({ version: 2, text: '乙' });
  expect((await read(await create())).terms).toMatchObject({ version: 2, text: '乙' });
});

it('pins current templates on renewal and transfer, with no unit price for time plans', async () => {
  const templateId = await publish('{{單堂價}}', null, 'TIME_BASED');
  await db.update(membershipPlans).set({ allowTransfer: true }).where(eq(membershipPlans.id, TEST_PLAN_ID));
  const recipient = randomUUID();
  await db.insert(members).values({ id: recipient, fullName: '受讓人', phone: '0988123456', memberCode: 'TM002',
    status: 'ACTIVE', joinDate: localToday(), tenantId, branchId });
  const path = '/api/contracts/' + id;
  const renewal = await api.post(path + '/renew', {});
  const transfer = await api.post(path + '/transfer', { toMemberId: recipient });
  expect(renewal.status).toBe(201);
  expect(transfer.status).toBe(201);
  for (const newId of [(await renewal.json()).data.id, (await transfer.json()).data.contract.id]) {
    const [row] = await db.select().from(contracts).where(eq(contracts.id, newId));
    expect(row!.templateId).toBe(templateId);
    expect((await read(newId)).terms.text).toBe('—');
  }
});

it('hides cross-tenant and cross-branch terms, including a member who moved', async () => {
  expect((await getTerms(TEST_CONTRACT_B_ID)).status).toBe(404);
  const other = randomUUID();
  await db.insert(branches).values({ id: other, name: '別店', code: 'TM02', tenantId, status: 'published' });
  await db.update(users).set({ role: 'manager' }).where(eq(users.id, TEST_USER_ID));
  await db.update(members).set({ branchId: other }).where(eq(members.id, memberId));
  const hidden = await getTerms(id);
  expect(hidden.status).toBe(404);
  expect((await hidden.json()).error).toBe('會員不在您可管理的分店，請由管理員協助');
  await db.update(contracts).set({ branchId: other }).where(eq(contracts.id, id));
  expect((await getTerms(id)).status).toBe(404);
});
