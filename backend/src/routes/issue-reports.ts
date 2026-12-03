import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { db, issueReports, issueStatusLogs, employees, ISSUE_STATUS } from '../db/index.js';
import { eq, and, inArray } from 'drizzle-orm';
import { requireAuth, requireTenant, requireRole } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';
import { getTenantBranchIds } from '../utils/tenant-cache.js';

// Staff side of member issue reports: move an issue through its statuses and record each step.
const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

app.use('*', requireAuth);
app.use('*', requireTenant);

const updateSchema = z.object({
  status: z.enum(ISSUE_STATUS).optional(),
  assignedTo: z.string().uuid().nullable().optional(),
  resolution: z.string().trim().max(5000).optional(),
});

app.patch('/:id', requireRole('super_admin', 'admin', 'manager'), zValidator('json', updateSchema), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  const data = c.req.valid('json');
  const notFound = () => c.json({ success: false, error: '問題回報不存在' }, 404);

  const branchIds = await getTenantBranchIds(tenantId);
  if (!z.string().uuid().safeParse(id).success || branchIds.length === 0) return notFound();

  if (data.assignedTo) {
    const [emp] = await db.select({ id: employees.id }).from(employees)
      .where(and(eq(employees.id, data.assignedTo), inArray(employees.branchId, branchIds))).limit(1);
    if (!emp) return c.json({ success: false, error: '無效的處理人員' }, 400);
  }

  const now = new Date();
  const updated = await db.transaction(async (tx) => {
    const [before] = await tx.select({ id: issueReports.id, status: issueReports.status }).from(issueReports)
      .where(and(eq(issueReports.id, id), inArray(issueReports.branchId, branchIds))).for('update').limit(1);
    if (!before) return null;
    const statusChanged = data.status !== undefined && data.status !== before.status;
    const [row] = await tx.update(issueReports).set({
      ...(data.status !== undefined ? { status: data.status } : {}),
      ...(data.assignedTo !== undefined ? { assignedTo: data.assignedTo } : {}),
      ...(data.resolution !== undefined ? { resolution: data.resolution } : {}),
      ...(statusChanged && (data.status === 'RESOLVED' || data.status === 'CLOSED') ? { resolvedAt: now } : {}),
      updatedAt: now,
    }).where(eq(issueReports.id, id)).returning({ id: issueReports.id, status: issueReports.status, assignedTo: issueReports.assignedTo, resolution: issueReports.resolution });
    if (statusChanged) {
      await tx.insert(issueStatusLogs).values({
        issueId: id,
        fromStatus: before.status,
        toStatus: data.status!,
        note: data.resolution ?? null,
        changedBy: c.get('user')?.employeeId ?? null,
      });
    }
    return row;
  });

  if (!updated) return notFound();
  return c.json({ success: true, data: updated });
});

export default app;
