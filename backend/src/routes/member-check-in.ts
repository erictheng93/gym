import type { memberQrResponseSchema } from '../api-contracts/member-qr.js';
import { localToday, timestampInDays } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, checkIns, branches, contracts, membershipPlans, members } from '../db/index.js';
import { eq, and, gte, lte, desc, sql } from 'drizzle-orm';
import { memberAuthMiddleware, requireMember, rateLimiter, limitMax } from '../middleware/index.js';
import type { MemberVariables } from '../middleware/index.js';
import { signCheckInQrToken, CHECKIN_QR_TTL_SECONDS } from '../services/checkin-qr.js';

// =============================================================================
// MEMBER CHECK-IN ROUTES
// =============================================================================
// QR code check-in for member-app
// Endpoints: /qr-token (GET), /history (GET), /today (GET)

const app = new Hono<{ Variables: MemberVariables }>();

const CHECK_IN_HISTORY_COUNT_SELECT = {
  total: sql<number>`count(*)`,
};

const CHECK_IN_HISTORY_LIST_SELECT = {
  id: checkIns.id,
  checkInTime: checkIns.checkInTime,
  checkInType: checkIns.checkInType,
  checkInMethod: checkIns.checkInMethod,
  branchId: checkIns.branchId,
  branchName: branches.name,
  contractId: checkIns.contractId,
};

const CHECK_IN_TODAY_SELECT = {
  id: checkIns.id,
  checkInTime: checkIns.checkInTime,
  checkInType: checkIns.checkInType,
  branchId: checkIns.branchId,
  branchName: branches.name,
};

const CHECK_IN_STATS_BRANCH_SELECT = {
  branchId: checkIns.branchId,
  branchName: branches.name,
  count: sql<number>`count(*)`,
};

const createCheckInCountStatsSelect = (monthStart: Date, thirtyDaysAgo: Date) => ({
  total: sql<number>`count(*)`,
  thisMonth: sql<number>`count(case when ${gte(checkIns.checkInTime, monthStart)} then 1 end)`,
  last30Days: sql<number>`count(case when ${gte(checkIns.checkInTime, thirtyDaysAgo)} then 1 end)`,
});

// Apply auth middleware
app.use('*', memberAuthMiddleware);
app.use('*', requireMember);

// -----------------------------------------------------------------------------
// Validation Schemas
// -----------------------------------------------------------------------------

const historyQuerySchema = z.object({
  page: z.coerce.number().min(1).default(1),
  limit: z.coerce.number().min(1).max(100).default(20),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
});

// -----------------------------------------------------------------------------
// GET /api/member/check-in/qr-token - Signed, short-lived token for the entry QR
// -----------------------------------------------------------------------------
// The front desk sends the scanned token to POST /api/check-ins (see services/checkin-qr.ts).

app.get(
  '/qr-token',
  rateLimiter({
    windowMs: 60 * 1000,
    max: limitMax(20),
    keyGenerator: (c) => `checkin:qr-token:${c.get('member')?.id || 'unknown'}`,
    message: '入場碼請求過於頻繁，請稍後再試',
  }),
  async (c) => {
    const memberInfo = c.get('member')!;
    // Decision 65: an INACTIVE member cannot enter, so no entry QR is issued.
    const [row] = await db.select({ status: members.status }).from(members)
      .where(and(eq(members.id, memberInfo.id), eq(members.tenantId, memberInfo.tenantId))).limit(1);
    if (row?.status === 'INACTIVE') {
      return c.json({ success: false, error: '會籍尚未啟用，請洽櫃檯', code: 'MEMBER_NOT_ACTIVATED' }, 403);
    }
    const { token, expiresAt } = signCheckInQrToken({
      memberId: memberInfo.id,
      tenantId: memberInfo.tenantId,
    });
    c.header('Cache-Control', 'no-store');
    return c.json({
      success: true,
      data: { token, expiresAt: expiresAt.toISOString(), ttlSeconds: CHECKIN_QR_TTL_SECONDS },
    } satisfies z.input<typeof memberQrResponseSchema>);
  },
);

// -----------------------------------------------------------------------------
// GET /api/member/check-in/history - Get check-in history
// -----------------------------------------------------------------------------

app.get(
  '/history',
  zValidator('query', historyQuerySchema),
  async (c) => {
    const memberInfo = c.get('member')!;
    const { page, limit, startDate, endDate } = c.req.valid('query');
    const offset = (page - 1) * limit;

    // check_ins has no tenant column: scope through the branch's tenant
    const conditions = [
      eq(checkIns.memberId, memberInfo.id),
      eq(branches.tenantId, memberInfo.tenantId),
    ];

    if (startDate) {
      conditions.push(gte(checkIns.checkInTime, new Date(startDate)));
    }

    if (endDate) {
      const endDateTime = new Date(endDate);
      endDateTime.setHours(23, 59, 59, 999);
      conditions.push(lte(checkIns.checkInTime, endDateTime));
    }

    // Concurrently get total count and check-ins with branch info
    const [[{ total }], checkInList] = await Promise.all([
      db
        .select(CHECK_IN_HISTORY_COUNT_SELECT)
        .from(checkIns)
        .innerJoin(branches, eq(checkIns.branchId, branches.id))
        .where(and(...conditions)),
      db
        .select(CHECK_IN_HISTORY_LIST_SELECT)
        .from(checkIns)
        .innerJoin(branches, eq(checkIns.branchId, branches.id))
        .where(and(...conditions))
        .orderBy(desc(checkIns.checkInTime), desc(checkIns.id))
        .limit(limit)
        .offset(offset),
    ]);

    return c.json({
      success: true,
      data: {
        checkIns: checkInList.map(ci => ({
          id: ci.id,
          checkInTime: ci.checkInTime,
          checkInType: ci.checkInType,
          checkInMethod: ci.checkInMethod,
          branch: {
            id: ci.branchId,
            name: ci.branchName,
          },
          contractId: ci.contractId,
          isCrossBranch: ci.branchId !== memberInfo.branchId,
        })),
        pagination: {
          total: Number(total),
          page,
          limit,
          totalPages: Math.ceil(Number(total) / limit),
        },
      },
    });
  }
);

// -----------------------------------------------------------------------------
// GET /api/member/check-in/today - Get today's check-in status
// -----------------------------------------------------------------------------

app.get('/today', async (c) => {
  const memberInfo = c.get('member')!;
  const branchId = c.req.query('branchId');

  const today = localToday();

  const conditions = [
    eq(checkIns.memberId, memberInfo.id),
    timestampInDays(checkIns.checkInTime, today, today),
  ];

  if (branchId) {
    conditions.push(eq(checkIns.branchId, branchId));
  }

  const todayCheckIns = await db
    .select(CHECK_IN_TODAY_SELECT)
    .from(checkIns)
    .leftJoin(branches, eq(checkIns.branchId, branches.id))
    .where(and(...conditions))
    .orderBy(desc(checkIns.checkInTime));

  return c.json({
    success: true,
    data: {
      hasCheckedInToday: todayCheckIns.length > 0,
      checkIns: todayCheckIns.map(ci => ({
        id: ci.id,
        checkInTime: ci.checkInTime,
        checkInType: ci.checkInType,
        branch: {
          id: ci.branchId,
          name: ci.branchName,
        },
      })),
    },
  });
});

// -----------------------------------------------------------------------------
// GET /api/member/check-in/stats - Get check-in statistics
// -----------------------------------------------------------------------------

app.get('/stats', async (c) => {
  const memberInfo = c.get('member')!;

  // This month
  const monthStart = new Date(`${localToday().slice(0, 7)}-01T00:00:00+08:00`);

  // Last 30 days
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  // Concurrently execute count stats and most visited branch query
  const [
    [countStats],
    branchStats,
  ] = await Promise.all([
    // Counts (total, this month, last 30 days) computed in a single pass
    db
      .select(createCheckInCountStatsSelect(monthStart, thirtyDaysAgo))
      .from(checkIns)
      .where(eq(checkIns.memberId, memberInfo.id)),

    // Most visited branch
    db
      .select(CHECK_IN_STATS_BRANCH_SELECT)
      .from(checkIns)
      .leftJoin(branches, eq(checkIns.branchId, branches.id))
      .where(eq(checkIns.memberId, memberInfo.id))
      .groupBy(checkIns.branchId, branches.name)
      .orderBy(desc(sql`count(*)`))
      .limit(1),
  ]);

  return c.json({
    success: true,
    data: {
      thisMonth: Number(countStats?.thisMonth || 0),
      last30Days: Number(countStats?.last30Days || 0),
      total: Number(countStats?.total || 0),
      mostVisitedBranch: branchStats[0] ? {
        id: branchStats[0].branchId,
        name: branchStats[0].branchName,
        visits: Number(branchStats[0].count),
      } : null,
    },
  });
});

// -----------------------------------------------------------------------------
// GET /api/member/check-in/:id - Single check-in detail (own records only)
// -----------------------------------------------------------------------------
// Registered last so it never shadows /qr-token, /history, /today, /stats.
// Staff-internal data (notes, processedById, IP/device) is not exposed.

app.get(
  '/:id',
  zValidator('param', z.object({ id: z.string().uuid() })),
  async (c) => {
    const memberInfo = c.get('member')!;
    const { id } = c.req.valid('param');

    const [row] = await db
      .select({
        id: checkIns.id,
        checkInTime: checkIns.checkInTime,
        checkInType: checkIns.checkInType,
        checkInMethod: checkIns.checkInMethod,
        branchId: branches.id,
        branchName: branches.name,
        branchAddress: branches.address,
        branchPhone: branches.phone,
        contractId: contracts.id,
        contractNo: contracts.contractNo,
        remainingCounts: contracts.remainingCounts,
        planName: membershipPlans.name,
        planType: membershipPlans.planType,
      })
      .from(checkIns)
      .innerJoin(branches, eq(checkIns.branchId, branches.id))
      .leftJoin(contracts, and(
        eq(checkIns.contractId, contracts.id),
        eq(contracts.memberId, memberInfo.id),
        eq(contracts.tenantId, memberInfo.tenantId),
      ))
      .leftJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
      .where(and(
        eq(checkIns.id, id),
        eq(checkIns.memberId, memberInfo.id),
        eq(branches.tenantId, memberInfo.tenantId),
      ))
      .limit(1);

    if (!row) {
      return c.json({ success: false, error: '找不到入場記錄', code: 'NOT_FOUND' }, 404);
    }

    return c.json({
      success: true,
      data: {
        id: row.id,
        checkInTime: row.checkInTime,
        checkInType: row.checkInType,
        checkInMethod: row.checkInMethod,
        isCrossBranch: row.branchId !== memberInfo.branchId,
        branch: {
          id: row.branchId,
          name: row.branchName,
          address: row.branchAddress,
          phone: row.branchPhone,
        },
        contract: row.contractId
          ? {
              id: row.contractId,
              contractNo: row.contractNo,
              planName: row.planName,
              planType: row.planType,
              remainingCounts: row.remainingCounts,
            }
          : null,
      },
    });
  }
);

export default app;
