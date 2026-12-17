/**
 * Dark mode is what a member on a dark-mode phone sees by default (theme follows the system).
 * These pages had text below WCAG AA in dark mode before the accent-fill / accent-ink tokens.
 */
import { test } from '@playwright/test'
import { loginAsMember } from '../fixtures/auth'
import { expectReadable } from '../fixtures/contrast'

for (const colorScheme of ['dark', 'light'] as const) {
  test.describe(`Member text contrast (${colorScheme})`, () => {
    test.use({ colorScheme })

    test('text meets WCAG AA', async ({ page }) => {
      await loginAsMember(page)
      await expectReadable(page, ['/', '/bookings', '/fitness', '/fitness/goals', '/fitness/workouts/new', '/profile', '/profile/issues'])
    })
  })
}
