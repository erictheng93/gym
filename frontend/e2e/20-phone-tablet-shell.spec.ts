/**
 * Admin shell below desktop width. Front-desk staff use tablets and phones;
 * the rest of the admin suite runs at 1280px and never sees the drawer or the rail.
 */
import { test, expect } from '@playwright/test'
import { login } from './fixtures/auth'

const noSidewaysScroll = (page: import('@playwright/test').Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'light' })

  test('the sidebar is a drawer and pages keep the full width', async ({ page }) => {
    await login(page)
    const sidebar = page.getByRole('complementary')
    await expect(sidebar).toBeHidden()
    expect(await noSidewaysScroll(page), 'dashboard has no sideways scroll').toBe(true)

    await page.getByRole('button', { name: '主選單' }).click()
    await sidebar.getByRole('link', { name: '合約管理' }).click()
    await expect(page).toHaveURL(/\/contracts$/)
    await expect(sidebar).toBeHidden() // closes after navigating
    await expect(page.getByRole('heading', { name: '合約管理', level: 1 })).toBeVisible()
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
    expect(await noSidewaysScroll(page), 'no sideways scroll').toBe(true)
    await expect(sidebar.getByRole('button', { name: '登出' })).toBeVisible()
  })
})
