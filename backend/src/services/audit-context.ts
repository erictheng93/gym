import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { Context, MiddlewareHandler } from 'hono';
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
  metadata?: { source: string };
  revertsOperationId?: string;
}

const storage = new AsyncLocalStorage<{ context: AuditContext; request?: Context }>();

export function auditContext(): AuditContext | undefined {
  const state = storage.getStore();
  if (!state) return;
  const { context, request } = state;
  if (!request) return context;

  if (request.req.path.startsWith('/api/member/')) {
    const member: MemberInfo | null = request.get('member');
    if (member) return { ...context, actorType: 'member', userId: member.id, tenantId: member.tenantId };
  } else if (request.req.path.startsWith('/api/coach/')) {
    const coach: CoachInfo | null = request.get('coach');
    if (coach) return { ...context, actorType: 'coach', userId: coach.id, tenantId: coach.tenantId };
  } else {
    const user: User | null = request.get('user');
    if (user) return { ...context, actorType: 'staff', userId: user.id, employeeId: user.employeeId, tenantId: user.tenantId };
  }
  return context;
}

export const auditMiddleware: MiddlewareHandler = (request, next) => {
  const ip = getClientIp(request);
  return storage.run({ request, context: {
    operationId: randomUUID(), actorType: 'anonymous', ip: isIP(ip) ? ip : undefined,
    userAgent: request.req.header('user-agent'), method: request.req.method, path: request.req.path,
  } }, next);
};

export function runAsSystem<T>(source: string, fn: () => Promise<T>, extra?: { revertsOperationId?: string }): Promise<T> {
  const parent = storage.getStore()?.context;
  return storage.run({ context: {
    operationId: parent?.method ? parent.operationId : randomUUID(),
    actorType: 'system', metadata: { source }, ...extra,
    ip: parent?.ip, userAgent: parent?.userAgent, method: parent?.method, path: parent?.path,
  } }, fn);
}
