import { z } from 'zod'

export const newPasswordSchema = z.string()
  .min(8, '密碼至少需要 8 個字元').max(72, '密碼最多 72 個字元')
  .regex(/[A-Z]/, '密碼需包含大寫字母').regex(/[a-z]/, '密碼需包含小寫字母')
  .regex(/[0-9]/, '密碼需包含數字')
