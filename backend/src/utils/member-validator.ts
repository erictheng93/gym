import { zValidator as validate } from '@hono/zod-validator';
import type { ValidationTargets } from 'hono';
import type { ZodType } from 'zod';

export function zValidator<T extends ZodType, Target extends keyof ValidationTargets>(target: Target, schema: T) {
  return validate(target, schema, (result, c) => {
    if (result.success) return;
    const issue = result.error.issues[0];
    const error = issue && /[\u3400-\u9fff]/.test(issue.message) ? issue.message : '欄位格式有誤，請檢查輸入資料';
    return c.json({ success: false, error, code: 'VALIDATION_ERROR' }, 400);
  });
}
