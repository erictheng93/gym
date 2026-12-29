import { z } from 'zod';

export const idNumberSchema = z.string().trim()
  .max(20, '身分證號最多 20 個字元')
  .regex(/^[A-Za-z0-9]*$/, '身分證號只能包含英文字母和數字')
  .transform(value => value.toUpperCase() || null)
  .nullish();

export function maskIdNumber(value: string | null): string | null {
  if (value === null) return null;
  return value.length <= 4 ? '****' : '****' + value.slice(-4);
}
