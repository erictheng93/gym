import { describe, expect, it } from 'vitest'
import { formatCurrency } from './formatters'

describe('formatCurrency', () => {
  it('shows TWD as NT$ with no space and no decimals', () => {
    expect(formatCurrency(17499)).toBe('NT$17,499')
    expect(formatCurrency(0)).toBe('NT$0')
    expect(formatCurrency(-500)).toBe('-NT$500')
  })

  it('accepts numeric strings from the API and dashes out missing values', () => {
    expect(formatCurrency('2800.00')).toBe('NT$2,800')
    expect(formatCurrency(null)).toBe('—')
    expect(formatCurrency('not a number')).toBe('—')
  })

  it('leaves other currencies to Intl', () => {
    expect(formatCurrency(1000, { currency: 'USD' })).toBe('US$1,000')
  })
})
