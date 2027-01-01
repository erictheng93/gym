import { and, eq, gte, inArray, sql, type SQL } from 'drizzle-orm';
import { db, employees, salaryRecords } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';
import { addMonths } from '../utils/report-dates.js';

/** First month from `start` to `end` (dates) whose slip is already approved or paid. Approval waits until this transaction ends. */
export async function closedPayrollMonth(tx: DbTransaction, employeeId: string, start: string, end = start) {
  const periods: string[] = [];
  for (let month = start.slice(0, 7); month <= end.slice(0, 7); month = addMonths(month + '-01', 1).slice(0, 7)) periods.push(month);
  // The lock approval takes, before the slips as it does: a slip generated from now on cannot be approved either.
  for (const period of periods) await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext('payroll'), hashtext(${employeeId} || ${period}))`);
  const slips = await tx.select({ period: salaryRecords.period, status: salaryRecords.status }).from(salaryRecords)
    .where(and(eq(salaryRecords.employeeId, employeeId), inArray(salaryRecords.period, periods))).orderBy(salaryRecords.period).for('update');
  return slips.find(slip => slip.status !== 'PENDING')?.period;
}

export const closedPayrollError = (period: string) => `${period} 的薪資單已核准或發放，請先還原該月的薪資核准再處理`;

/** Decision 135: why the roll call of a coach's lesson can no longer be changed, or nothing. Take it after the contract lock. */
export async function attendancePayrollError(tx: DbTransaction, coachId: string, date: string) {
  const period = await closedPayrollMonth(tx, coachId, date);
  if (!period) return;
  const [slip] = await tx.select({ status: salaryRecords.status }).from(salaryRecords)
    .where(and(eq(salaryRecords.employeeId, coachId), eq(salaryRecords.period, period)));
  return slip!.status === 'PAID'
    ? `教練 ${period} 的薪資單已發放，無法更改點名；請先由管理員還原薪資發放，再還原薪資核准`
    : `教練 ${period} 的薪資單已核准，無法更改點名；請先由管理員還原薪資核准`;
}

// resign_date when HR filled it in, otherwise the day the status became RESIGNED
export const resignedOn = sql`coalesce(employees.resign_date, (select (a.created_at at time zone 'Asia/Taipei')::date from audit_logs a
  where a.resource_type='employees' and a.resource_id=employees.id and a.new_values->>'status'='RESIGNED'
  order by a.created_at desc limit 1))`;

/** Decision 95: the base salary in the system at the end of `period` (Taipei), by when it was actually changed */
export function basicSalaryAt(period: string): SQL<string | null> {
  // The whole old_values object keeps a JSON null (salary unset then) from falling through to the current salary
  return sql<string | null>`coalesce((select a.old_values from audit_logs a
    where a.resource_type='employees' and a.resource_id=employees.id and a.old_values ? 'basic_salary'
      and a.created_at >= ((${period + '-01'}::date + interval '1 month')::timestamp at time zone 'Asia/Taipei')
      and a.created_at >= employees.created_at
    order by a.created_at limit 1), jsonb_build_object('basic_salary', employees.basic_salary))->>'basic_salary'`;
}

/** Decisions 85, 110: the hire and resignation months pay the calendar days employed; months outside employment pay no base */
export function baseSalaryFor(emp: { status: string | null; basicSalary: string | null; hireDate: string; resignedOn: string | null }, period: string) {
  if (emp.hireDate.slice(0, 7) > period) return 0;
  const full = Number(emp.basicSalary ?? 0);
  if (emp.status === 'RESIGNED' && (!emp.resignedOn || emp.resignedOn < period + '-01')) return 0;
  const [year, month] = period.split('-').map(Number);
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const first = emp.hireDate.slice(0, 7) === period ? Number(emp.hireDate.slice(8)) : 1;
  const last = emp.status === 'RESIGNED' && emp.resignedOn!.slice(0, 7) === period ? Number(emp.resignedOn!.slice(8)) : days;
  const employed = Math.max(0, last - first + 1);
  return employed === days ? full : Math.round(full * employed / days);
}

export async function overpaidSalaries(exec: typeof db | DbTransaction, employeeId: string, tenantId: string, scope: SQL) {
  const [emp] = await exec.select({
    status: employees.status, basicSalary: employees.basicSalary, hireDate: employees.hireDate,
    resignedOn: sql<string | null>`to_char(${resignedOn}, 'YYYY-MM-DD')`,
  }).from(employees).where(eq(employees.id, employeeId));
  if (emp?.status !== 'RESIGNED' || !emp.resignedOn) return [];

  const slips = await exec.select({
    period: salaryRecords.period, status: sql<'APPROVED' | 'PAID'>`${salaryRecords.status}`, baseSalary: salaryRecords.baseSalary,
  }).from(salaryRecords).where(and(eq(salaryRecords.employeeId, employeeId), eq(salaryRecords.tenantId, tenantId), scope,
    gte(salaryRecords.period, emp.resignedOn.slice(0, 7)), inArray(salaryRecords.status, ['APPROVED', 'PAID']))).orderBy(salaryRecords.period);
  const bases = slips.length ? await exec.select(Object.fromEntries(slips.map(({ period }) => [period, basicSalaryAt(period)])))
    .from(employees).where(eq(employees.id, employeeId)) : [{}];
  return slips.flatMap(({ period, status, baseSalary }) => {
    const expectedBaseSalary = baseSalaryFor({ ...emp, basicSalary: bases[0]![period] ?? null }, period);
    return Number(baseSalary) > expectedBaseSalary
      ? [{ period, status, baseSalary: Number(baseSalary), expectedBaseSalary }] : [];
  });
}
