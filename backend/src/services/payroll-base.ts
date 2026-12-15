import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import { db, employees, salaryRecords } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';

// resign_date when HR filled it in, otherwise the day the status became RESIGNED
export const resignedOn = sql`coalesce(employees.resign_date, (select (a.created_at at time zone 'Asia/Taipei')::date from audit_logs a
  where a.resource_type='employees' and a.resource_id=employees.id and a.new_values->>'status'='RESIGNED'
  order by a.created_at desc limit 1))`;

/** Decision 85: the resignation month pays the calendar days employed; later months pay no base */
export function baseSalaryFor(emp: { status: string | null; basicSalary: string | null; resignedOn: string | null }, period: string) {
  const full = Number(emp.basicSalary ?? 0);
  if (emp.status !== 'RESIGNED') return full;
  if (!emp.resignedOn || emp.resignedOn < period + '-01') return 0;
  if (emp.resignedOn.slice(0, 7) > period) return full;
  const [year, month] = period.split('-').map(Number);
  return Math.round(full * Number(emp.resignedOn.slice(8)) / new Date(Date.UTC(year, month, 0)).getUTCDate());
}

export async function overpaidSalaries(exec: typeof db | DbTransaction, employeeId: string) {
  const [emp] = await exec.select({
    status: employees.status, basicSalary: employees.basicSalary, tenantId: employees.tenantId,
    resignedOn: sql<string | null>`to_char(${resignedOn}, 'YYYY-MM-DD')`,
  }).from(employees).where(eq(employees.id, employeeId));
  if (emp?.status !== 'RESIGNED' || !emp.tenantId || !emp.resignedOn) return [];

  const slips = await exec.select({
    period: salaryRecords.period, status: sql<'APPROVED' | 'PAID'>`${salaryRecords.status}`, baseSalary: salaryRecords.baseSalary,
  }).from(salaryRecords).where(and(eq(salaryRecords.employeeId, employeeId), eq(salaryRecords.tenantId, emp.tenantId),
    gte(salaryRecords.period, emp.resignedOn.slice(0, 7)), inArray(salaryRecords.status, ['APPROVED', 'PAID']))).orderBy(salaryRecords.period);
  return slips.flatMap(({ period, status, baseSalary }) => {
    const expectedBaseSalary = baseSalaryFor(emp, period);
    return Number(baseSalary) > expectedBaseSalary
      ? [{ period, status, baseSalary: Number(baseSalary), expectedBaseSalary }] : [];
  });
}
