import crypto from 'crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { createStaffSession } from '../src/auth/staff-session.js';
import app from '../src/app.js';
import { db, contracts, contractLogs, tenants, users, membershipPlans } from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  getAuthToken,
  TEST_CONTRACT_ID,
  TEST_MEMBER_ID,
  TEST_BRANCH_ID,
  TEST_PLAN_ID,
  TEST_COUNT_PLAN_ID,
  TEST_CONTRACT_B_ID,
  TEST_MEMBER_B_ID,
  TEST_PLAN_B_ID,
  TEST_BRANCH_B_ID,
  TEST_TENANT_B_ID,
  TEST_TENANT_ID,
  TEST_USER_ID,
  TEST_EMPLOYEE_ID,
  TEST_EMPLOYEE_B_ID,
} from './helpers.js';
import { addDays, addMonths, localToday } from '../src/utils/report-dates.js';

// Activation requires a stored signature (POST /:id/signature); these tests are not
// about signing, so they point digital_signature at a placeholder file id.
const markSigned = (id: string) =>
  db.update(contracts).set({ digitalSignature: crypto.randomUUID(), contractPdf: crypto.randomUUID() }).where(eq(contracts.id, id));

describe('Contracts API', () => {
  let authToken: string;

  beforeAll(async () => {
    await createTestFixtures();
    authToken = await getAuthToken();
  });

  afterAll(async () => {
    await cleanupTestFixtures();
  });

  describe('GET /api/contracts', () => {
    it('includes the seller without dropping or duplicating contracts with no seller', async () => {
      const res = await authRequest('/api/contracts', { method: 'POST', token: authToken,
        body: JSON.stringify({ memberId: TEST_MEMBER_ID, planId: TEST_PLAN_ID, branchId: TEST_BRANCH_ID,
          startDate: localToday(), totalAmount: 1000, salesPersonId: TEST_EMPLOYEE_ID }) });
      expect(res.status).toBe(201);
      const { data: sold } = await res.json();
      const list = await authRequest(`/api/contracts?memberId=${TEST_MEMBER_ID}&limit=100`, { token: authToken });
      const { data, meta } = await list.json();
      expect(data).toHaveLength(meta.total);
      expect(data).toContainEqual(expect.objectContaining({
        contract: expect.objectContaining({ id: sold.id }), salesPerson: { id: TEST_EMPLOYEE_ID, fullName: 'Test Admin' },
      }));
      expect(data).toContainEqual(expect.objectContaining({
        contract: expect.objectContaining({ id: TEST_CONTRACT_ID }), salesPerson: null,
      }));
    });

    it('should list contracts with pagination metadata', async () => {
      const response = await authRequest('/api/contracts?limit=100', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(Array.isArray(data.data)).toBe(true);
      const ids = data.data.map((r: { contract: { id: string } }) => r.contract.id);
      expect(ids).toContain(TEST_CONTRACT_ID);
      expect(ids).not.toContain(TEST_CONTRACT_B_ID);
      expect(data.meta).toEqual({ total: ids.length, page: 1, limit: 100, totalPages: 1 });
    });

    it('should include member and plan info in list items', async () => {
      const response = await authRequest('/api/contracts?limit=100', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      const item = data.data.find((r: { contract: { id: string } }) => r.contract.id === TEST_CONTRACT_ID);
      expect(item.member).toMatchObject({ id: TEST_MEMBER_ID, fullName: 'Test Member', memberCode: 'M000001' });
      expect(item.plan).toMatchObject({ id: TEST_PLAN_ID, name: 'Test Monthly Plan', planType: 'TIME_BASED' });
    });
  });

  describe('GET /api/contracts/:id', () => {
    it('should get contract by ID with full details', async () => {
      const response = await authRequest(`/api/contracts/${TEST_CONTRACT_ID}`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.contract.id).toBe(TEST_CONTRACT_ID);
      expect(data.data.contract.memberId).toBe(TEST_MEMBER_ID);
      expect(data.data).toHaveProperty('member');
      expect(data.data).toHaveProperty('plan');
      expect(data.data).toHaveProperty('logs');
      expect(data.data).toHaveProperty('payments');
    });

    it('should return 404 for non-existent contract', async () => {
      const response = await authRequest('/api/contracts/00000000-0000-4000-8000-999999999999', {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });

  describe('POST /api/contracts', () => {
    it('issues distinct numbers to simultaneous contract creations', async () => {
      const body = JSON.stringify({ memberId: TEST_MEMBER_ID, planId: TEST_PLAN_ID,
        branchId: TEST_BRANCH_ID, startDate: '2027-01-01', totalAmount: 1000 });
      const create = () => authRequest('/api/contracts', { method: 'POST', token: authToken, body });
      const results = await Promise.all([create(), create(), create()]);
      expect(results.map(r => r.status)).toEqual([201, 201, 201]);
      const created = await Promise.all(results.map(r => r.json()));
      expect(new Set(created.map(c => c.data.contractNo)).size).toBe(3);
    });

    it('allocates globally unique contract numbers across tenants creating simultaneously', async () => {
      const [admin] = await db.insert(users).values({ email: 'numbering-b@gym.test',
        role: 'admin', tenantId: TEST_TENANT_B_ID }).returning();
      const other = (await createStaffSession({ id: admin.id, tenantId: null, tokenVersion: admin.tokenVersion }))!;
      const create = (token: string, branchId: string, memberId: string, planId: string) => app.request('/api/contracts', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ branchId, memberId, planId, startDate: '2027-01-01', totalAmount: 1000 }),
      });
      const results = await Promise.all([create(authToken, TEST_BRANCH_ID, TEST_MEMBER_ID, TEST_PLAN_ID),
        create(other.token, TEST_BRANCH_B_ID, TEST_MEMBER_B_ID, TEST_PLAN_B_ID)]);
      expect(results.map(r => r.status)).toEqual([201, 201]);
      const [first, second] = await Promise.all(results.map(r => r.json()));
      expect(first.data.contractNo).not.toBe(second.data.contractNo);
      expect(second.data.branchId).toBe(TEST_BRANCH_B_ID);
    });

    it('creates one contract when a request is retried with the same key', async () => {
      const create = (startDate: string) => authRequest('/api/contracts', { method: 'POST', token: authToken,
        headers: { 'Idempotency-Key': key },
        body: JSON.stringify({ memberId: TEST_MEMBER_ID, planId: TEST_PLAN_ID, branchId: TEST_BRANCH_ID, startDate, totalAmount: 1000 }) });
      const key = crypto.randomUUID();
      const results = await Promise.all([create('2027-02-01'), create('2027-02-01')]);
      expect(results.map(r => r.status)).toEqual([201, 201]);
      const [first, second] = await Promise.all(results.map(r => r.json()));
      expect(second.data.id).toBe(first.data.id);
      expect((await create('2027-02-02')).status).toBe(409);
    });

    it('refuses a deactivated plan', async () => {
      await db.update(membershipPlans).set({ isActive: false }).where(eq(membershipPlans.id, TEST_PLAN_ID));
      try {
        const response = await authRequest('/api/contracts', {
          method: 'POST', token: authToken,
          body: JSON.stringify({ memberId: TEST_MEMBER_ID, planId: TEST_PLAN_ID, branchId: TEST_BRANCH_ID, startDate: '2027-01-01', totalAmount: 1000 }),
        });
        expect(response.status).toBe(400);
        expect((await response.json()).error).toContain('停用');
      } finally {
        await db.update(membershipPlans).set({ isActive: true }).where(eq(membershipPlans.id, TEST_PLAN_ID));
      }
    });

    it('lets the front desk sell at the plan price only', async () => {
      const create = (totalAmount: number) => authRequest('/api/contracts', {
        method: 'POST', token: authToken,
        body: JSON.stringify({ memberId: TEST_MEMBER_ID, planId: TEST_PLAN_ID, branchId: TEST_BRANCH_ID, startDate: '2027-03-01', totalAmount }),
      });
      await db.update(users).set({ role: 'staff' }).where(eq(users.id, TEST_USER_ID));
      try {
        expect((await create(1)).status).toBe(403);
        expect((await create(1000)).status).toBe(201);
      } finally {
        await db.update(users).set({ role: 'admin' }).where(eq(users.id, TEST_USER_ID));
      }
    });

    it('refuses a sales person from another tenant, on create and on update', async () => {
      const salesPersonId = TEST_EMPLOYEE_B_ID;
      const created = await authRequest('/api/contracts', {
        method: 'POST', token: authToken,
        body: JSON.stringify({ memberId: TEST_MEMBER_ID, planId: TEST_PLAN_ID, branchId: TEST_BRANCH_ID, startDate: '2027-04-01', totalAmount: 1000, salesPersonId }),
      });
      expect(created.status).toBe(400);
      const patched = await authRequest(`/api/contracts/${TEST_CONTRACT_ID}`, {
        method: 'PATCH', token: authToken, body: JSON.stringify({ salesPersonId }),
      });
      expect(patched.status).toBe(400);
      const rows = await db.select().from(contracts).where(eq(contracts.salesPersonId, salesPersonId));
      expect(rows).toHaveLength(0);
    });

    it('clamps a month-end start date to the last day of a shorter month', async () => {
      const response = await authRequest('/api/contracts', {
        method: 'POST', token: authToken,
        body: JSON.stringify({ memberId: TEST_MEMBER_ID, planId: TEST_PLAN_ID, branchId: TEST_BRANCH_ID, startDate: '2027-01-31', totalAmount: 1000 }),
      });
      expect(response.status).toBe(201);
      expect((await response.json()).data.endDate).toBe('2027-02-28');
    });

    it('should create a new contract', async () => {
      const today = new Date();
      const endDate = new Date(today);
      endDate.setMonth(endDate.getMonth() + 3);

      const newContract = {
        memberId: TEST_MEMBER_ID,
        planId: TEST_PLAN_ID,
        branchId: TEST_BRANCH_ID,
        startDate: localToday(today),
        endDate: localToday(endDate),
        totalAmount: 3000,
      };

      const response = await authRequest('/api/contracts', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify(newContract),
      });

      expect(response.status).toBe(201);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.memberId).toBe(TEST_MEMBER_ID);
      expect(data.data.contractNo).toBeTruthy(); // Auto-generated
      expect(data.data.status).toBe('DRAFT');
    });

    it.each([
      ['member', { memberId: TEST_MEMBER_B_ID, planId: TEST_PLAN_ID }, '會員不存在'],
      ['plan', { memberId: TEST_MEMBER_ID, planId: TEST_PLAN_B_ID }, '會籍方案不存在'],
    ])('should 404 when the %s belongs to another tenant', async (_kind, ids, error) => {
      const response = await authRequest('/api/contracts', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          ...ids,
          branchId: TEST_BRANCH_ID,
          startDate: localToday(new Date()),
          totalAmount: 3000,
        }),
      });

      expect(response.status).toBe(404);
      expect((await response.json()).error).toBe(error);
    });

    it('should validate required fields', async () => {
      const response = await authRequest('/api/contracts', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          // Missing memberId, startDate, branchId, totalAmount
          planId: TEST_PLAN_ID,
        }),
      });

      expect(response.status).toBe(400);
    });

    it('should return 404 for non-existent member', async () => {
      const today = localToday(new Date());

      const response = await authRequest('/api/contracts', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          memberId: '00000000-0000-4000-8000-999999999999',
          planId: TEST_PLAN_ID,
          branchId: TEST_BRANCH_ID,
          startDate: today,
          totalAmount: 1000,
        }),
      });

      expect(response.status).toBe(404);
    });

    it('should return 400 for invalid branchId', async () => {
      const today = localToday(new Date());

      const response = await authRequest('/api/contracts', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          memberId: TEST_MEMBER_ID,
          planId: TEST_PLAN_ID,
          branchId: '00000000-0000-4000-8000-999999999999',
          startDate: today,
          totalAmount: 1000,
        }),
      });

      expect(response.status).toBe(400);
    });

    it('should return 404 for non-existent planId', async () => {
      const today = localToday(new Date());

      const response = await authRequest('/api/contracts', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          memberId: TEST_MEMBER_ID,
          planId: '00000000-0000-4000-8000-999999999999',
          branchId: TEST_BRANCH_ID,
          startDate: today,
          totalAmount: 1000,
        }),
      });

      expect(response.status).toBe(404);
    });
  });

  describe('PATCH /api/contracts/:id', () => {
    it('should update contract', async () => {
      const updates = {
        notes: 'Updated contract notes',
      };

      const response = await authRequest(`/api/contracts/${TEST_CONTRACT_ID}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify(updates),
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.notes).toBe(updates.notes);
    });

    it('should return 404 for non-existent contract', async () => {
      const response = await authRequest('/api/contracts/00000000-0000-4000-8000-999999999999', {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ notes: 'Ghost' }),
      });

      expect(response.status).toBe(404);
    });
  });

  describe('POST /api/contracts/:id/activate', () => {
    it('should activate a draft contract', async () => {
      // Create a draft contract
      const today = new Date();
      const endDate = new Date(today);
      endDate.setMonth(endDate.getMonth() + 1);

      const createResponse = await authRequest('/api/contracts', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          memberId: TEST_MEMBER_ID,
          planId: TEST_PLAN_ID,
          branchId: TEST_BRANCH_ID,
          startDate: localToday(today),
          endDate: localToday(endDate),
          totalAmount: 1000,
        }),
      });

      const createData = await createResponse.json();
      expect(createData.success).toBe(true);

      const newContractId = createData.data.id;

      await markSigned(newContractId);
      // Activate it
      const response = await authRequest(`/api/contracts/${newContractId}/activate`, {
        method: 'POST',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.status).toBe('ACTIVE');
    });

    it('rejects activating a draft that has no signature', async () => {
      const createResponse = await authRequest('/api/contracts', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          memberId: TEST_MEMBER_ID,
          planId: TEST_PLAN_ID,
          branchId: TEST_BRANCH_ID,
          startDate: localToday(new Date()),
          totalAmount: 1000,
        }),
      });
      const { data: created } = await createResponse.json();

      const response = await authRequest(`/api/contracts/${created.id}/activate`, { method: 'POST', token: authToken });

      expect(response.status).toBe(400);
      expect((await response.json()).error).toContain('簽名');
      const [row] = await db.select().from(contracts).where(eq(contracts.id, created.id));
      expect(row!.status).toBe('DRAFT');
    });

    it('allows activation of an unsigned draft when the tenant makes signing optional', async () => {
      const [tenant] = await db.select({settings: tenants.settings}).from(tenants).where(eq(tenants.id, TEST_TENANT_ID));
      await db.update(tenants).set({settings: {system: {businessSettings: {requireContractSignature: false}}}}).where(eq(tenants.id, TEST_TENANT_ID));
      try {
        const created = await authRequest('/api/contracts', { method: 'POST', token: authToken,
          body: JSON.stringify({ memberId: TEST_MEMBER_ID, planId: TEST_PLAN_ID, branchId: TEST_BRANCH_ID,
            startDate: localToday(new Date()), totalAmount: 1000 }) });
        const {data} = await created.json();
        const detail = await authRequest(`/api/contracts/${data.id}`, {token: authToken});
        expect((await detail.json()).data.requireContractSignature).toBe(false);
        const activated = await authRequest(`/api/contracts/${data.id}/activate`, {method: 'POST', token: authToken});
        expect((await activated.json()).data.status).toBe('ACTIVE');
      } finally {
        await db.update(tenants).set({settings: tenant.settings}).where(eq(tenants.id, TEST_TENANT_ID));
      }
    });

    it('should reject activating a non-DRAFT contract', async () => {
      // TEST_CONTRACT_ID is ACTIVE (from fixtures)
      const response = await authRequest(`/api/contracts/${TEST_CONTRACT_ID}/activate`, {
        method: 'POST',
        token: authToken,
      });

      expect(response.status).toBe(400);
      // not the missing-signature refusal, which the unsigned fixture would also get
      expect((await response.json()).error).toBe('只有草稿狀態的合約可以啟用');
    });

    it('should return 404 for non-existent contract', async () => {
      const response = await authRequest('/api/contracts/00000000-0000-4000-8000-999999999999/activate', {
        method: 'POST',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });

  describe('POST /api/contracts/:id/pause', () => {
    it('refuses to pause when the plan does not allow it', async () => {
      const id = crypto.randomUUID();
      await db.insert(contracts).values({
        id, contractNo: `NP${id.slice(0, 8)}`, memberId: TEST_MEMBER_ID, planId: TEST_COUNT_PLAN_ID,
        branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, startDate: '2027-01-01',
        originalEndDate: '2027-12-31', endDate: '2027-12-31', status: 'ACTIVE', totalAmount: '2000',
      });
      const response = await authRequest(`/api/contracts/${id}/pause`, {
        method: 'POST', token: authToken, body: JSON.stringify({ startDate: '2026-02-01', endDate: '2026-02-08' }),
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe('此方案不允許暫停');
      const [stored] = await db.select().from(contracts).where(eq(contracts.id, id));
      expect(stored).toMatchObject({ status: 'ACTIVE', endDate: '2027-12-31' });
    });

    it('should pause an active contract and extend endDate', async () => {
      // Create and activate a fresh contract for pausing
      const today = new Date();
      const todayStr = localToday(today);
      const endDate = new Date(today);
      endDate.setMonth(endDate.getMonth() + 3);
      const endDateStr = localToday(endDate);

      // Create
      const createRes = await authRequest('/api/contracts', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          memberId: TEST_MEMBER_ID,
          planId: TEST_PLAN_ID,
          branchId: TEST_BRANCH_ID,
          startDate: todayStr,
          endDate: endDateStr,
          totalAmount: 3000,
        }),
      });
      const createData = await createRes.json();
      expect(createData.success).toBe(true);
      const contractId = createData.data.id;
      const originalEndDate = createData.data.endDate;

      await markSigned(contractId);
      // Activate
      const activateRes = await authRequest(`/api/contracts/${contractId}/activate`, {
        method: 'POST',
        token: authToken,
      });
      expect((await activateRes.json()).success).toBe(true);

      // Pause with valid startDate AND endDate
      const pauseEnd = new Date(today);
      pauseEnd.setDate(pauseEnd.getDate() + 7);

      const response = await authRequest(`/api/contracts/${contractId}/pause`, {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          startDate: todayStr,
          endDate: localToday(pauseEnd),
          reason: 'Vacation',
        }),
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.status).toBe('PAUSED');
      // End date is extended by exactly the pause length
      const expectedEnd = new Date(`${originalEndDate}T00:00:00Z`);
      expectedEnd.setUTCDate(expectedEnd.getUTCDate() + 7);
      expect(data.data.endDate).toBe(localToday(expectedEnd));
      expect(data.data.originalEndDate).toBe(originalEndDate);

      const [log] = await db.select().from(contractLogs).where(eq(contractLogs.contractId, contractId));
      expect(log).toMatchObject({ logType: 'PAUSE', daysAffected: 7, reason: 'Vacation', branchId: TEST_BRANCH_ID });
    });

    // #117: invalid ranges must be rejected without touching the contract
    async function createActiveContract() {
      const today = new Date();
      const end = new Date(today);
      end.setMonth(end.getMonth() + 3);
      const createRes = await authRequest('/api/contracts', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          memberId: TEST_MEMBER_ID,
          planId: TEST_PLAN_ID,
          branchId: TEST_BRANCH_ID,
          startDate: localToday(today),
          endDate: localToday(end),
          totalAmount: 3000,
        }),
      });
      const { data } = await createRes.json();
      await markSigned(data.id);
      await authRequest(`/api/contracts/${data.id}/activate`, { method: 'POST', token: authToken });
      return data as { id: string; endDate: string };
    }

    // Start today (the contract's first day), so nothing but the named defect can refuse it
    it.each([
      ['endDate before startDate', localToday(), addDays(localToday(), -5)],
      ['endDate equal to startDate', localToday(), localToday()],
      ['a non-date endDate', localToday(), 'xyz'],
      ['an impossible calendar endDate', localToday(), '2099-02-30'],
      ['a start date after today', addDays(localToday(), 1), addDays(localToday(), 8)],
    ])('should reject a pause with %s (400) and leave the contract unchanged', async (_case, startDate, endDate) => {
      const contract = await createActiveContract();

      const response = await authRequest(`/api/contracts/${contract.id}/pause`, {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({ startDate, endDate }),
      });

      expect(response.status).toBe(400);
      const [after] = await db.select().from(contracts).where(eq(contracts.id, contract.id));
      expect(after.status).toBe('ACTIVE');
      expect(after.endDate).toBe(contract.endDate);
      const logs = await db.select().from(contractLogs).where(eq(contractLogs.contractId, contract.id));
      expect(logs).toHaveLength(0);
    });

    it('should reject pausing a non-ACTIVE contract', async () => {
      // Create a DRAFT contract (not activated) and try to pause it
      const today = new Date();
      const todayStr = localToday(today);
      const endDate = new Date(today);
      endDate.setMonth(endDate.getMonth() + 1);

      const createRes = await authRequest('/api/contracts', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          memberId: TEST_MEMBER_ID,
          planId: TEST_PLAN_ID,
          branchId: TEST_BRANCH_ID,
          startDate: todayStr,
          endDate: localToday(endDate),
          totalAmount: 1000,
        }),
      });
      const createData = await createRes.json();
      expect(createData.success).toBe(true);

      const response = await authRequest(`/api/contracts/${createData.data.id}/pause`, {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          startDate: todayStr,
          endDate: localToday(endDate),
        }),
      });

      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data.success).toBe(false);
    });

    it('should return 404 for non-existent contract', async () => {
      const today = new Date();
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);

      const response = await authRequest('/api/contracts/00000000-0000-4000-8000-999999999999/pause', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          startDate: localToday(today),
          endDate: localToday(tomorrow),
        }),
      });

      expect(response.status).toBe(404);
    });
  });

  describe('POST /api/contracts/:id/resume', () => {
    it('should resume a paused contract', async () => {
      // Create a fresh contract, activate it, pause it, then resume
      const today = new Date();
      const todayStr = localToday(today);
      const endDate = new Date(today);
      endDate.setMonth(endDate.getMonth() + 3);
      const endDateStr = localToday(endDate);

      // Create
      const createRes = await authRequest('/api/contracts', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          memberId: TEST_MEMBER_ID,
          planId: TEST_PLAN_ID,
          branchId: TEST_BRANCH_ID,
          startDate: todayStr,
          endDate: endDateStr,
          totalAmount: 3000,
        }),
      });
      const createData = await createRes.json();
      expect(createData.success).toBe(true);
      const contractId = createData.data.id;

      await markSigned(contractId);
      // Activate
      await authRequest(`/api/contracts/${contractId}/activate`, {
        method: 'POST',
        token: authToken,
      });

      // Pause
      const pauseEnd = new Date(today);
      pauseEnd.setDate(pauseEnd.getDate() + 7);
      await authRequest(`/api/contracts/${contractId}/pause`, {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          startDate: todayStr,
          endDate: localToday(pauseEnd),
          reason: 'Test pause for resume',
        }),
      });

      // Resume
      const response = await authRequest(`/api/contracts/${contractId}/resume`, {
        method: 'POST',
        token: authToken,
      });

      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.status).toBe('ACTIVE');
    });

    it('should reject resuming a non-paused contract', async () => {
      // TEST_CONTRACT_ID is ACTIVE (from fixtures), not PAUSED
      const response = await authRequest(`/api/contracts/${TEST_CONTRACT_ID}/resume`, {
        method: 'POST',
        token: authToken,
      });

      expect(response.status).toBe(400);

      const data = await response.json();
      expect(data.success).toBe(false);
    });

    it('should return 404 for non-existent contract', async () => {
      const response = await authRequest('/api/contracts/00000000-0000-4000-8000-999999999999/resume', {
        method: 'POST',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });

  describe('TIME_BASED endDate auto-calculation', () => {
    it('keeps the requested date for a legacy time plan without a duration', async () => {
      const plan = eq(membershipPlans.id, TEST_PLAN_ID);
      await db.update(membershipPlans).set({ durationMonths: null }).where(plan);
      try {
        const startDate = localToday();
        const endDate = addDays(startDate, 90);
        const res = await authRequest('/api/contracts', { method: 'POST', token: authToken,
          body: JSON.stringify({ memberId: TEST_MEMBER_ID, planId: TEST_PLAN_ID, branchId: TEST_BRANCH_ID,
            startDate, endDate, totalAmount: 1000 }) });
        expect(res.status).toBe(201);
        expect((await res.json()).data).toMatchObject({ endDate, soldCounts: null, remainingCounts: null });
      } finally {
        await db.update(membershipPlans).set({ durationMonths: 1 }).where(plan);
      }
    });

    it('should auto-calculate endDate from plan durationMonths', async () => {
      const today = new Date();
      const todayStr = localToday(today);

      // Create contract without providing endDate - server should calculate from plan
      const response = await authRequest('/api/contracts', {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({
          memberId: TEST_MEMBER_ID,
          planId: TEST_PLAN_ID, // TIME_BASED, 1 month
          branchId: TEST_BRANCH_ID,
          startDate: todayStr,
          totalAmount: 1000,
        }),
      });

      expect(response.status).toBe(201);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.data.soldCounts).toBeNull();
      expect(data.data.endDate).toBe(addMonths(todayStr, 1));
      expect(data.data.originalEndDate).toBe(data.data.endDate);
    });
  });

  describe('COUNT_BASED contract creation', () => {
    async function create(startDate = localToday(), endDate?: string) {
      const res = await authRequest('/api/contracts', {
        method: 'POST', token: authToken,
        body: JSON.stringify({ memberId: TEST_MEMBER_ID, planId: TEST_COUNT_PLAN_ID,
          branchId: TEST_BRANCH_ID, startDate, endDate, totalAmount: 2000 }),
      });
      expect(res.status).toBe(201);
      return (await res.json()).data;
    }

    it('stores the sold quantity and derives both dates from the plan', async () => {
      const today = localToday();
      const endDate = addDays(today, 70);
      expect(await create(today)).toMatchObject({ soldCounts: 10, remainingCounts: 10, endDate, originalEndDate: endDate });
    });

    it('honours an explicit end date without losing the sold quantity', async () => {
      const endDate = addDays(localToday(), 45);
      expect(await create(localToday(), endDate)).toMatchObject({ soldCounts: 10, endDate, originalEndDate: endDate });
    });

    it('adds 168 days for 24 lessons starting on January 1', async () => {
      const plan = eq(membershipPlans.id, TEST_COUNT_PLAN_ID);
      await db.update(membershipPlans).set({ classCounts: 24 }).where(plan);
      try {
        expect(await create('2027-01-01')).toMatchObject({ soldCounts: 24, endDate: '2027-06-18' });
      } finally {
        await db.update(membershipPlans).set({ classCounts: 10 }).where(plan);
      }
    });

    it('keeps the original quantity and dates on all reads after a plan edit', async () => {
      const draft = await create();
      const edit = (classCounts: number, daysPerCount: number) => authRequest('/api/membership-plans/' + TEST_COUNT_PLAN_ID, {
        method: 'PATCH', token: authToken, body: JSON.stringify({ classCounts, daysPerCount }),
      });
      const get = async (path: string) => (await (await authRequest(path, { token: authToken })).json()).data;
      try {
        expect((await edit(20, 10)).status).toBe(200);
        const saved = { id: draft.id, soldCounts: 10, remainingCounts: 10, endDate: draft.endDate, originalEndDate: draft.endDate };
        expect((await get('/api/contracts/' + draft.id)).contract).toMatchObject(saved);
        expect(await get('/api/contracts?limit=100')).toContainEqual(expect.objectContaining({ contract: expect.objectContaining(saved) }));
        expect((await get('/api/members/' + TEST_MEMBER_ID)).contracts).toContainEqual(expect.objectContaining(saved));
      } finally {
        await edit(10, 7);
      }
    });

    it('rejects a direct write exceeding the sold quantity', async () => {
      const draft = await create();
      await expect(db.update(contracts).set({ remainingCounts: 11 }).where(eq(contracts.id, draft.id)))
        .rejects.toMatchObject({ cause: { constraint_name: 'contracts_sold_counts_valid' } });
    });

    it.each([-1, 0])('checks the inclusive last day when activating a signed draft (offset %i)', async offset => {
      const today = localToday();
      const { id } = await create(addDays(today, -8), addDays(today, offset));
      await markSigned(id);
      const res = await authRequest(`/api/contracts/${id}/activate`, { method: 'POST', token: authToken });
      expect(res.status).toBe(offset < 0 ? 400 : 200);
      if (offset < 0) expect((await res.json()).error).toBe('合約已過到期日，請取消草稿後重新建立');
      const [row] = await db.select().from(contracts).where(eq(contracts.id, id));
      expect(row.status).toBe(offset < 0 ? 'DRAFT' : 'ACTIVE');
    });
  });

  describe('Tenant Isolation', () => {
    it('should return 404 when getting a contract from another tenant', async () => {
      const response = await authRequest(`/api/contracts/${TEST_CONTRACT_B_ID}`, {
        method: 'GET',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });

    it('should return 404 when updating a contract from another tenant', async () => {
      const response = await authRequest(`/api/contracts/${TEST_CONTRACT_B_ID}`, {
        method: 'PATCH',
        token: authToken,
        body: JSON.stringify({ notes: 'Hijacked' }),
      });

      expect(response.status).toBe(404);
    });

    it('should return 404 when activating a contract from another tenant', async () => {
      const response = await authRequest(`/api/contracts/${TEST_CONTRACT_B_ID}/activate`, {
        method: 'POST',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });

    it('should return 404 when pausing a contract from another tenant', async () => {
      // A valid range, so the request reaches the tenant check
      const response = await authRequest(`/api/contracts/${TEST_CONTRACT_B_ID}/pause`, {
        method: 'POST',
        token: authToken,
        body: JSON.stringify({ startDate: '2026-12-01', endDate: '2026-12-08' }),
      });

      expect(response.status).toBe(404);
    });

    it('should return 404 when resuming a contract from another tenant', async () => {
      const response = await authRequest(`/api/contracts/${TEST_CONTRACT_B_ID}/resume`, {
        method: 'POST',
        token: authToken,
      });

      expect(response.status).toBe(404);
    });
  });

  describe('Authorization', () => {
    it('should reject unauthenticated requests with 401', async () => {
      const response = await app.request('/api/contracts');

      expect(response.status).toBe(401);
    });
  });
});
