/**
 * E2E Tests for Member Booking page
 * Seed: member1 has upcoming bookings, so the empty state of the my-bookings
 * tab is asserted with the bookings list mocked empty.
 */
import { test, expect } from '@playwright/test'
import { loginAsMember, goto } from '../fixtures/auth'

test.describe('Member Booking', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsMember(page)
    await goto(page, '/bookings')
  })

  test('should display bookings page with both tabs', async ({ page }) => {
    await expect(page.getByRole('heading', { level: 1, name: '課程預約' })).toBeVisible()
    await expect(page.getByRole('tab', { name: '課程時間表' })).toBeVisible()
    await expect(page.getByRole('tab', { name: /我的預約/ })).toBeVisible()
  })

  test('should show empty state in my bookings tab and link back to schedule', async ({ page }) => {
    await page.route(/\/api\/member\/bookings(\?|$)/, route => route.fulfill({ json: { success: true, data: { bookings: [] } } }))
    await goto(page, '/bookings')
    await page.getByRole('tab', { name: /我的預約/ }).click()

    await expect(page.getByText('目前沒有預約的課程')).toBeVisible()

    await page.getByRole('button', { name: '瀏覽課程時間表' }).click()

    await expect(page.getByText('目前沒有預約的課程')).toBeHidden()
  })
})
