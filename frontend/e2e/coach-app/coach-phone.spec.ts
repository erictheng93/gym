/**
 * Phone layout smoke test. The rest of the suite runs at desktop width, where the
 * sidebar replaces the header, menu and tab bar, so this is the only e2e cover for the phone shell.
 */
import { test, expect } from '@playwright/test'
import { loginAsCoach } from '../fixtures/auth'

test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'light' })

test('phone shell: tab bar navigation, theme toggle and sign-out from the menu', async ({ page }) => {
  await loginAsCoach(page)

  const tabBar = page.getByRole('navigation').filter({ hasText: '行事曆' })
  await expect(tabBar).toBeVisible()
  await expect(page.getByRole('complementary')).toBeHidden() // desktop sidebar stays out of the way
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll').toBe(true)

  // header keeps both controls on screen next to the brand and branch badge
  const menuButton = page.getByRole('button', { name: '開啟選單' })
  await expect(menuButton).toBeInViewport({ ratio: 1 })
  await page.getByRole('button', { name: '切換深色模式' }).click()
  await expect(page.locator('html')).toHaveClass(/\bdark\b/)
  await page.getByRole('button', { name: '切換淺色模式' }).click()
  await expect(page.locator('html')).not.toHaveClass(/\bdark\b/)

  await tabBar.getByRole('link', { name: '行事曆' }).click()
  await expect(page).toHaveURL(/\/schedule$/)
  await expect(page.getByRole('heading', { name: '週行事曆', level: 1 })).toBeVisible()

  await tabBar.getByRole('link', { name: '學員' }).click()
  await expect(page).toHaveURL(/\/students$/)
  await expect(page.getByRole('heading', { name: '學員管理', level: 1 })).toBeVisible()

  page.on('dialog', dialog => dialog.accept())
  await menuButton.click()
  await page.getByRole('button', { name: '登出' }).click()
  await expect(page).toHaveURL(/\/login/)
})
