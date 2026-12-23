import { leadActivities } from '../../db/index.js';
import { staffMayAccess } from '../../middleware/staff-permissions.js';
import { RevertError, type RevertContext, type RevertFlows } from './core.js';
import { restoreGeneric } from './rows.js';

// The timeline is history: entries written by the edit stay, and the revert adds its own.
async function restoreLead({ tx, changes, tenantId, user, reason, params: [leadId] }: RevertContext) {
  await restoreGeneric(tx, changes.filter(row => row.resourceType !== 'lead_activities'), tenantId);
  await tx.insert(leadActivities).values({ leadId: leadId!, tenantId, createdBy: user.employeeId, activityType: 'NOTE', content: `還原先前的修改：${reason}` });
}

export const recordFlows: RevertFlows = {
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
