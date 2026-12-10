import { Hono } from 'hono';
import { and, count, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import { z } from 'zod';
import { branches, db, employees, members, PT_STATUS, ptSessions } from '../db/index.js';
import { requireAuth, requireRole, requireTenant, type AuthVariables, type TenantVariables } from '../middleware/index.js';
import { getStaffBranchIds } from '../middleware/staff-scope.js';
import { cancelPtSession } from '../services/personal-training.js';
import { zValidator } from '../utils/member-validator.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();
app.use('*', requireAuth, requireTenant);

const filters = z.object({
  from: z.iso.date().optional(), to: z.iso.date().optional(),
  coachId: z.uuid().optional(), memberId: z.uuid().optional(), branchId: z.uuid().optional(),
  status: z.enum(PT_STATUS).optional(),
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).refine(q => !q.from || !q.to || q.from <= q.to, '結束日期須在開始日期之後');

app.get('/', zValidator('query', filters), async c => {
  const q = c.req.valid('query');
  const scope = and(eq(ptSessions.tenantId, c.get('tenantId')!), inArray(ptSessions.branchId, await getStaffBranchIds(c)),
    q.branchId ? eq(ptSessions.branchId, q.branchId) : undefined, q.coachId ? eq(ptSessions.coachId, q.coachId) : undefined,
    q.memberId ? eq(ptSessions.memberId, q.memberId) : undefined, q.status ? eq(ptSessions.status, q.status) : undefined,
    q.from ? gte(ptSessions.sessionDate, q.from) : undefined, q.to ? lte(ptSessions.sessionDate, q.to) : undefined);
  const [rows, totals] = await Promise.all([
    db.select({ id: ptSessions.id, sessionDate: ptSessions.sessionDate, startTime: ptSessions.startTime,
      endTime: ptSessions.endTime, status: ptSessions.status, coachName: employees.fullName,
      memberName: members.fullName, branchName: branches.name, cancelReason: ptSessions.cancelReason, attendanceMethod: ptSessions.attendanceMethod })
      .from(ptSessions).innerJoin(employees, eq(employees.id, ptSessions.coachId))
      .innerJoin(members, eq(members.id, ptSessions.memberId)).innerJoin(branches, eq(branches.id, ptSessions.branchId))
      .where(scope).orderBy(desc(ptSessions.sessionDate), ptSessions.startTime, ptSessions.id)
      .limit(q.limit).offset((q.page - 1) * q.limit),
    db.select({ total: count() }).from(ptSessions).where(scope),
  ]);
  const total = totals[0]!.total;
  return c.json({ success: true, data: rows, pagination: { page: q.page, limit: q.limit, total, totalPages: Math.ceil(total / q.limit) } });
});

app.post('/:id/cancel', requireRole('admin', 'manager'), zValidator('param', z.object({ id: z.uuid() })),
  zValidator('json', z.object({ reason: z.string().trim().max(500).optional() })), async c => {
    const { id } = c.req.valid('param');
    const branchIds = await getStaffBranchIds(c);
    const result = await db.transaction(async tx => {
      const [row] = await tx.select({ id: ptSessions.id }).from(ptSessions).where(and(eq(ptSessions.id, id),
        eq(ptSessions.tenantId, c.get('tenantId')!), inArray(ptSessions.branchId, branchIds)));
      if (!row) return { ok: false, status: 404, code: 'NOT_FOUND', error: '找不到教練課預約' } as const;
      return cancelPtSession(tx, id, { by: 'STAFF', reason: c.req.valid('json').reason, enforceDeadline: false });
    });
    if (!result.ok) return c.json({ success: false, error: result.error, code: result.code }, result.status);
    return c.json({ success: true, data: result.session });
  });

export default app;
