import { eq, sql } from 'drizzle-orm';
import { employees } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';

export async function nextEmployeeCode(tx: DbTransaction, tenantId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('employee-code'), hashtext(${tenantId}))`);
  const [row] = await tx.select({
    next: sql<string>`coalesce(max(substring(${employees.employeeCode} from '^E([0-9]+)$')::numeric), 0) + 1`,
  }).from(employees).where(eq(employees.tenantId, tenantId));
  return `E${String(row.next).padStart(5, '0')}`;
}
