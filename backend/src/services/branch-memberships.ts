import { and, eq, inArray } from 'drizzle-orm';
import { branches } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';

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
