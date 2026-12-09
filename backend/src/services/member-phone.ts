import { and, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, members } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';

import { normalizeMemberPhone } from '../utils/phone.js';

export { normalizeMemberPhone };
export const normalizedPhoneColumn = members.normalizedPhone;
export const contactPhoneSchema = z.string().max(50).transform(normalizeMemberPhone)
  .pipe(z.string().regex(/^(?!(?:\+|00)?8860?9)\+?\d{8,15}$/, '請輸入有效的電話號碼'));
export const mobilePhoneSchema = z.string().max(50).transform(normalizeMemberPhone)
  .pipe(z.string().regex(/^09[0-9]{8}$/, '請輸入有效的手機號碼'));

export class PhoneTakenError extends Error {}

export function isPhoneTakenError(error: unknown): boolean {
  if (error instanceof PhoneTakenError) return true;
  if (!(error instanceof Error)) return false;
  if ('constraint_name' in error && error.constraint_name === 'members_tenant_normalized_phone_uidx') return true;
  return error.cause != null && isPhoneTakenError(error.cause);
}

export async function phoneTakenByOther(
  tenantId: string, phone: string, memberId?: string, executor: Pick<typeof db, 'select'> = db,
) {
  const normalized = normalizeMemberPhone(phone);
  if (!normalized) return false;
  const [taken] = await executor.select({ id: members.id }).from(members)
    .where(and(eq(members.tenantId, tenantId), eq(normalizedPhoneColumn, normalized),
      memberId ? ne(members.id, memberId) : undefined)).limit(1);
  return !!taken;
}

export async function claimMemberPhone(tx: DbTransaction, tenantId: string, phone: string, memberId?: string) {
  const normalized = normalizeMemberPhone(phone);
  const lockKey = `member-phone:${tenantId}:${normalized}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lockKey}))`);
  if (await phoneTakenByOther(tenantId, normalized, memberId, tx)) throw new PhoneTakenError();
}
