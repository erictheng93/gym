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

const durationMonths = z.number({ error: VALIDATION.PLAN_PARAM_REQUIRED })
  .positive(VALIDATION.DURATION_POSITIVE)

const classCounts = z.number({ error: VALIDATION.PLAN_PARAM_REQUIRED })
  .int('堂數必須為整數')
  .positive(VALIDATION.CLASS_COUNTS_POSITIVE)
  .max(9999, VALIDATION.CLASS_COUNTS_MAX)

const daysPerCount = z.number({ error: PAGES.PLANS.ERROR_DAYS_PER_COUNT })
  .int(PAGES.PLANS.ERROR_DAYS_PER_COUNT)
  .min(1, PAGES.PLANS.ERROR_DAYS_PER_COUNT)
  .max(365, PAGES.PLANS.ERROR_DAYS_PER_COUNT)

export const countTermSchema = z.object({
  class_counts: classCounts,
  days_per_count: daysPerCount,
}).refine(data => data.class_counts * data.days_per_count <= 3650, {
  message: PAGES.PLANS.ERROR_TERM_MAX,
  path: ['days_per_count'],
})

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

  duration_months: durationMonths.max(120, VALIDATION.DURATION_MAX).nullable().optional(),
  class_counts: classCounts.nullable().optional(),
  days_per_count: daysPerCount.optional(),
  group_size: z.number().int().min(1).max(4).default(1),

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

// 切換類型後只驗證畫面上仍可編輯的欄位。
function planFormSchema(editing: boolean) {
  const base = planBaseSchema.omit({ duration_months: true, class_counts: true, days_per_count: true, group_size: true })
  // 舊方案的名稱、說明與月數可能超出新增頁的限制，仍須能編輯。
  const common = editing ? base.extend({
    name: z.string().trim().min(1, PAGES.PLANS.ERROR_NAME_REQUIRED),
    description: z.string().nullable().optional(),
  }) : base
  return z.discriminatedUnion('plan_type', [
    common.extend({
      plan_type: z.literal('TIME_BASED'),
      duration_months: editing ? durationMonths : durationMonths.max(120, VALIDATION.DURATION_MAX),
    }),
    countTermSchema.safeExtend({
      ...common.shape,
      plan_type: z.literal('COUNT_BASED'),
      group_size: planBaseSchema.shape.group_size,
    }),
  ])
}

export const createPlanSchema = planFormSchema(false)
export const updatePlanSchema = planFormSchema(true)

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
export type PlanFormValues = Omit<PlanBase, 'price' | 'days_per_count'> & { price: number | ''; days_per_count: number | '' }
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
export const planFormToInput = (form: CreatePlanInput | UpdatePlanInput): PlanInput => {
  return {
    name: form.name.trim(),
    code: form.code.trim(),
    planType: form.plan_type,
    price: Number(form.price),
    ...(form.plan_type === 'TIME_BASED'
      ? { durationMonths: form.duration_months }
      : { classCounts: form.class_counts, daysPerCount: form.days_per_count, groupSize: form.group_size }),
    description: form.description?.trim() || '',
    allowTransfer: form.allow_transfer,
    includesGroupClasses: form.includes_group_classes,
    allowPause: form.allow_pause,
    isActive: form.status !== 'archived'
  }
}

/** Edit-form values from a plan as GET /api/membership-plans/:id returns it */
export const planToForm = (plan: Plan): PlanFormValues => ({
  name: plan.name,
  code: plan.code || '',
  plan_type: plan.planType,
  price: plan.price,
  duration_months: plan.durationMonths || 1,
  class_counts: plan.classCounts || 10,
  days_per_count: plan.daysPerCount,
  group_size: plan.groupSize ?? 1,
  allow_transfer: plan.allowTransfer,
  includes_group_classes: plan.includesGroupClasses,
  allow_pause: plan.allowPause,
  description: plan.description || '',
  status: plan.isActive ? 'active' : 'archived'
})
