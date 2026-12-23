import { randomInt } from 'node:crypto'
import { test, expect } from '@playwright/test'
import { addDays, localToday } from '../../backend/src/utils/report-dates'
import { goto, login } from './fixtures/auth'
import { apiData } from './fixtures/api'

test('redeems a coupon on a draft from the contract page', async ({ page }, testInfo) => {
  await login(page)
  const get = <T>(path: string) => apiData<T>(page.request, path)
  const post = <T>(path: string, data: object) => apiData<T>(page.request, path, { method: 'POST', data }, 201)
  const suffix = crypto.randomUUID().slice(0, 8).toUpperCase()
  const today = localToday()
  const { employee: { branchId } } = await get<{ employee: { branchId: string } }>('/auth/me')
  const member = await post<{ id: string }>('/members', { branchId, fullName: `優惠會員 ${suffix}`, phone: `09${randomInt(10_000_000, 100_000_000)}` })
  const plan = await post<{ id: string }>('/membership-plans', {
    name: `優惠驗收 ${suffix}`, code: `CP-${suffix}`, branchId, planType: 'TIME_BASED', durationMonths: 1, price: 5000,
  })
  const draft = await post<{ id: string }>('/contracts', { memberId: member.id, planId: plan.id, branchId, startDate: today, totalAmount: 5000 })
  await post('/coupons', { code: suffix, name: '開幕優惠', discountType: 'PERCENTAGE', discountValue: 10, validFrom: today, validUntil: addDays(today, 7) })

  await goto(page, `/contracts/${draft.id}`)
  await page.getByRole('button', { name: '套用優惠券' }).click()
  await page.getByLabel('優惠碼').fill(suffix)
  await page.getByRole('button', { name: '查詢折扣' }).click()
  await expect(page.getByTestId('coupon-preview')).toContainText('4,500')
  await testInfo.attach('coupon-modal', { body: await page.screenshot(), contentType: 'image/png' })
  await page.getByTestId('redeem-coupon').click()

  await expect(page.getByTestId('contract-coupon')).toContainText(`開幕優惠（${suffix}）`)
  await expect(page.getByRole('button', { name: '套用優惠券' })).toHaveCount(0)
  expect((await get<{ contract: { totalAmount: string } }>(`/contracts/${draft.id}`)).contract.totalAmount).toBe('4500.00')
  await testInfo.attach('contract-after', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
})
