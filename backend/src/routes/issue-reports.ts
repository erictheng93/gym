import { getStaffBranchIds } from '../middleware/staff-scope.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, issueReports, issueStatusLogs, employees, jobTitles, members, branches, notifications, ISSUE_STATUS } from '../db/index.js';
import { eq, and, inArray, asc, desc, count } from 'drizzle-orm';
import { requireAuth, requireTenant, requireRole } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';
import { pushService } from '../services/push.js';
import { isCoachJobTitle } from '../services/coach-jwt.js';

// Staff side of member issue reports (decision 26): list, read, move through statuses, assign and reply.
const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

app.use('*', requireAuth);
app.use('*', requireTenant);
app.use('*', requireRole('admin', 'manager'));

type IssueStatus = typeof ISSUE_STATUS[number];
const STATUS_LABELS: Record<IssueStatus, string> = { SUBMITTED: '已提交', IN_PROGRESS: '處理中', RESOLVED: '已解決', CLOSED: '已關閉' };
const NEXT_STATUSES: Record<IssueStatus, IssueStatus[]> = {
  SUBMITTED: ['IN_PROGRESS', 'RESOLVED', 'CLOSED'],
  IN_PROGRESS: ['RESOLVED', 'CLOSED'],
  RESOLVED: ['IN_PROGRESS', 'CLOSED'],
  CLOSED: [],
};

const listSchema = z.object({
  status: z.enum(ISSUE_STATUS).optional(),
  branchId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const updateSchema = z.object({
  status: z.enum(ISSUE_STATUS).optional(),
  assignedTo: z.string().uuid().nullable().optional(),
  resolution: z.string().trim().max(5000).optional(),
  reply: z.string().trim().min(1).max(2000).optional(),
});

const ISSUE_SELECT = {
  id: issueReports.id, type: issueReports.type, title: issueReports.title, status: issueReports.status, createdAt: issueReports.createdAt,
  memberId: members.id, memberName: members.fullName, memberCode: members.memberCode,
  branchId: branches.id, branchName: branches.name, assignedTo: issueReports.assignedTo, assignedToName: employees.fullName,
  content: issueReports.content, attachments: issueReports.attachments, resolution: issueReports.resolution,
  resolvedAt: issueReports.resolvedAt, updatedAt: issueReports.updatedAt,
};

type Joined = { memberId: string | null; memberName: string | null; memberCode: string | null; branchId: string | null; branchName: string | null;
  assignedTo: string | null; assignedToName: string | null };
const shape = <T extends Joined>({ memberId, memberName, memberCode, branchId, branchName, assignedTo, assignedToName, ...rest }: T) => ({
  ...rest,
  member: { id: memberId, fullName: memberName, memberCode },
  branch: { id: branchId, name: branchName },
  assignedTo: assignedTo ? { id: assignedTo, name: assignedToName } : null,
});

const fromIssues = () => db.select(ISSUE_SELECT).from(issueReports)
  .leftJoin(members, eq(members.id, issueReports.memberId))
  .leftJoin(branches, eq(branches.id, issueReports.branchId))
  .leftJoin(employees, eq(employees.id, issueReports.assignedTo));

app.get('/', zValidator('query', listSchema), async (c) => {
  const q = c.req.valid('query');
  const branchIds = await getStaffBranchIds(c);
  const where = and(inArray(issueReports.branchId, branchIds),
    q.status ? eq(issueReports.status, q.status) : undefined, q.branchId ? eq(issueReports.branchId, q.branchId) : undefined);
  const [[{ total }], rows] = branchIds.length === 0 ? [[{ total: 0 }], []] : await Promise.all([
    db.select({ total: count() }).from(issueReports).where(where),
    fromIssues().where(where).orderBy(desc(issueReports.createdAt), desc(issueReports.id)).limit(q.limit).offset((q.page - 1) * q.limit),
  ]);
  return c.json({ success: true, data: rows.map(shape), pagination: { page: q.page, limit: q.limit, total, totalPages: Math.ceil(total / q.limit) } });
});

app.get('/:id', async (c) => {
  const id = c.req.param('id');
  const branchIds = await getStaffBranchIds(c);
  const notFound = () => c.json({ success: false, error: '問題回報不存在' }, 404);
  if (!z.string().uuid().safeParse(id).success || branchIds.length === 0) return notFound();
  const [issue] = await fromIssues().where(and(eq(issueReports.id, id), inArray(issueReports.branchId, branchIds))).limit(1);
  if (!issue) return notFound();
  const history = await db.select({
    id: issueStatusLogs.id, fromStatus: issueStatusLogs.fromStatus, toStatus: issueStatusLogs.toStatus, note: issueStatusLogs.note,
    createdAt: issueStatusLogs.createdAt, handlerId: employees.id, handlerName: employees.fullName,
  }).from(issueStatusLogs).leftJoin(employees, eq(issueStatusLogs.changedBy, employees.id))
    .where(eq(issueStatusLogs.issueId, id)).orderBy(asc(issueStatusLogs.createdAt), asc(issueStatusLogs.id));
  return c.json({ success: true, data: {
    ...shape(issue),
    statusHistory: history.map(({ handlerId, handlerName, ...h }) => ({ ...h, handler: handlerId ? { id: handlerId, name: handlerName } : null })),
  } });
});

app.patch('/:id', zValidator('json', updateSchema), async (c) => {
  const id = c.req.param('id');
  const data = c.req.valid('json');
  const notFound = () => c.json({ success: false, error: '問題回報不存在' }, 404);

  const branchIds = await getStaffBranchIds(c);
  if (!z.string().uuid().safeParse(id).success || branchIds.length === 0) return notFound();

  if (data.assignedTo) {
    const [emp] = await db.select({ title: jobTitles.code }).from(employees)
      .innerJoin(jobTitles, eq(jobTitles.id, employees.jobTitleId))
      .where(and(eq(employees.id, data.assignedTo), inArray(employees.branchId, branchIds), eq(employees.status, 'ACTIVE'))).limit(1);
    if (!emp || isCoachJobTitle(emp.title)) return c.json({ success: false, error: '無效的處理人員' }, 400);
  }

  const now = new Date();
  const result = await db.transaction(async (tx) => {
    const [before] = await tx.select({ id: issueReports.id, status: issueReports.status, memberId: issueReports.memberId }).from(issueReports)
      .where(and(eq(issueReports.id, id), inArray(issueReports.branchId, branchIds))).for('update').limit(1);
    if (!before) return null;
    const statusChanged = data.status !== undefined && data.status !== before.status;
    const current = before.status ?? 'SUBMITTED';
    if (statusChanged && !NEXT_STATUSES[current].includes(data.status!)) {
      return { error: current === 'CLOSED' ? '已關閉的問題回報無法變更狀態'
        : `無法從${STATUS_LABELS[current]}改為${STATUS_LABELS[data.status!]}` } as const;
    }
    const [row] = await tx.update(issueReports).set({
      ...(data.status !== undefined ? { status: data.status } : {}),
      ...(data.assignedTo !== undefined ? { assignedTo: data.assignedTo } : {}),
      ...(data.resolution !== undefined ? { resolution: data.resolution } : {}),
      // Closing a resolved report keeps when it was resolved; reopening clears it.
      ...(statusChanged && (data.status === 'RESOLVED' || (data.status === 'CLOSED' && before.status !== 'RESOLVED')) ? { resolvedAt: now } : {}),
      ...(statusChanged && data.status === 'IN_PROGRESS' ? { resolvedAt: null } : {}),
      updatedAt: now,
    }).where(eq(issueReports.id, id)).returning({ id: issueReports.id, status: issueReports.status, assignedTo: issueReports.assignedTo, resolution: issueReports.resolution });
    if (statusChanged || data.reply) {
      // A reply without a status change is logged as a same-status step so the member's history shows it.
      await tx.insert(issueStatusLogs).values({
        issueId: id,
        fromStatus: before.status,
        toStatus: row!.status!,
        note: data.reply ?? data.resolution ?? null,
        changedBy: c.get('user')?.employeeId ?? null,
      });
    }
    const notice = statusChanged || data.reply
      ? { title: '問題回報有新進度', message: data.reply ?? `狀態已更新為${STATUS_LABELS[row!.status!]}` }
      : null;
    if (notice) {
      await tx.insert(notifications).values({
        tenantId: c.get('tenantId')!, targetMemberId: before.memberId, notificationType: 'issue_updated',
        ...notice, referenceType: 'issue_report', referenceId: id,
      });
    }
    return { row, memberId: before.memberId, notice };
  });

  if (!result) return notFound();
  if ('error' in result) return c.json({ success: false, error: result.error }, 400);
  if (result.notice) {
    try {
      await pushService.sendToMember(result.memberId, { title: result.notice.title, body: result.notice.message, data: { url: `/profile/issues/${id}` } });
    } catch {
      console.error('[Issue reports] Could not deliver member push', id);
    }
  }
  return c.json({ success: true, data: result.row });
});

export default app;
