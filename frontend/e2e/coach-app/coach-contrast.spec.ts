/**
 * Dark mode is what a coach on a dark-mode phone sees by default (theme follows the system).
 * These pages had text below WCAG AA in dark mode before the accent-fill / accent-ink tokens.
 */
import { test } from '@playwright/test'
import { loginAsCoach } from '../fixtures/auth'
import { expectReadable } from '../fixtures/contrast'

for (const colorScheme of ['dark', 'light'] as const) {
  test.describe(`Coach text contrast (${colorScheme})`, () => {
    test.use({ colorScheme })

    test('text meets WCAG AA', async ({ page }) => {
      await loginAsCoach(page)
      await expectReadable(page, ['/', '/schedule', '/classes', '/students', '/library/new', '/availability'])
    })
  })
}
