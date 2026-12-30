import { getSystemSettings } from '../services/system-settings.js';
import { getStaffBranchIds } from '../middleware/staff-scope.js';
import { localToday, timestampInDays } from '../utils/report-dates.js';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { createCheckInSchema } from '../api-contracts/admin-writes.js';
import { z } from 'zod';
import { db, checkIns, members, contracts, branches, employees, membershipPlans, bookings, classSessions } from '../db/index.js';
import { eq, and, or, ilike, sql, desc, gte, lte, inArray } from 'drizzle-orm';
import { normalizeMemberPhone } from '../utils/phone.js';
import { requireAuth, requireTenant } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';
import {
  verifyCheckInQrToken,
  reserveCheckInQrJti,
  releaseCheckInQrJti,
} from '../services/checkin-qr.js';
import type { CheckInQrPayload } from '../services/checkin-qr.js';
import { contractUsableOn, usableOn } from '../services/contract-deadline.js';
import { lockMemberBookings } from '../services/booking-reservations.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

const CHECK_IN_RETURNING = {
  id: checkIns.id,
  status: checkIns.status,
  dateCreated: checkIns.dateCreated,
  dateUpdated: checkIns.dateUpdated,
  memberId: checkIns.memberId,
  branchId: checkIns.branchId,
  contractId: checkIns.contractId,
  checkInTime: checkIns.checkInTime,
  checkInType: checkIns.checkInType,
  checkInMethod: checkIns.checkInMethod,
  processedById: checkIns.processedById,
  locationIp: checkIns.locationIp,
  locationDevice: checkIns.locationDevice,
  notes: checkIns.notes,
};

const CHECK_IN_LIST_SELECT = {
  checkIn: {
    id: checkIns.id,
    memberId: checkIns.memberId,
    branchId: checkIns.branchId,
    contractId: checkIns.contractId,
    checkInTime: checkIns.checkInTime,
    checkInType: checkIns.checkInType,
    checkInMethod: checkIns.checkInMethod,
    processedById: checkIns.processedById,
    notes: checkIns.notes,
  },
  member: {
    id: members.id,
    fullName: members.fullName,
    memberCode: members.memberCode,
  },
  branch: {
    id: branches.id,
    name: branches.name,
  },
  processedBy: {
    id: employees.id,
    fullName: employees.fullName,
  },
};

const CHECK_IN_DETAIL_SELECT = {
  checkIn: CHECK_IN_RETURNING,
  member: {
    id: members.id,
    fullName: members.fullName,
    memberCode: members.memberCode,
  },
  branch: {
    id: branches.id,
    name: branches.name,
  },
  contract: {
    id: contracts.id,
    contractNo: contracts.contractNo,
    contractStatus: contracts.status,
  },
};

const CHECK_IN_TODAY_STATS_SELECT = {
  total: sql<number>`count(*)`,
  uniqueMembers: sql<number>`count(distinct ${checkIns.memberId})`,
};

const CHECK_IN_HOURLY_STATS_SELECT = {
  hour: sql<number>`extract(hour from ${checkIns.checkInTime} at time zone 'Asia/Taipei')`,
  count: sql<number>`count(*)`,
};

const CHECK_IN_MEMBER_SELECT = {
  branchId: members.branchId,
  id: members.id,
  memberCode: members.memberCode,
  fullName: members.fullName,
  status: members.status,
};

const CHECK_IN_ACTIVE_CONTRACT_SELECT = {
  contract: {
    id: contracts.id,
    contractNo: contracts.contractNo,
    remainingCounts: contracts.remainingCounts,
  },
  plan: {
    name: membershipPlans.name,
    planType: membershipPlans.planType,
  },
};

const CHECK_IN_EXISTING_SELECT = {
  id: checkIns.id,
  memberId: checkIns.memberId,
  branchId: checkIns.branchId,
  contractId: checkIns.contractId,
  checkInType: checkIns.checkInType,
  checkInTime: checkIns.checkInTime,
  notes: checkIns.notes,
};

const COUNT_SELECT = {
  count: sql<number>`count(*)`,
};

app.use('*', requireAuth);
app.use('*', requireTenant);

// A used-up class pack must not hide another contract that can still admit the member
const USABLE_CONTRACT = sql<boolean>`(${membershipPlans.planType} is distinct from 'COUNT_BASED' or coalesce(${contracts.remainingCounts}, 0) > 0)`;

type CreateCheckInBody = z.infer<typeof createCheckInSchema>;
type CheckInContext = Context<{ Variables: AuthVariables & TenantVariables }>;

const QR_ERRORS = {
  INVALID_QR: 'QR Code 無效',
  QR_EXPIRED: 'QR Code 已過期，請會員重新產生入場碼',
} as const;

// Compared as strings: INACTIVE (decision 65) is added to the status enum separately.
const MEMBER_STATUS_REFUSALS: Record<string, { code: string; error: string }> = {
  EXPIRED: { code: 'MEMBER_EXPIRED', error: '會員資格已到期，請先續約' },
  SUSPENDED: { code: 'MEMBER_SUSPENDED', error: '會員已被停權，無法入場' },
  BANNED: { code: 'MEMBER_BANNED', error: '會員已被列為拒絕往來，無法入場' },
  INACTIVE: { code: 'MEMBER_NOT_ACTIVATED', error: '會員尚未啟用，請先完成合約啟用' },
};

// List check-ins
app.get('/', async (c) => {
  const branchId = c.req.query('branchId');
  const memberId = c.req.query('memberId');
  const startDate = c.req.query('startDate');
  const endDate = c.req.query('endDate');
  const page = Number(c.req.query('page')) || 1;
  const limit = Math.min(Number(c.req.query('limit')) || 50, 100);
  const offset = (page - 1) * limit;

  try {
    const tenantId = c.get('tenantId')!;
    const tenantBranchIds = await getStaffBranchIds(c);
    if (tenantBranchIds.length === 0) {
      return c.json({
        success: true,
        data: [],
        pagination: { total: 0, page, limit, totalPages: 0 },
      });
    }

    if (branchId && !tenantBranchIds.includes(branchId)) {
      return c.json({
        success: true,
        data: [],
        pagination: { total: 0, page, limit, totalPages: 0 },
      });
    }

    const branchCondition = branchId
      ? eq(checkIns.branchId, branchId)
      : (tenantBranchIds.length === 1 ? eq(checkIns.branchId, tenantBranchIds[0]) : inArray(checkIns.branchId, tenantBranchIds));

    const conditions = [branchCondition];

    if (memberId) {
      conditions.push(eq(checkIns.memberId, memberId));
    }

    if (startDate) {
      conditions.push(gte(checkIns.checkInTime, new Date(startDate)));
    }

    if (endDate) {
      conditions.push(lte(checkIns.checkInTime, new Date(endDate)));
    }

    const whereCondition = and(...conditions);

    const [result, [countResult]] = await Promise.all([
      db
        .select(CHECK_IN_LIST_SELECT)
        .from(checkIns)
        .leftJoin(members, and(eq(checkIns.memberId, members.id), eq(members.tenantId, tenantId)))
        .innerJoin(branches, eq(checkIns.branchId, branches.id))
        .leftJoin(employees, eq(checkIns.processedById, employees.id))
        .where(whereCondition)
        .orderBy(desc(checkIns.checkInTime))
        .limit(limit)
        .offset(offset),
      db
        .select(COUNT_SELECT)
        .from(checkIns)
        .where(whereCondition),
    ]);

    const total = Number(countResult?.count || 0);

    return c.json({
      success: true,
      data: result.map(r => ({
        ...r.checkIn,
        member: r.member,
        branch: r.branch,
        processedBy: r.processedBy,
      })),
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error('[check-ins GET /] Error:', error);
    return c.json({ success: false, error: '查詢入場紀錄失敗' }, 500);
  }
});

// Decision 64: front desk finds a member of any branch of the tenant, with only what entry needs.
// Declared before /:id so it is not read as an id.
app.get('/member-lookup', async (c) => {
  const tenantId = c.get('tenantId')!;
  const q = (c.req.query('q') ?? '').trim().slice(0, 100);
  if (q.length < 2) return c.json({ success: true, data: [] });
  const branchIds = await getStaffBranchIds(c);
  if (branchIds.length === 0) return c.json({ success: true, data: [] });
  const { businessSettings } = await getSystemSettings(tenantId);
  const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  const phone = normalizeMemberPhone(q);
  const rows = await db.select({
    id: members.id, memberCode: members.memberCode, fullName: members.fullName, status: members.status,
    avatar: members.avatar, branchId: members.branchId, branchName: branches.name,
  }).from(members).innerJoin(branches, eq(branches.id, members.branchId))
    .where(and(
      eq(members.tenantId, tenantId),
      businessSettings.allowCrossBranchEntry ? undefined : inArray(members.branchId, branchIds),
      or(ilike(members.fullName, pattern), ilike(members.memberCode, pattern), and(inArray(members.branchId, branchIds), ilike(members.phone, pattern)),
        /^\+?\d+$/.test(phone) ? eq(members.normalizedPhone, phone) : undefined),
    )).orderBy(members.fullName).limit(8);
  if (rows.length === 0) return c.json({ success: true, data: [] });

  const today = localToday();
  const contractRows = await db.select({
    memberId: contracts.memberId, id: contracts.id, contractNo: contracts.contractNo, status: contracts.status,
    startDate: contracts.startDate, endDate: contracts.endDate, remainingCounts: contracts.remainingCounts,
    planId: membershipPlans.id, planName: membershipPlans.name, planType: membershipPlans.planType, usable: USABLE_CONTRACT,
  }).from(contracts).leftJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
    .where(and(eq(contracts.tenantId, tenantId), inArray(contracts.memberId, rows.map(r => r.id))));

  return c.json({
    success: true,
    data: rows.map(member => {
      const own = contractRows.filter(row => row.memberId === member.id);
      const active = own.filter(row => row.status === 'ACTIVE' && row.startDate <= today && contractUsableOn(row, today))
        .sort((a, b) => Number(b.usable) - Number(a.usable) || b.endDate.localeCompare(a.endDate))[0];
      const paused = own.some(row => row.status === 'PAUSED' && contractUsableOn(row, today));
      const expired = own.some(row => row.status === 'EXPIRED' ||
        ((row.status === 'ACTIVE' || row.status === 'PAUSED') && !contractUsableOn(row, today)));
      return {
        ...member,
        contract: active ? {
          id: active.id, contractNo: active.contractNo, startDate: active.startDate, endDate: active.endDate,
          remainingCounts: active.remainingCounts, plan: { name: active.planName, planType: active.planType },
        } : null,
        contractRefusal: active ? null : paused ? 'paused' : expired ? 'expired' : null,
      };
    }),
  });
});

// Create check-in (entry)
app.post('/', zValidator('json', createCheckInSchema), async (c) => {
  const tenantId = c.get('tenantId')!;
  const body = c.req.valid('json');

  if (!body.qrToken) return processCheckIn(c, body);

  const verified = verifyCheckInQrToken(body.qrToken);
  if (!verified.ok) {
    return c.json({ success: false, error: QR_ERRORS[verified.code], code: verified.code }, 400);
  }
  const qr = verified.payload;
  if (qr.tid !== tenantId) {
    return c.json({ success: false, error: '此 QR Code 不屬於本館', code: 'QR_WRONG_TENANT' }, 400);
  }
  // One scan per token. Reserved before the async work so two simultaneous scans cannot both pass.
  if (!reserveCheckInQrJti(qr)) {
    return c.json({ success: false, error: 'QR Code 已使用，請會員重新產生入場碼', code: 'QR_REPLAY' }, 409);
  }
  try {
    const response = await processCheckIn(c, body, qr);
    // Not recorded (no contract, wrong branch, ...): the member may retry with the same code
    if (!response.ok) releaseCheckInQrJti(qr);
    return response;
  } catch (error) {
    releaseCheckInQrJti(qr);
    throw error;
  }
});

async function processCheckIn(c: CheckInContext, body: CreateCheckInBody, qr?: CheckInQrPayload): Promise<Response> {
  const tenantId = c.get('tenantId')!;
  const user = c.get('user')!;

  let memberId = body.memberId!;
  let branchId = body.branchId;
  if (qr) {
    memberId = qr.mid;
    if (!branchId) {
      const [own] = await db
        .select({ branchId: members.branchId })
        .from(members)
        .where(and(eq(members.id, memberId), eq(members.tenantId, tenantId)))
        .limit(1);
      if (!own) return c.json({ success: false, error: '會員不存在' }, 404);
      branchId = own.branchId;
    }
  }
  const data = {
    ...body,
    memberId,
    branchId: branchId!,
    checkInMethod: qr ? ('QR_CODE' as const) : body.checkInMethod,
  };

  const tenantBranchIds = await getStaffBranchIds(c);
  const employeeId = user.employeeId;
  const { businessSettings } = await getSystemSettings(tenantId);
  // Decision 64: with cross-branch entry on, a visiting member of the tenant may enter (QR or manual);
  // staff may still only record the visit at their own branch (checked against tenantBranchIds below).
  const restrictToBranch = !businessSettings.allowCrossBranchEntry;
  const contractScope = restrictToBranch ? inArray(contracts.branchId, tenantBranchIds) : undefined;
  return db.transaction(async tx => {
    // Booking takes the member before the contract; this lock keeps the two from deadlocking.
    await lockMemberBookings(tx, data.memberId);
    // Calculate today bounds
    const checkInTime = new Date();
    const today = localToday(checkInTime);
    const [activeContractResult] = await tx
      .select(CHECK_IN_ACTIVE_CONTRACT_SELECT)
      .from(contracts)
      .leftJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
      .where(
        and(
          eq(contracts.memberId, data.memberId),
          eq(contracts.tenantId, tenantId),
          eq(contracts.status, 'ACTIVE'),
          contractScope,
          lte(contracts.startDate, today),
          usableOn(today),
          // An explicit contract must itself be ACTIVE and in date
          data.contractId ? eq(contracts.id, data.contractId) : undefined,
        )
      )
      .orderBy(desc(USABLE_CONTRACT), desc(contracts.endDate))
      .limit(1).for('no key update', { of: contracts });
    const [member] = await tx
      .select(CHECK_IN_MEMBER_SELECT)
      .from(members)
      .where(and(eq(members.id, data.memberId), eq(members.tenantId, tenantId),
        restrictToBranch ? inArray(members.branchId, tenantBranchIds) : undefined))
      .limit(1).for('no key update');
    const [existingCheckIn] = await tx
      .select(CHECK_IN_EXISTING_SELECT)
      .from(checkIns)
      .where(
        and(
          eq(checkIns.memberId, data.memberId),
          eq(checkIns.branchId, data.branchId),
          timestampInDays(checkIns.checkInTime, today, today)
        )
      )
      .limit(1);

    if (!tenantBranchIds.includes(data.branchId)) {
      return c.json({ success: false, error: '無效的分店' }, 400);
    }

    if (!member) {
      return c.json({ success: false, error: '會員不存在' }, 404);
    }

    if (!businessSettings.allowCrossBranchEntry && member.branchId !== data.branchId) {
      return c.json({ success: false, error: '本館未開放跨分店入場', code: 'CROSS_BRANCH_ENTRY_DISABLED' }, 403);
    }
    if (member.status !== 'ACTIVE') {
      const refusal = MEMBER_STATUS_REFUSALS[member.status as string]
        ?? { code: 'MEMBER_INACTIVE', error: '會員狀態無法入場，請確認會員資格' };
      return c.json({ success: false, error: refusal.error, code: refusal.code }, 403);
    }

    const activeContract = activeContractResult?.contract;
    const activePlan = activeContractResult?.plan;

    if (!activeContract) {
      const inactiveContracts = await tx
        .select({ status: contracts.status, endDate: contracts.endDate, planType: membershipPlans.planType })
        .from(contracts)
        .leftJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
        .where(and(
          eq(contracts.memberId, data.memberId),
          eq(contracts.tenantId, tenantId),
          contractScope,
          data.contractId ? eq(contracts.id, data.contractId) : undefined,
        ));
      if (data.contractId && inactiveContracts.length === 0) {
        return c.json({ success: false, error: '合約不存在' }, 404);
      }
      const paused = inactiveContracts.some(row => row.status === 'PAUSED' && contractUsableOn(row, today));
      const expired = inactiveContracts.some(row => row.status === 'EXPIRED' ||
        ((row.status === 'ACTIVE' || row.status === 'PAUSED') && !contractUsableOn(row, today)));
      return c.json({
        success: false,
        error: paused ? '會員合約已暫停' : expired ? '會員合約已過期' : '會員無有效合約',
        code: paused ? 'CONTRACT_PAUSED' : expired ? 'CONTRACT_EXPIRED' : 'NO_ACTIVE_CONTRACT',
        data: { member, hasActiveContract: false },
      }, 400);
    }

    // The contract the entry was (or would be) recorded against, so the front desk can tell the
    // member what is left without a second lookup
    const contractSummary = (remainingCounts: number | null) => ({
      id: activeContract.id,
      contractNo: activeContract.contractNo,
      planName: activePlan?.name ?? null,
      planType: activePlan?.planType ?? null,
      remainingCounts,
      countDeducted: false,
    });

    if (existingCheckIn) {
      return c.json({
        success: true,
        message: '會員今日已入場',
        data: {
          ...existingCheckIn,
          member,
          contract: contractSummary(activeContract.remainingCounts),
          alreadyCheckedIn: true,
        },
      });
    }

    // A member may already have spent the final credit at roll call for this visit.
    if (activePlan?.planType === 'COUNT_BASED' && (activeContract.remainingCounts ?? 0) <= 0) {
      const [attended] = await tx.select({ id: bookings.id }).from(bookings)
        .innerJoin(classSessions, eq(classSessions.id, bookings.sessionId))
        .where(and(eq(bookings.memberId, data.memberId), eq(bookings.contractId, activeContract.id),
          eq(bookings.bookingStatus, 'ATTENDED'), eq(bookings.countDeducted, true),
          eq(classSessions.branchId, data.branchId), eq(classSessions.sessionDate, today))).limit(1);
      if (!attended) {
        return c.json({
          success: false,
          error: '剩餘次數不足',
          code: 'NO_REMAINING_COUNTS',
          data: { member, hasActiveContract: true, remainingCounts: activeContract.remainingCounts },
        }, 400);
      }
    }

    const contract = contractSummary(activeContract.remainingCounts);
    const [newCheckIn] = await tx.insert(checkIns).values({
      memberId: data.memberId, branchId: data.branchId, contractId: activeContract.id,
      checkInType: data.checkInType, checkInMethod: data.checkInMethod, checkInTime,
      processedById: employeeId, notes: data.notes,
    }).returning(CHECK_IN_RETURNING);

    return c.json({
      success: true,
      message: '入場成功',
      data: {
        ...newCheckIn,
        member,
        contract,
      },
    }, 201);
  });
}

// Get check-in by ID
app.get('/:id', async (c) => {
  const id = c.req.param('id');
  if (!z.string().uuid().safeParse(id).success) return c.notFound();
  const tenantId = c.get('tenantId')!;
  const branchIds = await getStaffBranchIds(c);

  const [result] = await db
    .select(CHECK_IN_DETAIL_SELECT)
    .from(checkIns)
    .leftJoin(members, and(eq(checkIns.memberId, members.id), eq(members.tenantId, tenantId)))
    .innerJoin(branches, eq(checkIns.branchId, branches.id))
    .leftJoin(contracts, and(eq(checkIns.contractId, contracts.id), inArray(contracts.branchId, branchIds)))
    .where(and(eq(checkIns.id, id), eq(branches.tenantId, tenantId), inArray(checkIns.branchId, branchIds)))
    .limit(1);

  if (!result) {
    return c.json({ success: false, error: '記錄不存在' }, 404);
  }

  return c.json({
    success: true,
    data: {
      ...result.checkIn,
      member: result.member,
      branch: result.branch,
      contract: result.contract,
    },
  });
});

// Today's check-in stats
app.get('/stats/today', async (c) => {
  const branchId = c.req.query('branchId');

  const tenantBranchIds = await getStaffBranchIds(c);
  if (tenantBranchIds.length === 0) {
    return c.json({
      success: true,
      data: {
        total: 0,
        uniqueMembers: 0,
        hourlyBreakdown: [],
      },
    });
  }

  if (branchId && !tenantBranchIds.includes(branchId)) {
    return c.json({
      success: true,
      data: {
        total: 0,
        uniqueMembers: 0,
        hourlyBreakdown: [],
      },
    });
  }

  const today = localToday();

  const branchCondition = branchId
    ? eq(checkIns.branchId, branchId)
    : (tenantBranchIds.length === 1 ? eq(checkIns.branchId, tenantBranchIds[0]) : inArray(checkIns.branchId, tenantBranchIds));

  const whereCondition = and(
    branchCondition,
    timestampInDays(checkIns.checkInTime, today, today)
  );

  const [[stats], hourlyStats] = await Promise.all([
    db
      .select(CHECK_IN_TODAY_STATS_SELECT)
      .from(checkIns)
      .where(whereCondition),

    // Hourly breakdown
    db
      .select(CHECK_IN_HOURLY_STATS_SELECT)
      .from(checkIns)
      .where(whereCondition)
      .groupBy(sql`extract(hour from ${checkIns.checkInTime} at time zone 'Asia/Taipei')`)
      .orderBy(sql`extract(hour from ${checkIns.checkInTime} at time zone 'Asia/Taipei')`),
  ]);

  return c.json({
    success: true,
    data: {
      total: Number(stats?.total || 0),
      uniqueMembers: Number(stats?.uniqueMembers || 0),
      hourlyBreakdown: hourlyStats.map(h => ({
        hour: Number(h.hour),
        count: Number(h.count),
      })),
    },
  });
});

export default app;
