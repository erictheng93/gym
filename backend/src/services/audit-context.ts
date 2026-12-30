import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db, auditLogs } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';
import { isIP } from 'node:net';
import type { Context, MiddlewareHandler, Next } from 'hono';
import { getClientIp } from '../middleware/client-ip.js';
import type { User } from '../auth/staff-session.js';
import type { MemberInfo } from './member-jwt.js';
import type { CoachInfo } from './coach-jwt.js';

export interface AuditContext {
  operationId: string;
  actorType: 'staff' | 'member' | 'coach' | 'system' | 'anonymous';
  userId?: string;
  employeeId?: string | null;
  tenantId?: string | null;
  ip?: string;
  userAgent?: string;
  method?: string;
  path?: string;
  metadata?: { source?: string; reason?: string };
  revertsOperationId?: string;
}

const storage = new AsyncLocalStorage<{ context: AuditContext; request?: Context }>();

export function auditContext(): AuditContext | undefined {
  const state = storage.getStore();
  if (!state) return;
  const { context, request } = state;
  if (!request) return context;

  if (/^\/api\/member(?:\/|$)/.test(request.req.path)) {
    const member: MemberInfo | null = request.get('member');
    if (member) return { ...context, actorType: 'member', userId: member.id, tenantId: member.tenantId };
  } else if (/^\/api\/coach(?:\/|$)/.test(request.req.path)) {
    const coach: CoachInfo | null = request.get('coach');
    if (coach) return { ...context, actorType: 'coach', userId: coach.id, employeeId: coach.id, tenantId: coach.tenantId };
  } else {
    const user: User | null = request.get('user');
    if (user) return { ...context, actorType: 'staff', userId: user.id, employeeId: user.employeeId, tenantId: user.tenantId };
  }
  return context;
}

async function checkForUnscopedWrites(request: Context, next: Next) {
  // PostgreSQL timestamps retain microseconds, keeping earlier fixtures outside the window.
  const [start] = await db.$client<{ at: string }[]>`select clock_timestamp()::text as at`;
  await next();
  const rows = await db.$client<{ resource_type: string }[]>`
    select distinct resource_type from audit_logs
    where created_at >= ${start.at}::timestamptz and actor_type = 'direct_db'
    order by resource_type
  `;
  if (rows.length) {
    const tables = rows.map(row => row.resource_type).join(', ');
    request.res = request.json({ error: `寫入缺少稽核情境：${tables}` }, 500);
  }
}

export const auditMiddleware: MiddlewareHandler = (request, next) => {
  const ip = getClientIp(request);
  return storage.run({ request, context: {
    operationId: randomUUID(), actorType: 'anonymous', ip: isIP(ip) ? ip : undefined,
    userAgent: request.req.header('user-agent')?.slice(0, 512), method: request.req.method, path: request.req.path,
  } }, process.env.NODE_ENV === 'test' ? () => checkForUnscopedWrites(request, next) : next);
};

export function withRevertContext<T>(id: string, reason: string, fn: (operationId: string) => Promise<T>) {
  const parent = auditContext();
  if (!parent) throw new Error('Missing audit context');
  return storage.run({ context: { ...parent, revertsOperationId: id, metadata: { ...parent.metadata, reason } } },
    () => fn(parent.operationId));
}

/** Runs a write whose reason has no column of its own: the audit log keeps it with the operation. */
export function withAuditReason<T>(reason: string, fn: () => Promise<T>): Promise<T> {
  const state = storage.getStore();
  if (!state) throw new Error('Missing audit context');
  return storage.run({ ...state, context: { ...state.context, metadata: { ...state.context.metadata, reason } } }, fn);
}

export function runAsSystem<T>(source: string, fn: () => Promise<T>, extra?: { revertsOperationId?: string }): Promise<T> {
  const parent = storage.getStore()?.context;
  return storage.run({ context: {
    operationId: parent?.method ? parent.operationId : randomUUID(),
    actorType: 'system', metadata: { source }, ...extra,
    ip: parent?.ip, userAgent: parent?.userAgent, method: parent?.method, path: parent?.path,
  } }, fn);
}

type AuditEvent = {
  action: 'read' | 'login' | 'logout' | 'login_failed' | 'password_change' | 'password_reset' | 'export' | 'import' | 'attendance_review';
  resourceType: string;
  resourceId?: string;
  tenantId?: string | null;
  branchId?: string | null;
  actor?: Pick<AuditContext, 'actorType' | 'userId' | 'employeeId'>;
  category?: string;
  severity?: 'info' | 'warning';
  description?: string;
  metadata?: Record<string, unknown>;
};

export function recordAuditEvent(tx: DbTransaction, { actor, metadata, ...event }: AuditEvent) {
  const context = auditContext();
  const identity = actor ?? context;
  return tx.insert(auditLogs).values({
    ...event, tenantId: event.tenantId === undefined ? context?.tenantId || null : event.tenantId,
    // Account events belong to the account's employee branch, like the users row trigger.
    branchId: event.branchId ?? (event.resourceType === 'users' && event.resourceId
      ? sql`(select e.branch_id from users u join employees e on e.id=u.employee_id where u.id=${event.resourceId})` : null),
    actorType: identity?.actorType ?? 'direct_db', userId: identity?.userId, employeeId: identity?.employeeId,
    operationId: context?.operationId ?? sql`md5(txid_current()::text)::uuid`, revertsOperationId: context?.revertsOperationId,
    ipAddress: context?.ip, userAgent: context?.userAgent, requestMethod: context?.method, requestPath: context?.path,
    severity: event.severity ?? (context ? 'info' : 'warning'),
    metadata: context ? { ...context.metadata, ...metadata }
      : sql`${JSON.stringify(metadata ?? {})}::jsonb || jsonb_build_object('db_user', session_user)`,
  });
}

type LoginTarget = { id: string; tenantId: string | null; branchId?: string | null; employeeId?: string | null };
type LoginResource = 'users' | 'members' | 'employees';
/** Set by a login route so that auditLoginFailure can record whose sign-in failed. */
export type LoginAuditVariables = { auditLoginTarget?: LoginTarget };

async function writeAuthenticationEvent(event: AuditEvent) {
  try {
    await db.transaction(tx => recordAuditEvent(tx, event));
  } catch {
    // Database errors can contain SQL parameters. Log only safe correlation fields.
    console.error('Authentication audit write failed', { action: event.action, operationId: auditContext()?.operationId });
  }
}

export function auditLoginFailure(resourceType: LoginResource): MiddlewareHandler<{ Variables: LoginAuditVariables }> {
  return async (c, next) => {
    await next();
    if (![401, 403, 423].includes(c.res.status)) return;
    const target = c.get('auditLoginTarget');
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const identifier = body?.email ?? body?.account ?? body?.identifier;
    await recordLoginFailure(resourceType,identifier,target);
  };
}

export async function recordLoginFailure(resourceType: LoginResource, identifier: unknown, target?: LoginTarget) {
  const emailHash = typeof identifier === 'string' && identifier.includes('@')
    ? createHash('sha256').update(identifier.trim().toLowerCase()).digest('hex').slice(0, 8) : undefined;
  await writeAuthenticationEvent({ action: 'login_failed', resourceType, resourceId: target?.id,
    tenantId: target?.tenantId ?? null, branchId: target?.branchId, actor: { actorType: 'anonymous' },
    severity: 'warning', metadata: { emailHash } });
}

export function recordAuthentication(action: 'login' | 'logout', resourceType: LoginResource, target: LoginTarget) {
  const actorType = resourceType === 'users' ? 'staff' : resourceType === 'employees' ? 'coach' : 'member';
  return writeAuthenticationEvent({ action, resourceType, resourceId: target.id,
    tenantId: target.tenantId || null, branchId: target.branchId,
    actor: { actorType, userId: target.id, employeeId: actorType === 'coach' ? target.id : target.employeeId } });
}

export function recordExport(c: Context, resourceType: string, filters: Record<string, unknown> & { branchId?: string },
  count: number, allowedBranches: string[]) {
  const requested = filters.branchId?.toLowerCase();
  const scope = requested ? allowedBranches.filter(id => id === requested) : allowedBranches;
  return db.transaction(tx => recordAuditEvent(tx, { action: 'export', resourceType, tenantId: c.get('tenantId'),
    branchId: scope.length === 1 ? scope[0] : null, metadata: { filters, count } }));
}
