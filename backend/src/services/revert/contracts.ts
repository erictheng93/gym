import { and, asc, desc, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import { bookings, checkIns, classSessions, contractLogs, contractReceivables, contracts, couponUsages, employees, members, membershipPlans, payments, ptSessions } from '../../db/index.js';
import { addDays, localToday } from '../../utils/report-dates.js';
import { cancelContractBookings, cancelPausedPt, prepareContractBookings } from '../booking.js';
import { lapsed, pastRefundDeadline } from '../contract-deadline.js';
import { recalculateContractPayment, releaseDraftCoupon } from '../contract-payment.js';
import { instalmentsOf, isTouched, receivableStates } from '../contract-receivables.js';
import { lockContract, resumeContract } from '../contract-resume.js';
import { activateMemberForContract } from '../member-status.js';
import { assertUnchanged, blocked, latestContractLog, netChanges, RevertError, type RevertContext, type RevertFlows } from './core.js';
import { restoreRows } from './rows.js';

type Contract = NonNullable<Awaited<ReturnType<typeof lockContract>>>;
const STATUS_TEXT: Record<string, string> = { DRAFT: '草稿', ACTIVE: '啟用中', PAUSED: '暫停中', EXPIRED: '已到期' };
const money = (amount: unknown) => 'NT$ ' + Number(amount).toLocaleString('en-US');

/** Takes the locks in booking order (bookings, PT, sessions, contract), as cancelling does. */
async function lock({ tx, tenantId, branchIds }: RevertContext, contractId: string) {
  const [owner] = await tx.select({ memberId: contracts.memberId }).from(contracts)
    .where(and(eq(contracts.id, contractId), eq(contracts.tenantId, tenantId), inArray(contracts.branchId, branchIds)));
  if (!owner) throw new RevertError(404, '合約不存在');
  await prepareContractBookings(tx, { tenantId, memberId: owner.memberId, contractId });
  const contract = await lockContract(tx, contractId, tenantId, branchIds);
  if (!contract) throw new RevertError(404, '合約不存在');
  return contract;
}

function writeLog({ tx, tenantId, user, reason }: RevertContext, contract: Pick<Contract, 'id' | 'branchId'>, what: string, dates?: { startDate: string; endDate: string; daysAffected: number }) {
  const today = localToday();
  return tx.insert(contractLogs).values({ contractId: contract.id, tenantId, branchId: contract.branchId, logType: 'REVERT',
    startDate: today, endDate: today, daysAffected: 0, ...dates, reason: `${what}：${reason}`, createdByEmployee: user.employeeId });
}

/** Refuses when anything was logged on the contract after the operation: pauses, extensions, lessons used, transfers. */
/** Whether the expiry job would close the contract if it were ACTIVE. */
async function hasLapsed(tx: RevertContext['tx'], contractId: string) {
  const [row] = await tx.select({ id: contracts.id }).from(contracts).where(and(eq(contracts.id, contractId), lapsed(localToday())));
  return !!row;
}

async function assertLatest({ tx, changes }: RevertContext, contractId: string) {
  const latest = await latestContractLog(tx, contractId);
  if (!changes.some(row => row.resourceType === 'contract_logs' && row.resourceId === latest)) blocked('合約之後又有其他異動，請依目前狀況處理');
}

/** Puts back the member status the operation changed, unless another contract now carries the member. */
async function restoreMemberStatus({ tx, changes }: RevertContext, memberId: string) {
  const change = netChanges(changes, 'members').find(row => row.id === memberId);
  if (!change?.before.status || change.before.status === 'ACTIVE') return;
  const [other] = await tx.select({ id: contracts.id }).from(contracts)
    .where(and(eq(contracts.memberId, memberId), inArray(contracts.status, ['ACTIVE', 'PAUSED']))).limit(1);
  if (other) return;
  await tx.update(members).set({ status: change.before.status as typeof members.$inferSelect.status, updatedAt: new Date() })
    .where(and(eq(members.id, memberId), eq(members.status, 'ACTIVE')));
}

async function voidPayment({ tx, tenantId, branchIds }: RevertContext, id: string, type: 'INCOME' | 'REFUND') {
  const [row] = await tx.update(payments).set({ status: 'VOIDED' }).where(and(eq(payments.id, id), eq(payments.tenantId, tenantId),
    inArray(payments.branchId, branchIds), eq(payments.type, type), eq(payments.status, 'COMPLETED'), isNull(payments.receiptNo)))
    .returning({ amount: payments.amount });
  if (!row) blocked(type === 'INCOME' ? '收款已作廢或已開立收據' : '退款已作廢或已開立單據');
  return row.amount;
}

/** Bookings the operation cancelled whose lesson is still ahead: they stay cancelled, so the front desk needs the list. */
async function lostBookings({ tx, changes }: RevertContext, contractId: string) {
  const cancelled = (table: string, status: string) => netChanges(changes, table).filter(row => row.after[status] === 'CANCELLED').map(row => row.id);
  const [group, pt] = [cancelled('bookings', 'booking_status'), cancelled('pt_sessions', 'status')];
  const started = (day: unknown, time: unknown) => sql`(${day} + ${time}) at time zone 'Asia/Taipei' > now()`;
  const rows = [
    ...group.length ? await tx.select({ date: classSessions.sessionDate, time: classSessions.startTime }).from(bookings)
      .innerJoin(classSessions, eq(classSessions.id, bookings.sessionId)).where(and(inArray(bookings.id, group), eq(bookings.contractId, contractId),
        eq(bookings.bookingStatus, 'CANCELLED'), started(classSessions.sessionDate, classSessions.startTime))) : [],
    ...pt.length ? await tx.select({ date: ptSessions.sessionDate, time: ptSessions.startTime }).from(ptSessions)
      .where(and(inArray(ptSessions.id, pt), eq(ptSessions.contractId, contractId), eq(ptSessions.status, 'CANCELLED'), started(ptSessions.sessionDate, ptSessions.startTime))) : [],
  ].map(row => `${row.date} ${row.time.slice(0, 5)}`).sort();
  return rows.length ? [`當時取消的 ${rows.length} 筆預約不會自動恢復，請重新預約：${rows.slice(0, 10).join('、')}${rows.length > 10 ? ' 等' : ''}`] : [];
}

/** Undoes a cancellation, with or without its refund; also a refund that left the contract running. */
async function undoCancellation(ctx: RevertContext, contractId: string) {
  const { tx, changes, tenantId } = ctx;
  const contract = await lock(ctx, contractId);
  await assertUnchanged(ctx, 'contracts');
  const effects: string[] = [];
  const refund = netChanges(changes, 'payments').find(row => row.created && row.after.type === 'REFUND');
  if (refund) {
    const amount = await voidPayment(ctx, refund.id, 'REFUND');
    effects.push(`作廢退款 ${money(amount)}，只適用於誤登、錢沒有退出去；若已退給會員，請改為重新收款`);
  }
  const before = netChanges(changes, 'contracts').find(row => row.id === contractId)?.before.status as Contract['status'] | undefined;
  const couponReleased = before === 'DRAFT' && netChanges(changes, 'coupon_usages').some(row => row.deleted);
  if (couponReleased && (contract.digitalSignature || contract.contractPdf)) {
    blocked('草稿取消時優惠券已退回，金額與已簽署的文件不符，請重新建立合約');
  }
  if (before) {
    const status = before === 'ACTIVE' && await hasLapsed(tx, contractId) ? 'EXPIRED' : before;
    await tx.update(contracts).set({ status, updatedAt: new Date() }).where(eq(contracts.id, contractId));
    if (status === 'ACTIVE' || status === 'PAUSED') await activateMemberForContract(tx, contract.memberId);
    effects.push(`合約 ${contract.contractNo} 恢復為${STATUS_TEXT[status]}，到期日維持 ${contract.endDate}`, ...await lostBookings(ctx, contractId));
    if (couponReleased) effects.push('原本套用的優惠券已退回，金額為原價，需要時請重新套用');
  }
  if (refund) await recalculateContractPayment(tx, contractId, tenantId);
  await writeLog(ctx, contract, refund ? '還原退款' : '還原終止');
  return { effects };
}

async function undoDraft(ctx: RevertContext) {
  const created = netChanges(ctx.changes, 'contracts').find(row => row.created);
  if (!created) blocked('找不到這次新增的合約');
  const contract = await lock(ctx, created.id);
  if (contract.status !== 'DRAFT') blocked('合約已不是草稿，請改用終止合約');
  const [paid] = await ctx.tx.select({ id: payments.id }).from(payments)
    .where(and(eq(payments.contractId, contract.id), inArray(payments.status, ['PENDING', 'COMPLETED']))).limit(1);
  if (paid) blocked('合約已有收款，請改用終止合約');
  await releaseDraftCoupon(ctx.tx, contract.id, ctx.tenantId);
  await ctx.tx.update(contracts).set({ status: 'CANCELLED', updatedAt: new Date() }).where(eq(contracts.id, contract.id));
  await cancelContractBookings(ctx.tx, { tenantId: ctx.tenantId, memberId: contract.memberId, contractId: contract.id }, '合約已終止');
  await writeLog(ctx, contract, '還原新增合約');
  return { effects: [`合約草稿 ${contract.contractNo} 改為已取消`] };
}

/** Whether the contract was put to use: a booking, a check-in, or money other than `exceptPayment`. */
async function usage({ tx }: RevertContext, contractId: string, exceptPayment?: string) {
  const [booking] = await tx.select({ id: bookings.id }).from(bookings).where(and(eq(bookings.contractId, contractId), ne(bookings.bookingStatus, 'CANCELLED'))).limit(1);
  const [pt] = await tx.select({ id: ptSessions.id }).from(ptSessions).where(and(eq(ptSessions.contractId, contractId), ne(ptSessions.status, 'CANCELLED'))).limit(1);
  if (booking || pt) return '預約或上課紀錄';
  const [visit] = await tx.select({ id: checkIns.id }).from(checkIns).where(eq(checkIns.contractId, contractId)).limit(1);
  if (visit) return '入場紀錄';
  const [paid] = await tx.select({ id: payments.id }).from(payments).where(and(eq(payments.contractId, contractId),
    inArray(payments.status, ['PENDING', 'COMPLETED']), exceptPayment ? ne(payments.id, exceptPayment) : undefined)).limit(1);
  return paid ? '收款紀錄' : null;
}

/** Locks the contract of a schedule, or of the instalment in the path, before anything reads its state. */
async function lockSchedule({ tx, tenantId, branchIds, params }: RevertContext, contractId?: string) {
  if (!contractId) {
    const [row] = await tx.select({ contractId: contractReceivables.contractId }).from(contractReceivables).where(eq(contractReceivables.id, params[0]!));
    contractId = row?.contractId ?? blocked('分期已重新排定，無法還原');
  }
  const contract = await lockContract(tx, contractId, tenantId, branchIds);
  if (!contract) throw new RevertError(404, '合約不存在');
  return { contract, states: receivableStates(contract, await instalmentsOf(tx, contractId), localToday()) };
}

export const contractFlows: RevertFlows = {
  'POST /api/contracts': { run: undoDraft },
  'POST /api/contracts/:id/renew': { run: undoDraft },

  'POST /api/coupons/:id/use': { async run(ctx) {
    const usage = netChanges(ctx.changes, 'coupon_usages').find(row => row.created);
    const total = netChanges(ctx.changes, 'contracts')[0]?.before.total_amount;
    if (!usage || total === undefined) blocked('這筆優惠券紀錄沒有折抵合約金額，無法還原');
    const contract = await lock(ctx, usage.after.contract_id as string);
    if (contract.status !== 'DRAFT' || contract.digitalSignature || contract.contractPdf) blocked('合約已簽名或已啟用，金額不可再變更');
    // A later delivery is invalidated by restoring the original price.
    await assertUnchanged(ctx, 'contracts', ['review_delivered_on']);
    await ctx.tx.delete(couponUsages).where(eq(couponUsages.id, usage.id));
    await ctx.tx.update(contracts).set({ totalAmount: String(total), reviewDeliveredOn: null, updatedAt: new Date() }).where(eq(contracts.id, contract.id));
    await recalculateContractPayment(ctx.tx, contract.id, ctx.tenantId);
    return { effects: [`合約 ${contract.contractNo} 的金額改回 ${money(total)}`, '優惠券的使用次數退回'] };
  } },

  'PATCH /api/contracts/:id': { async run(ctx) {
    const seller = netChanges(ctx.changes, 'contracts')[0]?.before.sales_person_id as string | null | undefined;
    if (seller) {
      const [active] = await ctx.tx.select({ id: employees.id }).from(employees).where(and(eq(employees.id, seller), eq(employees.status, 'ACTIVE')));
      if (!active) blocked('原銷售人員已離職，請重新指定銷售人員');
    }
    await restoreRows(ctx.tx, ctx.changes);
    return { effects: ['合約資料回到修改前的內容', ...seller === undefined ? [] : ['已收款項的佣金歸屬不變']] };
  } },

  'POST /api/contracts/:id/activate': { async run(ctx) {
    const contract = await lock(ctx, ctx.params[0]!);
    await assertUnchanged(ctx, 'contracts');
    const used = await usage(ctx, contract.id);
    if (used) blocked(`合約啟用後已有${used}，請改用終止合約`);
    // A draft takes no payments, so instalments on it could never be collected.
    if ((await instalmentsOf(ctx.tx, contract.id)).length) blocked('合約啟用後已排分期，請先還原排分期，再還原啟用');
    const [log] = await ctx.tx.select({ id: contractLogs.id }).from(contractLogs)
      .where(and(eq(contractLogs.contractId, contract.id), gt(contractLogs.dateCreated, ctx.changes[0]!.createdAt!))).limit(1);
    if (log) blocked('合約啟用後又有其他異動，請改用終止合約');
    await ctx.tx.update(contracts).set({ status: 'DRAFT', updatedAt: new Date() }).where(eq(contracts.id, contract.id));
    await restoreMemberStatus(ctx, contract.memberId);
    await writeLog(ctx, contract, '還原啟用');
    return { effects: [`合約 ${contract.contractNo} 回到草稿`, '會員若因這次啟用才生效，且沒有其他有效合約，會回到原本的狀態'] };
  } },

  'PUT /api/contracts/:id/receivables': { async run(ctx) {
    const { contract, states } = await lockSchedule(ctx, ctx.params[0]!);
    if (states.some(isTouched)) blocked('已有分期收過款或沖銷，不能還原排分期');
    await restoreRows(ctx.tx, ctx.changes);
    const count = (await instalmentsOf(ctx.tx, contract.id)).length;
    // Without instalments an ended contract is neither listed nor collectible, and cannot be scheduled again.
    if (!count && !['ACTIVE', 'PAUSED'].includes(contract.status)) blocked('合約已結束，不能改回未排分期；不再收取的金額請改用沖銷');
    return { effects: [`合約 ${contract.contractNo} ${count ? `回到原本的 ${count} 期` : '改回未排分期'}`] };
  } },
  'PATCH /api/receivables/:id': { async run(ctx) {
    const { contract, states } = await lockSchedule(ctx);
    await restoreRows(ctx.tx, ctx.changes);
    const rows = await instalmentsOf(ctx.tx, contract.id);
    const order = states.filter(state => state.id).map(state => state.id);
    if (rows.some((row, i) => row.id !== order[i] || row.dueDate === rows[i - 1]?.dueDate)) blocked('其他期的到期日已變更，還原後順序會改變');
    return { effects: [`合約 ${contract.contractNo} 這期的到期日改回 ${netChanges(ctx.changes, 'contract_receivables')[0]!.before.due_date as string}`] };
  } },
  'POST /api/receivables/:id/write-off': { async run(ctx) {
    const { contract } = await lockSchedule(ctx);
    await restoreRows(ctx.tx, ctx.changes);
    return { effects: [`合約 ${contract.contractNo} 這期的沖銷取消，金額回到未收`, '之後的收款會重新依到期日先抵較早的一期'] };
  } },

  'POST /api/contracts/:id/pause': { async run(ctx) {
    const contract = await lock(ctx, ctx.params[0]!);
    // Extending a paused contract is fine: only a newer pause makes this one history.
    const [pause] = await ctx.tx.select({ id: contractLogs.id }).from(contractLogs).where(and(eq(contractLogs.contractId, contract.id), eq(contractLogs.logType, 'PAUSE')))
      .orderBy(desc(contractLogs.dateCreated), desc(contractLogs.id)).limit(1);
    if (contract.status !== 'PAUSED' || !ctx.changes.some(row => row.resourceId === pause?.id)) throw new RevertError(400, '合約已恢復或已有新的暫停紀錄');
    const result = await resumeContract(ctx.tx, contract.id, ctx.tenantId, ctx.branchIds, ctx.user.employeeId);
    if (!result.ok) throw new RevertError(result.status, result.error);
    return { effects: [
      `合約 ${contract.contractNo} 從今天起提前恢復，到期日改為 ${result.contract.endDate}`,
      '這不是撤銷暫停：已暫停的天數仍計入展延',
      ...await lostBookings(ctx, contract.id),
    ] };
  } },

  'POST /api/contracts/:id/resume': { async run(ctx) {
    const contract = await lock(ctx, ctx.params[0]!);
    await assertUnchanged(ctx, 'contracts');
    await assertLatest(ctx, contract.id);
    const since = ctx.changes[0]!.createdAt!;
    const [visit] = await ctx.tx.select({ id: checkIns.id }).from(checkIns).where(and(eq(checkIns.contractId, contract.id), gt(checkIns.checkInTime, since))).limit(1);
    const [lesson] = await ctx.tx.select({ id: bookings.id }).from(bookings).where(and(eq(bookings.contractId, contract.id), gt(bookings.attendedAt, since))).limit(1);
    if (visit || lesson) blocked('恢復後會員已入場或上課，無法回到暫停');
    const [pause] = await ctx.tx.select({ endDate: contractLogs.endDate }).from(contractLogs).where(and(eq(contractLogs.contractId, contract.id), eq(contractLogs.logType, 'PAUSE')))
      .orderBy(desc(contractLogs.dateCreated), desc(contractLogs.id)).limit(1);
    if (!pause?.endDate || pause.endDate <= localToday()) blocked('原定的暫停期間已結束，需要時請重新暫停');
    const before = netChanges(ctx.changes, 'contracts')[0]!.before;
    const endDate = (before.end_date as string | undefined) ?? contract.endDate;
    if (endDate >= localToday() && await pastRefundDeadline(ctx.tx, contract.id, localToday())) {
      blocked(`可退費期限已於 ${contract.endDate} 屆滿，還原會讓期限回到 ${endDate}，需要時請重新暫停`);
    }
    await ctx.tx.update(contracts).set({ status: 'PAUSED', endDate, updatedAt: new Date() }).where(eq(contracts.id, contract.id));
    const cancelledPt = await cancelPausedPt(ctx.tx, { tenantId: ctx.tenantId, memberId: contract.memberId, contractId: contract.id, before: pause.endDate });
    await writeLog(ctx, contract, '還原恢復');
    return { effects: [
      `合約 ${contract.contractNo} 回到暫停中（原定至 ${pause.endDate}），到期日改為 ${endDate}`,
      ...cancelledPt.length ? [`暫停期間內的 ${cancelledPt.length} 堂教練課已取消`] : [],
    ] };
  } },

  'POST /api/contracts/:id/extend': { async run(ctx) {
    const contract = await lock(ctx, ctx.params[0]!);
    const days = Number(netChanges(ctx.changes, 'contract_logs')[0]?.after.days_affected);
    if (!days || !['ACTIVE', 'PAUSED'].includes(contract.status)) blocked('合約已不是啟用中或暫停中，無法收回展延');
    const endDate = addDays(contract.endDate, -days);
    const [membership] = await ctx.tx.select({ id: membershipPlans.id }).from(contracts).innerJoin(membershipPlans, eq(membershipPlans.id, contracts.planId))
      .where(and(eq(contracts.id, contract.id), eq(membershipPlans.planType, 'TIME_BASED')));
    // For a class pack the date only limits refunds, so nothing booked after it is lost.
    if (membership && endDate < localToday()) blocked(`收回 ${days} 天後到期日是 ${endDate}，已早於今天，請改用終止合約`);
    const late = membership ? [
      ...await ctx.tx.select({ date: classSessions.sessionDate }).from(bookings).innerJoin(classSessions, eq(classSessions.id, bookings.sessionId))
        .where(and(eq(bookings.contractId, contract.id), ne(bookings.bookingStatus, 'CANCELLED'), gt(classSessions.sessionDate, endDate))),
      ...await ctx.tx.select({ date: ptSessions.sessionDate }).from(ptSessions)
        .where(and(eq(ptSessions.contractId, contract.id), ne(ptSessions.status, 'CANCELLED'), gt(ptSessions.sessionDate, endDate))),
    ].map(row => row.date).sort() : [];
    if (late.length) blocked(`新到期日 ${endDate} 之後還有預約，請先取消：${[...new Set(late)].join('、')}`);
    await ctx.tx.update(contracts).set({ endDate, updatedAt: new Date() }).where(eq(contracts.id, contract.id));
    await writeLog(ctx, contract, `還原展延 ${days} 天`, { startDate: contract.endDate, endDate, daysAffected: -days });
    return { effects: [`合約 ${contract.contractNo} 收回展延 ${days} 天，到期日由 ${contract.endDate} 改為 ${endDate}`] };
  } },

  'POST /api/contracts/:id/cancel': { run: ctx => undoCancellation(ctx, ctx.params[0]!) },

  'POST /api/contracts/:id/transfer': { async run(ctx) {
    const { tx, changes, tenantId } = ctx;
    const created = netChanges(changes, 'contracts').find(row => row.created);
    if (!created) blocked('找不到轉讓產生的合約');
    const ids = [ctx.params[0]!, created.id];
    const owners = await tx.select({ id: contracts.id, memberId: contracts.memberId }).from(contracts)
      .where(and(inArray(contracts.id, ids), eq(contracts.tenantId, tenantId))).orderBy(asc(contracts.memberId));
    await prepareContractBookings(tx, ...owners.map(owner => ({ tenantId, memberId: owner.memberId, contractId: owner.id })));
    await tx.select({ id: contracts.id }).from(contracts).where(inArray(contracts.id, ids)).orderBy(desc(contracts.endDate), contracts.id).for('update');
    const [original, received] = [await lockContract(tx, ids[0]!, tenantId, ctx.branchIds), await lockContract(tx, ids[1]!, tenantId, ctx.branchIds)];
    if (!original || !received) throw new RevertError(404, '合約不存在');
    await assertUnchanged(ctx, 'contracts');
    await assertLatest(ctx, received.id);
    const fee = netChanges(changes, 'payments').find(row => row.created);
    const used = await usage(ctx, received.id, fee?.id);
    if (used) blocked(`受讓人的合約已有${used}，無法還原轉讓`);

    const effects = [];
    if (fee) effects.push(`作廢轉讓手續費 ${money(await voidPayment(ctx, fee.id, 'INCOME'))}；若已收錢，請退還受讓人`);
    await tx.update(contracts).set({ status: 'CANCELLED', updatedAt: new Date() }).where(eq(contracts.id, received.id));
    if (fee) await recalculateContractPayment(tx, received.id, tenantId);
    const status = await hasLapsed(tx, original.id) ? 'EXPIRED' as const : 'ACTIVE' as const;
    await tx.update(contracts).set({ status, updatedAt: new Date() }).where(eq(contracts.id, original.id));
    if (status === 'ACTIVE') await activateMemberForContract(tx, original.memberId);
    await restoreMemberStatus(ctx, received.memberId);
    await writeLog(ctx, original, '還原轉讓');
    await writeLog(ctx, received, '還原轉讓');
    return { effects: [`原合約 ${original.contractNo} 恢復為${STATUS_TEXT[status]}，受讓人的合約 ${received.contractNo} 改為已取消`,
      ...effects, ...await lostBookings(ctx, original.id)] };
  } },

  'POST /api/contracts/:id/review-delivery': { deny: '交付日期是簽約依據，不可還原；需要更正時請重新交付' },
  'POST /api/contracts/:id/signature': { deny: '簽署文件是法律憑證，不可還原；需要更正時請重新簽署' },
  'POST /api/contract-logs': { async run(ctx) {
    await restoreRows(ctx.tx, ctx.changes);
    return { effects: ['刪除手動新增的合約紀錄'] };
  } },
  'SYSTEM cron:contract-expiry': { deny: '合約依到期日自動到期，需要繼續使用時請辦理續約' },

  'POST /api/payments': { async run(ctx) {
    const payment = netChanges(ctx.changes, 'payments').find(row => row.created);
    const contractId = payment?.after.contract_id as string | undefined;
    if (!payment || !contractId) throw new RevertError(400, '找不到這次登錄的款項');
    if (payment.after.type === 'REFUND') return undoCancellation(ctx, contractId);
    if (payment.after.receipt_no) throw new RevertError(400, '已開立收據的收款無法作廢，請改辦退款');
    const contract = await lockContract(ctx.tx, contractId, ctx.tenantId, ctx.branchIds);
    if (!contract) throw new RevertError(404, '合約不存在');
    // Only a fully paid contract may be transferred: voiding the money afterwards would leave a balance nobody owes.
    if (contract.status === 'TRANSFERRED') blocked('合約已轉讓，請先還原轉讓再作廢收款');
    const [refund] = await ctx.tx.select({ id: payments.id }).from(payments)
      .where(and(eq(payments.contractId, contractId), eq(payments.type, 'REFUND'), eq(payments.status, 'COMPLETED'))).limit(1);
    if (refund) throw new RevertError(400, '已有退款紀錄');
    const amount = await voidPayment(ctx, payment.id, 'INCOME');
    const totals = await recalculateContractPayment(ctx.tx, contractId, ctx.tenantId);
    return { effects: [`作廢合約 ${contract.contractNo} 的收款 ${money(amount)}，已付金額改為 ${money(totals!.paidAmount)}`, '合約狀態與預約不變'] };
  } },
};
