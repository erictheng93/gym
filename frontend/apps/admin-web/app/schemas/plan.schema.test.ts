import { expect, it } from 'vitest'
import { createPlanSchema, planBaseSchema } from './plan.schema'

it.each([[0, true], [1999.50, true], [99_999_999.99, true], [-1, false], [1.234, false], [100_000_000, false]] as const)(
  'validates plan price %s', (price, valid) => {
    expect(planBaseSchema.shape.price.safeParse(price).success).toBe(valid)
  },
)

it.each([0, 2.5, 5])('rejects invalid group size %s on class packs', group_size => {
  const form = { plan_type: 'COUNT_BASED', name: '教練課', code: 'PT', price: 900, class_counts: 10, days_per_count: 7 }
  expect(createPlanSchema.safeParse({ ...form, group_size }).success).toBe(false)
})
