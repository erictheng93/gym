import { and, eq, inArray } from 'drizzle-orm';
import { branches, employeeBranches, employees } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';

// Serialize archiving with membership validation, then check links in a fresh statement.
export async function lockBranchForUpdate(tx: DbTransaction, tenantId: string, id: string) {
  const [branch] = await tx.select({ id: branches.id, type: branches.type, status: branches.status }).from(branches)
    .where(and(eq(branches.id, id), eq(branches.tenantId, tenantId))).for('update');
  return branch;
}

export async function archiveBranchError(tx: DbTransaction, branch: Awaited<ReturnType<typeof lockBranchForUpdate>>) {
  if (!branch) return { status: 404 as const, error: '分店不存在' };
  if (branch.type === 'HEADQUARTER') return { status: 400 as const, error: '無法刪除總店' };
  const [employee] = await tx.select({ id: employees.id }).from(employees).where(eq(employees.branchId, branch.id)).limit(1);
  if (employee) return { status: 400 as const, error: '此分店仍有員工，請先轉移員工' };
  const [link] = await tx.select({ id: employeeBranches.id }).from(employeeBranches)
    .where(eq(employeeBranches.otherBranchId, branch.id)).limit(1);
  if (link) return { status: 400 as const, error: '此分店仍有員工列為其他分店，請先移除' };
  return null;
}

export async function otherBranchError(tx: DbTransaction, input: {
  tenantId: string; mainBranchId: string; wanted: string[]; existing: string[];
}): Promise<string | null> {
  const { tenantId, mainBranchId, wanted, existing } = input;
  if (!wanted.length) return null;
  if (wanted.includes(mainBranchId)) return '主店不需重複加入';
  if (new Set(wanted).size !== wanted.length) return '其他分店不可重複';

  const found = await tx.select({ id: branches.id, status: branches.status }).from(branches)
    .where(and(eq(branches.tenantId, tenantId), inArray(branches.id, wanted))).for('share');
  if (found.length !== wanted.length || found.some(b => b.status === 'archived' && !existing.includes(b.id))) {
    return '無效的分店';
  }
  return null;
}
