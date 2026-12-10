/**
 * 會籍方案表單驗證 Schema
 */

import { z } from 'zod'
import { VALIDATION, PAGES } from '~/constants'
import type { Plan, PlanInput } from '~/composables/usePlans'

// 方案類型枚舉
export const PlanTypeEnum = z.enum(['TIME_BASED', 'COUNT_BASED'])

// 方案狀態枚舉
export const PlanStatusEnum = z.enum(['active', 'archived'])

/**
 * 方案基本資料 Schema
 */
export const planBaseSchema = z.object({
  name: z
    .string({ error: VALIDATION.REQUIRED })
    .min(2, VALIDATION.NAME_MIN)
    .max(50, VALIDATION.NAME_MAX),

  // 後端必填（varchar 20）
  code: z
    .string({ error: PAGES.PLANS.ERROR_CODE_REQUIRED })
    .trim()
    .min(1, PAGES.PLANS.ERROR_CODE_REQUIRED)
    .max(20, PAGES.PLANS.ERROR_CODE_MAX),

  plan_type: PlanTypeEnum.optional(),

  price: z
    .number({ error: VALIDATION.REQUIRED })
    .min(0, '價格不可為負數')
    .max(99_999_999.99, '價格不可超過 99,999,999.99')
    .multipleOf(0.01, '價格最多兩位小數'),

  duration_months: z
    .number()
    .positive(VALIDATION.DURATION_POSITIVE)
    .max(120, VALIDATION.DURATION_MAX)
    .nullable()
    .optional(),

  class_counts: z
    .number()
    .positive(VALIDATION.CLASS_COUNTS_POSITIVE)
    .max(9999, VALIDATION.CLASS_COUNTS_MAX)
    .nullable()
    .optional(),

  allow_transfer: z.boolean().default(false),

  includes_group_classes: z.boolean().default(true),
  allow_pause: z.boolean().default(true),

  description: z
    .string()
    .max(500, VALIDATION.DESCRIPTION_MAX)
    .nullable()
    .optional(),

  status: PlanStatusEnum.default('active'),
})

/**
 * 新增方案 Schema（包含條件驗證）
 */
export const createPlanSchema = planBaseSchema
  .extend({
    plan_type: PlanTypeEnum.refine((val) => val !== undefined, {
      message: VALIDATION.REQUIRED,
    }),
  })
  .refine(
    (data) => {
      // 期限制方案需要 duration_months
      if (data.plan_type === 'TIME_BASED') {
        return data.duration_months != null && data.duration_months > 0
      }
      return true
    },
    {
      message: VALIDATION.PLAN_PARAM_REQUIRED,
      path: ['duration_months'],
    }
  )
  .refine(
    (data) => {
      // 計次制方案需要 class_counts
      if (data.plan_type === 'COUNT_BASED') {
        return data.class_counts != null && data.class_counts > 0
      }
      return true
    },
    {
      message: VALIDATION.PLAN_PARAM_REQUIRED,
      path: ['class_counts'],
    }
  )

/**
 * 更新方案 Schema
 */
export const updatePlanSchema = planBaseSchema
  .refine(
    (data) => {
      if (data.plan_type === 'TIME_BASED') {
        return data.duration_months != null && data.duration_months > 0
      }
      return true
    },
    {
      message: VALIDATION.PLAN_PARAM_REQUIRED,
      path: ['duration_months'],
    }
  )
  .refine(
    (data) => {
      if (data.plan_type === 'COUNT_BASED') {
        return data.class_counts != null && data.class_counts > 0
      }
      return true
    },
    {
      message: VALIDATION.PLAN_PARAM_REQUIRED,
      path: ['class_counts'],
    }
  )

/**
 * 方案篩選 Schema
 */
export const planFilterSchema = z.object({
  search: z.string().optional(),
  plan_type: PlanTypeEnum.optional(),
  status: PlanStatusEnum.optional(),
  page: z.number().int().positive().default(1),
  limit: z.number().int().positive().max(100).default(20),
})

// 導出類型
export type PlanBase = z.infer<typeof planBaseSchema>
export type PlanFormValues = Omit<PlanBase, 'price'> & { price: number | '' }
export type CreatePlanInput = z.infer<typeof createPlanSchema>
export type UpdatePlanInput = z.infer<typeof updatePlanSchema>
export type PlanFilter = z.infer<typeof planFilterSchema>
export type PlanType = z.infer<typeof PlanTypeEnum>
export type PlanStatus = z.infer<typeof PlanStatusEnum>

// =============================================================================
// Form <-> API mapping. The form keeps snake_case keys and an active/archived status;
// the API takes camelCase with an isActive flag.
// =============================================================================

/**
 * Body for POST/PATCH /api/membership-plans. Only the count that applies to the plan type
 * is sent (the backend fields are optional, not nullable).
 */
export const planFormToInput = (form: PlanBase): PlanInput => {
  const planType = form.plan_type ?? 'TIME_BASED'
  return {
    name: form.name.trim(),
    code: form.code.trim(),
    planType,
    price: Number(form.price),
    ...(planType === 'TIME_BASED' && form.duration_months ? { durationMonths: form.duration_months } : {}),
    ...(planType === 'COUNT_BASED' && form.class_counts ? { classCounts: form.class_counts } : {}),
    description: form.description?.trim() || '',
    allowTransfer: form.allow_transfer,
    includesGroupClasses: form.includes_group_classes,
    allowPause: form.allow_pause,
    isActive: form.status !== 'archived'
  }
}

/** Edit-form values from a plan as GET /api/membership-plans/:id returns it */
export const planToForm = (plan: Plan): PlanBase => ({
  name: plan.name,
  code: plan.code || '',
  plan_type: plan.planType,
  price: plan.price,
  duration_months: plan.durationMonths || 1,
  class_counts: plan.classCounts || 10,
  allow_transfer: plan.allowTransfer,
  includes_group_classes: plan.includesGroupClasses,
  allow_pause: plan.allowPause,
  description: plan.description || '',
  status: plan.isActive ? 'active' : 'archived'
})
