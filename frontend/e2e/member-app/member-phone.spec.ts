/**
 * Phone layout smoke test. The rest of the suite runs at desktop width, where the
 * sidebar replaces the tab bar, so this is the only e2e cover for the phone shell.
 */
import { test, expect } from '@playwright/test'
import { loginAsMember } from '../fixtures/auth'

test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'light' })

test('phone shell: tab bar navigation, theme toggle and sign-out', async ({ page }) => {
  await loginAsMember(page)

  const tabBar = page.getByRole('navigation').filter({ hasText: '入場' })
  await expect(tabBar).toBeVisible()
  await expect(page.getByRole('complementary')).toBeHidden() // desktop sidebar stays out of the way
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll').toBe(true)

  await page.getByRole('button', { name: '切換深色模式' }).click()
  await expect(page.locator('html')).toHaveClass(/theme-dark/)
  await page.getByRole('button', { name: '切換淺色模式' }).click()
  await expect(page.locator('html')).toHaveClass(/theme-light/)

  for (const [label, url, heading] of [['預約', /\/bookings$/, '課程預約'], ['合約', /\/contracts$/, '我的合約']] as const) {
    await tabBar.getByRole('link', { name: label }).click()
    await expect(page).toHaveURL(url)
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible()
  }

  await tabBar.getByRole('link', { name: '我的' }).click()
  await expect(page).toHaveURL(/\/profile$/)
  page.on('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: '登出' }).click()
  await expect(page).toHaveURL(/\/login/)
})
