/**
 * 分店表單驗證 Schema
 */

import { z } from 'zod'
import { VALIDATION } from '~/constants'

// 電話驗證正則表達式
const phoneRegex = /^[0-9-]{8,15}$/

// 統一編號驗證正則表達式
const taxIdRegex = /^\d{8}$/

// 營業時間：「09:00-22:00」、「公休」或留空。與 backend/src/routes/branches.ts 相同
const openingHoursRegex = /^(公休|([01]\d|2[0-3]):[0-5]\d-(([01]\d|2[0-3]):[0-5]\d|24:00))?$/

/** Typed variants (9:00 – 22:00, full-width colon) become 09:00-22:00 */
export const normalizeOpeningHours = (value: string) => value.replace(/\s/g, '').replace(/：/g, ':').replace(/[–—~～－]/g, '-').replace(/(^|-)(\d):/g, '$10$2:')

const openingHoursField = z.string()
  .refine((raw) => {
    const value = normalizeOpeningHours(raw)
    return openingHoursRegex.test(value) && (!value.includes('-') || value.slice(0, 5) < value.slice(6))
  }, '請輸入如 09:00-22:00 的時間，或填「公休」')

export const openingHoursShape = { hours_weekday: openingHoursField, hours_weekend: openingHoursField, hours_holiday: openingHoursField }

/** Form fields to the API's openingHours */
export const toOpeningHours = (form: { hours_weekday: string; hours_weekend: string; hours_holiday: string }) => ({
  weekday: normalizeOpeningHours(form.hours_weekday),
  weekend: normalizeOpeningHours(form.hours_weekend),
  holiday: normalizeOpeningHours(form.hours_holiday)
})

// 分店類型枚舉
export const BranchTypeEnum = z.enum(['HEADQUARTER', 'BRANCH'])

// 分店狀態枚舉
export const BranchStatusEnum = z.enum(['published', 'archived'])

/**
 * 分店基本資料 Schema
 */
export const branchBaseSchema = z.object({
  name: z
    .string({ error: VALIDATION.REQUIRED })
    .min(1, VALIDATION.REQUIRED)
    .max(50, VALIDATION.NAME_MAX),

  type: BranchTypeEnum.optional(),

  address: z
    .string()
    .max(200, '地址不能超過 200 個字')
    .nullable()
    .optional(),

  phone: z
    .string()
    .regex(phoneRegex, VALIDATION.PHONE_INVALID)
    .nullable()
    .optional()
    .or(z.literal('')),

  tax_id: z
    .string()
    .regex(taxIdRegex, VALIDATION.TAX_ID_INVALID)
    .nullable()
    .optional()
    .or(z.literal('')),

  status: BranchStatusEnum.default('published'),

  ...openingHoursShape,
})

/**
 * 新增分店 Schema
 */
export const createBranchSchema = branchBaseSchema.extend({
  type: BranchTypeEnum.refine((val) => val !== undefined, {
    message: VALIDATION.REQUIRED,
  }),
})

/**
 * 更新分店 Schema
 */
export const updateBranchSchema = branchBaseSchema

// 導出類型
export type BranchBase = z.infer<typeof branchBaseSchema>
export type CreateBranchInput = z.infer<typeof createBranchSchema>
export type UpdateBranchInput = z.infer<typeof updateBranchSchema>
export type BranchType = z.infer<typeof BranchTypeEnum>
export type BranchStatus = z.infer<typeof BranchStatusEnum>
