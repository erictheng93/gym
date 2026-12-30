import { eq, sql, type SQL } from 'drizzle-orm';
import { auditLogs, db } from '../db/index.js';
import type { User } from '../auth/staff-session.js';
import type { DbTransaction } from './contract-payment.js';
import { staffMayAccess } from '../middleware/staff-permissions.js';
import { invalidateTenantBranchesCache } from '../utils/tenant-cache.js';
import { accountFlows } from './revert/accounts.js';
import { bookingFlows } from './revert/bookings.js';
import { contractFlows } from './revert/contracts.js';
import { databaseCode, RevertError, type Change, type RevertFlow, type RevertFlows } from './revert/core.js';
import { hrFlows } from './revert/hr.js';
import { recordFlows } from './revert/records.js';
import { restoreGeneric } from './revert/rows.js';
import { archiveBranchError, lockBranchForUpdate, lockMembershipOwners, otherBranchError } from './branch-memberships.js';

// Records without side effects elsewhere: writing the old values back is a complete revert.
const GENERIC_TABLES = new Set(['members', 'leads', 'lead_activities', 'membership_plans', 'classes', 'class_schedules',
  'coupons', 'coupon_usages', 'campaigns', 'branches', 'shift_schedules', 'employee_shifts', 'revenue_targets', 'kpi_templates',
  'branch_notification_config', 'coach_member_assignments', 'coach_notes', 'lesson_plans', 'teaching_materials', 'coach_availability',
  'coach_time_off', 'class_records', 'class_reviews', 'issue_reports', 'issue_status_logs', 'member_goals', 'member_weekly_targets',
  'body_measurements', 'workout_logs', 'tenants', 'employee_branches', 'member_branches', 'ledger_entries']);
// What a manager may change directly through the routes; a revert of anything else, or of a row shared by all branches, is admin-only.
const MANAGER_REVERT = new Set(['members:update', 'leads:create', 'leads:update', 'leads:delete', 'lead_activities:create', 'lead_activities:delete',
  'membership_plans:update', 'classes:update', 'coupons:update', 'campaigns:update', 'branches:update', 'shift_schedules:create',
  'shift_schedules:update', 'shift_schedules:delete', 'employee_shifts:create', 'employee_shifts:update', 'employee_shifts:delete',
  'coach_member_assignments:create', 'coach_member_assignments:update', 'issue_reports:update', 'issue_status_logs:create', 'ledger_entries:update']);
export const ADMIN_ONLY_REVERT = '此操作需由管理員還原';

const routes = Object.entries({ ...recordFlows, ...contractFlows, ...bookingFlows, ...accountFlows, ...hrFlows } satisfies RevertFlows)
  .map(([route, flow]) => ({ flow, pattern: new RegExp('^' + route.replaceAll(':id', '([0-9a-fA-F-]{36})').replaceAll('*', '([^/]+)') + '$') }));

function findFlow(changes: Change[]): { flow: RevertFlow; params: string[] } | undefined {
  const keys = new Set(changes.map(row => row.actorType === 'system'
    ? 'SYSTEM ' + (row.metadata as { source?: string } | null)?.source : row.requestMethod + ' ' + row.requestPath));
  if (keys.size !== 1) return;
  const [key] = keys;
  for (const { flow, pattern } of routes) {
    const match = pattern.exec(key!);
    if (match) return { flow, params: match.slice(1) };
  }
  return;
}

type Operation = { legacy: boolean; reverted: boolean; partial: boolean };
export type RevertInput = { changes: Change[]; redacted: Change[]; operation: Operation; tenantId: string; branchIds: string[]; user: User; reason: string };

function denial({ redacted, operation }: RevertInput) {
  if (operation.partial) return '含有其他分店或受限資料的變更';
  if (operation.legacy) return '舊格式紀錄無法還原';
  if (operation.reverted) return '這次操作已被還原';
  // Billing and suspension are set by the platform and logged under the gym, whose own admin must not undo them.
  if (redacted.some(row => row.requestPath?.startsWith('/api/admin/tenants')
    || (row.resourceType === 'tenants' && !row.requestPath?.startsWith('/api/tenant/')))) return '平台管理員的操作無法由場館還原';
  if (redacted.some(row => row.revertsOperationId)) return '還原操作無法再次還原';
  if (redacted.some(row => ['read', 'login', 'logout', 'login_failed', 'export'].includes(row.action))) return '這是查核用的紀錄，沒有改動資料，不需要還原';
  if (redacted.some(row => row.action === 'import')) return '整批匯入無法從操作紀錄還原';
  if (redacted.some(row => ['password_change', 'password_reset'].includes(row.action))) return '系統不保存舊密碼，無法還原；需要時請重新設定密碼';
  return;
}

function genericDenial({ redacted, user }: RevertInput) {
  if (redacted.some(row => row.resourceType === 'class_sessions')) return '課堂請從編輯畫面修改，以便檢查預約與名額';
  if (redacted.some(row => !row.resourceId || (row.metadata as { redacted?: string[] } | null)?.redacted?.length)) return '缺少還原所需的原始值';
  if (!redacted.every(row => GENERIC_TABLES.has(row.resourceType) && ['create', 'update', 'delete'].includes(row.action))) return '此操作無法自動還原';
  if (user.role !== 'admin' && redacted.some(row => !row.branchId || !MANAGER_REVERT.has(row.resourceType + ':' + row.action))) return ADMIN_ONLY_REVERT;
  // PATCH /branches/:id keeps these two fields to admins.
  if (user.role !== 'admin' && redacted.some(row => row.resourceType === 'branches' &&
      ['status', 'type'].some(field => field in ((row.oldValues ?? {}) as object)))) return ADMIN_ONLY_REVERT;
  return;
}

/** Undoes the operation inside `tx`. `visible` is the caller's audit scope: nothing outside it may be written. */
export async function performRevert(tx: DbTransaction, input: RevertInput, visible: SQL, operationId: string) {
  const { changes, tenantId, branchIds, user, reason } = input;
  const refuse = (message: string) => {
    throw new RevertError(message === ADMIN_ONLY_REVERT ? 403 : input.operation.reverted ? 409 : 400, message);
  };
  const denied = denial(input);
  if (denied) refuse(denied);
  const found = findFlow(changes);
  if (found && 'deny' in found.flow) refuse(found.flow.deny);
  // Undoing needs the rights of doing: a store manager's module permissions apply here too.
  const { requestMethod, requestPath } = changes[0]!;
  if (user.role !== 'admin' && requestMethod && requestPath && !await staffMayAccess(user, requestMethod, requestPath)) refuse(ADMIN_ONLY_REVERT);
  try {
    let mode: 'generic' | 'flow' = 'generic';
    let effects: string[] = [];
    let after: (() => Promise<unknown>) | undefined;
    if (found && 'run' in found.flow) {
      if (found.flow.adminOnly && user.role !== 'admin') refuse(ADMIN_ONLY_REVERT);
      mode = 'flow';
      ({ effects, after } = await found.flow.run({ tx, changes, tenantId, branchIds, user, reason, params: found.params }));
    } else {
      const generic = genericDenial(input);
      if (generic) refuse(generic);
      await lockMembershipOwners(tx, changes);
      for (const row of changes) {
        const old = row.oldValues as { status?: string; other_branch_id?: string } | null;
        if (row.resourceType === 'branches' && old?.status === 'archived') {
          const current = await lockBranchForUpdate(tx, tenantId, row.resourceId!);
          if (current?.status === 'archived') continue;
          const denied = await archiveBranchError(tx, current);
          if (denied) throw new RevertError(409, denied.error);
        }
        if (row.action === 'delete' && old?.other_branch_id && ['employee_branches', 'member_branches'].includes(row.resourceType)) {
          const error = await otherBranchError(tx, {
            tenantId, mainBranchId: row.branchId!, wanted: [old.other_branch_id], existing: [],
          });
          if (error) throw new RevertError(409, error);
        }
      }
      await restoreGeneric(tx, changes, tenantId);
      if (changes.some(row => row.resourceType === 'branches')) after = async () => invalidateTenantBranchesCache(tenantId);
    }
    // Restoring historical ownership or a cascade must not write outside today's scope.
    const produced = await tx.select({
      visible: sql<boolean>`(${visible}) is true and
      (branch_id is null or exists (select 1 from branches b where b.id=audit_logs.branch_id and b.tenant_id=${tenantId}))`,
    }).from(auditLogs).where(eq(auditLogs.operationId, operationId));
    if (!produced.length || produced.some(row => !row.visible)) throw new RevertError(409, '還原後的資料不在可操作範圍');
    return { mode, effects, after };
  } catch (error) {
    const code = databaseCode(error);
    if (code === '55P03' || code === '40P01') throw new RevertError(409, '相關資料正在處理中，請稍後再試');
    if (code?.startsWith('23')) throw new RevertError(409, '資料已變更或違反資料表限制');
    throw error;
  }
}

class PreviewDone extends Error {}

/** Runs the real revert and rolls it back, so the preview cannot disagree with the result. */
export async function previewRevert(input: RevertInput, visible: SQL, operationId: string) {
  let result: Awaited<ReturnType<typeof performRevert>> | undefined;
  try {
    await db.transaction(async tx => {
      await tx.execute(sql`set local lock_timeout = '2s'`);
      result = await performRevert(tx, input, visible, operationId);
      throw new PreviewDone();
    });
  } catch (error) {
    if (error instanceof RevertError) return { revertible: false, mode: null, reason: error.message, effects: [], conflicts: error.conflicts };
    if (!(error instanceof PreviewDone)) throw error;
  }
  return { revertible: true, mode: result!.mode, reason: null, effects: result!.effects, conflicts: [] };
}
