import { Hono } from 'hono';
import { and, count, desc, eq, gte, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { branches, contracts, db, employees, members, membershipPlans, PT_STATUS, ptSessions, ptSessionSignatures, tenants } from '../db/index.js';
import { requireAuth, requireRole, requireTenant, type AuthVariables, type TenantVariables } from '../middleware/index.js';
import { getStaffBranchIds } from '../middleware/staff-scope.js';
import { recordAuditEvent } from '../services/audit-context.js';
import { decryptField } from '../services/personal-data.js';
import { cancelPtSessions, ptGroupCount, staffMarkPtAttendance } from '../services/personal-training.js';
import { runPreviewable } from '../services/preview.js';
import { readSystemSettings } from '../services/system-settings.js';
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
  const [rows, totals, [tenant]] = await Promise.all([
    db.select({ id: ptSessions.id, sessionDate: ptSessions.sessionDate, startTime: ptSessions.startTime,
      groupId: ptSessions.groupId, groupSize: ptSessions.groupSize, groupCount: ptGroupCount, planGroupSize: membershipPlans.groupSize,
      endTime: ptSessions.endTime, status: ptSessions.status, coachName: employees.fullName,
      memberName: members.fullName, branchName: branches.name, cancelReason: ptSessions.cancelReason, attendanceMethod: ptSessions.attendanceMethod,
      countDeducted: ptSessions.countDeducted, attendanceCorrected: sql<boolean>`${isNotNull(ptSessions.attendanceCorrectedAt)}`,
      hasSignature: sql<boolean>`${isNotNull(ptSessionSignatures.id)}` })
      .from(ptSessions).innerJoin(employees, eq(employees.id, ptSessions.coachId))
      .innerJoin(contracts, eq(contracts.id, ptSessions.contractId))
      .innerJoin(membershipPlans, eq(membershipPlans.id, contracts.planId))
      .innerJoin(members, eq(members.id, ptSessions.memberId)).innerJoin(branches, eq(branches.id, ptSessions.branchId))
      .leftJoin(ptSessionSignatures, eq(ptSessionSignatures.id, ptSessions.id))
      .where(scope).orderBy(desc(ptSessions.sessionDate), ptSessions.startTime, ptSessions.id)
      .limit(q.limit).offset((q.page - 1) * q.limit),
    db.select({ total: count() }).from(ptSessions).where(scope),
    db.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, c.get('tenantId')!)),
  ]);
  const total = totals[0]!.total;
  const { deductNoShow } = readSystemSettings(tenant!.settings).bookingSettings;
  return c.json({ success: true, data: rows.map(row => ({ ...row, deductNoShow })), pagination: { page: q.page, limit: q.limit, total, totalPages: Math.ceil(total / q.limit) } });
});

app.get('/:id/signature', requireRole('admin', 'manager'), zValidator('param', z.object({ id: z.uuid() })), async c => {
  c.header('Cache-Control', 'private, no-store');
  const [row] = await db.select({ id: ptSessions.id, signature: ptSessionSignatures.signature, signedAt: ptSessionSignatures.signedAt,
    branchId: ptSessions.branchId, memberId: ptSessions.memberId })
    .from(ptSessionSignatures).innerJoin(ptSessions, eq(ptSessions.id, ptSessionSignatures.id))
    .where(and(eq(ptSessions.id, c.req.valid('param').id), eq(ptSessions.tenantId, c.get('tenantId')!), inArray(ptSessions.branchId, await getStaffBranchIds(c))));
  if (!row) return c.json({ success: false, error: '這堂課沒有簽名' }, 404);
  let strokes: unknown;
  try {
    strokes = JSON.parse(decryptField('pt_session_signatures.signature:' + row.id, row.signature));
  } catch {
    console.error('[PT signatures] Cannot decrypt signature', row.id);
    return c.json({ success: false, error: '簽名無法解密，請聯絡系統管理員' }, 500);
  }
  // Recorded before anything is shown: if the record fails, so does the request.
  await db.transaction(tx => recordAuditEvent(tx, { action: 'read', resourceType: 'pt_session_signatures', resourceId: row.id,
    branchId: row.branchId, metadata: { memberId: row.memberId } }));
  return c.json({ success: true, data: { strokes, signedAt: row.signedAt } });
});

const cancelBody = z.object({
  reason: z.string().trim().max(500).optional(),
  following: z.boolean().default(false),
  wholeGroup: z.boolean().default(false),
  preview: z.boolean().default(false),
});

app.post('/:id/cancel', requireRole('admin', 'manager'), zValidator('param', z.object({ id: z.uuid() })),
  zValidator('json', cancelBody), async c => {
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    const branchIds = await getStaffBranchIds(c);
    const result = await runPreviewable(body.preview, tx => cancelPtSessions(tx, id, {
      by: 'STAFF', tenantId: c.get('tenantId')!, branchIds, reason: body.reason, following: body.following, wholeGroup: body.wholeGroup,
    }));
    if (!result.ok) return c.json({ success: false, error: result.error, code: result.code }, result.status);
    return c.json({ success: true, data: { ...result.session, dates: [...new Set(result.sessions.map(s => s.sessionDate))], affected: result.sessions.length } });
  });

const attendanceBody = z.object({ attended: z.boolean(), reason: z.string().trim().min(1, '請填寫補點原因').max(500) });

app.post('/:id/attendance', requireRole('admin', 'manager'), zValidator('param', z.object({ id: z.uuid() })),
  zValidator('json', attendanceBody), async c => {
    const branchIds = await getStaffBranchIds(c);
    const result = await db.transaction(tx => staffMarkPtAttendance(tx, c.req.valid('param').id, {
      ...c.req.valid('json'), tenantId: c.get('tenantId')!, branchIds, employeeId: c.get('user')!.employeeId ?? undefined }));
    if (!result.ok) return c.json({ success: false, error: result.error, code: result.code }, result.status);
    return c.json({ success: true, data: { id: result.session.id, status: result.session.status } });
  });

export default app;
