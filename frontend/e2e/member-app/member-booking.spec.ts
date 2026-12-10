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
    await expect(page.getByRole('heading', { name: '預約教練課' })).toBeVisible()
    await expect(page.getByRole('tab', { name: '課程時間表' })).toBeVisible()
    await expect(page.getByRole('tab', { name: /我的預約/ })).toBeVisible()
  })

  test('can browse a later week and include other branches', async ({ page }) => {
    await page.getByRole('tab', { name: '課程時間表' }).click()
    const start = page.getByLabel('課表起日')
    const day = new Date((await start.inputValue()) + 'T12:00:00Z')
    day.setUTCDate(day.getUTCDate() + 10)
    const selected = day.toISOString().slice(0, 10)
    const sessionsRequest = (allBranches: boolean) => page.waitForResponse(response => {
      const url = new URL(response.url())
      return url.pathname.endsWith('/member/classes/sessions') && url.searchParams.get('startDate') === selected
        && url.searchParams.has('branchId') !== allBranches && response.ok()
    })
    await Promise.all([sessionsRequest(false), start.fill(selected)])
    await expect(page.getByRole('group', { name: '選擇日期' }).getByRole('button').first()).toContainText(String(day.getUTCDate()))
    await Promise.all([sessionsRequest(true), page.getByLabel('顯示其他分店').check()])
  })

  test('should show empty state in my bookings tab and link back to schedule', async ({ page }) => {
    await page.route('**/api/member/pt/sessions', route => route.fulfill({ json: { success: true, data: [] } }))
    await page.route(/\/api\/member\/bookings(\?|$)/, route => route.fulfill({ json: { success: true, data: { bookings: [] } } }))
    await goto(page, '/bookings')
    await page.getByRole('tab', { name: /我的預約/ }).click()

    await expect(page.getByText('目前沒有預約的課程')).toBeVisible()

    await page.getByRole('button', { name: '瀏覽課程時間表' }).click()

    await expect(page.getByText('目前沒有預約的課程')).toBeHidden()
  })
})
