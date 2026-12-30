import { expireMemberIfNoContract } from '../services/member-status.js';
import { recordExport, withAuditReason } from '../services/audit-context.js';
import { runIdempotent } from '../services/idempotency.js';
import { invalidStaffBranch, getStaffBranchIds, requireNonCoachStaff } from '../middleware/staff-scope.js';
import { isIsoDate, localToday } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { createPaymentSchema } from '../api-contracts/admin-writes.js';
import { db, payments, contracts, members, contractLogs, PAYMENT_RECORD_STATUS } from '../db/index.js';
import { eq, and, or, ilike, sql, desc, inArray } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { requireAuth, requireRole, requireTenant } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';
import { checkRefund, hasUnmarkedLesson, logLateRefund, recalculateContractPayment, toCents, UNMARKED_LESSON_ERROR } from '../services/contract-payment.js';
import type { DbTransaction } from '../services/contract-payment.js';
import { collectibleCents, instalmentsOf, receivableStates } from '../services/contract-receivables.js';
import { prepareContractBookings, cancelContractBookings } from '../services/booking.js';
import { EXPORT_ROW_LIMIT, generateExcel, generateCsv, paymentsColumns, translatePaymentMethod, translatePaymentType } from '../services/export.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

const PAYMENT_RETURNING = {
  id: payments.id,
  contractId: payments.contractId,
  memberId: payments.memberId,
  branchId: payments.branchId,
  amount: payments.amount,
  paymentMethod: payments.paymentMethod,
  paymentDate: payments.paymentDate,
  type: payments.type,
  status: payments.status,
  receiptNo: payments.receiptNo,
  notes: payments.notes,
  createdBy: payments.createdBy,
  createdAt: payments.createdAt,
  tenantId: payments.tenantId,
};

const PAYMENT_SELECT = PAYMENT_RETURNING;

const COUNT_SELECT = { count: sql<number>`count(*)` };

const MEMBER_ID_SELECT = { id: members.id };

const CONTRACT_TOTAL_AMOUNT_SELECT = {
  id: contracts.id,
  totalAmount: contracts.totalAmount,
  paidAmount: contracts.paidAmount,
  status: contracts.status,
  branchId: contracts.branchId,
};

const PAYMENT_LIST_JOIN_SELECT = {
  payment: PAYMENT_SELECT,
  member: {
    id: members.id,
    fullName: members.fullName,
    memberCode: members.memberCode,
  },
  contract: {
    id: contracts.id,
    contractNo: contracts.contractNo,
  },
};

const PAYMENT_SUMMARY_SELECT = {
  totalIncome: sql<string>`COALESCE(SUM(CASE WHEN ${payments.type} = 'INCOME' THEN ${payments.amount} ELSE 0 END), 0)`,
  totalRefund: sql<string>`COALESCE(SUM(CASE WHEN ${payments.type} = 'REFUND' THEN ABS(${payments.amount}) ELSE 0 END), 0)`,
  count: sql<number>`count(*)`,
};

const PAYMENT_EXPORT_SELECT = {
  payment: {
    receiptNo: payments.receiptNo,
    amount: payments.amount,
    paymentMethod: payments.paymentMethod,
    paymentDate: payments.paymentDate,
    type: payments.type,
  },
  member: {
    fullName: members.fullName,
    memberCode: members.memberCode,
  },
};

const PAYMENT_DETAIL_SELECT = {
  payment: PAYMENT_SELECT,
  member: {
    id: members.id,
    fullName: members.fullName,
    memberCode: members.memberCode,
    phone: members.phone,
    email: members.email,
  },
  contract: {
    id: contracts.id,
    contractNo: contracts.contractNo,
    status: contracts.status,
    startDate: contracts.startDate,
    endDate: contracts.endDate,
    totalAmount: contracts.totalAmount,
    remainingCounts: contracts.remainingCounts,
  },
};

const PAYMENT_TYPES = ['INCOME', 'REFUND'] as const;

/**
 * paymentDate filter for YYYY-MM-DD bounds. Both ends are inclusive calendar days:
 * paymentDate is a timestamp, so `<= endDate` alone would drop everything after
 * midnight on the end day (a "today" range would always be empty). Days are Asia/Taipei
 * days, not the DB session's (UTC) days: a payment at 01:00 local belongs to that local day.
 * Returns null when a bound is not a YYYY-MM-DD date.
 */
function paymentDateRange(startDate?: string, endDate?: string): SQL[] | null {
  const conditions: SQL[] = [];
  if (startDate) {
    if (!isIsoDate(startDate)) return null;
    conditions.push(sql`${payments.paymentDate} >= ${startDate}::date::timestamp at time zone 'Asia/Taipei'`);
  }
  if (endDate) {
    if (!isIsoDate(endDate)) return null;
    conditions.push(sql`${payments.paymentDate} < (${endDate}::date + 1)::timestamp at time zone 'Asia/Taipei'`);
  }
  return conditions;
}

/**
 * A back-dated payment is stored at noon Taiwan time (04:00 UTC), which falls on
 * the same calendar day in UTC and in Asia/Taipei, so day filters agree either way.
 * No date means now; a noon that has not come yet (recording today) is capped at now.
 */
function paymentTimestamp(paymentDate?: string | null): Date {
  const now = new Date();
  if (!paymentDate) return now;
  const stored = new Date(`${paymentDate}T12:00:00+08:00`);
  return stored > now ? now : stored;
}

class OverpaymentError extends Error {}
const OVERPAYMENT_MESSAGE = '收款金額不得超過合約未付金額';

const INVALID_DATE_ERROR = '日期格式必須為 YYYY-MM-DD';

app.use('*', requireAuth);
app.use('*', requireTenant, requireNonCoachStaff);

app.get('/', async (c) => {
  const branchId = c.req.query('branchId');
  const memberId = c.req.query('memberId');
  const contractId = c.req.query('contractId');
  const type = c.req.query('type');
  const status = c.req.query('status');
  const search = c.req.query('search')?.trim();
  const dateRange = paymentDateRange(c.req.query('startDate'), c.req.query('endDate'));
  if (!dateRange) {
    return c.json({ success: false, error: INVALID_DATE_ERROR }, 400);
  }
  const page = Number(c.req.query('page')) || 1;
  const limit = Math.min(Number(c.req.query('limit')) || 20, 100);
  const offset = (page - 1) * limit;

  const branchIds = await getStaffBranchIds(c);

  if (branchIds.length === 0) {
    return c.json({ success: true, data: [], meta: { total: 0, page, limit }, pagination: { total: 0, page, limit, totalPages: 0 } });
  }

  let conditions: SQL[] = [];

  if (branchId) {
    if (!branchIds.includes(branchId.toLowerCase())) {
      return c.json({ success: true, data: [], meta: { total: 0, page, limit }, pagination: { total: 0, page, limit, totalPages: 0 } });
    }
    conditions.push(eq(payments.branchId, branchId));
  } else {
    conditions.push(
      branchIds.length === 1 ? eq(payments.branchId, branchIds[0]) : inArray(payments.branchId, branchIds)
    );
  }

  if (memberId) {
    conditions.push(eq(payments.memberId, memberId));
  }

  if (contractId) {
    conditions.push(eq(payments.contractId, contractId));
  }

  if (type && (PAYMENT_TYPES as readonly string[]).includes(type)) {
    conditions.push(eq(payments.type, type as typeof PAYMENT_TYPES[number]));
  }

  if (status && (PAYMENT_RECORD_STATUS as readonly string[]).includes(status)) {
    conditions.push(eq(payments.status, status as typeof PAYMENT_RECORD_STATUS[number]));
  }

  conditions.push(...dateRange);

  if (search) {
    const pattern = `%${search}%`;
    conditions.push(or(
      ilike(members.fullName, pattern),
      ilike(members.memberCode, pattern),
      ilike(contracts.contractNo, pattern),
    )!);
  }

  const whereCondition = and(...conditions);

  const [[countResult], result] = await Promise.all([
    db
      .select(COUNT_SELECT)
      .from(payments)
      .leftJoin(members, and(eq(payments.memberId, members.id), inArray(members.branchId, branchIds)))
      .leftJoin(contracts, and(eq(payments.contractId, contracts.id), inArray(contracts.branchId, branchIds)))
      .where(whereCondition),
    db
      .select(PAYMENT_LIST_JOIN_SELECT)
      .from(payments)
      .leftJoin(members, and(eq(payments.memberId, members.id), inArray(members.branchId, branchIds)))
      .leftJoin(contracts, and(eq(payments.contractId, contracts.id), inArray(contracts.branchId, branchIds)))
      .where(whereCondition)
      .orderBy(desc(payments.paymentDate), desc(payments.createdAt))
      .limit(limit)
      .offset(offset),
  ]);

  const total = Number(countResult?.count || 0);

  const data = new Array(result.length);
  for (let i = 0; i < result.length; i++) {
    const r = result[i]!;
    data[i] = {
      ...r.payment,
      member: r.member,
      contract: r.contract,
    };
  }

  return c.json({
    success: true,
    data,
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    pagination: { total, page, limit, totalPages: Math.ceil(total / limit) },
  });
});

app.get('/summary', async (c) => {
  const branchId = c.req.query('branchId');
  const dateRange = paymentDateRange(c.req.query('startDate'), c.req.query('endDate'));
  if (!dateRange) {
    return c.json({ success: false, error: INVALID_DATE_ERROR }, 400);
  }

  const branchIds = await getStaffBranchIds(c);

  if (branchIds.length === 0) {
    return c.json({
      success: true,
      data: { totalIncome: 0, totalRefund: 0, netIncome: 0, paymentCount: 0 },
    });
  }

  let conditions: SQL[] = [];

  if (branchId) {
    if (!branchIds.includes(branchId.toLowerCase())) {
      return c.json({
        success: true,
        data: { totalIncome: 0, totalRefund: 0, netIncome: 0, paymentCount: 0 },
      });
    }
    conditions.push(eq(payments.branchId, branchId));
  } else {
    conditions.push(
      branchIds.length === 1 ? eq(payments.branchId, branchIds[0]) : inArray(payments.branchId, branchIds)
    );
  }

  const contractId = c.req.query('contractId');
  if (contractId) conditions.push(eq(payments.contractId, contractId));

  conditions.push(...dateRange);

  // Revenue: only payments that were actually received (not open/failed gateway checkouts)
  conditions.push(eq(payments.status, 'COMPLETED'));

  const whereCondition = and(...conditions);

  const [summaryResult] = await db
    .select(PAYMENT_SUMMARY_SELECT)
    .from(payments)
    .where(whereCondition);

  const totalIncome = Number(summaryResult?.totalIncome || 0);
  const totalRefund = Number(summaryResult?.totalRefund || 0);

  return c.json({
    success: true,
    data: {
      totalIncome,
      totalRefund,
      netIncome: totalIncome - totalRefund,
      paymentCount: Number(summaryResult?.count || 0),
    },
  });
});

// -----------------------------------------------------------------------------
// GET /api/payments/export - Export Payments List
// -----------------------------------------------------------------------------

app.get('/export', requireRole('admin', 'manager'), async (c) => {
  const { branchId, startDate, endDate, format = 'csv' } = c.req.query();
  const dateRange = paymentDateRange(startDate, endDate);
  if (!dateRange) {
    return c.json({ success: false, error: INVALID_DATE_ERROR }, 400);
  }

  const branchIds = await getStaffBranchIds(c);

  const auditExport = (count: number) => recordExport(c, 'payments', { branchId, startDate, endDate }, count, branchIds);

  if (branchIds.length === 0 || (branchId && !branchIds.includes(branchId.toLowerCase()))) {
    const result = generateCsv(paymentsColumns, []);
    await auditExport(0);
    return new Response(result.buffer, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="payments.csv"`,
      },
    });
  }

  let conditions: SQL[] = [];

  if (branchId) {
    conditions.push(eq(payments.branchId, branchId));
  } else {
    conditions.push(
      branchIds.length === 1 ? eq(payments.branchId, branchIds[0]) : inArray(payments.branchId, branchIds)
    );
  }

  conditions.push(...dateRange);

  // Export is a record of money received: leave out open/failed gateway checkouts
  conditions.push(eq(payments.status, 'COMPLETED'));

  const result = await db
    .select(PAYMENT_EXPORT_SELECT)
    .from(payments)
    .leftJoin(members, and(eq(payments.memberId, members.id), inArray(members.branchId, branchIds)))
    .where(and(...conditions))
    .orderBy(desc(payments.createdAt))
    .limit(EXPORT_ROW_LIMIT + 1);

  if (result.length > EXPORT_ROW_LIMIT) {
    return c.json({ success: false, error: `資料超過 ${EXPORT_ROW_LIMIT.toLocaleString()} 筆，請縮小篩選範圍後再匯出` }, 413);
  }

  const exportData = new Array(result.length);
  for (let i = 0; i < result.length; i++) {
    const r = result[i]!;
    exportData[i] = {
      receiptNo: r.payment.receiptNo || '',
      memberName: r.member?.fullName || '',
      memberCode: r.member?.memberCode || '',
      amount: parseFloat(r.payment.amount || '0'),
      paymentMethod: translatePaymentMethod(r.payment.paymentMethod),
      paymentDate: r.payment.paymentDate ? localToday(r.payment.paymentDate) : '',
      type: translatePaymentType(r.payment.type),
    };
  }

  const filename = `付款記錄_${localToday()}`;

  if (format === 'xlsx' || format === 'excel') {
    const exportResult = await generateExcel(paymentsColumns, exportData, '付款記錄');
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

  const csvResult = generateCsv(paymentsColumns, exportData);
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

app.get('/:id', async (c) => {
  const id = c.req.param('id');
  const branchIds = await getStaffBranchIds(c);

  const [payment] = await db
    .select(PAYMENT_DETAIL_SELECT)
    .from(payments)
    .leftJoin(members, and(eq(payments.memberId, members.id), inArray(members.branchId, branchIds)))
    .leftJoin(contracts, and(eq(payments.contractId, contracts.id), inArray(contracts.branchId, branchIds)))
    .where(eq(payments.id, id))
    .limit(1);

  if (!payment) {
    return c.json({ success: false, error: '付款紀錄不存在' }, 404);
  }

  // Another tenant's payment is reported exactly like a missing one (no 403 oracle)
  if (!payment.payment.branchId || !branchIds.includes(payment.payment.branchId)) {
    return c.json({ success: false, error: '付款紀錄不存在' }, 404);
  }

  return c.json({
    success: true,
    data: {
      ...payment.payment,
      member: payment.member,
      contract: payment.contract,
    },
  });
});

app.post('/', zValidator('json', createPaymentSchema), async (c) => {
  const tenantId = c.get('tenantId')!;
  const user = c.get('user')!;
  const data = c.req.valid('json');
  const isManager = ['admin', 'manager'].includes(user.role);
  if (data.paymentType === 'REFUND' && !isManager) return c.json({ success: false, error: '權限不足' }, 403);


  const branchIds = await getStaffBranchIds(c);
  if (!branchIds.includes(data.branchId.toLowerCase())) {
    return invalidStaffBranch(c);
  }

  const [member] = await db
    .select(MEMBER_ID_SELECT)
    .from(members)
    .where(and(eq(members.id, data.memberId), eq(members.tenantId, tenantId), inArray(members.branchId, branchIds)))
    .limit(1);

  if (!member) {
    return c.json({ success: false, error: '會員不存在' }, 404);
  }

  // contractId is required in schema
  if (!data.contractId) {
    return c.json({ success: false, error: '必須指定合約' }, 400);
  }
  const contractId = data.contractId;

  const contractCondition = and(eq(contracts.id, data.contractId), eq(contracts.tenantId, tenantId));

  // Lock the contract row FOR UPDATE before inserting the payment. The insert's
  // foreign-key check takes FOR KEY SHARE on the contract; locking it only
  // afterwards (in recalculateContractPayment) lets two concurrent payments
  // each hold KEY SHARE and wait for the other's FOR UPDATE -> deadlock.
  const record = async (tx: DbTransaction) => {
    let collectible = 0;
    let lateReason: string | null = null;
    if (data.paymentType === 'REFUND') {
      const [target] = await tx.select({ id: contracts.id }).from(contracts)
        .where(and(contractCondition, eq(contracts.memberId, data.memberId), inArray(contracts.branchId, branchIds))).limit(1);
      if (!target) return null;
      await prepareContractBookings(tx, { tenantId, memberId: data.memberId, contractId });
    }
    const [contract] = await tx
      .select(CONTRACT_TOTAL_AMOUNT_SELECT)
      .from(contracts)
      .where(and(contractCondition, eq(contracts.memberId, data.memberId)))
      .limit(1)
      .for('update');

    if (!contract || !branchIds.includes(contract.branchId)) return null;

    if (data.paymentType === 'INCOME') {
      const instalments = await instalmentsOf(tx, contractId);
      const ended = contract.status === 'EXPIRED' || contract.status === 'CANCELLED';
      if (contract.status !== 'ACTIVE' && !(instalments.length && (ended || contract.status === 'PAUSED'))) {
        return { error: '僅限有效合約收款' };
      }
      if (ended && !isManager) return { error: '合約已結束，限店長以上收款', status: 403 as const };
      collectible = collectibleCents(contract.totalAmount, instalments);
      if (toCents(data.amount) > collectible - toCents(contract.paidAmount)) {
        return { error: OVERPAYMENT_MESSAGE };
      }
      if (instalments.length || data.receivableId) {
        const due = receivableStates(contract, instalments, localToday()).find(row => toCents(row.outstanding) > 0);
        if (!due || due.id !== data.receivableId) return { error: '分期資料已變更或未指定，請重新整理後收最早未收清的一期' };
        if (toCents(data.amount) > toCents(due.outstanding)) return { error: `收款金額不得超過這期未收的 NT$ ${due.outstanding}` };
      }
    } else {
      if (contract.status !== 'ACTIVE') return { error: '僅限有效合約退款' };
      const refund = await checkRefund(tx, contractId, tenantId, data.amount, data.lateReason);
      if (refund.error !== undefined) return { error: refund.error };
      if (refund.full && await hasUnmarkedLesson(tx, contractId)) return { error: UNMARKED_LESSON_ERROR, status: 409 as const };
      lateReason = refund.lateReason;
    }

    const [inserted] = await tx.insert(payments).values({
      contractId,
      memberId: data.memberId,
      branchId: data.branchId,
      amount: String(data.amount),
      paymentMethod: data.paymentMethod,
      paymentDate: paymentTimestamp(data.paymentDate),
      type: data.paymentType,
      status: 'COMPLETED', // staff record money already received
      notes: data.notes,
      createdBy: user.employeeId,
      tenantId,
    }).returning(PAYMENT_RETURNING);

    await logLateRefund(tx, contract, data.amount, lateReason, tenantId, user.employeeId);
    const totals = await recalculateContractPayment(tx, contractId, tenantId);
    if (data.paymentType === 'REFUND' && totals?.paymentStatus === 'REFUNDED') {
      await tx.update(contracts).set({ status: 'CANCELLED' }).where(contractCondition);
      const today = localToday();
      await tx.insert(contractLogs).values({
        contractId, tenantId, branchId: contract.branchId, logType: 'CANCEL', reason: '合約全額退款',
        startDate: today, endDate: today, daysAffected: 0, createdByEmployee: user.employeeId,
      });
      await cancelContractBookings(tx, { tenantId, memberId: data.memberId, contractId });
      await expireMemberIfNoContract(tx, data.memberId);
    }
    if (data.paymentType === 'INCOME' && totals && toCents(totals.paidAmount) > collectible) {
      // The stored balance can lag the ledger on older contracts. Roll back both writes.
      throw new OverpaymentError();
    }
    return inserted;
  };

  try {
    // Only a success is stored, so a retry after a refusal is checked again.
    const save = async () => runIdempotent(c, `staff:${tenantId}:${user.id}`, data, async (tx) => {
      const newPayment = await record(tx);
      if (!newPayment) return c.json({ success: false, error: '合約不存在' }, 404);
      if ('error' in newPayment) return c.json({ success: false, error: newPayment.error }, newPayment.status ?? 400);
      return c.json({ success: true, data: newPayment }, 201);
    });
    return await (data.lateReason ? withAuditReason(data.lateReason, save) : save());
  } catch (error) {
    if (error instanceof OverpaymentError) return c.json({ success: false, error: OVERPAYMENT_MESSAGE }, 400);
    throw error;
  }
});

export default app;
