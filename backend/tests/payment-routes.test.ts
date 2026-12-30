import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';

// =============================================================================
// Constants
// =============================================================================

vi.mock('../src/services/member-status.js', () => ({ expireMemberIfNoContract: vi.fn() }));

const TEST_TENANT_ID = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const TEST_USER = { id: 'user-1', employeeId: 'emp-1', username: 'testuser', role: 'admin' };
const BRANCH_ID = 'bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb';
const MEMBER_ID = 'cccccccc-cccc-4ccc-accc-cccccccccccc';
const CONTRACT_ID = 'dddddddd-dddd-4ddd-addd-dddddddddddd';
const PAYMENT_ID = 'eeeeeeee-eeee-4eee-aeee-eeeeeeeeeeee';

// =============================================================================
// Mock middleware (pass-through, sets auth context)
// =============================================================================

vi.mock('../src/middleware/index.js', () => ({
  requireRole: () => async (_c: unknown, next: () => Promise<void>) => next(),
  requireAuth: vi.fn(async (c: any, next: any) => {
    c.set('user', TEST_USER);
    await next();
  }),
  requireTenant: vi.fn(async (c: any, next: any) => {
    c.set('tenantId', TEST_TENANT_ID);
    await next();
  }),
}));

// =============================================================================
// Mock DB — chainable query builder with sequential result queue
// =============================================================================

let dbResults: any[] = [];

const chainFns: Record<string, Mock<(...args: any[]) => any>> = {};
const CHAIN_METHODS = [
  'select', 'from', 'where', 'limit', 'offset',
  'leftJoin', 'innerJoin', 'orderBy',
  'insert', 'values', 'returning',
  'update', 'set', 'for',
];

let chain: any;

(function initChain() {
  chain = {};
  for (const m of CHAIN_METHODS) {
    chainFns[m] = vi.fn((..._args: any[]) => chain);
    chain[m] = chainFns[m];
  }
  // Each `await` on the chain consumes the next value from dbResults
  chain.then = function (onFulfill?: any, onReject?: any) {
    const result = dbResults.shift();
    if (result instanceof Error) {
      return Promise.reject(result).then(onFulfill, onReject);
    }
    return Promise.resolve(result).then(onFulfill, onReject);
  };
})();

vi.mock('../src/services/booking.js', () => ({
  prepareContractBookings: vi.fn(),
  cancelContractBookings: vi.fn(),
}));

// Contracts with instalments run against Postgres in receivables.test.ts
vi.mock('../src/services/contract-receivables.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/services/contract-receivables.js')>(), instalmentsOf: async () => [],
}));

const mockTransaction = vi.fn();

vi.mock('../src/db/index.js', () => ({
  PAYMENT_RECORD_STATUS: ['PENDING', 'COMPLETED', 'FAILED', 'VOIDED'],
  db: {
    select: (...args: any[]) => { chainFns.select(...args); return chain; },
    insert: (...args: any[]) => { chainFns.insert(...args); return chain; },
    update: (...args: any[]) => { chainFns.update(...args); return chain; },
    // The transaction callback runs against the same chainable builder (this = db)
    transaction(cb: (tx: unknown) => unknown) { mockTransaction(); return cb(this); },
  },
  payments: {
    id: 'id', contractId: 'contractId', memberId: 'memberId',
    branchId: 'branchId', amount: 'amount', type: 'type',
    paymentMethod: 'paymentMethod', paymentDate: 'paymentDate',
    receiptNo: 'receiptNo', notes: 'notes', createdAt: 'createdAt',
    createdBy: 'createdBy', tenantId: 'tenantId', status: 'payments.status',
  },
  contracts: {
    id: 'contracts.id', contractNo: 'contractNo', totalAmount: 'totalAmount',
    paymentStatus: 'paymentStatus', paidAmount: 'paidAmount', updatedAt: 'updatedAt', status: 'status',
    tenantId: 'contracts.tenantId', memberId: 'contracts.memberId',
  },
  members: {
    id: 'members.id', fullName: 'fullName', memberCode: 'memberCode',
    tenantId: 'members.tenantId', branchId: 'members.branchId',
  },
  branches: {
    id: 'id', tenantId: 'tenantId',
  },
  membershipPlans: { id: 'membershipPlans.id', planType: 'planType' },
}));

// =============================================================================
// Mock drizzle-orm helpers
// =============================================================================

vi.mock('drizzle-orm', () => ({
  eq: vi.fn((a: any, b: any) => ({ _op: 'eq', a, b })),
  and: vi.fn((...args: any[]) => ({ _op: 'and', args })),
  or: vi.fn((...args: any[]) => ({ _op: 'or', args })),
  ilike: vi.fn((col: any, pattern: any) => ({ _op: 'ilike', col, pattern })),
  sql: vi.fn((...args: any[]) => args),
  desc: vi.fn((col: any) => ({ _op: 'desc', col })),
  sum: vi.fn((col: any) => ({ _op: 'sum', col })),
  inArray: vi.fn((col: any, vals: any) => ({ _op: 'inArray', col, vals })),
}));

// =============================================================================
// Import AFTER mock setup
// =============================================================================

import app from '../src/routes/payments.js';
import { clearTenantCache } from '../src/utils/tenant-cache.js';
import { localToday } from '../src/utils/report-dates.js';

// =============================================================================
// TESTS
// =============================================================================

describe('Payment Routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbResults = [];
    clearTenantCache();
  });

  // Helper to POST a payment
  function postPayment(body: Record<string, any>) {
    return app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  const validBody = {
    contractId: CONTRACT_ID,
    memberId: MEMBER_ID,
    amount: 5000,
    paymentMethod: 'CASH' as const,
    branchId: BRANCH_ID,
  };

  // ---------------------------------------------------------------------------
  // GET / — List payments
  // ---------------------------------------------------------------------------

  describe('GET /', () => {
    // conditions of the payments list query (the first and() passed to where)
    const listWhereArgs = () =>
      chainFns.where.mock.calls.map((call) => call[0]).find((arg) => arg?._op === 'and')?.args;

    it('沒有分店時應該返回空陣列', async () => {
      dbResults.push([]); // tenant branches → empty

      const res = await app.request('/', { method: 'GET' });
      const json = await res.json() as any;

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.data).toEqual([]);
      expect(json.meta.total).toBe(0);
    });

    it('應該返回分頁的付款列表', async () => {
      dbResults.push([{ id: BRANCH_ID }]);   // tenant branches
      dbResults.push([{ count: 1 }]);         // count
      dbResults.push([{                        // payments list
        payment: { id: PAYMENT_ID, amount: '5000', type: 'INCOME' },
        member: { id: MEMBER_ID, fullName: 'Test User', memberCode: 'M001' },
        contract: { id: CONTRACT_ID, contractNo: 'C001' },
      }]);

      const res = await app.request('/', { method: 'GET' });
      const json = await res.json() as any;

      expect(res.status).toBe(200);
      expect(json.data).toHaveLength(1);
      expect(json.data[0].id).toBe(PAYMENT_ID);
      expect(json.data[0].member.fullName).toBe('Test User');
      expect(json.data[0].contract.contractNo).toBe('C001');
      expect(json.meta).toEqual({
        total: 1, page: 1, limit: 20, totalPages: 1,
      });
    });

    it('應該支援 branchId、memberId、contractId 篩選', async () => {
      dbResults.push([{ id: BRANCH_ID }]);
      dbResults.push([{ count: 0 }]);
      dbResults.push([]);

      const res = await app.request(
        `/?branchId=${BRANCH_ID}&memberId=${MEMBER_ID}&contractId=${CONTRACT_ID}`,
        { method: 'GET' },
      );

      expect(res.status).toBe(200);
      expect(listWhereArgs()).toEqual(expect.arrayContaining([
        { _op: 'eq', a: 'branchId', b: BRANCH_ID },
        { _op: 'eq', a: 'memberId', b: MEMBER_ID },
        { _op: 'eq', a: 'contractId', b: CONTRACT_ID },
      ]));
    });

    it('應該遵循 page 和 limit 參數', async () => {
      dbResults.push([{ id: BRANCH_ID }]);
      dbResults.push([{ count: 100 }]);
      dbResults.push([]);

      const res = await app.request('/?page=3&limit=10', { method: 'GET' });
      const json = await res.json() as any;

      expect(json.meta.page).toBe(3);
      expect(json.meta.limit).toBe(10);
      expect(json.meta.totalPages).toBe(10);
      expect(chainFns.limit).toHaveBeenCalledWith(10);
      expect(chainFns.offset).toHaveBeenCalledWith(20);
    });

    it('應該支援 type、status 與 search 篩選（admin-web 收款頁的篩選列）', async () => {
      dbResults.push([{ id: BRANCH_ID }]);
      dbResults.push([{ count: 0 }]);
      dbResults.push([]);

      const res = await app.request('/?type=REFUND&status=PENDING&search=C001', { method: 'GET' });

      expect(res.status).toBe(200);
      const whereArgs = listWhereArgs();
      expect(whereArgs).toEqual(expect.arrayContaining([
        { _op: 'eq', a: 'type', b: 'REFUND' },
        { _op: 'eq', a: 'payments.status', b: 'PENDING' },
        expect.objectContaining({ _op: 'or' }),
      ]));
    });

    it('未知的 type / status 值會被忽略', async () => {
      dbResults.push([{ id: BRANCH_ID }]);
      dbResults.push([{ count: 0 }]);
      dbResults.push([]);

      await app.request('/?type=BOGUS&status=BOGUS', { method: 'GET' });

      const whereArgs = listWhereArgs();
      expect(whereArgs).toHaveLength(1); // branch condition only
    });

    it('日期格式錯誤應該返回 400', async () => {
      const res = await app.request('/?startDate=2024-13-45', { method: 'GET' });
      expect(res.status).toBe(400);
      // Date.parse rolls Feb 30 over to March; PostgreSQL's ::date would 500 on it
      expect((await app.request('/?startDate=2026-02-30', { method: 'GET' })).status).toBe(400);
    });

    it('limit 應該上限為 100', async () => {
      dbResults.push([{ id: BRANCH_ID }]);
      dbResults.push([{ count: 0 }]);
      dbResults.push([]);

      const res = await app.request('/?limit=999', { method: 'GET' });
      const json = await res.json() as any;

      expect(json.meta.limit).toBe(100);
      expect(chainFns.limit).toHaveBeenCalledWith(100);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /summary
  // ---------------------------------------------------------------------------

  describe('GET /summary', () => {
    it('沒有分店時應該返回全零', async () => {
      dbResults.push([]);

      const res = await app.request('/summary', { method: 'GET' });
      const json = await res.json() as any;

      expect(res.status).toBe(200);
      expect(json.data).toEqual({
        totalIncome: 0, totalRefund: 0, netIncome: 0, paymentCount: 0,
      });
    });

    it('應該正確計算收支摘要', async () => {
      dbResults.push([{ id: BRANCH_ID }]);  // branches
      dbResults.push([{ totalIncome: '50000', totalRefund: '5000', count: 10 }]); // single summary query

      const res = await app.request('/summary', { method: 'GET' });
      const json = await res.json() as any;

      expect(json.data.totalIncome).toBe(50000);
      expect(json.data.totalRefund).toBe(5000);
      expect(json.data.netIncome).toBe(45000);
      expect(json.data.paymentCount).toBe(10);
    });

    it('sum 為 null 時應該視為 0', async () => {
      dbResults.push([{ id: BRANCH_ID }]);
      dbResults.push([{ totalIncome: null, totalRefund: null, count: 0 }]);

      const res = await app.request('/summary', { method: 'GET' });
      const json = await res.json() as any;

      expect(json.data.totalIncome).toBe(0);
      expect(json.data.totalRefund).toBe(0);
      expect(json.data.netIncome).toBe(0);
    });

    it('應該支援日期區間篩選', async () => {
      dbResults.push([{ id: BRANCH_ID }]);
      dbResults.push([{ totalIncome: '10000', totalRefund: '0', count: 3 }]);

      const res = await app.request(
        '/summary?startDate=2024-01-01&endDate=2024-01-31',
        { method: 'GET' },
      );

      expect(res.status).toBe(200);
      expect((await res.json() as any).data.totalIncome).toBe(10000);
      // both bounds reach the query (the mocked sql tag keeps its parameters)
      const summaryWhere = chainFns.where.mock.calls.map((call) => call[0]).find((arg) => arg?._op === 'and');
      expect(summaryWhere.args).toContainEqual(expect.arrayContaining(['paymentDate', '2024-01-01']));
      expect(summaryWhere.args).toContainEqual(expect.arrayContaining(['paymentDate', '2024-01-31']));
    });

    it('日期格式錯誤應該返回 400 而不是 500', async () => {
      const res = await app.request('/summary?endDate=not-a-date', { method: 'GET' });
      expect(res.status).toBe(400);
    });

    it('應該支援 branchId 篩選', async () => {
      dbResults.push([{ id: BRANCH_ID }]);
      dbResults.push([{ totalIncome: '8000', totalRefund: '1000', count: 5 }]);

      const res = await app.request(`/summary?branchId=${BRANCH_ID}`, {
        method: 'GET',
      });
      const json = await res.json() as any;

      expect(res.status).toBe(200);
      expect(json.data.netIncome).toBe(7000);
      // open / failed gateway checkouts are not revenue
      expect(chainFns.where).toHaveBeenCalledWith(expect.objectContaining({
        args: expect.arrayContaining([{ _op: 'eq', a: 'payments.status', b: 'COMPLETED' }]),
      }));
    });
  });

  // ---------------------------------------------------------------------------
  // GET /:id — Payment detail
  // ---------------------------------------------------------------------------

  describe('GET /:id', () => {
    it('應該返回付款詳情含 member 和 contract', async () => {
      dbResults.push([{ id: BRANCH_ID, tenantId: TEST_TENANT_ID }]);
      dbResults.push([{
        payment: { id: PAYMENT_ID, amount: '5000', type: 'INCOME', branchId: BRANCH_ID },
        member: { id: MEMBER_ID, fullName: 'Test User' },
        contract: { id: CONTRACT_ID, contractNo: 'C001' },
      }]);

      const res = await app.request(`/${PAYMENT_ID}`, { method: 'GET' });
      const json = await res.json() as any;

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.data.id).toBe(PAYMENT_ID);
      expect(json.data.member.fullName).toBe('Test User');
      expect(json.data.contract.contractNo).toBe('C001');
    });

    it('找不到付款記錄應該返回 404', async () => {
      dbResults.push([{ id: BRANCH_ID }], []);

      const res = await app.request(`/${PAYMENT_ID}`, { method: 'GET' });
      const json = await res.json() as any;

      expect(res.status).toBe(404);
      expect(json.error).toBe('付款紀錄不存在');
    });

    it('分店不在租戶內應該返回 404（與不存在無法區分）', async () => {
      dbResults.push([]); // branch not in tenant
      dbResults.push([{
        payment: { id: PAYMENT_ID, branchId: BRANCH_ID },
        member: null,
        contract: null,
      }]);

      const res = await app.request(`/${PAYMENT_ID}`, { method: 'GET' });
      const json = await res.json() as any;

      expect(res.status).toBe(404);
      expect(json.error).toBe('付款紀錄不存在');
    });
  });

  // ---------------------------------------------------------------------------
  // POST / — Create payment
  // ---------------------------------------------------------------------------

  describe('POST /', () => {
    it('應該成功建立付款並返回 201', async () => {
      dbResults.push([{ id: BRANCH_ID, tenantId: TEST_TENANT_ID }]); // branch
      dbResults.push([{ id: MEMBER_ID }]);                            // member
      dbResults.push([{ id: CONTRACT_ID, branchId: BRANCH_ID, status: 'ACTIVE', totalAmount: '10000' }]);   // contract
      dbResults.push([{ id: PAYMENT_ID, amount: '5000' }]);          // insert
      dbResults.push([{ totalAmount: '10000' }]);          // contract lock (FOR UPDATE)
      dbResults.push([{ total: '5000' }]);                            // sum INCOME
      dbResults.push(undefined);                                       // update

      const res = await postPayment(validBody);
      const json = await res.json() as any;

      expect(res.status).toBe(201);
      expect(json.success).toBe(true);
      expect(json.data.id).toBe(PAYMENT_ID);
    });

    it('paymentDate 為未來日期應該返回 400', async () => {
      const future = localToday(new Date(Date.now() + 3 * 86_400_000));
      const res = await postPayment({ ...validBody, paymentDate: future });
      expect(res.status).toBe(400);
    });

    it('paymentDate 格式錯誤應該返回 400', async () => {
      const res = await postPayment({ ...validBody, paymentDate: '2024/01/05' });
      expect(res.status).toBe(400);
    });

    it('補登過去的 paymentDate 會存成當天中午（台灣時間）', async () => {
      dbResults.push([{ id: BRANCH_ID, tenantId: TEST_TENANT_ID }]);
      dbResults.push([{ id: MEMBER_ID }]);
      dbResults.push([{ id: CONTRACT_ID, branchId: BRANCH_ID, status: 'ACTIVE', totalAmount: '10000' }]);
      dbResults.push([{ id: PAYMENT_ID }]);
      dbResults.push([{ totalAmount: '10000' }]);
      dbResults.push([{ total: '5000' }]);
      dbResults.push(undefined);

      const res = await postPayment({ ...validBody, paymentDate: '2024-01-05' });

      expect(res.status).toBe(201);
      expect(chainFns.values).toHaveBeenCalledWith(expect.objectContaining({
        paymentDate: new Date('2024-01-05T04:00:00.000Z'),
      }));
    });

    it('無效的分店應該返回 400', async () => {
      dbResults.push([]); // branch not found

      const res = await postPayment(validBody);
      const json = await res.json() as any;

      expect(res.status).toBe(400);
      expect(json.error).toBe('無效的分店');
    });

    it('會員不存在應該返回 404', async () => {
      dbResults.push([{ id: BRANCH_ID }]);
      dbResults.push([]);

      const res = await postPayment(validBody);
      const json = await res.json() as any;

      expect(res.status).toBe(404);
      expect(json.error).toBe('會員不存在');
    });

    it('缺少 contractId 應該返回 400', async () => {
      dbResults.push([{ id: BRANCH_ID }]);
      dbResults.push([{ id: MEMBER_ID }]);

      const res = await postPayment({ ...validBody, contractId: null });
      const json = await res.json() as any;

      expect(res.status).toBe(400);
      expect(json.error).toBe('必須指定合約');
    });

    it('全額付清應該更新 contract 為 PAID', async () => {
      dbResults.push([{ id: BRANCH_ID, tenantId: TEST_TENANT_ID }]);
      dbResults.push([{ id: MEMBER_ID }]);
      dbResults.push([{ id: CONTRACT_ID, branchId: BRANCH_ID, status: 'ACTIVE', totalAmount: '10000' }]);
      dbResults.push([{ id: PAYMENT_ID }]);
      dbResults.push([{ totalAmount: '10000' }]);          // contract lock (FOR UPDATE)
      dbResults.push([{ total: '10000' }]);                          // total paid = totalAmount
      dbResults.push(undefined);

      await postPayment(validBody);

      expect(chainFns.set).toHaveBeenCalledWith(
        expect.objectContaining({ paymentStatus: 'PAID' }),
      );
    });

    it('部分付款應該更新 contract 為 PARTIAL', async () => {
      dbResults.push([{ id: BRANCH_ID, tenantId: TEST_TENANT_ID }]);
      dbResults.push([{ id: MEMBER_ID }]);
      dbResults.push([{ id: CONTRACT_ID, branchId: BRANCH_ID, status: 'ACTIVE', totalAmount: '10000' }]);
      dbResults.push([{ id: PAYMENT_ID }]);
      dbResults.push([{ totalAmount: '10000' }]);          // contract lock (FOR UPDATE)
      dbResults.push([{ total: '3000' }]);                          // partial
      dbResults.push(undefined);

      await postPayment({ ...validBody, amount: 3000 });

      expect(chainFns.set).toHaveBeenCalledWith(
        expect.objectContaining({ paymentStatus: 'PARTIAL' }),
      );
    });

    it('應該在同一 transaction 中更新 contract paidAmount 並鎖定合約 (#15)', async () => {
      dbResults.push([{ id: BRANCH_ID, tenantId: TEST_TENANT_ID }]);
      dbResults.push([{ id: MEMBER_ID }]);
      dbResults.push([{ id: CONTRACT_ID, branchId: BRANCH_ID, status: 'ACTIVE', totalAmount: '10000' }]);
      dbResults.push([{ id: PAYMENT_ID }]);
      dbResults.push([{ totalAmount: '10000' }]);          // contract lock (FOR UPDATE)
      dbResults.push([{ total: '3000.5' }]);
      dbResults.push(undefined);

      const res = await postPayment({ ...validBody, amount: 3000.5 });

      expect(res.status).toBe(201);
      expect(mockTransaction).toHaveBeenCalledTimes(1);
      expect(chainFns.for).toHaveBeenCalledWith('update');
      expect(chainFns.set).toHaveBeenCalledWith(
        expect.objectContaining({ paidAmount: '3000.50', paymentStatus: 'PARTIAL' }),
      );
      // staff record money already received
      expect(chainFns.values).toHaveBeenCalledWith(expect.objectContaining({ status: 'COMPLETED' }));
      // Both receipt and refund totals use this contract's completed ledger in this tenant.
      expect(chainFns.where).toHaveBeenCalledWith({
        _op: 'and',
        args: [
          { _op: 'eq', a: 'contractId', b: CONTRACT_ID },
          { _op: 'eq', a: 'payments.status', b: 'COMPLETED' },
          { _op: 'eq', a: 'tenantId', b: TEST_TENANT_ID },
        ],
      });
    });

    it('未付款應該 status 為 UNPAID', async () => {
      dbResults.push([{ id: BRANCH_ID, tenantId: TEST_TENANT_ID }]);
      dbResults.push([{ id: MEMBER_ID }]);
      dbResults.push([{ id: CONTRACT_ID, branchId: BRANCH_ID, status: 'ACTIVE', totalAmount: '10000' }]);
      dbResults.push([{ id: PAYMENT_ID }]);
      dbResults.push([{ totalAmount: '10000' }]);          // contract lock (FOR UPDATE)
      dbResults.push([{ total: null }]);                              // no paid
      dbResults.push(undefined);

      await postPayment(validBody);

      expect(chainFns.set).toHaveBeenCalledWith(
        expect.objectContaining({ paymentStatus: 'UNPAID' }),
      );
    });

    it('找不到合約時應該返回 404 且不建立付款', async () => {
      dbResults.push([{ id: BRANCH_ID, tenantId: TEST_TENANT_ID }]);
      dbResults.push([{ id: MEMBER_ID }]);
      dbResults.push([]); // contract not found

      const res = await postPayment(validBody);
      const json = await res.json() as any;

      expect(res.status).toBe(404);
      expect(json.error).toBe('合約不存在');
      expect(chainFns.insert).not.toHaveBeenCalled();
      expect(chainFns.update).not.toHaveBeenCalled();
    });

    it('其他 tenant 的會員應該返回 404 (#6)', async () => {
      dbResults.push([{ id: BRANCH_ID, tenantId: TEST_TENANT_ID }]);
      dbResults.push([]); // member lookup scoped to tenant → not found

      const res = await postPayment(validBody);

      expect(res.status).toBe(404);
      expect(chainFns.where).toHaveBeenCalledWith({
        _op: 'and',
        args: [
          { _op: 'eq', a: 'members.id', b: MEMBER_ID },
          { _op: 'eq', a: 'members.tenantId', b: TEST_TENANT_ID },
          { _op: 'inArray', col: 'members.branchId', vals: [BRANCH_ID] },
        ],
      });
      expect(chainFns.insert).not.toHaveBeenCalled();
    });

    it('其他 tenant 的合約應該返回 404 (#6)', async () => {
      dbResults.push([{ id: BRANCH_ID, tenantId: TEST_TENANT_ID }]);
      dbResults.push([{ id: MEMBER_ID }]);
      dbResults.push([]); // contract lookup scoped to tenant → not found

      const res = await postPayment(validBody);

      expect(res.status).toBe(404);
      expect(chainFns.where).toHaveBeenCalledWith({
        _op: 'and',
        args: [
          {
            _op: 'and',
            args: [
              { _op: 'eq', a: 'contracts.id', b: CONTRACT_ID },
              { _op: 'eq', a: 'contracts.tenantId', b: TEST_TENANT_ID },
            ],
          },
          { _op: 'eq', a: 'contracts.memberId', b: MEMBER_ID },
        ],
      });
      expect(chainFns.insert).not.toHaveBeenCalled();
      expect(chainFns.update).not.toHaveBeenCalled();
    });

    it('合約不屬於指定會員時應該返回 404 且不建立付款', async () => {
      const OTHER_MEMBER_ID = 'ffffffff-ffff-4fff-afff-ffffffffffff';
      dbResults.push([{ id: BRANCH_ID, tenantId: TEST_TENANT_ID }]);
      dbResults.push([{ id: OTHER_MEMBER_ID }]);
      dbResults.push([]); // contract lookup requires contracts.memberId = memberId → not found

      const res = await postPayment({ ...validBody, memberId: OTHER_MEMBER_ID });
      const json = await res.json() as any;

      expect(res.status).toBe(404);
      expect(json.error).toBe('合約不存在');
      const contractWhere = chainFns.where.mock.calls[2]![0];
      expect(contractWhere.args).toContainEqual({ _op: 'eq', a: 'contracts.memberId', b: OTHER_MEMBER_ID });
      expect(chainFns.insert).not.toHaveBeenCalled();
      expect(chainFns.update).not.toHaveBeenCalled();
    });

    it('更新合約付款狀態時應該限定 tenant', async () => {
      dbResults.push([{ id: BRANCH_ID, tenantId: TEST_TENANT_ID }]);
      dbResults.push([{ id: MEMBER_ID }]);
      dbResults.push([{ id: CONTRACT_ID, branchId: BRANCH_ID, status: 'ACTIVE', totalAmount: '10000' }]);
      dbResults.push([{ id: PAYMENT_ID }]);
      dbResults.push([{ totalAmount: '10000' }]);          // contract lock (FOR UPDATE)
      dbResults.push([{ total: '5000' }]);
      dbResults.push(undefined);

      await postPayment(validBody);

      expect(chainFns.where).toHaveBeenLastCalledWith({
        _op: 'and',
        args: [
          { _op: 'eq', a: 'contracts.id', b: CONTRACT_ID },
          { _op: 'eq', a: 'contracts.tenantId', b: TEST_TENANT_ID },
        ],
      });
    });

    it('缺少必要欄位應該返回 400', async () => {
      const res = await postPayment({ amount: 100 });

      expect(res.status).toBe(400);
    });

    it('無效的 paymentMethod 應該返回 400', async () => {
      const res = await postPayment({
        ...validBody,
        paymentMethod: 'BITCOIN',
      });

      expect(res.status).toBe(400);
    });

    it.each([-100, 0, 0.004, '1.011', true])('rejects invalid payment amount %s', async amount => {
      const res = await postPayment({
        ...validBody,
        amount,
      });

      expect(res.status).toBe(400);
    });

    it('拒絕對總額為空的合約收款', async () => {
      dbResults.push([{ id: BRANCH_ID, tenantId: TEST_TENANT_ID }]);
      dbResults.push([{ id: MEMBER_ID }]);
      dbResults.push([{ id: CONTRACT_ID, branchId: BRANCH_ID, status: 'ACTIVE', totalAmount: null }]);

      expect((await postPayment(validBody)).status).toBe(400);
      expect(chainFns.insert).not.toHaveBeenCalled();
    });

    it('支援 REFUND 類型', async () => {
      dbResults.push([{ id: BRANCH_ID, tenantId: TEST_TENANT_ID }]);
      dbResults.push([{ id: MEMBER_ID }]);
      dbResults.push([{ id: CONTRACT_ID }]);
      dbResults.push([{ id: CONTRACT_ID, branchId: BRANCH_ID, status: 'ACTIVE', totalAmount: '10000' }]);
      dbResults.push([{ total: '10000', refunded: null }]);
      dbResults.push([{ planType: 'TIME_BASED' }]);
      dbResults.push([{ id: PAYMENT_ID, type: 'REFUND' }]);
      dbResults.push([{ totalAmount: '10000' }]);          // contract lock (FOR UPDATE)
      dbResults.push([{ total: '5000' }]);
      dbResults.push(undefined);

      const res = await postPayment({
        ...validBody,
        paymentType: 'REFUND',
      });

      expect(res.status).toBe(201);
      expect(chainFns.values).toHaveBeenCalledWith(expect.objectContaining({
        type: 'REFUND', status: 'COMPLETED', amount: '5000', contractId: CONTRACT_ID,
      }));
    });
  });
});
