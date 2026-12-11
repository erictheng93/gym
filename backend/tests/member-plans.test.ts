import crypto from 'crypto';
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeAll, afterAll, onTestFinished } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import app from '../src/app.js';
import { db, branches, leads, leadActivities, membershipPlans } from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  memberAuthRequest,
  TEST_TENANT_ID,
  TEST_BRANCH_ID,
  TEST_BRANCH_B_ID,
  TEST_MEMBER_ID,
  TEST_PLAN_ID,
  TEST_PLAN_B_ID,
} from './helpers.js';

const OTHER_BRANCH_ID = crypto.randomUUID();
const ALL_BRANCH_PLAN_ID = crypto.randomUUID();
const INACTIVE_PLAN_ID = crypto.randomUUID();
const OTHER_BRANCH_PLAN_ID = crypto.randomUUID();
const MEMBER_PHONE = '0912345678';

const memberLeads = () => db.select().from(leads)
  .where(and(eq(leads.branchId, TEST_BRANCH_ID), eq(leads.source, 'MEMBER_APP')));

describe('member plan catalogue', () => {
  beforeAll(async () => {
    await createTestFixtures();
    await db.insert(branches).values({
      id: OTHER_BRANCH_ID, name: 'Other Branch', code: 'TST-OB', type: 'BRANCH', tenantId: TEST_TENANT_ID, status: 'published',
    });
    await db.insert(membershipPlans).values([
      { id: ALL_BRANCH_PLAN_ID, name: '全館年費', code: 'ALL1', planType: 'TIME_BASED', durationMonths: 12, price: '12000', tenantId: TEST_TENANT_ID, branchId: null, sort: 1 },
      { id: INACTIVE_PLAN_ID, name: '停用方案', code: 'OFF1', planType: 'TIME_BASED', durationMonths: 1, price: '500', tenantId: TEST_TENANT_ID, branchId: TEST_BRANCH_ID, isActive: false },
      { id: OTHER_BRANCH_PLAN_ID, name: '他分店方案', code: 'OB1', planType: 'TIME_BASED', durationMonths: 1, price: '800', tenantId: TEST_TENANT_ID, branchId: OTHER_BRANCH_ID },
    ]);
  });

  afterAll(async () => {
    await db.delete(leads).where(and(inArray(leads.branchId, [TEST_BRANCH_ID, OTHER_BRANCH_ID]), eq(leads.source, 'MEMBER_APP')));
    await cleanupTestFixtures();
  });

  it('lists the tenant-wide and own-branch active plans without internal fields', async () => {
    const res = await memberAuthRequest('/api/member/plans');
    expect(res.status).toBe(200);
    const { data } = await res.json();
    const ids = data.map((p: { id: string }) => p.id);
    expect(ids).toContain(ALL_BRANCH_PLAN_ID);
    expect(ids).toContain(TEST_PLAN_ID);
    expect(ids).not.toContain(INACTIVE_PLAN_ID);
    expect(ids).not.toContain(OTHER_BRANCH_PLAN_ID);
    expect(ids).not.toContain(TEST_PLAN_B_ID);
    expect(ids[0]).toBe(ALL_BRANCH_PLAN_ID);
    const plan = data.find((p: { id: string }) => p.id === TEST_PLAN_ID);
    expect(plan).toEqual({
      id: TEST_PLAN_ID, name: 'Test Monthly Plan', planType: 'TIME_BASED', description: null,
      durationMonths: 1, classCounts: null, includesGroupClasses: true, price: 1000,
    });
    expect(plan).not.toHaveProperty('code');
  });

  it('requires a member token', async () => {
    expect((await app.request('/api/member/plans')).status).toBe(401);
  });

  it('creates one lead with an activity, visible to the front desk, and dedupes repeats', async () => {
    const first = await memberAuthRequest(`/api/member/plans/${TEST_PLAN_ID}/interest`, { method: 'POST' });
    expect(first.status).toBe(201);
    expect((await first.json()).data).toEqual({ created: true });

    const [lead] = await memberLeads();
    expect(lead).toMatchObject({
      fullName: 'Test Member', phone: MEMBER_PHONE, email: 'member@test.test', branchId: TEST_BRANCH_ID,
      source: 'MEMBER_APP', sourceDetail: '會員 App 方案目錄', status: 'NEW', leadStatus: 'NEW',
      interests: ['Test Monthly Plan'], notes: '會員 M000001 對方案「Test Monthly Plan」有興趣',
      memberId: TEST_MEMBER_ID, convertedMemberId: null,
    });
    const activities = await db.select().from(leadActivities).where(eq(leadActivities.leadId, lead.id));
    expect(activities).toHaveLength(1);
    expect(activities[0]).toMatchObject({ activityType: 'NOTE', content: lead.notes, createdBy: null });

    const list = await authRequest('/api/leads?limit=100');
    expect((await list.json()).data.map((l: { id: string }) => l.id)).toContain(lead.id);

    const detail = await (await authRequest(`/api/leads/${lead.id}`)).json();
    expect(detail.data).toMatchObject({
      memberId: TEST_MEMBER_ID, existingMember: { id: TEST_MEMBER_ID, fullName: 'Test Member', memberCode: 'M000001' },
    });
    const convert = await authRequest(`/api/leads/${lead.id}/convert`, { method: 'POST' });
    expect(convert.status).toBe(400);
    expect((await convert.json()).error).toBe('此潛在客戶已是既有會員（M000001），無須轉換');

    // Dedupe follows the member, not the copied phone the front desk may have edited
    await db.update(leads).set({ phone: '0900000000' }).where(eq(leads.id, lead.id));
    const again = await memberAuthRequest(`/api/member/plans/${TEST_PLAN_ID}/interest`, { method: 'POST' });
    expect(again.status).toBe(200);
    expect((await again.json()).data).toEqual({ created: false });
    expect(await memberLeads()).toHaveLength(1);

    // Once the front desk has picked it up, a new expression of interest is a new lead
    const patch = await authRequest(`/api/leads/${lead.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'CONTACTED' }) });
    expect(patch.status).toBe(200);
    const third = await memberAuthRequest(`/api/member/plans/${TEST_PLAN_ID}/interest`, { method: 'POST' });
    expect(third.status).toBe(201);
    expect(await memberLeads()).toHaveLength(2);
  });

  it('backfills legacy interest leads within their tenant and reuses the open lead', async () => {
    const planName = '全館年費';
    const details = 'member-plans backfill fixture';
    onTestFinished(async () => {
      await db.delete(leads).where(eq(leads.sourceDetail, details));
    });
    const migration = readFileSync(new URL('../../drizzle/migrations/0035_backfill_lead_member.sql', import.meta.url), 'utf8');
    await db.transaction(async tx => {
      // Scope the real migration to this test's leads on the shared test database.
      await tx.execute(sql`CREATE TEMP VIEW leads AS SELECT * FROM public.leads WHERE source_detail = 'member-plans backfill fixture'`);
      await tx.insert(leads).values([TEST_BRANCH_ID, OTHER_BRANCH_ID, TEST_BRANCH_B_ID].map(branchId => ({
        branchId, fullName: 'Test Member', phone: MEMBER_PHONE, source: 'MEMBER_APP' as const,
        sourceDetail: details, status: 'NEW', interests: [planName],
      })));
      await tx.execute(sql.raw(migration));
      const rows = await tx.select({ branch: leads.branchId, member: leads.memberId }).from(leads);
      expect(Object.fromEntries(rows.map(r => [r.branch, r.member]))).toEqual({
        [TEST_BRANCH_ID]: TEST_MEMBER_ID, [OTHER_BRANCH_ID]: TEST_MEMBER_ID, [TEST_BRANCH_B_ID]: null,
      });
      expect((await tx.execute(sql.raw(migration))).count).toBe(0);
      await tx.execute(sql`DROP VIEW pg_temp.leads`);
    });

    const res = await memberAuthRequest(`/api/member/plans/${ALL_BRANCH_PLAN_ID}/interest`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ created: false });
    expect((await memberLeads()).filter(l => Array.isArray(l.interests) && l.interests.includes(planName))).toHaveLength(1);
  });

  it('404s for another branch, an inactive or another tenant plan', async () => {
    for (const id of [OTHER_BRANCH_PLAN_ID, INACTIVE_PLAN_ID, TEST_PLAN_B_ID, 'not-a-uuid']) {
      const res = await memberAuthRequest(`/api/member/plans/${id}/interest`, { method: 'POST' });
      expect(res.status).toBe(404);
    }
  });

  it('requires a member token to express interest', async () => {
    expect((await app.request(`/api/member/plans/${TEST_PLAN_ID}/interest`, { method: 'POST' })).status).toBe(401);
  });
});
