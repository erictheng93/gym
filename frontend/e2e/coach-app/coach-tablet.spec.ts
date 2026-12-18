/** Tablet layout smoke test: from 768px the sidebar rail replaces the header and tab bar. */
import { test, expect } from '@playwright/test'
import { loginAsCoach } from '../fixtures/auth'

test.use({ viewport: { width: 820, height: 1180 }, colorScheme: 'light' })

test('tablet shell: the rail navigates and the phone chrome is gone', async ({ page }) => {
  await loginAsCoach(page)

  const rail = page.getByRole('complementary')
  await expect(rail).toBeVisible()
  await expect(page.getByRole('button', { name: '開啟選單' })).toBeHidden()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll').toBe(true)

  await rail.getByRole('link', { name: '週行事曆' }).click()
  await expect(page).toHaveURL(/\/schedule$/)
  await expect(page.getByRole('heading', { name: '週行事曆', level: 1 })).toBeVisible()
  await expect(rail.getByRole('button', { name: '登出' })).toBeVisible()
})
