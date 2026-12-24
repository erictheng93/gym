import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import app from '../src/app.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import { db, issueReports } from '../src/db/index.js';
import { eq } from 'drizzle-orm';
import {
  createTestFixtures,
  cleanupTestFixtures,
  TEST_MEMBER_ID,
  TEST_BRANCH_ID,
  TEST_TENANT_ID,
  TEST_MEMBER_B_ID,
  TEST_BRANCH_B_ID,
  TEST_TENANT_B_ID,
} from './helpers.js';

// =============================================================================
// Member Issues Route Tests
// Endpoints:
//   GET  /api/member/issues
//   POST /api/member/issues
//   GET  /api/member/issues/:id
//   PUT  /api/member/issues/:id
//   GET  /api/member/issues/types/list
// =============================================================================

const MEMBER_TOKEN_HEADER = 'X-Member-Token';

function getMemberAccessToken() {
  return generateMemberTokens({
    id: TEST_MEMBER_ID,
    memberCode: 'M000001',
    branchId: TEST_BRANCH_ID,
    tenantId: TEST_TENANT_ID,
  }).accessToken;
}

function memberRequest(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  headers.set(MEMBER_TOKEN_HEADER, getMemberAccessToken());
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  return app.request(path, { ...options, headers });
}

describe('Member Issues Routes', () => {
  beforeAll(async () => {
    await createTestFixtures();
  });

  afterAll(async () => {
    await db.delete(issueReports).where(eq(issueReports.memberId, TEST_MEMBER_ID));
    await db.delete(issueReports).where(eq(issueReports.memberId, TEST_MEMBER_B_ID));
    await cleanupTestFixtures();
  });

  // ---------------------------------------------------------------------------
  // Authentication
  // ---------------------------------------------------------------------------

  describe('Authentication', () => {
    it('should return 401 without token', async () => {
      const res = await app.request('/api/member/issues');
      expect(res.status).toBe(401);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/issues/types/list
  // ---------------------------------------------------------------------------

  describe('GET /api/member/issues/types/list', () => {
    it('should return available issue types', async () => {

      const res = await memberRequest('/api/member/issues/types/list');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data).toHaveProperty('issueTypes');
      expect(Array.isArray(data.data.issueTypes)).toBe(true);
      expect(data.data.issueTypes.length).toBe(4);
      expect(data.data.issueTypes[0]).toHaveProperty('value');
      expect(data.data.issueTypes[0]).toHaveProperty('label');
    });
  });

  // ---------------------------------------------------------------------------
  // POST /api/member/issues
  // ---------------------------------------------------------------------------

  describe('POST /api/member/issues', () => {
    it('should create an issue', async () => {

      const res = await memberRequest('/api/member/issues', {
        method: 'POST',
        body: JSON.stringify({
          branchId: TEST_BRANCH_ID,
          type: 'EQUIPMENT',
          title: '跑步機故障',
          content: '三樓的跑步機編號 A3 無法正常運作，螢幕沒有反應，已經嘗試重新啟動但無效',
        }),
      });

      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.issue).toHaveProperty('id');
      expect(data.data.issue.type).toBe('EQUIPMENT');
      expect(data.data.issue.status).toBe('SUBMITTED');

      const createdIssueId: string = data.data.issue.id;

      // creation writes the first status-history row
      const detail = await (await memberRequest(`/api/member/issues/${createdIssueId}`)).json();
      expect(detail.data.issue.statusHistory).toHaveLength(1);
      expect(detail.data.issue.statusHistory[0]).toMatchObject({ fromStatus: null, toStatus: 'SUBMITTED', handler: null });
    });

    it('should reject missing branchId', async () => {

      const res = await memberRequest('/api/member/issues', {
        method: 'POST',
        body: JSON.stringify({
          type: 'EQUIPMENT',
          title: 'Test issue',
          content: 'This is a test issue with enough detail to pass validation',
        }),
      });

      expect(res.status).toBe(400);
    });

    it('should reject missing title', async () => {

      const res = await memberRequest('/api/member/issues', {
        method: 'POST',
        body: JSON.stringify({
          branchId: TEST_BRANCH_ID,
          type: 'EQUIPMENT',
          content: 'This is a test issue with enough detail to pass validation',
        }),
      });

      expect(res.status).toBe(400);
    });

    it('should reject content too short', async () => {

      const res = await memberRequest('/api/member/issues', {
        method: 'POST',
        body: JSON.stringify({
          branchId: TEST_BRANCH_ID,
          type: 'EQUIPMENT',
          title: 'Test',
          content: 'Short',  // min 10 chars
        }),
      });

      expect(res.status).toBe(400);
    });

    it('should reject invalid issue type', async () => {

      const res = await memberRequest('/api/member/issues', {
        method: 'POST',
        body: JSON.stringify({
          branchId: TEST_BRANCH_ID,
          type: 'INVALID_TYPE',
          title: 'Test issue',
          content: 'This is a test issue with enough detail to pass validation',
        }),
      });

      expect(res.status).toBe(400);
    });

    it('should reject non-existent branch', async () => {

      const res = await memberRequest('/api/member/issues', {
        method: 'POST',
        body: JSON.stringify({
          branchId: '00000000-0000-4000-8000-000000099999',
          type: 'EQUIPMENT',
          title: 'Test issue',
          content: 'This is a test issue with enough detail to pass validation',
        }),
      });

      expect(res.status).toBe(404);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/issues
  // ---------------------------------------------------------------------------

  describe('GET /api/member/issues', () => {
    it('should return paginated issue list', async () => {

      const res = await memberRequest('/api/member/issues');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data).toHaveProperty('issues');
      expect(data.data).toHaveProperty('pagination');
      expect(Array.isArray(data.data.issues)).toBe(true);
      expect(data.data.issues.length).toBeGreaterThanOrEqual(1);
    });

    it('should support pagination parameters', async () => {

      const res = await memberRequest('/api/member/issues?page=1&limit=5');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.pagination.limit).toBe(5);
    });

    it('should support status filter', async () => {
      const createdRes = await memberRequest('/api/member/issues', {
        method: 'POST',
        body: JSON.stringify({
          branchId: TEST_BRANCH_ID,
          type: 'EQUIPMENT',
          title: '狀態篩選測試問題',
          content: '用於驗證狀態篩選功能的獨立測試資料，確保不依賴其他測試執行順序',
        }),
      });
      expect(createdRes.status).toBe(201);
      const issueId: string = (await createdRes.json()).data.issue.id;

      try {
        const res = await memberRequest('/api/member/issues?status=SUBMITTED');

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(Array.isArray(data.data.issues)).toBe(true);
        expect(data.data.issues.some((i: { id: string }) => i.id === issueId)).toBe(true);
        expect(data.data.issues.every((i: { status: string }) => i.status === 'SUBMITTED')).toBe(true);

        const resolved = await memberRequest('/api/member/issues?status=RESOLVED');
        expect(resolved.status).toBe(200);
        const resolvedData = await resolved.json();
        expect(resolvedData.data.issues.some((i: { id: string }) => i.id === issueId)).toBe(false);
      } finally {
        await db.delete(issueReports).where(eq(issueReports.id, issueId));
      }
    });
  });

  // ---------------------------------------------------------------------------
  // GET /api/member/issues/:id
  // ---------------------------------------------------------------------------

  describe('GET /api/member/issues/:id', () => {
    it('should return a specific issue with details', async () => {
      const createdRes = await memberRequest('/api/member/issues', {
        method: 'POST',
        body: JSON.stringify({
          branchId: TEST_BRANCH_ID,
          type: 'EQUIPMENT',
          title: '查詢單筆問題測試',
          content: '用於驗證單筆問題查詢功能的獨立測試資料，確保不依賴其他測試執行順序',
        }),
      });
      expect(createdRes.status).toBe(201);
      const issueId: string = (await createdRes.json()).data.issue.id;

      try {
        const res = await memberRequest(`/api/member/issues/${issueId}`);

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        expect(data.data.issue.id).toBe(issueId);
        expect(data.data.issue).toHaveProperty('branch');
        expect(data.data.issue).toHaveProperty('canEdit');
        expect(data.data.issue.canEdit).toBe(true); // SUBMITTED status
      } finally {
        await db.delete(issueReports).where(eq(issueReports.id, issueId));
      }
    });

    it('should return 404 for non-existent issue', async () => {

      const res = await memberRequest(
        '/api/member/issues/00000000-0000-4000-8000-000000099999'
      );

      expect(res.status).toBe(404);
    });
  });

  // ---------------------------------------------------------------------------
  // PUT /api/member/issues/:id
  // ---------------------------------------------------------------------------

  describe('PUT /api/member/issues/:id', () => {
    it('should update an issue in SUBMITTED status', async () => {
      const createdRes = await memberRequest('/api/member/issues', {
        method: 'POST',
        body: JSON.stringify({
          branchId: TEST_BRANCH_ID,
          type: 'EQUIPMENT',
          title: '更新問題測試',
          content: '用於驗證更新 SUBMITTED 狀態問題回報的獨立測試資料內容',
        }),
      });
      expect(createdRes.status).toBe(201);
      const issueId: string = (await createdRes.json()).data.issue.id;

      try {
        const res = await memberRequest(`/api/member/issues/${issueId}`, {
          method: 'PUT',
          body: JSON.stringify({
            title: '跑步機 A3 黑屏',
            content: '更新的問題描述：三樓的跑步機編號 A3 無法正常運作，螢幕完全黑屏',
          }),
        });

        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
        const [saved] = await db.select().from(issueReports).where(eq(issueReports.id, issueId));
        expect(saved).toMatchObject({
          title: '跑步機 A3 黑屏',
          content: '更新的問題描述：三樓的跑步機編號 A3 無法正常運作，螢幕完全黑屏',
        });
      } finally {
        await db.delete(issueReports).where(eq(issueReports.id, issueId));
      }
    });

    it('should return 404 for non-existent issue', async () => {

      const res = await memberRequest(
        '/api/member/issues/00000000-0000-4000-8000-000000099999',
        {
          method: 'PUT',
          body: JSON.stringify({ content: '更新問題描述內容，需要至少十個字' }),
        }
      );

      expect(res.status).toBe(404);
    });

    it('should reject edit when status is not SUBMITTED', async () => {
      const createdRes = await memberRequest('/api/member/issues', {
        method: 'POST',
        body: JSON.stringify({
          branchId: TEST_BRANCH_ID,
          type: 'EQUIPMENT',
          title: '拒絕更新測試',
          content: '用於驗證非 SUBMITTED 狀態無法編輯問題回報的獨立測試資料內容',
        }),
      });
      expect(createdRes.status).toBe(201);
      const issueId: string = (await createdRes.json()).data.issue.id;

      try {
        // Manually update status to IN_PROGRESS to test the restriction
        await db.update(issueReports).set({
          status: 'IN_PROGRESS',
        }).where(eq(issueReports.id, issueId));

        const res = await memberRequest(`/api/member/issues/${issueId}`, {
          method: 'PUT',
          body: JSON.stringify({
            content: '嘗試修改已在處理中的問題回報，這應該被拒絕',
          }),
        });

        expect(res.status).toBe(400);
        const data = await res.json();
        expect(data.code).toBe('CANNOT_EDIT');
      } finally {
        await db.delete(issueReports).where(eq(issueReports.id, issueId));
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Cross-member / cross-tenant isolation
  // ---------------------------------------------------------------------------

  describe('Cross-member isolation', () => {
    let otherIssueId: string;

    function otherMemberRequest(path: string, options: RequestInit = {}) {
      const headers = new Headers(options.headers);
      headers.set(MEMBER_TOKEN_HEADER, generateMemberTokens({
        id: TEST_MEMBER_B_ID,
        memberCode: 'OM0001',
        branchId: TEST_BRANCH_B_ID,
        tenantId: TEST_TENANT_B_ID,
      }).accessToken);
      if (!headers.has('Content-Type') && options.body) {
        headers.set('Content-Type', 'application/json');
      }
      return app.request(path, { ...options, headers });
    }

    beforeAll(async () => {
      const res = await otherMemberRequest('/api/member/issues', {
        method: 'POST',
        body: JSON.stringify({
          branchId: TEST_BRANCH_B_ID,
          type: 'EQUIPMENT',
          title: '他館的問題回報',
          content: '這是另一位會員提交的問題回報內容，用來驗證會員之間的資料隔離',
        }),
      });
      expect(res.status).toBe(201);
      otherIssueId = (await res.json()).data.issue.id;
    });

    it("should not include another member's issues in the list", async () => {
      const data = await (await memberRequest('/api/member/issues')).json();

      expect(data.data.issues.map((i: { id: string }) => i.id)).not.toContain(otherIssueId);

      const theirs = await (await otherMemberRequest('/api/member/issues')).json();
      expect(theirs.data.issues.map((i: { id: string }) => i.id)).toEqual([otherIssueId]);
    });

    it("should return 404 when reading another member's issue", async () => {
      const res = await memberRequest(`/api/member/issues/${otherIssueId}`);

      expect(res.status).toBe(404);
      expect(JSON.stringify(await res.json())).not.toContain('他館的問題回報');
    });

    it("should not update another member's issue", async () => {
      const res = await memberRequest(`/api/member/issues/${otherIssueId}`, {
        method: 'PUT',
        body: JSON.stringify({ content: 'Hijacked by another member' }),
      });

      expect(res.status).toBe(404);
      const [row] = await db.select().from(issueReports).where(eq(issueReports.id, otherIssueId));
      expect(row.content).toBe('這是另一位會員提交的問題回報內容，用來驗證會員之間的資料隔離');
    });

    it('should not allow reporting an issue against a branch of another tenant', async () => {
      const res = await memberRequest('/api/member/issues', {
        method: 'POST',
        body: JSON.stringify({
          branchId: TEST_BRANCH_B_ID,
          type: 'EQUIPMENT',
          title: '跨租戶回報',
          content: '嘗試對其他租戶的分店提交問題回報，應該被拒絕並且不會建立資料',
        }),
      });

      expect(res.status).toBe(404);
      expect((await res.json()).code).toBe('BRANCH_NOT_FOUND');
      const rows = await db.select().from(issueReports).where(eq(issueReports.memberId, TEST_MEMBER_ID));
      expect(rows.some(r => r.title === '跨租戶回報')).toBe(false);
    });
  });
});
