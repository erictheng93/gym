import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { contracts, memberCredentials } from '../../db/index.js';
import { AUDITED_TABLES } from '../../db/audit-tables.js';
import { cancelFutureGroupBookings, lockGroupBookingSessions } from '../booking.js';
import { lockMemberBookings } from '../booking-reservations.js';
import type { DbTransaction } from '../contract-payment.js';
import { assertUnchanged, conflict, databaseCode, RevertError, type Change } from './core.js';

async function removeCreated(tx: DbTransaction, change: Change) {
  // Lock first: an edit committed between the comparison and the delete would be lost without a conflict.
  await tx.execute(sql`select 1 from ${sql.identifier(change.resourceType)} where id=${change.resourceId} for update`);
  await assertUnchanged({ tx, changes: [change] }, change.resourceType);
  // Deleting would also cascade to, or blank, rows that point here: any of them means the record is in use.
  const links = await tx.execute<{ table: string; column: string }>(sql`
    select c.conrelid::regclass::text as table, a.attname::text as column from pg_constraint c
    join pg_attribute a on a.attrelid=c.conrelid and a.attnum=c.conkey[1]
    where c.contype='f' and cardinality(c.conkey)=1 and c.confrelid=to_regclass(${'public.' + change.resourceType})`);
  for (const link of links) {
    const [used] = await tx.execute(sql`select 1 from ${sql.identifier(link.table)} where ${sql.identifier(link.column)}=${change.resourceId} limit 1`);
    if (used) throw new RevertError(409, '這筆資料已被其他紀錄使用，無法撤回新增，請改用停用或封存',
      [{ resourceType: link.table, resourceId: null, fields: [] }]);
  }
  await tx.execute(sql`delete from ${sql.identifier(change.resourceType)} where id=${change.resourceId}`);
}

async function restoreRow(tx: DbTransaction, change: Change) {
  if (change.action === 'create') return removeCreated(tx, change);
  const table = sql.identifier(change.resourceType);
  const [columns] = await tx.execute<{ fields: string[] }>(sql`
    select array(select attname::text from pg_attribute where attrelid=to_regclass(${'public.' + change.resourceType})
      and attnum>0 and not attisdropped and attgenerated='' and a.old_values ? attname::text order by attnum) as fields
    from audit_logs a where id=${change.id}`);
  if (!columns?.fields.length) conflict(change);
  const fields = sql.join(columns.fields.map(k => sql.identifier(k)), sql`, `);
  const prior = sql.join(columns.fields.map(k => sql`p.${sql.identifier(k)}`), sql`, `);
  const source = sql`audit_logs a cross join lateral jsonb_populate_record(null::${table},a.old_values) p`;
  if (change.action === 'delete') {
    const restored = await tx.execute(sql`insert into ${table} (${fields}) select ${prior} from ${source}
      where a.id=${change.id} and p.id=a.resource_id returning id`);
    if (!restored.length) conflict(change);
    return;
  }
  // Lock first, then compare each changed field in PostgreSQL, preserving numeric and timestamp precision.
  const branch = change.resourceType === 'branches' ? sql`t.id` :
    change.resourceType === 'employee_shifts' ? sql`(select branch_id from employees where id=t.employee_id)` :
      sql`(to_jsonb(t)->>'branch_id')::uuid`;
  const [live] = await tx.execute<{ mismatches: string[]; tenant: string | null; branch: string | null }>(sql`
    select array(select key from jsonb_each(a.new_values) where to_jsonb(t)->key is distinct from value order by key) as mismatches,
      coalesce(to_jsonb(t)->>'tenant_id', b.tenant_id::text) as tenant, ${branch} as branch
    from ${table} t join audit_logs a on a.resource_id=t.id left join branches b on b.id=${branch}
    where a.id=${change.id} for update of t`);
  if (!live) conflict(change);
  // A table scoped through a parent row holds no branch of its own; the caller checks what the revert wrote.
  const scoped = AUDITED_TABLES[change.resourceType]?.scope && change.resourceType !== 'employee_shifts';
  if (!scoped && (live.tenant !== change.tenantId || live.branch !== change.branchId)) conflict(change, ['tenant_id', 'branch_id']);
  if (live.mismatches.length) conflict(change, live.mismatches);
  if (change.resourceType === 'members' && (change.oldValues as { status?: string })?.status === 'ACTIVE') {
    const [active] = await tx.select({ id: contracts.id }).from(contracts)
      .where(and(eq(contracts.memberId, change.resourceId!), eq(contracts.status, 'ACTIVE'))).limit(1);
    if (!active) conflict(change, ['status']);
  }
  await tx.execute(sql`update ${table} t set (${fields})=(select ${prior})
    from ${source} where a.id=${change.id} and t.id=a.resource_id`);
}

/** Writes the old values back, newest change first: re-creates deleted rows, removes created ones. Refuses on any later edit. */
export async function restoreRows(tx: DbTransaction, changes: Change[]) {
  let pending = [...changes].reverse();
  while (pending.length) {
    const deferred: Change[] = [];
    for (const row of pending) {
      try {
        // PostgreSQL can fire a parent's AFTER DELETE before its cascaded children's.
        if (row.action === 'delete') await tx.transaction(inner => restoreRow(inner, row));
        else await restoreRow(tx, row);
      } catch (error) {
        const code = databaseCode(error);
        if (row.action === 'delete' && code === '23503') deferred.push(row);
        else if (code?.startsWith('23') || code === '40P01') conflict(row);
        else throw error;
      }
    }
    if (deferred.length === pending.length) conflict(deferred[0]);
    pending = deferred;
  }
}

export async function restoreGeneric(tx: DbTransaction, changes: Change[], tenantId: string) {
  const expiring = changes.filter(row => row.resourceType === 'members' && (row.oldValues as { status?: string })?.status === 'EXPIRED');
  // Sessions before the member row, as waitlist promotion locks them; the reverse order deadlocks with it.
  for (const row of expiring) {
    await lockMemberBookings(tx, row.resourceId!);
    await lockGroupBookingSessions(tx, { tenantId, memberId: row.resourceId! });
  }
  // A reset link sent to the email being undone dies with it. Credentials before member, the reset-password lock order.
  const emailed = changes.filter(row => row.resourceType === 'members' && row.action === 'update'
    && (row.oldValues as { email?: string | null } | null)?.email !== undefined);
  if (emailed.length) await tx.update(memberCredentials).set({ passwordResetTokenHash: null, passwordResetExpiresAt: null })
    .where(and(inArray(memberCredentials.memberId, emailed.map(row => row.resourceId!)), isNotNull(memberCredentials.passwordResetTokenHash)));
  await restoreRows(tx, changes);
  for (const row of expiring) await cancelFutureGroupBookings(tx, { tenantId, memberId: row.resourceId! });
}
