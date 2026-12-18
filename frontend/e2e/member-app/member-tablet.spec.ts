/** Tablet layout smoke test: from 768px the sidebar rail replaces the bottom tab bar. */
import { test, expect } from '@playwright/test'
import { loginAsMember } from '../fixtures/auth'

test.use({ viewport: { width: 820, height: 1180 }, colorScheme: 'light' })

test('tablet shell: the rail navigates and there is one theme toggle', async ({ page }) => {
  await loginAsMember(page)

  const rail = page.getByRole('complementary')
  await expect(rail).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll').toBe(true)
  await expect(page.getByRole('button', { name: /切換.*模式/ })).toHaveCount(1)

  await rail.getByRole('link', { name: '健身' }).click()
  await expect(page).toHaveURL(/\/fitness$/)
  await expect(page.getByRole('heading', { name: '健身追蹤', level: 1 })).toBeVisible()
})
