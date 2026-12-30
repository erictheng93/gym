import { performRevert, previewRevert } from '../services/audit-revert.js';
import { RevertError } from '../services/revert/core.js';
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
  userId: uuid.optional(), employeeId: uuid.optional(), resourceType: z.string().min(1).max(100).optional(), resourceId: uuid.optional(),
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
type Counts = { type: string; action: string; count: number };
type Summary = {
  operationId: string; at: string; legacy: boolean; reverted: boolean; revertedBy: string | null;
  revertsOperationId: string | null; reason: string | null; subject: string | null;
  actor: { type: string | null; id: string | null; name: string | null }; counts: Counts[]
};

// Who or what the first change (f), a log row only when nothing else changed, is about. Updates only hold changed fields, so fall back to the live row.
const snapshot = (field: string) => sql`coalesce(f.new_values->>${field}::text, f.old_values->>${field}::text)`;
const subject = sql`coalesce(${snapshot('full_name')}, ${snapshot('name')}, ${snapshot('title')}, case f.resource_type
    when 'members' then (select full_name from members where id=f.resource_id and tenant_id=f.tenant_id)
    when 'leads' then (select full_name from leads where id=f.resource_id)
    when 'employees' then (select full_name from employees where id=f.resource_id)
    when 'users' then (select coalesce(n.full_name, a.email) from users a left join employees n on n.id=a.employee_id where a.id=f.resource_id)
    when 'branches' then (select name from branches where id=f.resource_id)
    when 'classes' then (select name from classes where id=f.resource_id)
    when 'membership_plans' then (select name from membership_plans where id=f.resource_id)
    when 'coupons' then (select name from coupons where id=f.resource_id)
    when 'campaigns' then (select name from campaigns where id=f.resource_id)
    when 'shift_schedules' then (select name from shift_schedules where id=f.resource_id)
    when 'legacy_contract_documents' then (select p.full_name from legacy_contract_documents d
      join members p on p.id=d.member_id and p.tenant_id=d.tenant_id where d.id=f.resource_id and d.tenant_id=f.tenant_id)
    when 'contracts' then (select p.full_name || '（' || t.contract_no || '）' from contracts t join members p on p.id=t.member_id
      where t.id=f.resource_id and t.tenant_id=f.tenant_id)
    when 'contract_receivables' then (select p.full_name || '（' || t.contract_no || '）' from contracts t join members p on p.id=t.member_id
      where t.id=coalesce(public.audit_context_uuid(${snapshot('contract_id')}), (select contract_id from contract_receivables where id=f.resource_id)) and t.tenant_id=f.tenant_id)
    when 'payments' then (select p.full_name from payments t join members p on p.id=t.member_id where t.id=f.resource_id and t.tenant_id=f.tenant_id)
    when 'ledger_entries' then coalesce(${snapshot('description')}, (select description from ledger_entries where id=f.resource_id and tenant_id=f.tenant_id))
    when 'bookings' then (select p.full_name from bookings t join members p on p.id=t.member_id where t.id=f.resource_id)
    when 'pt_sessions' then (select p.full_name from pt_sessions t join members p on p.id=t.member_id where t.id=f.resource_id and t.tenant_id=f.tenant_id)
    when 'pt_session_signatures' then (select p.full_name from pt_sessions t join members p on p.id=t.member_id where t.id=f.resource_id and t.tenant_id=f.tenant_id)
    when 'class_sessions' then (select k.name from class_sessions t join classes k on k.id=t.class_id where t.id=f.resource_id)
    when 'salary_records' then (select n.full_name from salary_records t join employees n on n.id=t.employee_id where t.id=f.resource_id and t.tenant_id=f.tenant_id)
    when 'leave_requests' then (select n.full_name from leave_requests t join employees n on n.id=t.employee_id where t.id=f.resource_id)
  end,
  (select full_name from members where id=public.audit_context_uuid(${snapshot('member_id')}) and tenant_id=f.tenant_id),
  (select full_name from employees where id=public.audit_context_uuid(${snapshot('employee_id')}) and tenant_id=f.tenant_id))`;

// Every visible change of one operation. `offset 0` keeps the scope out of the lookup: with it inside, missing or stale
// statistics make PostgreSQL walk the whole period once per operation instead of using the operation index.
const changesOf = (op: SQL, scope: SQL) => sql`(
        select *, ${key} as op from (select * from audit_logs a where a.operation_id=${op} offset 0) audit_logs where ${scope}
        union all
        select *, ${key} as op from (select * from audit_logs a where a.id=${op} offset 0) audit_logs where operation_id is null and ${scope}
      )`;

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
        select f.op, f.created_at from ${changesOf(sql`x.op`, scope)} f
        order by f.created_at, f.id limit 1
      ) v
      where ${page}` : sql`
      select v.op, v.created_at as at from visible v
      where ${page} and not exists (
        select 1 from ${changesOf(sql`v.op`, scope)} earlier
        where (earlier.created_at,earlier.id) < (v.created_at,v.id)
      ) ${match ? sql`and exists (select 1 from ${changesOf(sql`v.op`, scope)} m where ${match})` : sql``}`}
      order by v.created_at desc, v.op desc limit ${limit}
    ), page_rows as materialized (
      select r.* from selected s cross join lateral ${changesOf(sql`s.op`, scope)} r
    ), counts as (
      select op, resource_type as type, action, count(*)::int as count
      from page_rows group by op, resource_type, action
    ), first_record as (
      select distinct on (v.op) v.* from page_rows v
      order by v.op, v.resource_type like '%\\_logs', ${stamp}, id
    )
    select s.op as "operationId", to_char(s.at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,
      f.operation_id is null as legacy, undo.op is not null as reverted, undo.op as "revertedBy",
      f.reverts_operation_id as "revertsOperationId", f.metadata->>'reason' as reason,
      ${subject} || case when (select count(distinct resource_id) from page_rows where op=s.op and resource_type=f.resource_type) > 1
        then ' 等' else '' end as subject,
      jsonb_build_object('type',f.actor_type,'id',f.user_id,'name', case f.actor_type
        when 'member' then m.full_name when 'coach' then e.full_name when 'system' then f.metadata->>'source'
        when 'direct_db' then f.metadata->>'db_user' else coalesce(e.full_name,u.email) end) as actor,
      (select jsonb_agg(jsonb_build_object('type',type,'action',action,'count',count) order by type,action)
       from counts where op=s.op) as counts
    from selected s join first_record f using (op)
    left join lateral (select r.operation_id as op from audit_logs r where r.tenant_id=${tenant}
      and r.reverts_operation_id=s.op limit 1) undo on true
    left join users u on u.id=f.user_id and u.tenant_id=f.tenant_id and (f.actor_type='staff' or f.actor_type is null)
    left join employees e on e.id=coalesce(f.employee_id, case when f.actor_type='coach' then f.user_id end, u.employee_id)
      and e.tenant_id=f.tenant_id
    left join members m on f.actor_type='member' and m.id=f.user_id and m.tenant_id=f.tenant_id
    order by s.at desc, s.op desc`);
  return rows.map(({ counts, ...operation }) => {
    const resources = new Map<string, number>();
    for (const { type, count } of counts) resources.set(type, (resources.get(type) ?? 0) + count);
    return { ...operation, counts, resources: Array.from(resources, ([type, count]) => ({ type, count })) };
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
  // Coach tokens carry the employee as the actor itself.
  if (q.employeeId) filters.push(sql`(employee_id=${q.employeeId} or (actor_type='coach' and user_id=${q.employeeId}))`);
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

async function readOperation(tx: DbTransaction, c: Context<Env>, id: string, scope: SQL, reason: string) {
  const tenantId = c.get('tenantId')!;
  const user = c.get('user')!;
  const sameOperation = or(eq(auditLogs.operationId, id), and(isNull(auditLogs.operationId), eq(auditLogs.id, id)))!;
  const visible = and(scope, sameOperation)!;
  const [operation] = await summaries(tx, visible, tenantId, undefined, sql`true`, 1);
  if (!operation) throw new RevertError(404, '找不到操作紀錄');
  const changes = await tx.select().from(auditLogs).where(visible).orderBy(auditLogs.createdAt, sql`ctid`);
  const redacted = changes.map(row => redactSnapshot(row, user.role !== 'admin'));
  const [hidden] = await tx.select({ id: auditLogs.id }).from(auditLogs)
    .where(and(sameOperation, sql`(${scope}) is not true`)).limit(1);
  return { changes, redacted, operation: { ...operation, partial: !!hidden }, tenantId, user, reason, branchIds: await getStaffBranchIds(c) };
}

app.get('/operations/:operationId', async c => {
  const id = c.req.param('operationId');
  if (!uuid.safeParse(id).success) return c.json({ error: '操作編號格式錯誤' }, 400);
  const scope = await visibleScope(c);
  const input = await db.transaction(tx => readOperation(tx, c, id, scope, '預覽'), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  const revert = await withRevertContext(id, input.reason, operationId => previewRevert(input, scope, operationId));
  const { operation: { partial: _, ...operation }, redacted } = input;
  return c.json({
    operation: { ...operation, ipAddress: redacted[0]?.ipAddress }, changes: redacted.map(r => ({
      id: r.id, action: r.action, resourceType: r.resourceType,
      resourceId: r.resourceId, oldValues: r.oldValues, newValues: r.newValues,
      redacted: (r.metadata as { redacted?: string[] } | null)?.redacted ?? []
    })), revert
  });
});
app.post('/operations/:operationId/revert', async c => {
  const id = c.req.param('operationId');
  const body = z.object({ reason: z.string().trim().min(1).max(500) }).safeParse(await c.req.json().catch(() => null));
  if (!uuid.safeParse(id).success || !body.success) return c.json({ error: '操作編號無效或還原原因未介於 1 至 500 字' }, 400);
  const scope = await visibleScope(c);
  return withRevertContext(id, body.data.reason, async operationId => {
    const { effects, after } = await db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${id.toLowerCase()}, 0))`);
      return performRevert(tx, await readOperation(tx, c, id, scope, body.data.reason), scope, operationId);
    });
    // The revert is committed: a mail or cache failure must not report it as failed.
    await after?.().catch(error => console.error('Revert follow-up failed', { operationId, error: (error as Error).message }));
    return c.json({ operationId, effects });
  });
});

app.onError((error, c) => {
  if (error instanceof RevertError) return c.json({ error: error.message, ...(error.status === 409 && { conflicts: error.conflicts }) }, error.status);
  throw error;
});
export default app;
