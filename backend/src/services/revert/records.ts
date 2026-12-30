import { eq } from 'drizzle-orm';
import { leadActivities, ledgerEntries } from '../../db/index.js';
import { staffMayAccess } from '../../middleware/staff-permissions.js';
import { assertUnchanged, blocked, netChanges, RevertError, type RevertContext, type RevertFlows } from './core.js';
import { restoreGeneric, restoreRows } from './rows.js';

// The timeline is history: entries written by the edit stay, and the revert adds its own.
async function restoreLead({ tx, changes, tenantId, user, reason, params: [leadId] }: RevertContext) {
  await restoreGeneric(tx, changes.filter(row => row.resourceType !== 'lead_activities'), tenantId);
  await tx.insert(leadActivities).values({ leadId: leadId!, tenantId, createdBy: user.employeeId, activityType: 'NOTE', content: `還原先前的修改：${reason}` });
}

export const recordFlows: RevertFlows = {
  // Money that was recorded is never deleted: the row stays, voided.
  'POST /api/ledger': { async run(ctx) {
    const created = netChanges(ctx.changes, 'ledger_entries').find(row => row.created);
    if (!created) blocked('找不到這次登錄的收支');
    await ctx.tx.select({ id: ledgerEntries.id }).from(ledgerEntries).where(eq(ledgerEntries.id, created.id)).for('update');
    await assertUnchanged(ctx, 'ledger_entries');
    await ctx.tx.update(ledgerEntries).set({ status: 'VOIDED', voidReason: '由操作紀錄還原', updatedAt: new Date() })
      .where(eq(ledgerEntries.id, created.id));
    return { effects: ['這筆收支改為已作廢，紀錄保留'] };
  } },
  'PATCH /api/ledger/:id': { async run(ctx) {
    const [change] = netChanges(ctx.changes, 'ledger_entries');
    const [entry] = await ctx.tx.select({ status: ledgerEntries.status }).from(ledgerEntries).where(eq(ledgerEntries.id, ctx.params[0]!)).for('update');
    // An edit leaves the status alone, so comparing only what it changed would miss a later confirmation or void.
    if (entry?.status !== (change?.after.status ?? 'PENDING')) blocked('這筆收支之後已確認或作廢，不能還原這次修改');
    await restoreRows(ctx.tx, ctx.changes);
    return { effects: [change?.after.status ? '這筆收支回到待確認，不計入合計' : '這筆收支回到修改前的內容'] };
  } },
  'PATCH /api/leads/:id': { async run(ctx) {
    await restoreLead(ctx);
    return { effects: ['名單回到修改前的內容', '原本自動產生的跟進紀錄保留，另新增一筆還原說明'] };
  } },
  'POST /api/leads/:id/convert': { async run(ctx) {
    const member = ctx.changes.find(row => row.resourceType === 'members');
    if (ctx.user.role !== 'admin' && !await staffMayAccess(ctx.user, 'DELETE', `/api/members/${member?.resourceId}`)) {
      throw new RevertError(403, '還原會刪除轉換出的會員，需有刪除會員的權限');
    }
    await restoreLead(ctx);
    return { effects: ['刪除轉換時建立的會員', '名單回到轉換前的狀態，並新增一筆還原說明'] };
  } },
};
