import { and, eq } from 'drizzle-orm';
import { contractTemplates } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';

export async function activeTemplateId(exec: Pick<DbTransaction, 'select'>, tenantId: string, planType: typeof contractTemplates.$inferSelect.planType) {
  const [template] = await exec.select({ id: contractTemplates.id }).from(contractTemplates).where(and(
    eq(contractTemplates.tenantId, tenantId), eq(contractTemplates.planType, planType), eq(contractTemplates.isActive, true),
  ));
  return template?.id ?? null;
}

export function guardianRequired(birthday: string | null, today: string): boolean | null {
  if (!birthday) return null;
  return today < (Number(birthday.slice(0, 4)) + 18) + birthday.slice(4);
}

export const TERM_FIELDS = ['會員姓名', '電話', '地址', '身分證末四碼', '分店名稱', '分店地址', '方案名稱',
  '售出堂數', '單堂價', '總金額', '起始日', '到期日', '簽約日', '銷售人員'] as const;
export type TermValues = Record<(typeof TERM_FIELDS)[number], string | null>;

const placeholder = /{{([^{}]*)}}/g;

export function templateError(body: string): string | null {
  if (/[{}]/.test(body.replace(placeholder, ''))) return '請使用成對的 {{欄位}}';
  for (const [, key] of body.matchAll(placeholder)) {
    const field = key!.trim();
    if (!TERM_FIELDS.some(name => name === field)) return `不認得的欄位：{{${field}}}`;
  }
  return null;
}

export function renderTerms(body: string, values: TermValues): string {
  return body.replace(placeholder, (_, key: string) => values[key.trim() as keyof TermValues] || '—');
}
