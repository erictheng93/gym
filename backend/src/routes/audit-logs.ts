import { ADMIN_ONLY_REVERT, applyRevert, currentRevertState, revertMode, RevertError } from '../services/audit-revert.js';
import { withRevertContext } from '../services/audit-context.js';
import { Hono, type Context } from 'hono';
import { and, eq, inArray, isNull, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { auditLogs, db } from '../db/index.js';
import { AUDITED_TABLES } from '../db/audit-tables.js';
import { requireAuth, requireRole, requireTenant, type AuthVariables, type TenantVariables } from '../middleware/index.js';
import { getStaffBranchIds } from '../middleware/staff-scope.js';
import type { DbTransaction } from '../services/contract-payment.js';

type Env = { Variables: AuthVariables & TenantVariables };
const app = new Hono<Env>();
app.use('*', requireAuth, requireRole('admin', 'manager'), requireTenant);

const shared = Object.keys(AUDITED_TABLES).filter(table => AUDITED_TABLES[table].tenantLevel);
const restricted = ['salary_records', 'performance_reviews', 'promotion_records'];
async function visibleScope(c: Context<Env>) {
  const tenant = eq(auditLogs.tenantId, c.get('tenantId')!);
  if (c.get('user')!.role === 'admin') return tenant;
  return and(tenant, notInArray(auditLogs.resourceType, restricted), or(
    inArray(auditLogs.branchId, await getStaffBranchIds(c)),
    and(isNull(auditLogs.branchId), inArray(auditLogs.resourceType, shared)),
  ))!;
}

// PostgreSQL's transaction-derived operation UUIDs need not have RFC version bits.
const uuid = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
const instant = z.iso.datetime({ offset: true });
const boundary = z.union([z.iso.date(), instant]);
const query = z.object({
  from: boundary.optional(), to: boundary.optional(), actorType: z.enum(['staff', 'member', 'coach', 'system', 'anonymous', 'direct_db']).optional(),
  userId: uuid.optional(), resourceType: z.string().min(1).max(100).optional(), resourceId: uuid.optional(),
  action: z.string().min(1).max(50).optional(), branchId: uuid.optional(), cursor: z.string().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const cursorSchema = z.tuple([instant, uuid]);
function decodeCursor(value: string) {
  try { return cursorSchema.parse(JSON.parse(Buffer.from(value, 'base64url').toString())); }
  catch { return null; }
}

const key = sql`coalesce(${auditLogs.operationId}, ${auditLogs.id})`;
const stamp = sql`coalesce(created_at, timestamptz 'epoch')`;
const actionLabels: Record<string, string> = {
  create: '新增', update: '修改', delete: '刪除', login: '登入', logout: '登出',
  login_failed: '登入失敗', export: '匯出', password_change: '變更密碼', password_reset: '重設密碼', attendance_review: '堂數需人工核對'
};
const typeLabels: Record<string, string> = {
  members: '會員', leads: '名單', payments: '付款', contracts: '合約', users: '帳號',
  employees: '員工', bookings: '預約', branches: '分店', membership_plans: '會籍方案', class_sessions: '課堂', classes: '課程'
};
type Counts = { type: string; action: string; count: number };
type Summary = {
  operationId: string; at: string; legacy: boolean; reverted: boolean;
  actor: { type: string | null; id: string | null; name: string | null }; counts: Counts[]
};

// Filters with fewer matching rows than this start from those rows; broader ones walk the period newest first.
const SPARSE_MATCHES = 5000;

async function summaries(reader: Pick<DbTransaction, 'execute'>, scope: SQL, tenant: string, match: SQL | undefined, page: SQL, limit: number) {
  const [{ n }] = match ? await reader.execute<{ n: number }>(sql`
    select count(*)::int as n from (select 1 from audit_logs where ${scope} and ${match} limit ${SPARSE_MATCHES}) s`) : [{ n: SPARSE_MATCHES }];
  const sparse = n < SPARSE_MATCHES;
  const rows = await reader.execute<Summary>(sql`
    with visible as not materialized (
      select *, ${key} as op from audit_logs where ${scope}
    ), selected as (
      ${match && sparse ? sql`
      select v.op, v.created_at as at from (select distinct op from visible m where ${match}) x
      cross join lateral (
        select f.op, f.created_at from visible f where f.operation_id=x.op or (f.operation_id is null and f.id=x.op)
        order by f.created_at, f.id limit 1
      ) v
      where ${page}` : sql`
      select v.op, v.created_at as at from visible v
      where ${page} and not exists (
        select 1 from (select * from visible e where e.operation_id=v.op offset 0) earlier
        where (earlier.created_at,earlier.id) < (v.created_at,v.id)
      ) ${match ? sql`and (exists (select 1 from (select * from visible m where m.operation_id=v.op offset 0) m where ${match})
        or exists (select 1 from (select * from visible m where m.id=v.op offset 0) m where m.operation_id is null and ${match}))` : sql``}`}
      order by v.created_at desc, v.op desc limit ${limit}
    ), page_rows as materialized (
      select r.* from selected s cross join lateral (
        select *, ${key} as op from (select * from audit_logs a where a.operation_id=s.op offset 0) audit_logs where ${scope}
        union all
        select *, ${key} as op from (select * from audit_logs a where a.id=s.op offset 0) audit_logs where operation_id is null and ${scope}
      ) r
    ), counts as (
      select op, resource_type as type, action, count(*)::int as count
      from page_rows group by op, resource_type, action
    ), first_record as (
      select distinct on (v.op) v.* from page_rows v
      order by v.op, ${stamp}, id
    )
    select s.op as "operationId", to_char(s.at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,
      f.operation_id is null as legacy, exists(select 1 from audit_logs r where r.tenant_id=${tenant}
        and r.reverts_operation_id=s.op) as reverted,
      jsonb_build_object('type',f.actor_type,'id',f.user_id,'name', case f.actor_type
        when 'member' then m.full_name when 'coach' then e.full_name when 'system' then f.metadata->>'source'
        when 'direct_db' then f.metadata->>'db_user' else coalesce(e.full_name,u.email) end) as actor,
      (select jsonb_agg(jsonb_build_object('type',type,'action',action,'count',count) order by type,action)
       from counts where op=s.op) as counts
    from selected s join first_record f using (op)
    left join users u on u.id=f.user_id and u.tenant_id=f.tenant_id and (f.actor_type='staff' or f.actor_type is null)
    left join employees e on e.id=coalesce(f.employee_id, case when f.actor_type='coach' then f.user_id end, u.employee_id)
      and e.tenant_id=f.tenant_id
    left join members m on f.actor_type='member' and m.id=f.user_id and m.tenant_id=f.tenant_id
    order by s.at desc, s.op desc`);
  return rows.map(({ counts, ...operation }) => {
    const resources = new Map<string, number>();
    for (const { type, count } of counts) resources.set(type, (resources.get(type) ?? 0) + count);
    const summary = counts.map(({ type, action, count }) =>
      `${actionLabels[action] ?? action} ${typeLabels[type] ?? type}${count > 1 ? ' ×' + count : ''}`).join('、');
    return { ...operation, summary, resources: Array.from(resources, ([type, count]) => ({ type, count })) };
  });
}

app.get('/', async c => {
  const parsed = query.safeParse(c.req.query());
  if (!parsed.success) return c.json({ error: '查詢條件格式錯誤' }, 400);
  const q = parsed.data;
  const cursor = q.cursor ? decodeCursor(q.cursor) : null;
  if (q.cursor && !cursor) return c.json({ error: '游標格式錯誤' }, 400);
  const filters: SQL[] = [];
  if (q.actorType) filters.push(sql`actor_type=${q.actorType}`);
  if (q.userId) filters.push(sql`user_id=${q.userId}`);
  if (q.resourceType) filters.push(sql`resource_type=${q.resourceType}`);
  if (q.resourceId) filters.push(sql`resource_id=${q.resourceId}`);
  if (q.action) filters.push(sql`action=${q.action}`);
  if (q.branchId) filters.push(sql`branch_id=${q.branchId}`);
  // Date-only end bounds include the whole Taipei calendar day.
  const instantFor = (value: string, end: boolean) => value.length === 10
    ? new Date(Date.parse(value + 'T00:00:00+08:00') + (end ? 86400000 : 0)).toISOString() : value;
  const end = q.to ? instantFor(q.to, true) : new Date().toISOString();
  const start = q.from ? instantFor(q.from, false) : new Date(Date.parse(end) - 30 * 86400000).toISOString();
  const span = Date.parse(end) - Date.parse(start);
  if (span < 0 || span > 92 * 86400000) return c.json({ error: '日期區間須在 92 天內' }, 400);
  const period = and(await visibleScope(c), sql`created_at >= ${start}::timestamptz`,
    // Rows carry the database clock: cutting an open range at this host's "now" hides the newest ones.
    !q.to ? undefined : q.to.length === 10 ? sql`created_at < ${end}::timestamptz` : sql`created_at <= ${end}::timestamptz`)!;
  // Apply the cursor only to candidate rows. Later changes still count in an older operation.
  const position = cursor ? sql`(v.created_at,v.op) < (${cursor[0]}::timestamptz,${cursor[1]}::uuid)` : sql`true`;
  const rows = await db.transaction(async tx => {
    await tx.execute(sql`set local statement_timeout = '5s'`);
    await tx.execute(sql`set local jit = off`); // compiling a large estimated plan costs more than running it
    return summaries(tx, period, c.get('tenantId')!, and(...filters), position, q.limit + 1);
  });
  const data = rows.slice(0, q.limit);
  const last = data.at(-1);
  return c.json({
    data, nextCursor: rows.length > q.limit && last ?
      Buffer.from(JSON.stringify([last.at, last.operationId])).toString('base64url') : null
  });
});

type Change = typeof auditLogs.$inferSelect;
// Older immutable snapshots can predate a table's current redaction policy.
function redactSnapshot(change: Change, manager: boolean): Change {
  const fields = [...(AUDITED_TABLES[change.resourceType]?.redact ?? [])];
  if (manager && change.resourceType === 'employees') fields.push('basic_salary', 'basicSalary');
  if (!fields.length) return change;
  const metadata = change.metadata as { redacted?: string[] } | null;
  const redacted = new Set(metadata?.redacted);
  function clean(value: unknown) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const snapshot = { ...value } as Record<string, unknown>;
    for (const field of fields) {
      if (!Object.hasOwn(snapshot, field)) continue;
      delete snapshot[field];
      redacted.add(field);
    }
    return snapshot;
  }
  const oldValues = clean(change.oldValues), newValues = clean(change.newValues);
  return { ...change, oldValues, newValues, metadata: { ...metadata, redacted: [...redacted] } };
}

async function readOperation(tx: DbTransaction, id: string, tenant: string, scope: SQL, lock: boolean, manager: boolean) {
  const sameOperation = or(eq(auditLogs.operationId, id), and(isNull(auditLogs.operationId), eq(auditLogs.id, id)))!;
  const visible = and(scope, sameOperation)!;
  const [operation] = await summaries(tx, visible, tenant, undefined, sql`true`, 1);
  if (!operation) throw new RevertError(404, '找不到操作紀錄');
  const records = await tx.select().from(auditLogs).where(visible).orderBy(auditLogs.createdAt, sql`ctid`);
  const changes = records.map(row => redactSnapshot(row, manager));
  const [hidden] = await tx.select({ id: auditLogs.id }).from(auditLogs)
    .where(and(sameOperation, sql`(${scope}) is not true`)).limit(1);
  const state = await currentRevertState(tx, changes, tenant, lock);
  const revert = revertMode(changes, { ...operation, partial: !!hidden, ...state, manager });
  return { operation, changes, revert };
}

app.get('/operations/:operationId', async c => {
  const id = c.req.param('operationId');
  if (!uuid.safeParse(id).success) return c.json({ error: '操作編號格式錯誤' }, 400);
  const tenant = c.get('tenantId')!;
  const scope = await visibleScope(c);
  return db.transaction(async tx => {
    const { operation, changes, revert } = await readOperation(tx, id, tenant, scope, false, c.get('user')!.role !== 'admin');
    return c.json({
      operation: { ...operation, ipAddress: changes[0]?.ipAddress }, changes: changes.map(r => ({
        id: r.id, action: r.action, resourceType: r.resourceType,
        resourceId: r.resourceId, oldValues: r.oldValues, newValues: r.newValues,
        redacted: (r.metadata as { redacted?: string[] } | null)?.redacted ?? []
      })), revert
    });
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
});
app.post('/operations/:operationId/revert', async c => {
  const id = c.req.param('operationId');
  const body = z.object({ reason: z.string().trim().min(1).max(500) }).safeParse(await c.req.json().catch(() => null));
  if (!uuid.safeParse(id).success || !body.success) return c.json({ error: '操作編號無效或還原原因未介於 1 至 500 字' }, 400);
  const scope = await visibleScope(c);
  const tenant = c.get('tenantId')!;
  const branches = await getStaffBranchIds(c);
  return withRevertContext(id, body.data.reason, operationId => db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${id.toLowerCase()}, 0))`);
    const { operation, changes, revert } = await readOperation(tx, id, tenant, scope, true, c.get('user')!.role !== 'admin');
    if (operation.reverted) throw new RevertError(409, '這次操作已被還原');
    if (!revert.mode) throw new RevertError(revert.reason === ADMIN_ONLY_REVERT ? 403 : 400, revert.reason!);
    await applyRevert(tx, changes.reverse(), revert.mode, tenant, branches, c.get('user')!.employeeId);
    // Restoring historical ownership or a cascade must not write outside today's scope.
    const produced = await tx.select({
      visible: sql<boolean>`(${scope}) is true and
      (branch_id is null or exists (select 1 from branches b where b.id=audit_logs.branch_id and b.tenant_id=${tenant}))`
    }).from(auditLogs)
      .where(eq(auditLogs.operationId, operationId));
    if (!produced.length || produced.some(row => !row.visible)) throw new RevertError(409, '還原後的資料不在可操作範圍');
    return c.json({ operationId });
  }));
});

app.onError((error, c) => {
  if (error instanceof RevertError) return c.json({ error: error.message, ...(error.status === 409 && { conflicts: error.conflicts }) }, error.status);
  throw error;
});
export default app;
