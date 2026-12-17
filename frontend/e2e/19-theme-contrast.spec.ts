/**
 * The admin theme follows the system when the user has not chosen one, so a
 * dark-mode desktop gets the dark UI. These pages had text below WCAG AA
 * (table headers, count badges, de-emphasised zeros) before the fixes.
 */
import { test, expect } from '@playwright/test'
import { login } from './fixtures/auth'
import { expectReadable } from './fixtures/contrast'

for (const colorScheme of ['dark', 'light'] as const) {
  test.describe(`Admin theme and text contrast (${colorScheme})`, () => {
    test.use({ colorScheme })

    test('follows the system theme and text meets WCAG AA', async ({ page }) => {
      await login(page)
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
      await expectReadable(page, ['/dashboard/war-room', '/members', '/contracts', '/payments', '/leads', '/hr', '/hr/leaves', '/hr/reports', '/admin/settings'])
    })
  })
}
