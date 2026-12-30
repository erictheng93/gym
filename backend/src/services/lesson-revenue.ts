import { sql, type SQL } from 'drizzle-orm';
import { db } from '../db/index.js';

export type LessonRevenueFilter = { tenantId: string; branchIds: string[]; startDate: string; endDate: string; coachId?: string };
export type LessonRevenueRow = { id: string; date: string; startTime: string; memberName: string; memberCode: string; coachName: string;
  branchName: string; lessonType: string; contractNo: string; unitPrice: number; amount: number };

/** Lessons with a recognised amount, filed under the day and the branch they were taught, not the member's or contract's branch. */
function lessons({ tenantId, branchIds, startDate, endDate, coachId }: LessonRevenueFilter): SQL {
  return sql`(
    select p.id, '教練課' as lesson_type, p.session_date, p.start_time, p.member_id, p.coach_id, p.branch_id, p.contract_id, p.recognized_amount as amount
    from pt_sessions p
    where p.tenant_id = ${tenantId} and p.recognized_amount is not null and p.branch_id in ${branchIds}
      and p.session_date between ${startDate} and ${endDate} ${coachId ? sql`and p.coach_id = ${coachId}` : sql``}
    union all
    select b.id, k.name, s.session_date, s.start_time, b.member_id, s.instructor_id, s.branch_id, b.contract_id, b.recognized_amount
    from bookings b join class_sessions s on s.id = b.session_id join classes k on k.id = s.class_id
    where b.recognized_amount is not null and s.branch_id in ${branchIds}
      and s.session_date between ${startDate} and ${endDate} ${coachId ? sql`and s.instructor_id = ${coachId}` : sql``}
  )`;
}

type Group = { id: string | null; name: string; lessons: number; amount: number };

export async function lessonRevenueTotals(filter: LessonRevenueFilter) {
  const rows = await db.execute<{ kind: 'total' | 'coach' | 'branch'; id: string | null; name: string | null; lessons: number; amount: string }>(sql`
    select case when grouping(l.coach_id) = 0 then 'coach' when grouping(l.branch_id) = 0 then 'branch' else 'total' end as kind,
      coalesce(l.coach_id, l.branch_id) as id, coalesce(e.full_name, br.name) as name, count(*)::int as lessons, coalesce(sum(l.amount), 0) as amount
    from ${lessons(filter)} l left join employees e on e.id = l.coach_id join branches br on br.id = l.branch_id
    group by grouping sets ((), (l.coach_id, e.full_name), (l.branch_id, br.name))
    order by sum(l.amount) desc nulls last, name`);
  const of = (kind: 'coach' | 'branch'): Group[] => rows.filter(row => row.kind === kind)
    .map(row => ({ id: row.id, name: row.name ?? '未指定教練', lessons: row.lessons, amount: Number(row.amount) }));
  const total = rows.find(row => row.kind === 'total')!;
  return { total: Number(total.amount), lessons: total.lessons, byCoach: of('coach'), byBranch: of('branch') };
}

export async function lessonRevenueRows(filter: LessonRevenueFilter, page: { limit: number; offset?: number }): Promise<LessonRevenueRow[]> {
  // The unit price follows lessonValue: a received contract keeps the price of its first sale.
  const rows = await db.execute<Omit<LessonRevenueRow, 'unitPrice' | 'amount'> & { unitPrice: string; amount: string }>(sql`
    select l.id, l.session_date::text as date, left(l.start_time::text, 5) as "startTime", m.full_name as "memberName", m.member_code as "memberCode",
      coalesce(e.full_name, '未指定教練') as "coachName", br.name as "branchName", l.lesson_type as "lessonType", c.contract_no as "contractNo",
      (with recursive up as (
        select c.transferred_from_contract_id as parent, c.total_amount, c.sold_counts
        union all
        select o.transferred_from_contract_id, o.total_amount, o.sold_counts from contracts o join up on o.id = up.parent
      ) select trunc(total_amount / sold_counts, 2) from up where parent is null) as "unitPrice", l.amount
    from ${lessons(filter)} l join members m on m.id = l.member_id join branches br on br.id = l.branch_id
      join contracts c on c.id = l.contract_id left join employees e on e.id = l.coach_id
    order by l.session_date desc, l.start_time desc, l.id limit ${page.limit} offset ${page.offset ?? 0}`);
  return rows.map(row => ({ ...row, unitPrice: Number(row.unitPrice), amount: Number(row.amount) }));
}
