import { CONTRACT_RETURNING, lockContract, resumeContract, utcDaysBetween } from '../services/contract-resume.js';
import { recordExport, withAuditReason } from '../services/audit-context.js';
import { getSystemSettings } from '../services/system-settings.js';
import { awaitsSignature, canSign, signableOn } from '../services/contract-review.js';
import { activeTemplateId, guardianRequired } from '../services/contract-terms.js';
import { contactPhoneSchema } from '../services/member-phone.js';
import { InvalidPdfImageError, renderContractPdf, loadContractDocument } from '../services/pdf.js';
import { invalidStaffBranch, getStaffBranchIds, requireNonCoachStaff } from '../middleware/staff-scope.js';
import { errorForLog } from '../utils/error-log.js';
import { addDays, addMonths, localToday } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { createContractSchema, lateReasonSchema, paymentAmountSchema } from '../api-contracts/admin-writes.js';
import { z } from 'zod';
import { db, contracts, contractReceivables, contractLogs, members, membershipPlans, payments, branches, employees, bookings, classSessions, notifications, ptSessions, coupons, couponUsages, CONTRACT_STATUS, PAYMENT_METHOD } from '../db/index.js';
import { eq, and, or, desc, asc, sql, inArray, notInArray, ilike, gte, isNull, max } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { activateMemberForContract, expireMemberIfNoContract } from '../services/member-status.js';
import { requireAuth, requireTenant, requireRole } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';
import { EXPORT_ROW_LIMIT, exportIds, generateExcel, generateCsv, contractsColumns, translateStatus } from '../services/export.js';
import { checkRefund, hasUnmarkedLesson, logLateRefund, recalculateContractPayment, releaseDraftCoupon, toCents, UNMARKED_LESSON_ERROR } from '../services/contract-payment.js';
import { pastRefundDeadline } from '../services/contract-deadline.js';
import type { DbTransaction } from '../services/contract-payment.js';
import { instalmentsOf, isTouched, receivableStates } from '../services/contract-receivables.js';
import { fileService } from '../services/files.js';
import { runIdempotent } from '../services/idempotency.js';
import { cancelBooking, prepareContractBookings, cancelContractBookings, cancelPausedPt, lockMemberPtBookings, lockGroupBookingSessions } from '../services/booking.js';
import { lastReservedDate, reservedClassCounts } from '../services/booking-reservations.js';
import { cancelPtSession, notifyPtGroup } from '../services/personal-training.js';
import { runPreviewable } from '../services/preview.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

const CONTRACT_SELECT = CONTRACT_RETURNING;

const COUNT_SELECT = {
  count: sql<number>`count(*)`,
};

const CONTRACT_LIST_JOIN_SELECT = {
  contract: CONTRACT_SELECT,
  salesPerson: {
    id: employees.id,
    fullName: employees.fullName,
  },
  member: {
    id: members.id,
    fullName: members.fullName,
    memberCode: members.memberCode,
  },
  plan: {
    id: membershipPlans.id,
    name: membershipPlans.name,
    planType: membershipPlans.planType,
  },
};

const CONTRACT_EXPORT_JOIN_SELECT = {
  contract: CONTRACT_SELECT,
  member: {
    id: members.id,
    fullName: members.fullName,
    memberCode: members.memberCode,
  },
  plan: {
    id: membershipPlans.id,
    name: membershipPlans.name,
  },
};

const CONTRACT_DETAIL_JOIN_SELECT = {
  contract: { ...CONTRACT_SELECT, guardianName: contracts.guardianName, guardianPhone: contracts.guardianPhone },
  member: {
    id: members.id,
    fullName: members.fullName,
    memberCode: members.memberCode,
    phone: members.phone,
    email: members.email,
  },
  plan: {
    id: membershipPlans.id,
    name: membershipPlans.name,
    planType: membershipPlans.planType,
    price: membershipPlans.price,
    durationMonths: membershipPlans.durationMonths,
    classCounts: membershipPlans.classCounts,
    allowPause: membershipPlans.allowPause,
    allowTransfer: membershipPlans.allowTransfer,
  },
  branch: {
    id: branches.id,
    name: branches.name,
  },
  salesPerson: {
    id: employees.id,
    fullName: employees.fullName,
  },
};

const CONTRACT_LOGS_SELECT = {
  id: contractLogs.id,
  contractId: contractLogs.contractId,
  logType: contractLogs.logType,
  startDate: contractLogs.startDate,
  endDate: contractLogs.endDate,
  daysAffected: contractLogs.daysAffected,
  reason: contractLogs.reason,
  originalMemberId: contractLogs.originalMemberId,
  targetMemberId: contractLogs.targetMemberId,
  dateCreated: contractLogs.dateCreated,
  createdByName: employees.fullName,
};

const CONTRACT_PAYMENTS_SELECT = {
  id: payments.id,
  contractId: payments.contractId,
  amount: payments.amount,
  paymentMethod: payments.paymentMethod,
  paymentDate: payments.paymentDate,
  type: payments.type,
  status: payments.status,
  receiptNo: payments.receiptNo,
  createdAt: payments.createdAt,
};

const MEMBER_ID_SELECT = {
  id: members.id,
};

const PLAN_CONTRACT_SELECT = {
  price: membershipPlans.price,
  id: membershipPlans.id,
  planType: membershipPlans.planType,
  durationMonths: membershipPlans.durationMonths,
  classCounts: membershipPlans.classCounts,
  daysPerCount: membershipPlans.daysPerCount,
  isActive: membershipPlans.isActive,
};

const CONTRACT_BRANCH_CHECK_SELECT = {
  id: contracts.id,
  branchId: contracts.branchId,
};

const CONTRACT_STATUS_CHECK_SELECT = {
  id: contracts.id,
  branchId: contracts.branchId,
  status: contracts.status,
  memberId: contracts.memberId,
  endDate: contracts.endDate,
  digitalSignature: contracts.digitalSignature,
  contractPdf: contracts.contractPdf,
};

const CONTRACT_PAUSE_CHECK_SELECT = {
  id: contracts.id,
  branchId: contracts.branchId,
  memberId: contracts.memberId,
  status: contracts.status,
  endDate: contracts.endDate,
};

const UUID_SCHEMA = z.string().uuid();

app.use('*', requireAuth);
app.use('*', requireTenant, requireNonCoachStaff);

// YYYY-MM-DD strings compare correctly as plain strings
const pauseContractSchema = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  reason: z.string().optional(),
  preview: z.boolean().default(false),
}).refine((d) => d.endDate > d.startDate, {
  message: '暫停結束日必須晚於開始日',
  path: ['endDate'],
}).refine((d) => d.startDate <= localToday(), {
  // A pause blocks entry as soon as it is saved, so it cannot be registered ahead of time.
  message: '暫停會立即生效，開始日不可晚於今天',
  path: ['startDate'],
});

type PlanTerm = { planType: string; durationMonths: number | null; classCounts: number | null; daysPerCount: number };

// Snapshot the term on creation and renewal. Later plan edits only affect new sales.
function computeContractTerm(plan: PlanTerm, startDate: string, requestedEndDate?: string) {
  const soldCounts = plan.planType === 'COUNT_BASED' ? plan.classCounts : null;
  let endDate = requestedEndDate;
  if (plan.planType === 'TIME_BASED' && plan.durationMonths) {
    endDate = addMonths(startDate, plan.durationMonths);
  } else if (!endDate) {
    endDate = soldCounts === null ? addMonths(startDate, 12) : addDays(startDate, soldCounts * plan.daysPerCount);
  }
  return { endDate, remainingCounts: soldCounts, soldCounts };
}

async function nextContractNo(tx: DbTransaction) {
  const prefix = `C${localToday().slice(0, 4)}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${prefix}), hashtext('contract_no'))`);
  const [row] = await tx.select({
    next: sql<string>`(coalesce(max(substring(${contracts.contractNo} from 6)::numeric), 0) + 1)::text`,
  }).from(contracts).where(sql`${contracts.contractNo} ~ ${`^${prefix}[0-9]+$`}`);
  return prefix + row!.next.padStart(6, '0');
}

function listConditions(branchIds: string[], branchId?: string, status?: string, search?: string) {
  const branchCondition = branchIds.length === 1
    ? eq(contracts.branchId, branchIds[0])
    : inArray(contracts.branchId, branchIds);

  // Build where conditions (every filter narrows within the tenant's branches)
  const conditions: SQL[] = [branchCondition];
  if (status) {
    // Case-insensitive status comparison using index-friendly uppercase normalization
    // ponytail: upper+lower covers legacy lowercase rows without lower() defeating the index
    conditions.push(inArray(contracts.status, [status.toUpperCase(), status.toLowerCase()] as typeof CONTRACT_STATUS[number][]));
  }
  if (branchId) conditions.push(eq(contracts.branchId, branchId));
  if (search) {
    const pattern = `%${search}%`;
    conditions.push(or(
      ilike(contracts.contractNo, pattern),
      ilike(members.fullName, pattern),
      ilike(members.memberCode, pattern),
    )!);
  }
  return conditions;
}

app.get('/', async (c) => {
  const page = Number(c.req.query('page')) || 1;
  const limit = Math.min(Number(c.req.query('limit')) || 20, 100);
  const offset = (page - 1) * limit;
  const status = c.req.query('status');
  const sortOrder = c.req.query('sortOrder') || 'desc';
  const memberId = c.req.query('memberId');
  const branchId = c.req.query('branchId');
  const search = c.req.query('search')?.trim();

  // Malformed ids would make Postgres throw (uuid cast); reject them up front
  for (const [name, value] of [['memberId', memberId], ['branchId', branchId]] as const) {
    if (value && !UUID_SCHEMA.safeParse(value).success) {
      return c.json({ success: false, error: `${name} 格式錯誤` }, 400);
    }
  }

  const branchIds = await getStaffBranchIds(c);

  if (branchIds.length === 0) {
    return c.json({ success: true, data: [], meta: { total: 0, page, limit }, pagination: { total: 0, page, limit, totalPages: 0 } });
  }

  const conditions = listConditions(branchIds, branchId, status, search);
  if (memberId) conditions.push(eq(contracts.memberId, memberId));

  // Determine sort order
  const orderFn = sortOrder === 'asc' ? asc(contracts.createdAt) : desc(contracts.createdAt);

  // Concurrently execute count and paginated query (count joins members so `search` applies)
  const [[countResult], result] = await Promise.all([
    db
      .select(COUNT_SELECT)
      .from(contracts)
      .leftJoin(members, and(eq(contracts.memberId, members.id), inArray(members.branchId, branchIds)))
      .where(and(...conditions)),
    db
      .select(CONTRACT_LIST_JOIN_SELECT)
      .from(contracts)
      .leftJoin(employees, and(eq(contracts.salesPersonId, employees.id), eq(contracts.tenantId, employees.tenantId)))
      .leftJoin(members, and(eq(contracts.memberId, members.id), inArray(members.branchId, branchIds)))
      .leftJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
      .where(and(...conditions))
      .orderBy(orderFn)
      .limit(limit)
      .offset(offset),
  ]);

  const total = Number(countResult?.count || 0);

  return c.json({
    success: true,
    data: result,
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    pagination: { total, page, limit, totalPages: Math.ceil(total / limit) },
  });
});

// -----------------------------------------------------------------------------
// GET /api/contracts/export - Export Contracts List
// -----------------------------------------------------------------------------

app.get('/export', requireRole('admin', 'manager'), async (c) => {
  const ids = exportIds.safeParse(c.req.query('ids'));
  if (!ids.success) return c.json({ success: false, error: '選取資料無效' }, 400);
  const { status, branchId, search, format = 'csv' } = c.req.query();

  const branchIds = await getStaffBranchIds(c);

  const auditExport = (count: number) => recordExport(c, 'contracts', { branchId, status, search, ids: ids.data }, count, branchIds);

  if (branchIds.length === 0) {
    const result = generateCsv(contractsColumns, []);
    await auditExport(0);
    return new Response(result.buffer, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="contracts.csv"`,
      },
    });
  }

  if (branchId && !UUID_SCHEMA.safeParse(branchId).success) return c.json({ success: false, error: 'branchId 格式錯誤' }, 400);
  const conditions = listConditions(branchIds, branchId, status, search);
  if (ids.data) conditions.push(inArray(contracts.id, ids.data));

  const result = await db
    .select(CONTRACT_EXPORT_JOIN_SELECT)
    .from(contracts)
    .leftJoin(members, and(eq(contracts.memberId, members.id), inArray(members.branchId, branchIds)))
    .leftJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
    .where(and(...conditions))
    .orderBy(desc(contracts.createdAt))
    .limit(EXPORT_ROW_LIMIT + 1);

  if (result.length > EXPORT_ROW_LIMIT) {
    return c.json({ success: false, error: `資料超過 ${EXPORT_ROW_LIMIT.toLocaleString()} 筆，請縮小篩選範圍後再匯出` }, 413);
  }

  const exportData = new Array(result.length);
  for (let i = 0; i < result.length; i++) {
    const r = result[i]!;
    exportData[i] = {
      contractNo: r.contract.contractNo || '',
      memberName: r.member?.fullName || '',
      memberCode: r.member?.memberCode || '',
      planName: r.plan?.name || '',
      status: translateStatus(r.contract.status),
      startDate: r.contract.startDate || '',
      endDate: r.contract.endDate || '',
      totalAmount: parseFloat(r.contract.totalAmount || '0'),
      // translateStatus reads PAID as a payroll status
      paymentStatus: r.contract.displayPaymentStatus === 'PAID' ? '已付款' : translateStatus(r.contract.displayPaymentStatus),
    };
  }

  const filename = `合約列表_${localToday()}`;

  if (format === 'xlsx' || format === 'excel') {
    const exportResult = await generateExcel(contractsColumns, exportData, '合約列表');
    if (!exportResult.success || !exportResult.buffer) {
      return c.json({ success: false, error: exportResult.error || '匯出失敗' }, 500);
    }
    await auditExport(exportData.length);
    return new Response(exportResult.buffer, {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}.xlsx"`,
      },
    });
  }

  const csvResult = generateCsv(contractsColumns, exportData);
  if (!csvResult.success || !csvResult.buffer) {
    return c.json({ success: false, error: csvResult.error || '匯出失敗' }, 500);
  }
  await auditExport(exportData.length);
  return new Response(csvResult.buffer, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}.csv"`,
    },
  });
});

app.post('/:id/review-delivery', async c => {
  const id = c.req.param('id');
  if (!UUID_SCHEMA.safeParse(id).success) return c.json({ success: false, error: '合約不存在' }, 404);
  const tenantId = c.get('tenantId')!;
  const branchIds = await getStaffBranchIds(c);
  const document = await loadContractDocument(id, tenantId, branchIds);
  if (!document) return c.json({ success: false, error: '會員不在您可管理的分店，請由管理員協助' }, 404);
  if (!document.terms) return c.json({ success: false, error: '尚未設定合約範本，請管理員先完成設定' }, 400);
  const { templateId } = document.terms;

  return db.transaction(async tx => {
    const contract = await lockContract(tx, id, tenantId, branchIds);
    if (!contract) return c.json({ success: false, error: '合約不存在' }, 404);
    if (contract.contractPdf || !canSign(contract)) {
      return c.json({ success: false, error: '此合約已簽名或狀態不允許交付' }, 400);
    }
    const today = localToday();
    const first = signableOn(today);
    const shift = contract.status === 'DRAFT' && contract.startDate < first ? utcDaysBetween(contract.startDate, first) : 0;
    const [updated] = await tx.update(contracts).set({
      reviewDeliveredOn: today, templateId: contract.templateId ?? templateId, updatedAt: new Date(),
      ...(shift ? {
        startDate: first,
        endDate: addDays(contract.endDate, shift),
        originalEndDate: addDays(contract.originalEndDate, shift),
      } : {}),
    }).where(eq(contracts.id, id)).returning(CONTRACT_RETURNING);
    return c.json({ success: true, data: updated });
  });
});

app.get('/:id/terms', async c => {
  const id = c.req.param('id');
  if (!UUID_SCHEMA.safeParse(id).success) return c.json({ success: false, error: '合約不存在' }, 404);
  const today = localToday();
  const document = await loadContractDocument(id, c.get('tenantId')!, await getStaffBranchIds(c), today);
  if (!document) return c.json({ success: false, error: '會員不在您可管理的分店，請由管理員協助' }, 404);
  const { terms, birthday } = document;
  c.header('Cache-Control', 'private, no-store');
  return c.json({ success: true, data: {
    terms: terms && { name: terms.name, version: terms.version, summary: terms.summary, text: terms.text, digest: terms.digest },
    guardianRequired: guardianRequired(birthday, today),
  } });
});

const scheduleSchema = z.object({
  items: z.array(z.object({ dueDate: z.iso.date(), amount: paymentAmountSchema })).min(1, '至少要有一期').max(24, '最多 24 期')
    .refine(items => items.every((item, i) => !i || item.dueDate > items[i - 1]!.dueDate), '各期到期日必須由早到晚，且不可相同'),
  // What the schedule was computed from: a payment recorded in between changes what is left to schedule.
  expectedPaidAmount: z.union([z.string().min(1), z.number()]).transform(Number).pipe(z.number().min(0)),
});

app.get('/:id/receivables', async c => {
  const id = c.req.param('id');
  const branchIds = await getStaffBranchIds(c);
  const [contract] = UUID_SCHEMA.safeParse(id).success ? await db.select(CONTRACT_SELECT).from(contracts)
    .where(and(eq(contracts.id, id), eq(contracts.tenantId, c.get('tenantId')!), inArray(contracts.branchId, branchIds))) : [];
  if (!contract) return c.json({ success: false, error: '合約不存在' }, 404);
  return c.json({ success: true, data: receivableStates(contract, await instalmentsOf(db, id), localToday()) });
});

app.put('/:id/receivables', requireRole('admin', 'manager'), zValidator('json', scheduleSchema), async c => {
  const id = c.req.param('id'), tenantId = c.get('tenantId')!;
  const { items, expectedPaidAmount } = c.req.valid('json');
  if (!UUID_SCHEMA.safeParse(id).success) return c.json({ success: false, error: '合約不存在' }, 404);
  const branchIds = await getStaffBranchIds(c);
  return db.transaction(async tx => {
    const contract = await lockContract(tx, id, tenantId, branchIds);
    if (!contract) return c.json({ success: false, error: '合約不存在' }, 404);
    if (contract.status !== 'ACTIVE') return c.json({ success: false, error: '只有有效的合約可以排分期' }, 400);
    if (receivableStates(contract, await instalmentsOf(tx, id), localToday()).some(isTouched)) {
      return c.json({ success: false, error: '已有分期收過款或沖銷，不能整份重排，請改個別到期日' }, 409);
    }
    if (toCents(contract.paidAmount) !== toCents(expectedPaidAmount)) return c.json({ success: false, error: '合約的已付金額已變更，請重新整理後再試' }, 409);
    const unpaid = toCents(contract.totalAmount) - toCents(contract.paidAmount);
    if (items.reduce((cents, item) => cents + toCents(item.amount), 0) !== unpaid) {
      return c.json({ success: false, error: `各期合計必須等於未付金額 NT$ ${(unpaid / 100).toLocaleString('en-US')}` }, 400);
    }
    await tx.delete(contractReceivables).where(eq(contractReceivables.contractId, id));
    await tx.insert(contractReceivables).values(items.map(item => ({ tenantId, contractId: id, dueDate: item.dueDate, amount: item.amount.toFixed(2) })));
    return c.json({ success: true, data: receivableStates(contract, await instalmentsOf(tx, id), localToday()) });
  });
});

app.get('/:id', async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;

  const branchIds = await getStaffBranchIds(c);
  const [[contract], logs, contractPayments, [coupon]] = await Promise.all([
    db
      .select(CONTRACT_DETAIL_JOIN_SELECT)
      .from(contracts)
      .leftJoin(members, and(eq(contracts.memberId, members.id), inArray(members.branchId, branchIds)))
      .leftJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
      .leftJoin(branches, eq(contracts.branchId, branches.id))
      .leftJoin(employees, eq(contracts.salesPersonId, employees.id))
      .where(eq(contracts.id, id))
      .limit(1),
    db
      .select(CONTRACT_LOGS_SELECT)
      .from(contractLogs)
      .leftJoin(employees, eq(contractLogs.createdByEmployee, employees.id))
      .where(eq(contractLogs.contractId, id))
      .orderBy(desc(contractLogs.dateCreated)),
    db
      .select(CONTRACT_PAYMENTS_SELECT)
      .from(payments)
      .where(and(eq(payments.contractId, id), inArray(payments.branchId, branchIds)))
      .orderBy(desc(payments.createdAt)),
    db
      .select({ code: coupons.code, name: coupons.name, discountAmount: couponUsages.discountAmount })
      .from(couponUsages)
      .innerJoin(coupons, eq(coupons.id, couponUsages.couponId))
      .where(eq(couponUsages.contractId, id))
      .limit(1),
  ]);

  if (!contract || !branchIds.includes(contract.contract.branchId!)) {
    return c.json({ success: false, error: '合約不存在' }, 404);
  }

  // Short-lived link to the signature PNG; null when unsigned or R2 is not configured
  const signatureUrl = contract.contract.digitalSignature
    ? await fileService.getSignedUrl(contract.contract.digitalSignature, 600, tenantId)
    : null;

  const renewalStart = RENEWABLE_STATUSES.includes(contract.contract.status) && contract.plan?.planType
    ? await renewalStartDate(db, {
      id: contract.contract.id,
      status: contract.contract.status,
      endDate: contract.contract.endDate,
      remainingCounts: contract.contract.remainingCounts,
      planType: contract.plan.planType,
    })
    : null;

  const deliveredOn = contract.contract.reviewDeliveredOn;
  const today = localToday();
  return c.json({
    success: true,
    data: {
      ...contract,
      review: canSign(contract.contract) ? {
        deliveredOn, signableOn: signableOn(deliveredOn ?? today),
        ...(deliveredOn && deliveredOn !== today && { signableIfDeliveredToday: signableOn(today) }),
      } : null,
      signatureUrl,
      renewalStartDate: renewalStart,
      requireContractSignature: (await getSystemSettings(tenantId)).businessSettings.requireContractSignature,
      logs,
      payments: contractPayments,
      coupon: coupon ?? null,
    },
  });
});

export async function validSalesPerson(id: string, tenantId: string, branchIds: string[]) {
  const [employee] = await db.select({ id: employees.id }).from(employees)
    .where(and(eq(employees.id, id), eq(employees.tenantId, tenantId), inArray(employees.branchId, branchIds),
      eq(employees.status, 'ACTIVE'))).limit(1);
  return !!employee;
}

app.post('/', zValidator('json', createContractSchema), async (c) => {
  const tenantId = c.get('tenantId')!;
  // User context available for future audit logging: c.get('user')
  const data = c.req.valid('json');

  const branchIds = await getStaffBranchIds(c);
  if (!branchIds.includes(data.branchId)) {
    return invalidStaffBranch(c);
  }

  if (data.salesPersonId && !await validSalesPerson(data.salesPersonId, tenantId, branchIds)) {
    return c.json({ success: false, error: '請選擇可管理分店的在職銷售人員' }, 400);
  }

  const [[member], [plan]] = await Promise.all([
    db
      .select(MEMBER_ID_SELECT)
      .from(members)
      .where(and(eq(members.id, data.memberId), eq(members.tenantId, tenantId),
        inArray(members.branchId, branchIds)))
      .limit(1),
    db
      .select(PLAN_CONTRACT_SELECT)
      .from(membershipPlans)
      .where(and(eq(membershipPlans.id, data.planId), eq(membershipPlans.tenantId, tenantId),
        or(eq(membershipPlans.branchId, data.branchId), isNull(membershipPlans.branchId))))
      .limit(1),
  ]);

  if (!member) {
    return c.json({ success: false, error: '會員不存在' }, 404);
  }

  if (!plan) {
    return c.json({ success: false, error: '會籍方案不存在' }, 404);
  }

  if (!plan.isActive) {
    return c.json({ success: false, error: '此方案已停用，請選擇其他方案' }, 400);
  }

  if (c.get('user')?.role === 'staff' && Number(plan.price) !== data.totalAmount) {
    return c.json({ success: false, error: '櫃檯只能使用方案定價' }, 403);
  }
  const { endDate, remainingCounts, soldCounts } = computeContractTerm(plan, data.startDate, data.endDate);

  return runIdempotent(c, `staff:${tenantId}:${c.get('user')!.id}`, data, async tx => {
    const [newContract] = await tx.insert(contracts).values({
      contractNo: await nextContractNo(tx),
      templateId: await activeTemplateId(tx, tenantId, plan.planType),
      memberId: data.memberId,
      planId: data.planId,
      signDate: localToday(),
      startDate: data.startDate,
      endDate,
      originalEndDate: endDate,
      status: 'DRAFT',
      remainingCounts,
      soldCounts,
      totalAmount: String(data.totalAmount),
      paymentStatus: 'UNPAID',
      salesPersonId: data.salesPersonId,
      branchId: data.branchId,
      notes: data.notes,
      tenantId,
    }).returning(CONTRACT_RETURNING);
    return c.json({ success: true, data: newContract }, 201);
  });
});

const updateContractSchema = z.object({
  notes: z.string().optional().nullable(),
  salesPersonId: z.string().uuid().optional().nullable(),
});

app.patch('/:id', zValidator('json', updateContractSchema), async (c) => {
  const id = c.req.param('id');
  const data = c.req.valid('json');

  const [branchIds, [contract]] = await Promise.all([
    getStaffBranchIds(c),
    db
      .select(CONTRACT_BRANCH_CHECK_SELECT)
      .from(contracts)
      .where(eq(contracts.id, id))
      .limit(1),
  ]);

  if (!contract || !contract.branchId || !branchIds.includes(contract.branchId)) {
    return c.json({ success: false, error: '合約不存在' }, 404);
  }

  if (data.salesPersonId && !await validSalesPerson(data.salesPersonId, c.get('tenantId')!, branchIds)) {
    return c.json({ success: false, error: '請選擇可管理分店的在職銷售人員' }, 400);
  }

  const [updatedContract] = await db.transaction(async tx => tx
    .update(contracts)
    .set({
      ...data,
      updatedAt: new Date(),
    })
    .where(eq(contracts.id, id))
    .returning(CONTRACT_RETURNING));

  return c.json({ success: true, data: updatedContract });
});

app.post('/:id/activate', async (c) => {
  const id = c.req.param('id');

  const [branchIds, [contract]] = await Promise.all([
    getStaffBranchIds(c),
    db
      .select(CONTRACT_STATUS_CHECK_SELECT)
      .from(contracts)
      .where(eq(contracts.id, id))
      .limit(1),
  ]);

  if (!contract || !contract.branchId || !branchIds.includes(contract.branchId)) {
    return c.json({ success: false, error: '合約不存在' }, 404);
  }

  if (contract.status !== 'DRAFT') {
    return c.json({ success: false, error: '只有草稿狀態的合約可以啟用' }, 400);
  }

  if (contract.endDate < localToday()) {
    return c.json({ success: false, error: '合約已過到期日，請取消草稿後重新建立' }, 400);
  }

  if (await awaitsSignature(contract, c.get('tenantId')!)) {
    return c.json({ success: false, error: '請先完成會員與健身房代表雙方簽名再啟用合約' }, 400);
  }

  // Only a still-DRAFT row moves: a cancellation (and refund) committed after the read
  // above must not be overwritten back to ACTIVE.
  const updatedContract = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(contracts)
      .set({ status: 'ACTIVE', updatedAt: new Date() })
      .where(and(eq(contracts.id, id), eq(contracts.status, 'DRAFT'), gte(contracts.endDate, localToday())))
      .returning(CONTRACT_RETURNING);
    if (!updated) return null;
    await activateMemberForContract(tx, contract.memberId);
    return updated;
  });

  if (!updatedContract) {
    return c.json({ success: false, error: '合約狀態已變更，請重新整理後再試' }, 409);
  }

  return c.json({ success: true, data: updatedContract });
});

app.post('/:id/pause', zValidator('json', pauseContractSchema), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  // User context available for future audit logging: c.get('user')
  const data = c.req.valid('json');

  const [branchIds, [contract]] = await Promise.all([
    getStaffBranchIds(c),
    db
      .select(CONTRACT_PAUSE_CHECK_SELECT)
      .from(contracts)
      .where(eq(contracts.id, id))
      .limit(1),
  ]);

  if (!contract || !contract.branchId || !branchIds.includes(contract.branchId)) {
    return c.json({ success: false, error: '合約不存在' }, 404);
  }

  if (contract.status !== 'ACTIVE') {
    return c.json({ success: false, error: '只有有效狀態的合約可以暫停' }, 400);
  }

  const [plan] = await db.select({ allowPause: membershipPlans.allowPause }).from(contracts)
    .innerJoin(membershipPlans, eq(membershipPlans.id, contracts.planId))
    .where(eq(contracts.id, id)).limit(1);
  if (!plan?.allowPause) {
    return c.json({ success: false, error: '此方案不允許暫停' }, 400);
  }

  // Date-only strings parse as UTC midnight; stay in UTC so the server TZ can't shift days.
  // The schema guarantees endDate > startDate, so pausedDays >= 1.
  const pausedDays = Math.round(
    (Date.parse(data.endDate) - Date.parse(data.startDate)) / (1000 * 60 * 60 * 24)
  );

  // One transaction, and only an ACTIVE contract moves: a concurrent second pause
  // finds no row and can't extend endDate twice or leave an orphan log.
  const outcome = await runPreviewable(data.preview, async (tx) => {
    await prepareContractBookings(tx, { tenantId, memberId: contract.memberId, contractId: id });
    // Resume takes the same row lock, so its log cannot land between this check and the update.
    const [current] = await tx.select({ startDate: contracts.startDate }).from(contracts)
      .where(eq(contracts.id, id)).for('no key update');
    if (current && data.startDate < current.startDate) return { error: '暫停起始日不可早於合約起始日' };
    // Days before the latest resume may already be credited by an earlier pause.
    const [resumed] = await tx.select({ date: max(contractLogs.startDate) }).from(contractLogs)
      .where(and(eq(contractLogs.contractId, id), eq(contractLogs.logType, 'RESUME')));
    if (resumed?.date && data.startDate < resumed.date) return { error: `暫停起始日不可早於上次恢復日 ${resumed.date}` };

    // Resuming trims by what the log says was added, so 0 here also keeps an early resume from moving the deadline.
    const daysAffected = await pastRefundDeadline(tx, id, data.startDate) ? 0 : pausedDays;
    const [updated] = await tx
      .update(contracts)
      .set({
        status: 'PAUSED',
        // Relative to the row as it is now, so a concurrent /extend is not overwritten
        endDate: sql`${contracts.endDate} + ${daysAffected}::int`,
        updatedAt: new Date(),
      })
      .where(and(eq(contracts.id, id), eq(contracts.status, 'ACTIVE')))
      .returning(CONTRACT_RETURNING);

    if (!updated) return null;

    await tx.insert(contractLogs).values({
      contractId: id,
      logType: 'PAUSE',
      startDate: data.startDate,
      endDate: data.endDate,
      daysAffected,
      reason: data.reason,
      createdByEmployee: c.get('user')?.employeeId ?? null,
      branchId: contract.branchId,
      tenantId,
    });

    const cancelledPtDates = await cancelPausedPt(tx, { tenantId, memberId: contract.memberId, contractId: id, before: data.endDate });

    return { ...updated, cancelledPtDates };
  });

  if (!outcome) {
    return c.json({ success: false, error: '合約狀態已變更，請重新整理後再試' }, 409);
  }
  if ('error' in outcome) {
    return c.json({ success: false, error: outcome.error }, 400);
  }

  // Member status stays ACTIVE - the contract is paused, not the member
  // They can still have other active contracts

  return c.json({ success: true, data: outcome });
});

app.post('/:id/resume', async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;

  if (!UUID_SCHEMA.safeParse(id).success) {
    return c.json({ success: false, error: '合約不存在' }, 404);
  }

  const branchIds = await getStaffBranchIds(c);
  const outcome = await db.transaction(tx => resumeContract(tx, id, tenantId, branchIds, c.get('user')?.employeeId ?? null));

  if (!outcome.ok) {
    return c.json({ success: false, error: outcome.error }, outcome.status);
  }

  return c.json({ success: true, data: outcome.contract });
});

// -----------------------------------------------------------------------------
// POST /api/contracts/:id/cancel - Terminate a contract, optionally refunding money
// -----------------------------------------------------------------------------
// DRAFT / ACTIVE / PAUSED -> CANCELLED. In ONE transaction:
//   1. lock the contract row (SELECT ... FOR UPDATE) BEFORE inserting the refund -
//      the same lock order as POST /api/payments. The payment insert's FK check
//      takes FOR KEY SHARE on the contract; locking only afterwards can deadlock;
//   2. validate the state, that every started lesson has its roll call, and that the refund does not
//      exceed the money still held (COMPLETED INCOME minus COMPLETED REFUND) or miss its deadline;
//   3. set status CANCELLED and write the CANCEL contract log;
//   4. if a refund is given, insert it exactly like POST /api/payments does for
//      paymentType REFUND: `amount` is POSITIVE, `type` = 'REFUND',
//      `status` = 'COMPLETED' (the money has been paid back);
//   5. Keep gross receipts in paidAmount. A full refund also marks the payment
//      REFUNDED and cancels the member's future bookings.
// Any failure rolls everything back: no refund without the cancellation, and no
// cancellation log without the status change. The member's own status is not
// touched (they may hold other contracts).

const CANCELLABLE_STATUSES: ReadonlyArray<typeof CONTRACT_STATUS[number]> = ['DRAFT', 'ACTIVE', 'PAUSED'];

const cancelContractSchema = z.object({
  reason: z.string().trim().max(200).optional(),
  refund: z.object({
    amount: paymentAmountSchema,
    paymentMethod: z.enum(PAYMENT_METHOD),
    lateReason: lateReasonSchema,
  }).optional().nullable(),
});

const REFUND_PAYMENT_RETURNING = {
  id: payments.id,
  contractId: payments.contractId,
  memberId: payments.memberId,
  branchId: payments.branchId,
  amount: payments.amount,
  paymentMethod: payments.paymentMethod,
  paymentDate: payments.paymentDate,
  type: payments.type,
  status: payments.status,
  notes: payments.notes,
  createdAt: payments.createdAt,
};

type TxFailure = { ok: false; status: 400 | 404 | 409; error: string };

app.post('/:id/cancel', zValidator('json', cancelContractSchema), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  const employeeId = c.get('user')?.employeeId ?? null;
  const data = c.req.valid('json');
  if (data.refund && !['admin', 'manager'].includes(c.get('user')!.role)) return c.json({ success: false, error: '權限不足' }, 403);


  if (!UUID_SCHEMA.safeParse(id).success) {
    return c.json({ success: false, error: '合約不存在' }, 404);
  }

  const branchIds = await getStaffBranchIds(c);
  const reason = data.reason || '合約終止';
  const today = localToday();

  const end = () => db.transaction(async (tx) => {
    const [target] = await tx.select({ memberId: contracts.memberId }).from(contracts)
      .where(and(eq(contracts.id, id), eq(contracts.tenantId, tenantId), inArray(contracts.branchId, branchIds))).limit(1);
    if (!target) return { ok: false, status: 404, error: '合約不存在' } satisfies TxFailure;
    await prepareContractBookings(tx, { tenantId, memberId: target.memberId, contractId: id });
    const contract = await lockContract(tx, id, tenantId, branchIds);
    if (!contract) {
      return { ok: false, status: 404, error: '合約不存在' } satisfies TxFailure;
    }

    if (!CANCELLABLE_STATUSES.includes(contract.status)) {
      return { ok: false, status: 400, error: '只有草稿、有效或暫停中的合約可以終止' } satisfies TxFailure;
    }

    if (await hasUnmarkedLesson(tx, id)) return { ok: false, status: 409, error: UNMARKED_LESSON_ERROR } satisfies TxFailure;

    if (data.refund) {
      const checked = await checkRefund(tx, id, tenantId, data.refund.amount, data.refund.lateReason);
      if (checked.error !== undefined) return { ok: false, status: 400, error: checked.error } satisfies TxFailure;
      await logLateRefund(tx, contract, data.refund.amount, checked.lateReason, tenantId, employeeId);
    }

    await tx.insert(contractLogs).values({
      contractId: id,
      logType: 'CANCEL',
      startDate: today,
      endDate: today,
      daysAffected: 0,
      reason,
      createdByEmployee: employeeId,
      branchId: contract.branchId,
      tenantId,
    });

    let refund = null;
    if (data.refund) {
      [refund] = await tx.insert(payments).values({
        contractId: id,
        memberId: contract.memberId,
        branchId: contract.branchId,
        amount: data.refund.amount.toFixed(2),
        paymentMethod: data.refund.paymentMethod,
        type: 'REFUND',
        status: 'COMPLETED',
        notes: `合約終止退款：${reason}`.slice(0, 255),
        createdBy: employeeId,
        tenantId,
      }).returning(REFUND_PAYMENT_RETURNING);

      await recalculateContractPayment(tx, id, tenantId);
    }

    if (contract.status === 'DRAFT') await releaseDraftCoupon(tx, id, tenantId);
    const [updated] = await tx
      .update(contracts)
      .set({ status: 'CANCELLED', updatedAt: new Date() })
      .where(eq(contracts.id, id))
      .returning(CONTRACT_RETURNING);
    await cancelContractBookings(tx, { tenantId, memberId: contract.memberId, contractId: id }, '合約已終止');
    if (contract.status !== 'DRAFT') await expireMemberIfNoContract(tx, contract.memberId);
    return { ok: true as const, contract: updated!, refund: refund ?? null };
  });
  const outcome = await (data.refund?.lateReason ? withAuditReason(data.refund.lateReason, end) : end());

  if (!outcome.ok) {
    return c.json({ success: false, error: outcome.error }, outcome.status);
  }

  return c.json({ success: true, data: { contract: outcome.contract, refund: outcome.refund } });
});

// -----------------------------------------------------------------------------
// POST /api/contracts/:id/extend - Manually extend the end date by N days
// -----------------------------------------------------------------------------
// PRD FR-CON-003: 延期 (Extension) = 手動展延, end_date += 指定天數. ACTIVE or
// PAUSED only; originalEndDate is kept. The EXTEND log records old -> new end date.

const EXTENDABLE_STATUSES: ReadonlyArray<typeof CONTRACT_STATUS[number]> = ['ACTIVE', 'PAUSED'];

const extendContractSchema = z.object({
  days: z.number().int().min(1).max(3650),
  reason: z.string().trim().max(200).optional(),
});

app.post('/:id/extend', zValidator('json', extendContractSchema), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  const data = c.req.valid('json');

  if (!UUID_SCHEMA.safeParse(id).success) {
    return c.json({ success: false, error: '合約不存在' }, 404);
  }

  const branchIds = await getStaffBranchIds(c);

  const outcome = await db.transaction(async (tx) => {
    const contract = await lockContract(tx, id, tenantId, branchIds);
    if (!contract) {
      return { ok: false, status: 404, error: '合約不存在' } satisfies TxFailure;
    }
    if (!EXTENDABLE_STATUSES.includes(contract.status)) {
      return { ok: false, status: 400, error: '只有有效或暫停中的合約可以延期' } satisfies TxFailure;
    }

    if (await pastRefundDeadline(tx, id, localToday())) {
      return { ok: false, status: 400, error: '可退費期限已過，套票仍可上課，不需展延' } satisfies TxFailure;
    }

    const newEndDate = addDays(contract.endDate, data.days);

    const [updated] = await tx
      .update(contracts)
      .set({ endDate: newEndDate, updatedAt: new Date() })
      .where(eq(contracts.id, id))
      .returning(CONTRACT_RETURNING);

    await tx.insert(contractLogs).values({
      contractId: id,
      logType: 'EXTEND',
      startDate: contract.endDate,
      endDate: newEndDate,
      daysAffected: data.days,
      reason: data.reason || `延期 ${data.days} 天`,
      createdByEmployee: c.get('user')?.employeeId ?? null,
      branchId: contract.branchId,
      tenantId,
    });

    return { ok: true as const, contract: updated! };
  });

  if (!outcome.ok) {
    return c.json({ success: false, error: outcome.error }, outcome.status);
  }

  return c.json({ success: true, data: outcome.contract });
});

// -----------------------------------------------------------------------------
// POST /api/contracts/:id/transfer - Transfer an ACTIVE contract to another member
// -----------------------------------------------------------------------------
// Product decision 2 / PRD FR-CON-003 (轉讓: end_date 不變). Manager and above.
// In ONE transaction, booking rows locked before the contract (same lock order as cancel):
//   1. ACTIVE only, plan.allowTransfer, fully paid, not past its end date;
//   2. recipient in this tenant, not the same member, not BANNED / SUSPENDED;
//   3. original -> TRANSFERRED;
//   4. recipient gets a new ACTIVE contract: same plan and branch, starts today,
//      same end date, remaining classes carried over, total 0,
//      transferred_from_contract_id = original;
//   5. a TRANSFER log on both contracts (original/target member ids);
//   6. the optional fee is a COMPLETED INCOME payment on the NEW contract, then
//      recalculateContractPayment (the new contract owes 0, so it reads PAID);
//   7. the recipient member becomes ACTIVE (as on activation). The original member expires
//      if no ACTIVE or PAUSED contract remains, unless suspended or banned.
// Any failure rolls all of it back.

/** Bookings that still hold a seat or waitlist place on an upcoming session; WAITLIST first (see transfer). */
function openBookings(tx: DbTransaction, contractId: string, today: string) {
  return tx.select({ id: bookings.id, sessionId: bookings.sessionId, status: bookings.bookingStatus,
    sessionDate: classSessions.sessionDate, startTime: classSessions.startTime })
    .from(bookings)
    .innerJoin(classSessions, eq(classSessions.id, bookings.sessionId))
    .where(and(eq(bookings.contractId, contractId), inArray(bookings.bookingStatus, ['CONFIRMED', 'WAITLIST']),
      eq(classSessions.sessionStatus, 'SCHEDULED'), gte(classSessions.sessionDate, today),
      // already-started sessions are left alone: no promotion or cancellation after the class began
      sql`(${classSessions.sessionDate} + ${classSessions.startTime}) at time zone 'Asia/Taipei' > now()`))
    .orderBy(desc(bookings.bookingStatus), bookings.id);
}

const MANAGER_ROLES = ['super_admin', 'admin', 'manager'] as const;
const INELIGIBLE_RECIPIENT_STATUSES: ReadonlyArray<string> = ['BANNED', 'SUSPENDED'];

const transferContractSchema = z.object({
  toMemberId: z.string().uuid(),
  fee: paymentAmountSchema.optional().nullable(),
  paymentMethod: z.enum(PAYMENT_METHOD).optional(),
  reason: z.string().trim().max(200).optional(),
}).refine((d) => !d.fee || !!d.paymentMethod, {
  message: '請選擇手續費付款方式',
  path: ['paymentMethod'],
});

const TRANSFER_PLAN_SELECT = {
  planType: membershipPlans.planType,
  id: membershipPlans.id,
  allowTransfer: membershipPlans.allowTransfer,
};

const TRANSFER_MEMBER_SELECT = {
  id: members.id,
  status: members.status,
};

app.post('/:id/transfer', requireRole(...MANAGER_ROLES), zValidator('json', transferContractSchema), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  const employeeId = c.get('user')?.employeeId ?? null;
  const data = c.req.valid('json');

  if (!UUID_SCHEMA.safeParse(id).success) {
    return c.json({ success: false, error: '合約不存在' }, 404);
  }

  const branchIds = await getStaffBranchIds(c);
  const today = localToday();

  const outcome = await db.transaction(async (tx) => {
    const [target] = await tx.select({ memberId: contracts.memberId }).from(contracts)
      .where(and(eq(contracts.id, id), eq(contracts.tenantId, tenantId), inArray(contracts.branchId, branchIds))).limit(1);
    if (!target) return { ok: false, status: 404, error: '合約不存在' } satisfies TxFailure;
    // PT attendance locks its session before the contract, so take every BOOKED one before anything locks the contract.
    await lockMemberPtBookings(tx, target.memberId);
    const ptBooked = await tx.select({ id: ptSessions.id })
      .from(ptSessions).where(and(eq(ptSessions.contractId, id), eq(ptSessions.status, 'BOOKED')))
      .orderBy(ptSessions.id).for('no key update');
    await lockGroupBookingSessions(tx, { tenantId, memberId: target.memberId, contractId: id });
    // Booking paths lock the session before the contract, so lock the sessions of this
    // contract's open bookings first; taking the contract first would deadlock with them.
    const sessionIds = [...new Set((await openBookings(tx, id, today)).map(b => b.sessionId))].sort();
    if (sessionIds.length) {
      await tx.select({ id: classSessions.id }).from(classSessions)
        .where(inArray(classSessions.id, sessionIds)).orderBy(classSessions.id).for('no key update');
    }
    const original = await lockContract(tx, id, tenantId, branchIds);
    if (!original) {
      return { ok: false, status: 404, error: '合約不存在' } satisfies TxFailure;
    }
    if (original.status !== 'ACTIVE') {
      return { ok: false, status: 400, error: '只有有效狀態的合約可以轉讓' } satisfies TxFailure;
    }
    if (original.endDate < today) {
      return { ok: false, status: 400, error: '合約已過到期日，無法轉讓' } satisfies TxFailure;
    }
    // The recipient's contract is created at 0, so a balance left here could never be collected.
    const owedCents = toCents(original.totalAmount) - toCents(original.paidAmount);
    if (owedCents > 0) {
      return { ok: false, status: 400, error: `合約尚有 NT$ ${(owedCents / 100).toLocaleString('en-US')} 未付清，請先收款再轉讓` } satisfies TxFailure;
    }
    // Started sessions are left alone below, but attendance can only deduct from an ACTIVE
    // contract: transferring now would strand that check-in and hand its class to the recipient.
    // The roll-call window can run past midnight, so the date does not matter: a session stays SCHEDULED
    // until the closing job settles whatever is left once the window ends.
    if (await hasUnmarkedLesson(tx, id)) {
      return { ok: false, status: 409, error: '合約尚有已開課但未點名的預約，請先完成點名再轉讓' } satisfies TxFailure;
    }
    const [newPt] = await tx.select({ id: ptSessions.id }).from(ptSessions).where(and(eq(ptSessions.contractId, id),
      eq(ptSessions.status, 'BOOKED'), ptBooked.length ? notInArray(ptSessions.id, ptBooked.map(pt => pt.id)) : undefined)).limit(1);
    if (newPt) return { ok: false, status: 409, error: '合約預約剛有異動，請重新操作' } satisfies TxFailure;

    const [[plan], [recipient]] = await Promise.all([
      tx
        .select(TRANSFER_PLAN_SELECT)
        .from(membershipPlans)
        .where(and(eq(membershipPlans.id, original.planId), eq(membershipPlans.tenantId, tenantId)))
        .limit(1),
      tx
        .select(TRANSFER_MEMBER_SELECT)
        .from(members)
        .where(and(eq(members.id, data.toMemberId), eq(members.tenantId, tenantId),
          inArray(members.branchId, branchIds)))
        .limit(1),
    ]);

    if (!plan?.allowTransfer) {
      return { ok: false, status: 400, error: '此方案不允許轉讓' } satisfies TxFailure;
    }
    if (!recipient) {
      return { ok: false, status: 404, error: '受讓會員不存在' } satisfies TxFailure;
    }
    if (recipient.id === original.memberId) {
      return { ok: false, status: 400, error: '不可轉讓給原會員' } satisfies TxFailure;
    }
    if (INELIGIBLE_RECIPIENT_STATUSES.includes(recipient.status)) {
      return { ok: false, status: 400, error: '受讓會員狀態不允許受讓合約' } satisfies TxFailure;
    }

    const reason = data.reason || '合約轉讓';

    // The original member's open bookings would keep holding seats the TRANSFERRED contract
    // can no longer pay for. Cancel them while the contract is still ACTIVE, WAITLIST first,
    // so a freed seat is never promoted to another of this contract's waitlist entries.
    const open = await openBookings(tx, id, today);
    if (open.some(b => !sessionIds.includes(b.sessionId))) {
      return { ok: false, status: 409, error: '合約預約剛有異動，請重新操作' } satisfies TxFailure;
    }
    // Each cancellation's promoteWaitlist keeps its contract and member locks until commit. Lock every
    // waitlisted contract of these sessions up front, in promoteWaitlist's order, so no later
    // iteration waits on a contract while holding a member lock (contracts before members).
    if (sessionIds.length) {
      await tx.select({ id: contracts.id }).from(contracts)
        .where(inArray(contracts.id, tx.select({ id: bookings.contractId }).from(bookings)
          .where(and(inArray(bookings.sessionId, sessionIds), eq(bookings.bookingStatus, 'WAITLIST')))))
        .orderBy(desc(contracts.endDate), contracts.id).for('no key update');
    }
    for (const booking of open) {
      const cancelled = await cancelBooking(tx, { branchIds, bookingId: booking.id, reason: '合約已轉讓', waiveCancellationDeadline: true });
      if (!cancelled.ok) throw new Error(`Transfer could not cancel booking ${booking.id}: ${cancelled.error}`);
    }
    // Notifies both the member and the coach once.
    const cancelledPt = [];
    for (const pt of ptBooked) {
      const cancelled = await cancelPtSession(tx, pt.id, { by: 'STAFF', reason: '合約已轉讓', enforceDeadline: false, notify: false });
      if (!cancelled.ok) throw new Error(`Transfer could not cancel PT session ${pt.id}: ${cancelled.error}`);
      cancelledPt.push(cancelled.session);
    }
    await notifyPtGroup(tx, cancelledPt, 'pt_cancelled', { member: true, coach: true }, '合約已轉讓');
    // Includes sessions about to start: the member must not turn up for a booking that is gone.
    if (open.length) {
      await tx.insert(notifications).values(open.map(booking => ({
        tenantId, targetMemberId: original.memberId, notificationType: 'booking_cancelled',
        title: booking.status === 'WAITLIST' ? '課程候補已取消' : '課程預約已取消',
        message: `您在 ${booking.sessionDate} ${booking.startTime.slice(0, 5)} 的課程${booking.status === 'WAITLIST' ? '候補' : '預約'}因合約 ${original.contractNo} 已轉讓而取消，如有疑問請洽櫃台。`,
        referenceType: 'booking', referenceId: booking.id,
      })));
    }

    const [transferred] = await tx
      .update(contracts)
      .set({ status: 'TRANSFERRED', updatedAt: new Date() })
      .where(eq(contracts.id, id))
      .returning(CONTRACT_RETURNING);

    const contractNo = await nextContractNo(tx);
    const [created] = await tx.insert(contracts).values({
      contractNo,
      memberId: recipient.id,
      planId: original.planId,
      templateId: await activeTemplateId(tx, tenantId, plan.planType),
      branchId: original.branchId,
      status: 'ACTIVE',
      signDate: today,
      startDate: today,
      endDate: original.endDate,
      originalEndDate: original.endDate,
      remainingCounts: original.remainingCounts,
      soldCounts: original.remainingCounts,
      totalAmount: '0',
      paymentStatus: 'UNPAID',
      transferredFromContractId: original.id,
      notes: `由合約 ${original.contractNo} 轉讓`,
      createdBy: employeeId,
      tenantId,
    }).returning(CONTRACT_RETURNING);

    const transferLog = {
      logType: 'TRANSFER' as const,
      startDate: today,
      endDate: original.endDate,
      daysAffected: 0,
      reason,
      originalMemberId: original.memberId,
      targetMemberId: recipient.id,
      createdByEmployee: employeeId,
      branchId: original.branchId,
      tenantId,
    };
    await tx.insert(contractLogs).values([
      { ...transferLog, contractId: original.id },
      { ...transferLog, contractId: created!.id },
    ]);

    let fee = null;
    if (data.fee) {
      [fee] = await tx.insert(payments).values({
        contractId: created!.id,
        memberId: recipient.id,
        branchId: original.branchId,
        amount: data.fee.toFixed(2),
        paymentMethod: data.paymentMethod!,
        type: 'INCOME',
        status: 'COMPLETED',
        notes: `合約轉讓手續費（${original.contractNo}）`,
        createdBy: employeeId,
        tenantId,
      }).returning(REFUND_PAYMENT_RETURNING);
    }

    const summary = await recalculateContractPayment(tx, created!.id, tenantId);

    await expireMemberIfNoContract(tx, original.memberId);
    await activateMemberForContract(tx, recipient.id);

    return {
      ok: true as const,
      original: transferred!,
      contract: summary ? { ...created!, paidAmount: summary.paidAmount, paymentStatus: summary.paymentStatus, displayPaymentStatus: summary.paymentStatus } : created!,
      fee: fee ?? null,
    };
  });

  if (!outcome.ok) {
    return c.json({ success: false, error: outcome.error }, outcome.status);
  }

  return c.json({
    success: true,
    data: { original: outcome.original, contract: outcome.contract, fee: outcome.fee },
  }, 201);
});

// -----------------------------------------------------------------------------
// POST /api/contracts/:id/renew - Create the renewal as a new DRAFT contract
// -----------------------------------------------------------------------------
// Product decision 3: same member and plan at the plan's CURRENT price; starts the
// day after the old end date, or today when the old contract has already ended
// (class packs: decisions 122 and 136);
// end date / class counts computed exactly like POST /. Discounts go through the
// normal coupon flow on the draft. The old contract is not changed; the RENEWAL
// log goes on the new contract. Locking the old contract serializes renewals, and
// an existing renewal draft for the same start date is reported (409 + its id)
// instead of creating a second one on a double click.

const RENEWABLE_STATUSES: ReadonlyArray<typeof CONTRACT_STATUS[number]> = ['ACTIVE', 'EXPIRED'];

async function renewalStartDate(
  tx: Pick<DbTransaction, 'select'>,
  contract: { id: string; status: string; endDate: string; remainingCounts: number | null; planType: string },
): Promise<string> {
  const today = localToday();
  if (contract.status === 'EXPIRED') return today;
  // Past its refund deadline a pack can still be used, so only its booked lessons decide (decision 136).
  const ended = contract.endDate < today;
  const dayAfterEnd = ended ? today : addDays(contract.endDate, 1);
  if (contract.planType !== 'COUNT_BASED') return dayAfterEnd;
  const remaining = contract.remainingCounts ?? 0;
  if (remaining <= 0) return today;
  const reserved = await reservedClassCounts(tx, contract.id);
  if (reserved < remaining) return dayAfterEnd;
  const last = await lastReservedDate(tx, contract.id);
  const candidate = last ? addDays(last, 1) : today;
  if (candidate < today) return today;
  return !ended && candidate > dayAfterEnd ? dayAfterEnd : candidate;
}

const RENEW_PLAN_SELECT = {
  ...PLAN_CONTRACT_SELECT,
  price: membershipPlans.price,
};

type RenewFailure = TxFailure & { existingId?: string };

app.post('/:id/renew', async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  const employeeId = c.get('user')?.employeeId ?? null;

  if (!UUID_SCHEMA.safeParse(id).success) {
    return c.json({ success: false, error: '合約不存在' }, 404);
  }

  const branchIds = await getStaffBranchIds(c);
  const today = localToday();

  const outcome = await db.transaction(async (tx) => {
    const old = await lockContract(tx, id, tenantId, branchIds);
    if (!old) {
      return { ok: false, status: 404, error: '合約不存在' } satisfies RenewFailure;
    }
    if (!RENEWABLE_STATUSES.includes(old.status)) {
      return { ok: false, status: 400, error: '只有有效或已到期的合約可以續約' } satisfies RenewFailure;
    }

    const [plan] = await tx
      .select(RENEW_PLAN_SELECT)
      .from(membershipPlans)
      .where(and(eq(membershipPlans.id, old.planId), eq(membershipPlans.tenantId, tenantId)))
      .limit(1);
    if (!plan || !plan.isActive) {
      return { ok: false, status: 400, error: '此方案已停用，請改以新增合約選擇其他方案' } satisfies RenewFailure;
    }

    const startDate = await renewalStartDate(tx, {
      id: old.id,
      status: old.status,
      endDate: old.endDate,
      remainingCounts: old.remainingCounts,
      planType: plan.planType,
    });

    const renewalSource = `續約自合約 ${old.contractNo}`;
    const [existingRenewal] = await tx
      .select({ id: contracts.id })
      .from(contractLogs)
      .innerJoin(contracts, eq(contracts.id, contractLogs.contractId))
      .where(and(
        eq(contractLogs.tenantId, tenantId),
        eq(contractLogs.logType, 'RENEWAL'),
        eq(contractLogs.reason, renewalSource),
        eq(contracts.memberId, old.memberId),
        eq(contracts.status, 'DRAFT'),
      ))
      .limit(1);
    if (existingRenewal) {
      return { ok: false, status: 409, error: '此合約已有待處理的續約草稿', existingId: existingRenewal.id } satisfies RenewFailure;
    }

    const [existingDraft] = await tx
      .select(CONTRACT_BRANCH_CHECK_SELECT)
      .from(contracts)
      .where(and(
        eq(contracts.memberId, old.memberId),
        eq(contracts.planId, old.planId),
        eq(contracts.tenantId, tenantId),
        eq(contracts.status, 'DRAFT'),
        eq(contracts.startDate, startDate),
      ))
      .limit(1);
    if (existingDraft) {
      return { ok: false, status: 409, error: '已有相同起始日的續約草稿', existingId: existingDraft.id } satisfies RenewFailure;
    }

    const { endDate, remainingCounts, soldCounts } = computeContractTerm(plan, startDate);
    const contractNo = await nextContractNo(tx);

    const [created] = await tx.insert(contracts).values({
      contractNo,
      memberId: old.memberId,
      planId: old.planId,
      templateId: await activeTemplateId(tx, tenantId, plan.planType),
      branchId: old.branchId,
      salesPersonId: old.salesPersonId,
      signDate: today,
      startDate,
      endDate,
      originalEndDate: endDate,
      status: 'DRAFT',
      remainingCounts,
      soldCounts,
      totalAmount: plan.price,
      paymentStatus: 'UNPAID',
      notes: renewalSource,
      createdBy: employeeId,
      tenantId,
    }).returning(CONTRACT_RETURNING);

    await tx.insert(contractLogs).values({
      contractId: created!.id,
      logType: 'RENEWAL',
      startDate,
      endDate,
      daysAffected: 0,
      reason: renewalSource,
      originalMemberId: old.memberId,
      createdByEmployee: employeeId,
      branchId: old.branchId,
      tenantId,
    });

    return { ok: true as const, contract: created! };
  });

  if (!outcome.ok) {
    return c.json({
      success: false,
      error: outcome.error,
      ...(outcome.existingId ? { data: { id: outcome.existingId } } : {}),
    }, outcome.status);
  }

  return c.json({ success: true, data: outcome.contract }, 201);
});

// -----------------------------------------------------------------------------
// POST /api/contracts/:id/signature - Store the member's signature
// -----------------------------------------------------------------------------
const SIGNATURE_MAX_BYTES = 400 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex');
const SIGNATURE_DATA_URL = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/;

const consentSchema = z.object({
  termsAccepted: z.literal(true), termsDigest: z.string().min(1),
  guardian: z.unknown().optional(), image: z.unknown().optional(), representativeImage: z.unknown().optional(),
});
const guardianSchema = z.object({
  name: z.string().trim().min(1).max(100), phone: contactPhoneSchema, image: z.string(),
});
const imageError = '請提供各方簽名，簽名須為 400KB 以內的 PNG';

function signaturePng(dataUrl: string) {
  if (dataUrl.length > Math.ceil(SIGNATURE_MAX_BYTES / 3) * 4 + 32) return null;
  const match = SIGNATURE_DATA_URL.exec(dataUrl);
  const png = match ? Buffer.from(match[1]!, 'base64') : null;
  if (!png || png.length < 45 || png.length > SIGNATURE_MAX_BYTES ||
      !png.subarray(0, 8).equals(PNG_MAGIC) || png.toString('ascii', 12, 16) !== 'IHDR' ||
      !png.subarray(-12).equals(PNG_END)) return null;
  return png;
}

app.post('/:id/signature', zValidator('json', z.unknown()), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  if (!UUID_SCHEMA.safeParse(id).success) return c.json({ success: false, error: '合約不存在' }, 404);
  const branchIds = await getStaffBranchIds(c);
  const [existing] = await db.select({ ...CONTRACT_STATUS_CHECK_SELECT, guardianSignature: contracts.guardianSignature, version: sql<string>`xmin::text` })
    .from(contracts).where(and(eq(contracts.id, id), eq(contracts.tenantId, tenantId), inArray(contracts.branchId, branchIds)));
  if (!existing) return c.json({ success: false, error: '合約不存在' }, 404);
  if (!canSign(existing)) {
    return c.json({ success: false, error: '此合約已簽名或狀態不允許簽名' }, 400);
  }

  const today = localToday();
  const document = await loadContractDocument(id, tenantId, branchIds, today);
  if (!document) return c.json({ success: false, error: '會員不在您可管理的分店，請由管理員協助' }, 404);
  if (!document.terms) return c.json({ success: false, error: '尚未設定合約範本，請管理員先完成設定' }, 400);
  const deliveredOn = document.data.reviewDeliveredOn;
  if (!deliveredOn) return c.json({ success: false, error: '請先交付合約給會員審閱' }, 400);
  const first = signableOn(deliveredOn);
  if (today < first) return c.json({ success: false, error: `審閱期未滿，最早 ${first} 可簽名` }, 400);
  const needsGuardian = guardianRequired(document.birthday, today);
  if (needsGuardian === null) return c.json({ success: false, error: '請先補上會員生日再簽約' }, 400);
  const parsed = consentSchema.safeParse(c.req.valid('json'));
  if (!parsed.success) return c.json({ success: false, error: '請先閱讀並同意合約條款' }, 400);
  const { image, representativeImage, termsDigest } = parsed.data;
  if (termsDigest !== document.terms.digest) {
    return c.json({ success: false, error: '條款或會員資料已變更，請重新閱讀後簽名' }, 409);
  }
  let guardian: z.infer<typeof guardianSchema> | undefined;
  if (needsGuardian) {
    if (!parsed.data.guardian) return c.json({ success: false, error: '會員未滿 18 歲，須由法定代理人一起簽名' }, 400);
    const result = guardianSchema.safeParse(parsed.data.guardian);
    if (!result.success) return c.json({ success: false, error: '請提供法定代理人姓名、有效電話及簽名' }, 400);
    guardian = result.data;
  }
  if (typeof image !== 'string' || typeof representativeImage !== 'string') return c.json({ success: false, error: imageError }, 400);
  const png = signaturePng(image);
  const guardianPng = guardian && signaturePng(guardian.image);
  if (!png || !signaturePng(representativeImage) || (guardian && !guardianPng)) {
    return c.json({ success: false, error: imageError }, 400);
  }

  // Rendering also decodes every image. Do this before uploading any files.
  let pdf: Buffer;
  try {
    pdf = await renderContractPdf(document, { member: image, representative: representativeImage, guardian });
  } catch (error) {
    if (error instanceof InvalidPdfImageError) return c.json({ success: false, error: imageError }, 400);
    console.error('[Contracts] Signed PDF generation failed', errorForLog(error));
    return c.json({ success: false, error: '無法產生簽署版 PDF，請稍後重試' }, 503);
  }

  const staged: string[] = [];
  const storage = { tenantId, branchId: existing.branchId, uploadedBy: c.get('user')?.id };
  async function upload(name: string, data: Buffer, type: 'image/png' | 'application/pdf') {
    const file = await fileService.upload({ name, type, size: data.length, data: new Uint8Array(data).buffer },
      { ...storage, folder: type === 'image/png' ? 'contract-signatures' : 'signed-contracts' });
    if (file) staged.push(file.id);
    return file?.id;
  }
  try {
    const digitalSignature = await upload(`signature-${id}.png`, png, 'image/png');
    if (!digitalSignature) return c.json({ success: false, error: '簽名上傳失敗，請稍後重試' }, 503);
    const guardianSignature = guardianPng ? await upload(`guardian-${id}.png`, guardianPng, 'image/png') : null;
    if (guardian && !guardianSignature) return c.json({ success: false, error: '法定代理人簽名上傳失敗，請稍後重試' }, 503);
    const contractPdf = await upload(`contract-${id}.pdf`, pdf, 'application/pdf');
    if (!contractPdf) return c.json({ success: false, error: '合約 PDF 儲存失敗，請稍後重試' }, 503);

    if (today !== localToday()) return c.json({ success: false, error: '簽約日已變更，請重新閱讀後簽名' }, 409);
    const { templateId } = document.terms;
    const [updated] = await db.transaction(tx => tx.update(contracts).set({
      digitalSignature, contractPdf, templateId, termsAccepted: true, updatedAt: new Date(),
      signDate: today,
      guardianName: guardian?.name ?? null, guardianPhone: guardian?.phone ?? null, guardianSignature,
    }).where(and(eq(contracts.id, id), eq(contracts.tenantId, tenantId),
      sql`xmin::text = ${existing.version}`,
      // Only unpinned contracts depend on the current active template.
      sql`(template_id is not null or exists (select 1 from contract_templates where id = ${templateId} and is_active))`,
      // Compare versions without reloading personal data after rendering.
      sql`exists (select 1 from members where id = ${existing.memberId} and xmin::text = ${document.memberVersion})`,
      sql`exists (select 1 from branches where id = contracts.branch_id and xmin::text = ${document.branchVersion})`,
      sql`exists (select 1 from membership_plans where id = contracts.plan_id and xmin::text = ${document.planVersion})`,
      document.salesVersion ? sql`exists (select 1 from employees where id = contracts.sales_person_id and xmin::text = ${document.salesVersion})` : undefined,
    )).returning(CONTRACT_RETURNING));
    if (!updated) return c.json({ success: false, error: '條款或會員資料已變更，請重新閱讀後簽名' }, 409);
    staged.length = 0;
    for (const old of [existing.contractPdf, existing.digitalSignature, existing.guardianSignature]) {
      if (old) await fileService.delete(old, tenantId);
    }
    return c.json({ success: true, data: updated });
  } finally {
    await Promise.all(staged.map(fileId => fileService.delete(fileId, tenantId)));
  }
});

export default app;
