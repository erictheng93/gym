import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { contracts, db, members, payments } from '../src/db/index.js';
import {
  authRequest, cleanupTestFixtures, createTestFixtures, getAuthToken,
  TEST_BRANCH_ID, TEST_CONTRACT_ID, TEST_MEMBER_ID, TEST_PLAN_ID, TEST_TENANT_ID,
} from './helpers.js';

// Exercise the real queries on either side of the cap without seeding 50,001 rows.
vi.mock('../src/services/export.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/services/export.js')>(),
  EXPORT_ROW_LIMIT: 1,
}));

let token: string;
beforeAll(async () => {
  await createTestFixtures();
  token = await getAuthToken();
  const scope = { tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID };
  await db.insert(members).values({
    ...scope, memberCode: 'M000002', fullName: 'Second Member', phone: '0912345679',
    email: 'second@test.test', status: 'ACTIVE', joinDate: '2026-01-01',
  });
  await db.insert(contracts).values({
    ...scope, contractNo: 'C000002', memberId: TEST_MEMBER_ID, planId: TEST_PLAN_ID,
    startDate: '2026-01-01', endDate: '2026-02-01', originalEndDate: '2026-02-01',
    totalAmount: '1000', paidAmount: '1000', status: 'ACTIVE', paymentStatus: 'PAID', termsAccepted: true,
  });
  await db.insert(payments).values(['2026-01-01', '2026-01-02'].map(date => ({
    ...scope, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID,
    amount: '500', paymentMethod: 'CASH' as const, paymentDate: new Date(date + 'T04:00:00Z'),
  })));
});

afterAll(async () => {
  await db.delete(payments).where(eq(payments.contractId, TEST_CONTRACT_ID));
  await cleanupTestFixtures();
});

it.each([
  ['members', 'ids=' + TEST_MEMBER_ID, ['M000001', 'Test Member']],
  ['contracts', 'ids=' + TEST_CONTRACT_ID, ['C000001', 'Test Member', 'Test Monthly Plan', '有效', '1000']],
  ['payments', 'endDate=2026-01-01', ['Test Member', 'M000001', '500', '現金', '2026-01-01', '收入']],
])('rejects oversized %s exports and allows exactly the limit after filtering', async (resource, filter, cells) => {
  const path = '/api/' + resource + '/export?branchId=' + TEST_BRANCH_ID;
  for (const format of ['csv', 'xlsx']) {
    const res = await authRequest(path + '&format=' + format, { token });
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ success: false, error: expect.stringContaining('縮小篩選範圍') });
  }
  const filtered = await authRequest(path + '&' + filter, { token });
  expect(filtered.status).toBe(200);
  const lines = (await filtered.text()).trim().split(/\r?\n/);
  expect(lines).toHaveLength(2);
  expect(lines[1]!.split(',')).toEqual(expect.arrayContaining(cells));
});
