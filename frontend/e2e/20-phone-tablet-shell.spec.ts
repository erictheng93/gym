/**
 * Admin shell below desktop width. Front-desk staff use tablets and phones;
 * the rest of the admin suite runs at 1280px and never sees the drawer or the rail.
 */
import { test, expect } from '@playwright/test'
import { goto, login } from './fixtures/auth'

const noSidewaysScroll = (page: import('@playwright/test').Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'light' })

  test('PT cancellation is fully visible without scrolling sideways', async ({ page }) => {
    await login(page)
    await page.route('**/api/pt-sessions?**', route => route.fulfill({
      json: { success: true, data: [{
        id: 'lesson', sessionDate: '2030-02-01', startTime: '09:00', endTime: '10:00', status: 'BOOKED',
        branchName: '晴川分店', coachName: '林晴教練', memberName: '方小安',
      }] },
    }))
    await goto(page, '/pt')
    const cancel = page.getByRole('button', { name: '取消預約' })
    await expect(cancel).toBeInViewport({ ratio: 1 })
    expect(await page.locator('.table-wrap').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await cancel.click()
    await expect(page.getByRole('dialog', { name: '取消教練課預約' })).toContainText('方小安')
  })

  test('the sidebar is a drawer and pages keep the full width', async ({ page }) => {
    await login(page)
    const sidebar = page.getByRole('complementary')
    await expect(sidebar).toBeHidden()
    // Each width check waits for data: the empty shell never overflows
    await expect(page.locator('.hero-revenue')).toBeVisible()
    expect(await noSidewaysScroll(page), 'dashboard has no sideways scroll').toBe(true)

    await page.getByRole('button', { name: '主選單' }).click()
    await sidebar.getByRole('link', { name: '合約管理' }).click()
    await expect(page).toHaveURL(/\/contracts$/)
    await expect(sidebar).toBeHidden() // closes after navigating
    await expect(page.getByRole('heading', { name: '合約管理', level: 1 })).toBeVisible()
    await expect(page.getByText(/CON\d{6}/).first()).toBeVisible()
    expect(await noSidewaysScroll(page), 'contracts has no sideways scroll').toBe(true)
  })
})

test.describe('tablet', () => {
  test.use({ viewport: { width: 820, height: 1180 }, colorScheme: 'light' })

  test('the icon rail keeps navigation and sign-out reachable', async ({ page }) => {
    await login(page)
    const sidebar = page.getByRole('complementary')
    await expect(sidebar).toBeVisible()
    await sidebar.getByRole('link', { name: '會員管理' }).click()
    await expect(page).toHaveURL(/\/members$/)
    await expect(page.locator('tbody tr').first()).toBeVisible()
    expect(await noSidewaysScroll(page), 'no sideways scroll').toBe(true)
    await expect(sidebar.getByRole('button', { name: '登出' })).toBeVisible()
  })
})

// Read-only: opens the form on a seeded punch and cancels.
for (const [name, width, height] of [['phone', 390, 844], ['tablet', 820, 1180]] as const) {
  test(`${name}: the attendance correction form fits the screen`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await login(page)
    // The seeded punches are from 2026-11 and the year list only reaches two years back
    await page.clock.setFixedTime('2026-12-05T12:00:00+08:00')
    await goto(page, '/hr/reports')
    const selects = page.locator('.filters select')
    await selects.nth(1).selectOption('2026')
    await selects.nth(2).selectOption('11')
    await page.locator('tr').filter({ hasText: '陳建宏' }).getByTitle('查看詳情').click()
    const dialog = page.getByRole('dialog', { name: /陳建宏.*考勤明細/ })
    await dialog.getByRole('button', { name: '更正' }).last().click()

    const save = dialog.getByRole('button', { name: '儲存' })
    const cancel = dialog.getByRole('button', { name: '取消' })
    for (const control of [dialog.getByLabel('更正下班時間（台灣時間）'), save, cancel]) {
      await expect(control).toBeInViewport({ ratio: 1 })
      // Polled: the dialog scales up while it opens
      await expect.poll(async () => (await control.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
    expect(await dialog.locator('.detail-table-wrapper').evaluate(el => el.scrollWidth <= el.clientWidth), 'no sideways scroll').toBe(true)
    await cancel.click()
    await expect(save).toBeHidden()
  })
}

// Read-only: looks at a seeded pending request.
for (const [name, width, height] of [['phone', 390, 844], ['tablet', 820, 1180]] as const) {
  test(`${name}: make-up punch reviews show both buttons without sideways scroll`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await login(page)
    await goto(page, '/hr/makeup')
    await page.getByRole('button', { name: /待審核/ }).click()
    const request = page.locator('.approval-card').filter({ hasText: '陳建宏' }).first()
    for (const name of ['駁回', '核准']) {
      const button = request.getByRole('button', { name })
      await button.scrollIntoViewIfNeeded()
      const box = (await button.boundingBox())!
      const table = (await page.locator('.table-scroll').boundingBox())!
      expect(box.x, `${name} starts inside the table`).toBeGreaterThanOrEqual(table.x)
      expect(box.x + box.width, `${name} ends inside the table`).toBeLessThanOrEqual(table.x + table.width)
    }
    expect(await page.locator('.table-scroll').evaluate(el => el.scrollWidth <= el.clientWidth), 'no sideways scroll').toBe(true)
  })
}
