import { getStaffBranchIds, managerBranchFilter, requireNonCoachStaff } from '../middleware/staff-scope.js';
import { localToday } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, coupons, couponUsages, branches, campaigns, contracts, members, payments } from '../db/index.js';
import { eq, and, gt, inArray, isNull, ne, or, sql, desc, gte, lte, type SQL } from 'drizzle-orm';
import { recalculateContractPayment, type DbTransaction } from '../services/contract-payment.js';
import { requireAuth, requireTenant, requireRole } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

app.use('*', requireAuth);
app.use('*', requireTenant, requireNonCoachStaff);

const couponFieldsSchema = z.object({
  code: z.string().min(1, '優惠碼必填').max(20),
  name: z.string().min(1, '名稱必填'),
  description: z.string().optional(),
  discountType: z.enum(['PERCENTAGE', 'FIXED']),
  discountValue: z.string().or(z.number()),
  minPurchase: z.string().or(z.number()).optional(),
  maxDiscount: z.string().or(z.number()).optional(),
  validFrom: z.string(),
  validUntil: z.string(),
  usageLimit: z.number().int().optional(),
  usageLimitPerMember: z.number().int(),
  campaignId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  isActive: z.boolean(),
  applicablePlans: z.array(z.string().uuid()).optional(),
});

const createCouponSchema = couponFieldsSchema.extend({
  usageLimitPerMember: couponFieldsSchema.shape.usageLimitPerMember.optional().default(1),
  isActive: couponFieldsSchema.shape.isActive.optional().default(true),
});

// Built from the default-free field schema: in zod v4 .partial() still applies
// .default()s, so a PATCH would otherwise reset every unsent defaulted field.
const updateCouponSchema = couponFieldsSchema.partial().omit({ code: true });

const validateCouponSchema = z.preprocess(
  // The admin-web composable sends `amount`; accept it as an alias
  (body) => {
    if (body && typeof body === 'object' && !('purchaseAmount' in body) && 'amount' in body) {
      return { ...body, purchaseAmount: (body as { amount: unknown }).amount };
    }
    return body;
  },
  z.object({
    code: z.string().min(1, '優惠碼必填'),
    memberId: z.string().uuid().optional(),
    purchaseAmount: z.coerce.number().finite().nonnegative(),
  }),
);

const useCouponSchema = z.object({
  memberId: z.string().uuid(),
  contractId: z.string().uuid(),
});

type CouponDiscountFields = {
  discountType: string;
  discountValue: string;
  maxDiscount: string | null;
};

/** Server-side discount for an amount: percentage capped by maxDiscount, never above the amount. */
export function computeCouponDiscount(coupon: CouponDiscountFields, amount: number): number {
  let discount = coupon.discountType === 'PERCENTAGE'
    ? amount * (Number(coupon.discountValue) / 100)
    : Number(coupon.discountValue);
  if (coupon.maxDiscount !== null && discount > Number(coupon.maxDiscount)) {
    discount = Number(coupon.maxDiscount);
  }
  return Math.max(0, Math.min(Math.round(discount), amount));
}

const COUNT_SELECT = { count: sql<number>`count(*)` };

/** Redemptions that count towards the limits: a contract cancelled before any payment gives its use back. */
async function countUsages(tx: typeof db | DbTransaction, couponId: string, memberId?: string) {
  const [row] = await tx.select(COUNT_SELECT).from(couponUsages)
    .leftJoin(contracts, eq(contracts.id, couponUsages.contractId))
    .where(and(eq(couponUsages.couponId, couponId), memberId ? eq(couponUsages.memberId, memberId) : undefined,
      or(isNull(contracts.id), ne(contracts.status, 'CANCELLED'), gt(contracts.paidAmount, '0'))));
  return Number(row?.count || 0);
}

const COUPON_SELECT = {
  id: coupons.id,
  status: coupons.status,
  createdAt: coupons.createdAt,
  updatedAt: coupons.updatedAt,
  tenantId: coupons.tenantId,
  branchId: coupons.branchId,
  campaignId: coupons.campaignId,
  code: coupons.code,
  name: coupons.name,
  description: coupons.description,
  discountType: coupons.discountType,
  discountValue: coupons.discountValue,
  minPurchase: coupons.minPurchase,
  maxDiscount: coupons.maxDiscount,
  validFrom: coupons.validFrom,
  validUntil: coupons.validUntil,
  usageLimit: coupons.usageLimit,
  usageLimitPerMember: coupons.usageLimitPerMember,
  isActive: coupons.isActive,
  applicablePlans: coupons.applicablePlans,
};

const COUPON_RETURNING = COUPON_SELECT;

const usageBranch = sql`CASE WHEN ${couponUsages.contractId} IS NULL THEN ${members.branchId} ELSE ${contracts.branchId} END`;

const couponListSelect = (usageScope?: SQL) => ({
  coupon: COUPON_SELECT,
  branch: {
    id: branches.id,
    name: branches.name,
  },
  campaign: {
    id: campaigns.id,
    name: campaigns.name,
  },
  usageCount: sql<number>`(
    SELECT COUNT(*) FROM coupon_usages
    LEFT JOIN contracts ON contracts.id = coupon_usages.contract_id
    LEFT JOIN members ON members.id = coupon_usages.member_id
    WHERE coupon_id = ${coupons.id} ${usageScope ? sql`AND ${usageScope}` : sql``}
  )`,
});

const COUPON_BY_ID_SELECT = {
  coupon: COUPON_SELECT,
  branch: {
    id: branches.id,
    name: branches.name,
  },
};

const COUPON_USAGE_STATS_SELECT = {
  totalUsage: sql<number>`count(*)`,
  totalDiscount: sql<string>`sum(${couponUsages.discountAmount})`,
};

const COUPON_DELETE_RETURNING = { id: coupons.id };

const COUPON_ID_SELECT = { id: coupons.id };

const CONTRACT_FOR_COUPON_SELECT = {
  memberId: contracts.memberId,
  planId: contracts.planId,
  branchId: contracts.branchId,
  totalAmount: contracts.totalAmount,
  status: contracts.status,
  digitalSignature: contracts.digitalSignature,
  contractPdf: contracts.contractPdf,
};

// List coupons
app.get('/', async (c) => {
  const tenantId = c.get('tenantId')!;
  const branchId = c.req.query('branchId');
  const activeOnly = c.req.query('activeOnly') === 'true';
  const page = Number(c.req.query('page')) || 1;
  const limit = Math.min(Number(c.req.query('limit')) || 20, 100);
  const offset = (page - 1) * limit;

  const conditions = [eq(coupons.tenantId, tenantId)];
  const scope = await managerBranchFilter(c, coupons.branchId, true);
  if (scope) conditions.push(scope);

  if (branchId) {
    conditions.push(eq(coupons.branchId, branchId));
  }

  if (activeOnly) {
    const today = localToday();
    conditions.push(eq(coupons.isActive, true));
    conditions.push(lte(coupons.validFrom, today));
    conditions.push(gte(coupons.validUntil, today));
  }

  const usageScope = await managerBranchFilter(c, usageBranch);
  const [result, [countResult]] = await Promise.all([
    db
      .select(couponListSelect(usageScope))
      .from(coupons)
      .leftJoin(branches, eq(coupons.branchId, branches.id))
      .leftJoin(campaigns, and(eq(coupons.campaignId, campaigns.id), eq(campaigns.tenantId, tenantId), await managerBranchFilter(c, campaigns.branchId, true)))
      .where(and(...conditions))
      .orderBy(desc(coupons.createdAt))
      .limit(limit)
      .offset(offset),
    db
      .select(COUNT_SELECT)
      .from(coupons)
      .where(and(...conditions)),
  ]);

  const total = Number(countResult?.count || 0);

  return c.json({
    success: true,
    data: result.map(r => ({
      ...r.coupon,
      branch: r.branch,
      campaign: r.campaign,
      usageCount: Number(r.usageCount),
    })),
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  });
});

// Validate coupon code
app.post('/validate', zValidator('json', validateCouponSchema), async (c) => {
  const tenantId = c.get('tenantId')!;
  const { code, memberId, purchaseAmount } = c.req.valid('json');

  if (memberId) {
    const [member] = await db.select({ id: members.id }).from(members)
      .where(and(eq(members.id, memberId), eq(members.tenantId, tenantId), await managerBranchFilter(c, members.branchId))).limit(1);
    if (!member) return c.json({ success: false, error: '會員不存在' }, 404);
  }

  const today = localToday();

  const [coupon] = await db
    .select(COUPON_SELECT)
    .from(coupons)
    .where(
      and(
        eq(coupons.code, code.toUpperCase()),
        eq(coupons.tenantId, tenantId),
        await managerBranchFilter(c, coupons.branchId, true),
        eq(coupons.isActive, true),
        lte(coupons.validFrom, today),
        gte(coupons.validUntil, today)
      )
    )
    .limit(1);

  if (!coupon) {
    return c.json({ success: false, error: '無效的優惠碼或已過期' }, 400);
  }

  // Check min purchase
  if (coupon.minPurchase && purchaseAmount < Number(coupon.minPurchase)) {
    return c.json({
      success: false,
      error: `消費金額需滿 ${coupon.minPurchase} 元`,
    }, 400);
  }

  // Check usage limits concurrently if applicable
  const needUsageLimit = !!coupon.usageLimit;
  const needMemberLimit = Boolean(memberId && coupon.usageLimitPerMember);

  if (needUsageLimit || needMemberLimit) {
    const [usageCount, memberUsageCount] = await Promise.all([
      needUsageLimit
        ? countUsages(db, coupon.id)
        : Promise.resolve(null),
      needMemberLimit
        ? countUsages(db, coupon.id, memberId)
        : Promise.resolve(null),
    ]);

    if (usageCount !== null && usageCount >= coupon.usageLimit!) {
      return c.json({ success: false, error: '優惠碼已達使用上限' }, 400);
    }

    if (memberUsageCount !== null && memberUsageCount >= coupon.usageLimitPerMember!) {
      return c.json({ success: false, error: '您已達此優惠碼使用次數上限' }, 400);
    }
  }

  const discountAmount = computeCouponDiscount(coupon, purchaseAmount);

  return c.json({
    success: true,
    data: {
      coupon,
      discountAmount,
      finalAmount: purchaseAmount - discountAmount,
    },
  });
});

const COUPON_USAGE_RETURNING = {
  id: couponUsages.id,
  createdAt: couponUsages.createdAt,
  couponId: couponUsages.couponId,
  memberId: couponUsages.memberId,
  contractId: couponUsages.contractId,
  discountAmount: couponUsages.discountAmount,
  usedAt: couponUsages.usedAt,
};

// Create coupon
app.post('/', requireRole('admin', 'manager'), zValidator('json', createCouponSchema), async (c) => {
  const tenantId = c.get('tenantId')!;
  const data = c.req.valid('json');

  // Check for duplicate code
  const [existing] = await db
    .select(COUPON_ID_SELECT)
    .from(coupons)
    .where(and(eq(coupons.code, data.code.toUpperCase()), eq(coupons.tenantId, tenantId)))
    .limit(1);

  if (existing) {
    return c.json({ success: false, error: '優惠碼已存在' }, 400);
  }

  // Validate dates
  if (new Date(data.validFrom) > new Date(data.validUntil)) {
    return c.json({ success: false, error: '開始日期不能晚於結束日期' }, 400);
  }

  const branchIds = await getStaffBranchIds(c);
  const branchId = data.branchId ?? (c.get('user')?.role === 'manager' ? branchIds[0] : undefined);
  if ((branchId && !branchIds.includes(branchId)) || (c.get('user')?.role === 'manager' && !branchId)) {
    return c.json({ success: false, error: '無效的分店' }, 400);
  }

  const [newCoupon] = await db.transaction(async tx => tx.insert(coupons).values({
    ...data,
    branchId,
    code: data.code.toUpperCase(),
    discountValue: String(data.discountValue),
    minPurchase: data.minPurchase ? String(data.minPurchase) : null,
    maxDiscount: data.maxDiscount ? String(data.maxDiscount) : null,
    tenantId,
  }).returning(COUPON_RETURNING));

  return c.json({
    success: true,
    data: newCoupon,
  }, 201);
});

// Redeem a coupon: records the usage and takes the discount off the contract's total.
// Only an unsigned DRAFT without payments, so the signed document and the ledger always
// show the amount the member agreed to. One coupon per contract.
// The discount is computed here from the coupon and the contract amount; any
// client-sent discountAmount is ignored (stripped by the schema).
app.post('/:id/use', zValidator('json', useCouponSchema), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  const { memberId, contractId } = c.req.valid('json');

  type UseResult =
    | { ok: true; usage: typeof couponUsages.$inferSelect; originalAmount: number }
    | { ok: false; status: 400 | 404 | 409; error: string };

  const couponScope = await managerBranchFilter(c, coupons.branchId, true);
  const contractScope = await managerBranchFilter(c, contracts.branchId);
  const result = await db.transaction(async (tx): Promise<UseResult> => {
    // Row lock serialises concurrent redemptions of the same coupon, so the
    // usage-limit counts below cannot be raced past.
    const [coupon] = await tx
      .select(COUPON_SELECT)
      .from(coupons)
      .where(and(eq(coupons.id, id), eq(coupons.tenantId, tenantId), couponScope))
      .limit(1)
      .for('update');

    if (!coupon) {
      return { ok: false, status: 404, error: '優惠碼不存在' };
    }

    const today = localToday();
    if (!coupon.isActive || coupon.validFrom > today || coupon.validUntil < today) {
      return { ok: false, status: 400, error: '無效的優惠碼或已過期' };
    }

    const [contract] = await tx
      .select(CONTRACT_FOR_COUPON_SELECT)
      .from(contracts)
      .where(and(eq(contracts.id, contractId), eq(contracts.tenantId, tenantId), contractScope))
      .limit(1)
      .for('update');

    // Another tenant's contract, or one that is not this member's, looks the same as a missing one
    if (!contract || contract.memberId !== memberId) {
      return { ok: false, status: 404, error: '合約不存在' };
    }

    const [used] = await tx.select({ id: couponUsages.id }).from(couponUsages)
      .where(eq(couponUsages.contractId, contractId)).limit(1);
    if (used) {
      return { ok: false, status: 409, error: '此合約已使用過優惠券' };
    }
    if (contract.status !== 'DRAFT') {
      return { ok: false, status: 400, error: '只有草稿合約可以套用優惠券' };
    }
    if (contract.digitalSignature || contract.contractPdf) {
      return { ok: false, status: 400, error: '合約已簽名，無法再變更金額' };
    }
    const [paid] = await tx.select({ id: payments.id }).from(payments)
      .where(and(eq(payments.contractId, contractId), inArray(payments.status, ['PENDING', 'COMPLETED']))).limit(1);
    if (paid) {
      return { ok: false, status: 400, error: '合約已有收款或付款進行中，無法套用優惠券' };
    }

    if (coupon.branchId && contract.branchId !== coupon.branchId) {
      return { ok: false, status: 400, error: '此優惠碼不適用於該分店' };
    }

    const applicablePlans = Array.isArray(coupon.applicablePlans) ? coupon.applicablePlans as string[] : [];
    if (applicablePlans.length > 0 && !applicablePlans.includes(contract.planId)) {
      return { ok: false, status: 400, error: '此優惠碼不適用於該方案' };
    }

    const amount = Number(contract.totalAmount);
    if (coupon.minPurchase !== null && amount < Number(coupon.minPurchase)) {
      return { ok: false, status: 400, error: `消費金額需滿 ${coupon.minPurchase} 元` };
    }

    const [total, perMember] = [await countUsages(tx, id), await countUsages(tx, id, memberId)];
    if (coupon.usageLimit !== null && total >= coupon.usageLimit) {
      return { ok: false, status: 400, error: '優惠碼已達使用上限' };
    }
    if (coupon.usageLimitPerMember !== null && perMember >= coupon.usageLimitPerMember) {
      return { ok: false, status: 400, error: '該會員已達此優惠碼使用次數上限' };
    }

    const discountAmount = computeCouponDiscount(coupon, amount);

    const [usage] = await tx.insert(couponUsages).values({
      couponId: id,
      memberId,
      contractId,
      discountAmount: String(discountAmount),
      usedAt: new Date(),
    }).returning(COUPON_USAGE_RETURNING);
    await tx.update(contracts).set({ totalAmount: (amount - discountAmount).toFixed(2), updatedAt: new Date() })
      .where(eq(contracts.id, contractId));
    await recalculateContractPayment(tx, contractId, tenantId); // a full discount leaves nothing to pay

    return { ok: true, usage, originalAmount: amount };
  });

  if (!result.ok) {
    return c.json({ success: false, error: result.error }, result.status);
  }

  const discountAmount = Number(result.usage.discountAmount);
  return c.json({
    success: true,
    data: {
      ...result.usage,
      originalAmount: result.originalAmount,
      finalAmount: result.originalAmount - discountAmount,
    },
  });
});

// Get single coupon
app.get('/:id', async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;

  const usageScope = await managerBranchFilter(c, usageBranch);
  const [[result], [usageStats]] = await Promise.all([
    db
      .select(COUPON_BY_ID_SELECT)
      .from(coupons)
      .leftJoin(branches, eq(coupons.branchId, branches.id))
      .where(and(eq(coupons.id, id), eq(coupons.tenantId, tenantId), await managerBranchFilter(c, coupons.branchId, true)))
      .limit(1),

    // Get usage stats
    db
      .select(COUPON_USAGE_STATS_SELECT)
      .from(couponUsages)
      .leftJoin(contracts, eq(contracts.id, couponUsages.contractId))
      .leftJoin(members, eq(members.id, couponUsages.memberId))
      .where(and(eq(couponUsages.couponId, id), usageScope)),
  ]);

  if (!result) {
    return c.json({ success: false, error: '優惠碼不存在' }, 404);
  }

  return c.json({
    success: true,
    data: {
      ...result.coupon,
      branch: result.branch,
      stats: {
        totalUsage: Number(usageStats?.totalUsage || 0),
        totalDiscount: Number(usageStats?.totalDiscount || 0),
      },
    },
  });
});

// Update coupon
app.patch('/:id', requireRole('admin', 'manager'), zValidator('json', updateCouponSchema), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  const data = c.req.valid('json');

  if (data.branchId && !(await getStaffBranchIds(c)).includes(data.branchId)) {
    return c.json({ success: false, error: '無效的分店' }, 400);
  }

  const updateData: Record<string, unknown> = {
    ...data,
    updatedAt: new Date(),
  };

  if (data.discountValue !== undefined) {
    updateData.discountValue = String(data.discountValue);
  }
  if (data.minPurchase !== undefined) {
    updateData.minPurchase = data.minPurchase ? String(data.minPurchase) : null;
  }
  if (data.maxDiscount !== undefined) {
    updateData.maxDiscount = data.maxDiscount ? String(data.maxDiscount) : null;
  }

  const scope = await managerBranchFilter(c, coupons.branchId);
  const [updated] = await db.transaction(async tx => tx
    .update(coupons)
    .set(updateData)
    .where(and(eq(coupons.id, id), eq(coupons.tenantId, tenantId), scope))
    .returning(COUPON_RETURNING));

  if (!updated) {
    return c.json({ success: false, error: '優惠碼不存在' }, 404);
  }

  return c.json({
    success: true,
    data: updated,
  });
});

// Delete coupon
app.delete('/:id', requireRole('admin'), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;

  // Usage history cascades with the coupon, so a used coupon must be
  // deactivated instead of deleted. Check inside the tenant scope first.
  const [owned] = await db
    .select({ id: coupons.id })
    .from(coupons)
    .where(and(eq(coupons.id, id), eq(coupons.tenantId, tenantId)))
    .limit(1);
  if (!owned) {
    return c.json({ success: false, error: '優惠碼不存在' }, 404);
  }
  const [used] = await db
    .select({ id: couponUsages.id })
    .from(couponUsages)
    .where(eq(couponUsages.couponId, id))
    .limit(1);
  if (used) {
    return c.json({ success: false, error: '已使用的優惠券無法刪除，請改為停用' }, 409);
  }

  const [deleted] = await db.transaction(async tx => tx
    .delete(coupons)
    .where(and(eq(coupons.id, id), eq(coupons.tenantId, tenantId)))
    .returning(COUPON_DELETE_RETURNING));

  if (!deleted) {
    return c.json({ success: false, error: '優惠碼不存在' }, 404);
  }

  return c.json({ success: true, message: '優惠碼已刪除' });
});

export default app;
