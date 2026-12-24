import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import app from '../src/app.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import { db, memberWeeklyTargets } from '../src/db/index.js';
import { eq } from 'drizzle-orm';
import { aggregateCampaignRoi, computeRoi, summarize, type RoiInput } from '../src/services/campaign-roi.js';
import { diffLeadChanges } from '../src/services/lead-activity.js';
import { weekRange } from '../src/services/weekly-target.js';
import { createTestFixtures, cleanupTestFixtures, TEST_MEMBER_ID, TEST_BRANCH_ID, TEST_TENANT_ID } from './helpers.js';

const base: RoiInput = {
  campaign: { id: 'c1', name: 'A', campaignType: 'SEASONAL', startDate: '2026-12-01', endDate: '2026-12-31', isActive: true, budget: '20000', actualCost: '10000' },
  leadCount: 4,
  convertedLeads: [{ memberId: 'm1', convertedAt: new Date('2026-12-01T00:00:00Z') }],
  couponUsages: [{ memberId: 'm2', contractId: 'k2' }],
  memberContracts: [
    { id: 'k1', memberId: 'm1', createdAt: new Date('2026-12-02T00:00:00Z') },
    { id: 'old', memberId: 'm1', createdAt: new Date('2026-06-01T00:00:00Z') }, // before conversion: not attributed
  ],
  netByContract: new Map([['k1', 12000], ['k2', 3000], ['old', 999]]),
};

describe('campaign ROI', () => {
  it('computes ROI ratio and guards zero cost', () => {
    expect(computeRoi(15000, 10000)).toBe(0.5);
    expect(computeRoi(5000, 0)).toBeNull();
  });

  // conversionRate counts converted leads only (m1 of 4 leads); the coupon-only member m2 is not a lead
  it('attributes coupon and post-conversion contracts once, prefers actual cost', () => {
    const r = aggregateCampaignRoi(base);
    expect(r).toMatchObject({ cost: 10000, revenue: 15000, roi: 0.5, leads: 4, conversions: 2, couponRedemptions: 1, conversionRate: 0.25, costPerLead: 2500, costPerConversion: 5000 });
  });

  it('does not double count a contract that is both coupon-redeemed and post-conversion', () => {
    const r = aggregateCampaignRoi({ ...base, couponUsages: [{ memberId: 'm1', contractId: 'k1' }] });
    expect(r.revenue).toBe(12000);
    expect(r.conversions).toBe(1);
  });

  it('falls back to budget and returns null ratios with no leads', () => {
    const r = aggregateCampaignRoi({ ...base, campaign: { ...base.campaign, actualCost: null }, leadCount: 0, convertedLeads: [], couponUsages: [], memberContracts: [] });
    expect(r).toMatchObject({ cost: 20000, revenue: 0, roi: -1, conversionRate: null, costPerLead: null, costPerConversion: null });
  });

  it('summarizes and sorts by revenue', () => {
    const a = aggregateCampaignRoi(base);
    const b = aggregateCampaignRoi({ ...base, campaign: { ...base.campaign, id: 'c2' }, couponUsages: [], convertedLeads: [] });
    const rep = summarize([b, a]);
    expect(rep.campaigns[0].campaignId).toBe('c1');
    expect(rep.summary.totalCost).toBe(20000);
  });

  it('counts a contract or member attributed to two campaigns once in the total', () => {
    const a = aggregateCampaignRoi(base);
    const b = aggregateCampaignRoi({ ...base, campaign: { ...base.campaign, id: 'c2' } });
    const rep = summarize([a, b]);
    expect(rep.campaigns.map((r) => r.revenue)).toEqual([a.revenue, a.revenue]);
    expect(rep.summary.totalRevenue).toBe(a.revenue);
    expect(rep.campaigns.map((r) => r.conversions)).toEqual([2, 2]);
    expect(rep.summary.totalConversions).toBe(2);
    expect(Object.keys(rep.campaigns[0])).not.toContain('perContract');
  });
});

describe('lead activity diff', () => {
  const names = new Map([['e1', '王大明'], ['e2', '李美玲']]);
  it('logs status, assignment and note changes with old to new', () => {
    const out = diffLeadChanges(
      { status: 'NEW', assignedToId: 'e1', notes: null },
      { status: 'CONTACTED', assignedToId: 'e2', notes: '已電話聯繫' }, names);
    expect(out).toEqual([
      { type: 'STATUS_CHANGE', oldValue: 'NEW', newValue: 'CONTACTED' },
      { type: 'ASSIGNMENT', oldValue: '王大明', newValue: '李美玲' },
      { type: 'NOTE', content: '已電話聯繫' },
    ]);
  });
  it('logs nothing when unchanged', () => {
    const s = { status: 'NEW', assignedToId: null, notes: null };
    expect(diffLeadChanges(s, { ...s }, names)).toEqual([]);
  });
});

describe('weekly targets', () => {
  it('weekRange is Monday..Sunday', () => {
    expect(weekRange('2026-12-03')).toEqual({ start: '2026-11-30', end: '2026-12-06' });
    expect(weekRange('2026-12-06')).toEqual({ start: '2026-11-30', end: '2026-12-06' });
    expect(weekRange('2026-11-30')).toEqual({ start: '2026-11-30', end: '2026-12-06' });
  });

  describe('route', () => {
    const headers = () => ({
      'X-Member-Token': generateMemberTokens({ id: TEST_MEMBER_ID, memberCode: 'M000001', branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID }).accessToken,
      'Content-Type': 'application/json',
    });
    beforeAll(async () => { await createTestFixtures(); });
    afterAll(async () => {
      await db.delete(memberWeeklyTargets).where(eq(memberWeeklyTargets.memberId, TEST_MEMBER_ID));
      await cleanupTestFixtures();
    });

    it('returns defaults 3 days / 150 min, then the saved target, and validates input', async () => {
      const def = await (await app.request('/api/member/fitness/weekly-target', { headers: headers() })).json();
      expect(def.data).toMatchObject({ targetDays: 3, targetMinutes: 150, isDefault: true });
      const put = await app.request('/api/member/fitness/weekly-target', { method: 'PUT', headers: headers(), body: JSON.stringify({ targetDays: 5, targetMinutes: 240 }) });
      expect((await put.json()).data).toMatchObject({ targetDays: 5, targetMinutes: 240, isDefault: false });
      const saved = await (await app.request('/api/member/fitness/weekly-target', { headers: headers() })).json();
      expect(saved.data).toMatchObject({ targetDays: 5, targetMinutes: 240, isDefault: false });
      const bad = await app.request('/api/member/fitness/weekly-target', { method: 'PUT', headers: headers(), body: JSON.stringify({ targetDays: 9, targetMinutes: 240 }) });
      expect(bad.status).toBe(400);
    });
  });
});
