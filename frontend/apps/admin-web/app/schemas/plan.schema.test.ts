import { expect, it } from 'vitest'
import { planBaseSchema } from './plan.schema'

it.each([[0, true], [1999.50, true], [99_999_999.99, true], [-1, false], [1.234, false], [100_000_000, false]] as const)(
  'validates plan price %s', (price, valid) => {
    expect(planBaseSchema.shape.price.safeParse(price).success).toBe(valid)
  },
)
