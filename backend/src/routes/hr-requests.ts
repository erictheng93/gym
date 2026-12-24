import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { zValidator } from '../utils/member-validator.js';
import { sql, type SQL } from 'drizzle-orm';
import type { User } from '../auth/staff-session.js';
import { z } from 'zod';
import { db, LEAVE_STATUS, LEAVE_TYPE } from '../db/index.js';
import { coachAuthMiddleware, requireCoach, type CoachVariables, requireAuth, requireTenant, type AuthVariables, type TenantVariables } from '../middleware/index.js';
import { closedPayrollError, closedPayrollMonth } from '../services/payroll-base.js';
import { attendanceTiming } from '../services/attendance-timing.js';
import { addDays, localToday } from '../utils/report-dates.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables & CoachVariables }>();
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const listQuery = z.object({
  employee_id: uuid.optional(),
  reviewable: z.enum(['true', 'false']).optional(),
  leave_status: z.enum(LEAVE_STATUS).optional(),
  request_status: z.enum(LEAVE_STATUS).optional(),
  /** Approved leave a reviewer can still end early: started, and over for at most 31 days */
  early_return: z.enum(['true']).optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().min(1).max(1000).default(20),
});
const leaveBody = z.object({
  employee_id: uuid, leave_type: z.enum(LEAVE_TYPE), start_date: z.iso.date(), end_date: z.iso.date(),
  reason: z.string().max(2000).nullish(), is_half_day: z.boolean().default(false), half_day_type: z.enum(['AM', 'PM']).nullish(),
}).refine(v => v.start_date >= localToday() && v.end_date >= v.start_date
  && (!v.is_half_day || (v.start_date === v.end_date && !!v.half_day_type)), '請確認請假日期與時段');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/).nullish();
const seconds = (value: string) => (value + ':00').slice(0, 8);
const makeupBody = z.object({
  employee_id: uuid, branch_id: uuid, target_date: z.iso.date(), makeup_type: z.enum(['CHECK_IN', 'CHECK_OUT', 'BOTH']),
  requested_check_in: time, requested_check_out: time, reason: z.string().trim().min(1).max(2000),
}).refine(v => v.target_date < localToday() && (v.makeup_type === 'CHECK_OUT' || !!v.requested_check_in)
  && (v.makeup_type === 'CHECK_IN' || !!v.requested_check_out)
  // An earlier check-out is the next day (overnight shift); only equal times are invalid
  && (v.makeup_type !== 'BOTH' || seconds(v.requested_check_out!) !== seconds(v.requested_check_in!)), '請確認補打卡時間');

const kinds = {
  leave: { requests: 'leave_requests', log: 'leave_approval_logs', fk: 'leave_request_id', status: 'leave_status' },
  makeup: { requests: 'makeup_requests', log: 'makeup_approval_logs', fk: 'makeup_request_id', status: 'request_status' },
} as const;
type Kind = keyof typeof kinds;

export function canReview(user: User, allowOwnLeave = false) {
  return sql`((${allowOwnLeave && user.role === 'manager'} OR e.id IS DISTINCT FROM ${user.employeeId}::uuid) AND
    (${['admin', 'super_admin'].includes(user.role)} OR EXISTS (
      SELECT 1 FROM employees reviewer
      LEFT JOIN job_titles title ON title.id=reviewer.job_title_id AND title.tenant_id=b.tenant_id
      JOIN branches reviewer_branch ON reviewer_branch.id=reviewer.branch_id AND reviewer_branch.tenant_id=b.tenant_id
      WHERE reviewer.id=${user.employeeId} AND (reviewer.tenant_id=b.tenant_id OR reviewer.tenant_id IS NULL) AND reviewer.status='ACTIVE'
        AND reviewer.branch_id=e.branch_id AND
          (${['manager', 'hr'].includes(user.role)} OR title.code='HR' OR
            ((${user.role === 'vice_manager'} OR title.code='AMGR') AND
              coalesce(reviewer.custom_permissions, title.permissions_config) @> '{"hr":{"update":true}}'::jsonb))
    )))`;
}
function visible(user: User) {
  return sql`(e.id = ${user.employeeId} OR ${canReview(user)})`;
}
function reject(status: 400 | 403 | 404 | 409, message: string): never {
  throw new HTTPException(status, { message });
}
app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ success: false, error: error.message }, error.status);
  throw error;
});

async function lockApplicant(tx: Tx, applicant: string, actorId: string | null, tenant: string) {
  if (actorId !== applicant) reject(403, '只能為自己提交申請');
  const [employee] = await tx.execute<{ branch_id: string }>(sql`
    SELECT e.branch_id FROM employees e JOIN branches b ON b.id=e.branch_id
    WHERE e.id=${applicant} AND b.tenant_id=${tenant} FOR NO KEY UPDATE OF e`);
  if (!employee) reject(404, '找不到員工');
  return employee;
}

export async function logAction(tx: Tx, kind: Kind, id: string, actor: string, action: string, status: string, notes?: string | null, previous: string | null = null) {
  const { log, fk } = kinds[kind];
  await tx.execute(sql`INSERT INTO ${sql.identifier(log)}
    (${sql.identifier(fk)}, action_by, action, previous_status, new_status, notes)
    VALUES (${id}, ${actor}, ${action}, ${previous}, ${status}, ${notes ?? null})`);
}

export async function adjustBalance(tx: Tx, employee: string, type: string, year: number, pending: number, used: number, required = false) {
  const [balance] = await tx.execute(sql`SELECT id FROM leave_balances WHERE
    employee_id=${employee} AND leave_type=${type} AND year=${year} FOR UPDATE`);
  if (!balance) {
    if (!required && type === 'ANNUAL') reject(409, `尚未設定 ${year} 年度的特休額度，請洽人資`);
    if (required) reject(409, '找不到請假餘額');
    return false;
  }
  const rows = await tx.execute(sql`UPDATE leave_balances SET pending_days=pending_days+${pending}, used_days=used_days+${used}
    WHERE id=${balance.id} AND pending_days+${pending}>=0 AND used_days+${used}>=0
      AND pending_days+${pending}+used_days+${used}<=total_days+carried_over_days RETURNING id`);
  if (!rows.length) reject(409, '休假餘額不足或與紀錄不符');
  return true;
}

app.post('/leave_requests', requireAuth, requireTenant, zValidator('json', leaveBody), async c => {
  const input = c.req.valid('json');
  const days = input.is_half_day ? 0.5 : (Date.parse(input.end_date) - Date.parse(input.start_date)) / 86400000 + 1;
  if (days > 9999.99) reject(400, '請假天數超出可記錄範圍');
  const row = await db.transaction(async tx => {
    await lockApplicant(tx, input.employee_id, c.get('user')!.employeeId, c.get('tenantId')!);
    const overlap = await tx.execute(sql`SELECT id FROM leave_requests WHERE employee_id=${input.employee_id}
      AND leave_status IN ('PENDING','APPROVED') AND (start_date AT TIME ZONE 'Asia/Taipei')::date<=${input.end_date}::date
      AND (end_date AT TIME ZONE 'Asia/Taipei')::date>=${input.start_date}::date
      AND (NOT ${input.is_half_day} OR NOT coalesce(is_half_day,false) OR half_day_type IS NULL OR half_day_type=${input.half_day_type ?? null}) LIMIT 1`);
    if (overlap.length) reject(409, '請假時段重疊');
    const allocations: { year: number; days: number }[] = [];
    for (let start = input.start_date; start <= input.end_date;) {
      const year = Number(start.slice(0, 4));
      const lastDay = `${year}-12-31`;
      const end = input.end_date < lastDay ? input.end_date : lastDay;
      const portion = input.is_half_day ? 0.5 : (Date.parse(end) - Date.parse(start)) / 86400000 + 1;
      if (await adjustBalance(tx, input.employee_id, input.leave_type, year, portion, 0)) {
        allocations.push({ year, days: portion });
      }
      if (end === input.end_date) break;
      start = `${year + 1}-01-01`;
    }
    const [request] = await tx.execute<{id: string}>(sql`INSERT INTO leave_requests
      (employee_id,leave_type,start_date,end_date,reason,days_requested,is_half_day,half_day_type,leave_status,submitted_at,balance_allocations)
      VALUES (${input.employee_id},${input.leave_type},${input.start_date}::date::timestamp AT TIME ZONE 'Asia/Taipei',
      ${input.end_date}::date::timestamp AT TIME ZONE 'Asia/Taipei',${input.reason ?? null},${days},${input.is_half_day},
      ${input.is_half_day ? input.half_day_type : null},'PENDING',now(),${JSON.stringify(allocations)}::jsonb) RETURNING *`);
    await logAction(tx, 'leave', request!.id, input.employee_id, 'SUBMIT', 'PENDING');
    return request;
  });
  return c.json({ success: true, data: row }, 201);
});

const calendarDays = (start: string, end: string) => Math.max(0, (Date.parse(end) - Date.parse(start)) / 86400000 + 1);

// Decision 111: the leave ends the day before the employee is back; only the days not taken are given back.
app.post('/leave_requests/:id/early-return', requireAuth, requireTenant, zValidator('param', idParam),
  zValidator('json', z.object({ return_date: z.iso.date(), notes: z.string().max(1000).optional() })), async c => {
    const { id } = c.req.valid('param');
    const { return_date: returnDate, notes } = c.req.valid('json');
    const user = c.get('user')!;
    if (!user.employeeId) reject(403, '帳號未連結員工');
    const actor = user.employeeId;
    const row = await db.transaction(async tx => {
      const [request] = await tx.execute<HRRequest>(sql`SELECT r.id, r.employee_id, r.leave_type, r.leave_status AS state, r.balance_allocations,
          ${canReview(user)} AS reviewable, extract(year from r.start_date AT TIME ZONE 'Asia/Taipei')::int AS year,
          (r.start_date AT TIME ZONE 'Asia/Taipei')::date::text AS start_day, (r.end_date AT TIME ZONE 'Asia/Taipei')::date::text AS end_day,
          coalesce(r.days_requested,(r.end_date AT TIME ZONE 'Asia/Taipei')::date-(r.start_date AT TIME ZONE 'Asia/Taipei')::date+1)::float8 AS days
        FROM leave_requests r JOIN employees e ON e.id=r.employee_id JOIN branches b ON b.id=e.branch_id
        WHERE r.id=${id} AND b.tenant_id=${c.get('tenantId')} AND ${visible(user)} FOR NO KEY UPDATE OF e,r`);
      if (!request) reject(404, '找不到申請');
      if (!request.reviewable) reject(403, '權限不足');
      if (request.state !== 'APPROVED') reject(409, '只有已核准的休假可以提早銷假');
      const { start_day: start, end_day: end } = request;
      if (start > localToday()) reject(409, '休假尚未開始，請由員工自行取消');
      if (returnDate < start || returnDate > end) reject(400, `恢復上班日須介於 ${start} 與 ${end} 之間`);
      // Only the months of the days given back change; an earlier month may already be paid.
      const closed = await closedPayrollMonth(tx, request.employee_id, returnDate, end);
      if (closed) reject(409, closedPayrollError(closed));

      const lastDay = addDays(returnDate, -1);
      const taken = calendarDays(start, lastDay);
      const allocations = (request.balance_allocations ?? [{ year: request.year, days: request.days }]).map(({ year, days }) => {
        const from = start > `${year}-01-01` ? start : `${year}-01-01`;
        const to = lastDay < `${year}-12-31` ? lastDay : `${year}-12-31`;
        // Leave from before allocations were recorded was charged to its first year as a whole
        return { year, days: Math.min(days, request.balance_allocations ? calendarDays(from, to) : taken), before: days };
      });
      for (const { year, days, before } of allocations) {
        if (before > days) await adjustBalance(tx, request.employee_id, request.leave_type, year, 0, days - before, request.balance_allocations !== null);
      }
      const kept = JSON.stringify(allocations.filter(row => row.days > 0).map(({ year, days }) => ({ year, days })));
      // Back on the first day: nothing was taken, so the request is cancelled and keeps its dates.
      const [updated] = await tx.execute(taken === 0
        ? sql`UPDATE leave_requests SET leave_status='CANCELLED' WHERE id=${id} RETURNING *`
        : sql`UPDATE leave_requests SET end_date=${lastDay}::date::timestamp AT TIME ZONE 'Asia/Taipei', days_requested=${taken},
            balance_allocations=${request.balance_allocations ? sql`${kept}::jsonb` : sql`NULL`} WHERE id=${id} RETURNING *`);
      await logAction(tx, 'leave', id, actor, 'END_EARLY', taken === 0 ? 'CANCELLED' : 'APPROVED',
        `${returnDate} 恢復上班（原休假至 ${end}）${notes ? `：${notes}` : ''}`, 'APPROVED');
      return updated;
    });
    return c.json({ success: true, data: row });
  });

async function submitMakeup(input: z.infer<typeof makeupBody>, actorId: string | null, tenantId: string) {
  return db.transaction(async tx => {
    const employee = await lockApplicant(tx, input.employee_id, actorId, tenantId);
    if (input.branch_id !== employee.branch_id) reject(400, '分店與員工不符');
    const [request] = await tx.execute<{id: string}>(sql`INSERT INTO makeup_requests
      (employee_id,branch_id,target_date,makeup_type,requested_check_in,requested_check_out,reason,submitted_at)
      VALUES (${input.employee_id},${input.branch_id},${input.target_date},${input.makeup_type},
      ${input.makeup_type === 'CHECK_OUT' ? null : input.requested_check_in},
      ${input.makeup_type === 'CHECK_IN' ? null : input.requested_check_out},${input.reason},now()) RETURNING *`);
    await logAction(tx, 'makeup', request!.id, input.employee_id, 'SUBMIT', 'PENDING');
    return request;
  });
}

app.post('/makeup_requests', requireAuth, requireTenant, zValidator('json', makeupBody), async c => {
  const row = await submitMakeup(c.req.valid('json'), c.get('user')!.employeeId, c.get('tenantId')!);
  return c.json({ success: true, data: row }, 201);
});

app.post('/coach/me/makeup_requests', coachAuthMiddleware, requireCoach, zValidator('json', makeupBody), async c => {
  const coach = c.get('coach')!;
  const row = await submitMakeup(c.req.valid('json'), coach.id, coach.tenantId);
  return c.json({ success: true, data: row }, 201);
});

app.get('/coach/me/makeup_requests', coachAuthMiddleware, requireCoach, async c => {
  const coach = c.get('coach')!;
  const rows = await db.execute(sql`SELECT r.id,r.target_date::text AS target_date,r.request_status FROM makeup_requests r
    JOIN branches b ON b.id=r.branch_id WHERE r.employee_id=${coach.id} AND b.tenant_id=${coach.tenantId}
    ORDER BY r.submitted_at DESC, r.id LIMIT 30`);
  return c.json({ success: true, data: rows });
});

type HRRequest = {
  id: string; employee_id: string; leave_type: string; days: number; year: number; state: string; reviewable: boolean;
  balance_allocations: { year: number; days: number }[] | null;
  start_day: string; end_day: string; target_day: string; branch_id: string; requested_check_in: string | null; requested_check_out: string | null;
};

type Punch = { check_in: string | null; check_out: string | null };

// The punch a make-up request corrects: the latest one of its target day
const punchOf = (employee: SQL, day: SQL) => sql`SELECT id, check_in, check_out FROM attendances WHERE employee_id=${employee}
    AND (coalesce(check_in,check_out) AT TIME ZONE 'Asia/Taipei')::date=${day}
    ORDER BY check_in DESC NULLS LAST LIMIT 1`;

/** The shift a make-up request results in. The review list shows it, approval writes it. */
function makeupShift(request: Pick<HRRequest, 'target_day' | 'requested_check_in' | 'requested_check_out'>, existing?: Punch) {
  const checkIn = request.requested_check_in ? `${request.target_day}T${request.requested_check_in}+08:00` : existing?.check_in ?? null;
  let checkOut = request.requested_check_out ? `${request.target_day}T${request.requested_check_out}+08:00` : existing?.check_out ?? null;
  // To the minute: a recorded punch has seconds, a requested time does not
  const gap = request.requested_check_out && checkIn
    ? Math.floor(Date.parse(checkOut!) / 60000) - Math.floor(Date.parse(checkIn) / 60000) : null;
  if (gap !== null && gap < 0) checkOut = new Date(Date.parse(checkOut!) + 86400000).toISOString();
  const hours = checkIn && checkOut ? (Date.parse(checkOut) - Date.parse(checkIn)) / 3600000 : null;
  return { checkIn, checkOut, gap, hours };
}

async function applyMakeup(tx: Tx, request: HRRequest) {
  const [existing] = await tx.execute<Punch & { id: string }>(sql`${punchOf(sql`${request.employee_id}`, sql`${request.target_day}::date`)} FOR UPDATE`);
  const { checkIn, checkOut, gap, hours } = makeupShift(request, existing);
  if (gap === 0) reject(409, '下班時間不可與上班時間相同');
  if (gap !== null && Date.parse(checkOut!) > Date.now()) reject(409, '下班時間不可晚於現在');
  if (hours !== null && (hours < 0 || hours > 24)) reject(409, '補打卡工時必須介於 0 至 24 小時');
  if (existing) {
    await tx.execute(sql`UPDATE attendances SET check_in=${checkIn},check_out=${checkOut},work_hours=${hours} WHERE id=${existing.id}`);
  } else {
    await tx.execute(sql`INSERT INTO attendances(employee_id,branch_id,check_in,check_out,work_hours)
      VALUES(${request.employee_id},${request.branch_id},${checkIn},${checkOut},${hours})`);
  }
}

for (const kind of ['leave', 'makeup'] as const) {
  const spec = kinds[kind];
  const path = '/' + spec.requests;
  const table = sql.identifier(spec.requests);
  const status = sql.identifier(spec.status);
  const joins = sql`FROM ${table} r JOIN employees e ON e.id=r.employee_id JOIN branches b ON b.id=e.branch_id`;
  app.get(path, requireAuth, requireTenant, zValidator('query', listQuery), async c => {
    const query = c.req.valid('query');
    const user = c.get('user')!;
    const conditions = [sql`b.tenant_id=${c.get('tenantId')}`, query.reviewable === 'true' ? canReview(user, kind === 'leave') : visible(user)];
    if (query.employee_id) conditions.push(sql`e.id=${query.employee_id}`);
    if (query[spec.status]) conditions.push(sql`r.${status}=${query[spec.status]}`);
    if (kind === 'leave' && query.early_return) conditions.push(sql`r.leave_status='APPROVED'
      AND (r.start_date AT TIME ZONE 'Asia/Taipei')::date<=${localToday()}::date
      AND (r.end_date AT TIME ZONE 'Asia/Taipei')::date>=${addDays(localToday(), -31)}::date`);
    const filter = sql.join(conditions, sql` AND `);
    const fields = kind === 'leave' ? sql`, r.days_requested::float8 AS days_requested,
      (r.start_date AT TIME ZONE 'Asia/Taipei')::date::text AS start_date, (r.end_date AT TIME ZONE 'Asia/Taipei')::date::text AS end_date`
      : sql`, r.target_date::text AS target_day, CASE WHEN p.id IS NOT NULL THEN json_build_object('check_in',p.check_in,'check_out',p.check_out) END AS punch`;
    // Once approved, the punch already contains the request
    const punch = kind === 'leave' ? sql``
      : sql`LEFT JOIN LATERAL (${punchOf(sql`r.employee_id`, sql`r.target_date`)}) p ON r.request_status='PENDING'`;
    const [rows, totals] = await Promise.all([
      db.execute(sql`SELECT r.*, r.submitted_at AS date_created, json_build_object('id',e.id,'full_name',e.full_name) AS employee ${fields}
        ${joins} ${punch} WHERE ${filter} ORDER BY r.submitted_at DESC NULLS LAST,r.id LIMIT ${query.limit} OFFSET ${(query.page-1)*query.limit}`),
      db.execute(sql`SELECT count(*)::int AS total ${joins} WHERE ${filter}`),
    ]);
    const data = kind === 'leave' ? rows : rows.map(row => {
      const { target_day, punch: recorded, ...request } = row as unknown as HRRequest & { punch: Punch | null };
      const { checkOut, hours } = makeupShift({ ...request, target_day }, recorded ?? undefined);
      // Approval refuses any other length
      const valid = hours !== null && hours > 0 && hours <= 24;
      return { ...request, work_hours: valid ? Math.round(hours * 100) / 100 : null,
        next_day_check_out: valid && localToday(new Date(checkOut!)) > target_day };
    });
    return c.json({ success: true, data, pagination: { total: totals[0]!.total } });
  });

  app.patch(path + '/:id', requireAuth, requireTenant, zValidator('param', idParam),
    zValidator('json', z.object({ action: z.enum(['APPROVE','REJECT','CANCEL']), notes: z.string().max(2000).optional() })), async c => {
      const { id } = c.req.valid('param');
      const { action, notes } = c.req.valid('json');
      const user = c.get('user')!;
      if (!user.employeeId) reject(403, '帳號未連結員工');
      const actor = user.employeeId;
      const row = await db.transaction(async tx => {
        const fields = kind === 'leave'
          ? sql`r.leave_type, r.balance_allocations, coalesce(r.days_requested,(r.end_date AT TIME ZONE 'Asia/Taipei')::date-(r.start_date AT TIME ZONE 'Asia/Taipei')::date+1)::float8 AS days,
              extract(year from r.start_date AT TIME ZONE 'Asia/Taipei')::int AS year,
              (r.start_date AT TIME ZONE 'Asia/Taipei')::date::text AS start_day, (r.end_date AT TIME ZONE 'Asia/Taipei')::date::text AS end_day`
          : sql`r.branch_id,r.target_date::text AS target_day,r.target_date::text AS start_day,r.target_date::text AS end_day,r.requested_check_in,r.requested_check_out`;
        const [request] = await tx.execute<HRRequest>(sql`SELECT r.id,r.employee_id,r.${status} AS state,${canReview(user, kind === 'leave' && action === 'APPROVE')} AS reviewable,${fields}
          ${joins} WHERE r.id=${id} AND b.tenant_id=${c.get('tenantId')} AND ${visible(user)} FOR NO KEY UPDATE OF e,r`);
        if (!request) reject(404, '找不到申請');
        if (action === 'CANCEL' ? request.employee_id !== actor : !request.reviewable) reject(403, '權限不足');
        const cancelApproved = kind === 'leave' && action === 'CANCEL' && request.state === 'APPROVED';
        if (request.state !== 'PENDING' && !cancelApproved) reject(409, '申請已處理');
        if (cancelApproved && request.start_day <= localToday()) reject(409, '休假已開始，無法自行取消，請洽主管');
        if (action === 'APPROVE' || cancelApproved) {
          const closed = await closedPayrollMonth(tx, request.employee_id, request.start_day, request.end_day);
          if (closed) reject(409, closedPayrollError(closed));
        }
        const next = action === 'APPROVE' ? 'APPROVED' : action === 'CANCEL' ? 'CANCELLED' : 'REJECTED';
        if (kind === 'leave') {
          const allocations = request.balance_allocations ?? [{ year: request.year, days: request.days }];
          for (const { year, days } of allocations) {
            await adjustBalance(tx, request.employee_id, request.leave_type, year, cancelApproved ? 0 : -days, cancelApproved ? -days : action === 'APPROVE' ? days : 0, request.balance_allocations !== null);
          }
        } else if (action === 'APPROVE') {
          await applyMakeup(tx, request);
        }
        const reviewFields = action === 'CANCEL' ? sql`` : sql`, approver_id=${actor}, approved_at=now(), approval_notes=${notes ?? null}`;
        const [updated] = await tx.execute(sql`UPDATE ${table} SET ${status}=${next} ${reviewFields} WHERE id=${id} RETURNING *`);
        await logAction(tx, kind, id, actor, action, next, notes, request.state);
        return updated;
      });
      return c.json({ success: true, data: row });
    });

  app.get('/' + spec.log, requireAuth, requireTenant, async c => {
    const id = uuid.safeParse(c.req.query(spec.fk));
    if (!id.success) reject(400, '申請編號錯誤');
    const rows = await db.execute(sql`SELECT l.*,l.created_at AS date_created,json_build_object('id',a.id,'full_name',a.full_name) AS actor
      ${joins} JOIN ${sql.identifier(spec.log)} l ON l.${sql.identifier(spec.fk)}=r.id JOIN employees a ON a.id=l.action_by
      WHERE r.id=${id.data} AND b.tenant_id=${c.get('tenantId')} AND ${visible(c.get('user')!)} ORDER BY l.created_at,l.id`);
    return c.json({ success: true, data: rows, pagination: { total: rows.length } });
  });
}

app.get('/leave_balances', requireAuth, requireTenant, zValidator('query', z.object({ employee_id: uuid, year: z.coerce.number().int() })), async c => {
  const query = c.req.valid('query');
  const rows = await db.execute(sql`SELECT lb.*,lb.total_days::float8 AS total_days,lb.used_days::float8 AS used_days,
    lb.pending_days::float8 AS pending_days,lb.carried_over_days::float8 AS carried_over_days FROM leave_balances lb
    JOIN employees e ON e.id=lb.employee_id JOIN branches b ON b.id=e.branch_id WHERE e.id=${query.employee_id}
    AND lb.year=${query.year} AND b.tenant_id=${c.get('tenantId')} AND ${visible(c.get('user')!)}`);
  return c.json({ success: true, data: rows, pagination: { total: rows.length } });
});

// Decision 112: HR enters each employee's annual leave by hand. Whoever may review the leave may set it, never their own.
const quotaYear = z.coerce.number().int().refine(year => Math.abs(year - Number(localToday().slice(0, 4))) <= 1, '只能設定去年、今年與明年的額度');
const quotaDays = z.number().min(0).max(365).multipleOf(0.5);

app.get('/leave_balances/annual', requireAuth, requireTenant, zValidator('query', z.object({ year: quotaYear })), async c => {
  const rows = await db.execute(sql`SELECT e.id AS employee_id, e.full_name, e.employee_code, e.hire_date::text AS hire_date, b.name AS branch_name,
      lb.total_days::float8 AS total_days, lb.carried_over_days::float8 AS carried_over_days,
      lb.used_days::float8 AS used_days, lb.pending_days::float8 AS pending_days
    FROM employees e JOIN branches b ON b.id=e.branch_id
    LEFT JOIN leave_balances lb ON lb.employee_id=e.id AND lb.leave_type='ANNUAL' AND lb.year=${c.req.valid('query').year}
    WHERE b.tenant_id=${c.get('tenantId')} AND e.status IS DISTINCT FROM 'RESIGNED' AND ${canReview(c.get('user')!)}
    ORDER BY b.name, e.employee_code, e.id`);
  return c.json({ success: true, data: rows, pagination: { total: rows.length } });
});

app.post('/leave_balances/annual', requireAuth, requireTenant, zValidator('json', z.object({
  employee_id: uuid, year: quotaYear, total_days: quotaDays, carried_over_days: quotaDays,
})), async c => {
  const { employee_id: employee, year, total_days: total, carried_over_days: carried } = c.req.valid('json');
  const row = await db.transaction(async tx => {
    const [target] = await tx.execute(sql`SELECT e.id FROM employees e JOIN branches b ON b.id=e.branch_id
      WHERE e.id=${employee} AND b.tenant_id=${c.get('tenantId')} AND ${canReview(c.get('user')!)}`);
    if (!target) reject(403, '權限不足');
    const [saved] = await tx.execute(sql`INSERT INTO leave_balances AS lb (employee_id, year, leave_type, total_days, carried_over_days)
      VALUES (${employee}, ${year}, 'ANNUAL', ${total}, ${carried})
      ON CONFLICT (employee_id, year, leave_type) DO UPDATE SET total_days=excluded.total_days, carried_over_days=excluded.carried_over_days, updated_at=now()
        WHERE lb.used_days+lb.pending_days<=excluded.total_days+excluded.carried_over_days
      RETURNING employee_id, total_days::float8 AS total_days, carried_over_days::float8 AS carried_over_days,
        used_days::float8 AS used_days, pending_days::float8 AS pending_days`);
    if (!saved) reject(409, '額度不可低於已使用與待審核的天數');
    return saved;
  });
  return c.json({ success: true, data: row });
});

app.get('/hr/attendance-summary', requireAuth, requireTenant, zValidator('query', z.object({ date: z.iso.date(), branch_id: uuid.optional() })), async c => {
  const { date, branch_id } = c.req.valid('query');
  const [row] = await db.execute(sql`WITH employee_days AS (
    SELECT e.id, a.first_in, a.checked_out, timing.late, EXISTS (
      SELECT 1 FROM leave_requests r WHERE r.employee_id=e.id AND r.leave_status='APPROVED'
      AND (r.start_date AT TIME ZONE 'Asia/Taipei')::date<=${date}::date
      AND (r.end_date AT TIME ZONE 'Asia/Taipei')::date>=${date}::date
    ) AS on_leave FROM employees e JOIN branches b ON b.id=e.branch_id
    LEFT JOIN LATERAL (
      SELECT min(check_in) AS first_in,bool_or(check_out IS NOT NULL) AS checked_out
      FROM attendances WHERE employee_id=e.id AND
        (coalesce(check_in,check_out) AT TIME ZONE 'Asia/Taipei')::date=${date}::date
    ) a ON true
    LEFT JOIN LATERAL (${attendanceTiming(sql`e.id`, sql`e.branch_id`, sql`${date}::date`, sql`a.first_in`, sql`NULL::timestamptz`)}) timing ON true
    WHERE b.tenant_id=${c.get('tenantId')} AND e.status='ACTIVE'
      ${['admin', 'super_admin'].includes(c.get('user')!.role) ? sql`` : sql`AND b.id=(SELECT branch_id FROM employees WHERE id=${c.get('user')!.employeeId} AND tenant_id=b.tenant_id)`}
      ${branch_id ? sql`AND b.id=${branch_id}` : sql``}
  ) SELECT count(*)::int AS "totalEmployees", count(first_in)::int AS "checkedIn",
    count(*) FILTER (WHERE first_in IS NULL AND NOT on_leave)::int AS "notCheckedIn",
    count(*) FILTER (WHERE checked_out)::int AS "checkedOut",
    count(*) FILTER (WHERE late > 0)::int AS late,
    count(*) FILTER (WHERE on_leave)::int AS "onLeave" FROM employee_days`);
  return c.json({ success: true, data: row });
});

export default app;
