import { db, campaigns, members, leads, coupons, couponUsages, contracts, payments } from '../db/index.js';
import { and, eq, inArray, gte, lte, sql, or, isNull } from 'drizzle-orm';

export interface CampaignRoi {
  campaignId: string;
  name: string;
  campaignType: string | null;
  startDate: string;
  endDate: string;
  isActive: boolean;
  budget: number | null;
  actualCost: number | null;
  cost: number;
  leads: number;
  conversions: number;
  couponRedemptions: number;
  revenue: number;
  roi: number | null;
  costPerLead: number | null;
  costPerConversion: number | null;
  conversionRate: number | null;
}

export interface RoiReport {
  summary: { totalCost: number; totalRevenue: number; totalLeads: number; totalConversions: number; roi: number | null };
  campaigns: CampaignRoi[];
}

export interface RoiInput {
  campaign: { id: string; name: string; campaignType: string | null; startDate: string; endDate: string; isActive: boolean | null; budget: string | null; actualCost: string | null };
  leadCount: number;
  convertedLeads: { memberId: string; convertedAt: Date }[];
  couponUsages: { memberId: string | null; contractId: string | null }[];
  // candidate contracts of converted lead members, with their creation time
  memberContracts: { id: string; memberId: string; createdAt: Date | null }[];
  // net payment per contract (INCOME - REFUND, COMPLETED only)
  netByContract: Map<string, number>;
}

// What each row was attributed, so the summary counts a shared contract or member once without exposing ids
const attribution = new WeakMap<CampaignRoi, { revenue: [string, number][]; members: Set<string> }>();

const round2 = (n: number) => Math.round(n * 100) / 100;
const ratio = (num: number, den: number) => (den > 0 ? num / den : null);

export function computeRoi(revenue: number, cost: number): number | null {
  return cost > 0 ? (revenue - cost) / cost : null;
}

// Pure attribution: a contract counts once if a campaign coupon was redeemed on it, or it belongs
// to a member converted from a campaign lead and was created at/after the conversion.
export function aggregateCampaignRoi(i: RoiInput): CampaignRoi {
  const attributed = new Set<string>();
  const members = new Set<string>();
  for (const u of i.couponUsages) {
    if (u.contractId) attributed.add(u.contractId);
    if (u.memberId) members.add(u.memberId);
  }
  const convertedAt = new Map(i.convertedLeads.map((l) => [l.memberId, l.convertedAt]));
  for (const l of i.convertedLeads) members.add(l.memberId);
  for (const c of i.memberContracts) {
    const at = convertedAt.get(c.memberId);
    if (at && c.createdAt && c.createdAt >= at) attributed.add(c.id);
  }
  const perContract = [...attributed].map((id): [string, number] => [id, i.netByContract.get(id) ?? 0]);
  const revenue = round2(perContract.reduce((s, [, net]) => s + net, 0));

  const budget = i.campaign.budget === null ? null : Number(i.campaign.budget);
  const actualCost = i.campaign.actualCost === null ? null : Number(i.campaign.actualCost);
  const cost = actualCost ?? budget ?? 0;
  const conversions = members.size;
  const per = (n: number | null) => (n === null ? null : round2(n));
  const row: CampaignRoi = {
    campaignId: i.campaign.id,
    name: i.campaign.name,
    campaignType: i.campaign.campaignType,
    startDate: i.campaign.startDate,
    endDate: i.campaign.endDate,
    isActive: i.campaign.isActive ?? true,
    budget,
    actualCost,
    cost,
    leads: i.leadCount,
    conversions,
    couponRedemptions: i.couponUsages.length,
    revenue,
    roi: computeRoi(revenue, cost),
    costPerLead: per(ratio(cost, i.leadCount)),
    costPerConversion: per(ratio(cost, conversions)),
    // leads that became members; coupon redeemers were never leads, so they stay out of the rate
    conversionRate: ratio(new Set(i.convertedLeads.map((l) => l.memberId)).size, i.leadCount),
  };
  attribution.set(row, { revenue: perContract, members });
  return row;
}

export function summarize(rows: CampaignRoi[]): RoiReport {
  const totalCost = round2(rows.reduce((s, r) => s + r.cost, 0));
  const perContract = new Map(rows.flatMap((r) => attribution.get(r)!.revenue));
  const totalRevenue = round2([...perContract.values()].reduce((s, n) => s + n, 0));
  return {
    summary: {
      totalCost,
      totalRevenue,
      totalLeads: rows.reduce((s, r) => s + r.leads, 0),
      totalConversions: new Set(rows.flatMap((r) => [...attribution.get(r)!.members])).size,
      roi: computeRoi(totalRevenue, totalCost),
    },
    campaigns: [...rows].sort((a, b) => b.revenue - a.revenue),
  };
}

export async function getCampaignRoi(
  tenantId: string,
  opts: { campaignId?: string; from?: string; to?: string; branchId?: string } = {},
): Promise<CampaignRoi[]> {
  const conds = [eq(campaigns.tenantId, tenantId)];
  if (opts.campaignId) conds.push(eq(campaigns.id, opts.campaignId));
  if (opts.branchId) conds.push(eq(campaigns.branchId, opts.branchId));
  if (opts.from) conds.push(gte(campaigns.endDate, opts.from));
  if (opts.to) conds.push(lte(campaigns.startDate, opts.to));
  const camps = await db.select({
    id: campaigns.id, name: campaigns.name, campaignType: campaigns.campaignType,
    startDate: campaigns.startDate, endDate: campaigns.endDate, isActive: campaigns.isActive,
    budget: campaigns.budget, actualCost: campaigns.actualCost,
  }).from(campaigns).where(and(...conds));
  if (camps.length === 0) return [];
  const ids = camps.map((c) => c.id);

  const [leadRows, usageRows] = await Promise.all([
    db.select({ campaignId: leads.campaignId, memberId: leads.convertedMemberId, convertedAt: leads.convertedAt })
      .from(leads).where(and(inArray(leads.campaignId, ids), opts.branchId ? eq(leads.branchId, opts.branchId) : undefined)),
    db.select({ campaignId: coupons.campaignId, memberId: couponUsages.memberId, contractId: couponUsages.contractId })
      .from(couponUsages).innerJoin(coupons, eq(couponUsages.couponId, coupons.id))
      .leftJoin(members, eq(couponUsages.memberId, members.id)).leftJoin(contracts, eq(couponUsages.contractId, contracts.id))
      .where(and(eq(coupons.tenantId, tenantId), inArray(coupons.campaignId, ids),
        opts.branchId ? or(eq(contracts.branchId, opts.branchId), and(isNull(couponUsages.contractId), eq(members.branchId, opts.branchId))) : undefined)),
  ]);

  const memberIds = [...new Set(leadRows.flatMap((l) => (l.memberId ? [l.memberId] : [])))];
  const memberContracts = memberIds.length
    ? await db.select({ id: contracts.id, memberId: contracts.memberId, createdAt: contracts.createdAt })
      .from(contracts).where(and(eq(contracts.tenantId, tenantId), inArray(contracts.memberId, memberIds), opts.branchId ? eq(contracts.branchId, opts.branchId) : undefined))
    : [];
  const contractIds = [...new Set([
    ...memberContracts.map((c) => c.id),
    ...usageRows.flatMap((u) => (u.contractId ? [u.contractId] : [])),
  ])];
  const netByContract = new Map<string, number>();
  if (contractIds.length) {
    const sums = await db.select({
      contractId: payments.contractId,
      net: sql<string>`coalesce(sum(case when ${payments.type} = 'REFUND' then -${payments.amount} else ${payments.amount} end), 0)`,
    }).from(payments)
      .where(and(eq(payments.tenantId, tenantId), eq(payments.status, 'COMPLETED'), inArray(payments.contractId, contractIds), opts.branchId ? eq(payments.branchId, opts.branchId) : undefined))
      .groupBy(payments.contractId);
    for (const s of sums) netByContract.set(s.contractId, Number(s.net));
  }

  return camps.map((campaign) => aggregateCampaignRoi({
    campaign,
    leadCount: leadRows.filter((l) => l.campaignId === campaign.id).length,
    convertedLeads: leadRows.flatMap((l) => (l.campaignId === campaign.id && l.memberId && l.convertedAt ? [{ memberId: l.memberId, convertedAt: l.convertedAt }] : [])),
    couponUsages: usageRows.filter((u) => u.campaignId === campaign.id),
    memberContracts,
    netByContract,
  }));
}
