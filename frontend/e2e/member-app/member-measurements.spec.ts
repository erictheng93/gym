/**
 * E2E Tests for Member Body Measurements
 * Seed: member1 has 8 body measurements (latest 2026-12-02).
 * The empty state is asserted with the measurements list mocked empty.
 */
import { test, expect } from '@playwright/test'
import { loginAsMember, goto } from '../fixtures/auth'

test.describe('Member Body Measurements', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsMember(page)
  })

  test.describe('Measurements List Page', () => {
    test.beforeEach(async ({ page }) => {
      // The seed's measurement dates are fixed and the page asks only for the last 30 days
      await page.clock.setFixedTime('2026-12-05T12:00:00+08:00')
      await goto(page, '/fitness/measurements')
    })

    test('should display page with period selector and history', async ({ page }) => {
      await expect(page.getByRole('heading', { level: 1, name: '體態記錄' })).toBeVisible()
      const period = page.getByRole('group', { name: '期間' })
      await expect(period.getByRole('button', { name: '7 天' })).toBeVisible()
      await expect(period.getByRole('button', { name: '30 天' })).toHaveAttribute('aria-pressed', 'true')
      await expect(period.getByRole('button', { name: '90 天' })).toBeVisible()
      await expect(page.getByRole('heading', { name: '歷史記錄' })).toBeVisible()
      await expect(page.getByRole('button', { name: '刪除 2026年12月2日 紀錄' })).toBeVisible()
    })

    test('should show the empty state when there are no measurements', async ({ page }) => {
      await page.route(/\/api\/member\/measurements(\?|$)/, route => route.fulfill({
        json: { success: true, data: { measurements: [], pagination: { total: 0, page: 1, limit: 50, totalPages: 0 } } }
      }))
      await goto(page, '/fitness/measurements')

      await expect(page.getByRole('heading', { name: '還沒有體態記錄' })).toBeVisible()
    })

    test('should navigate back to fitness page', async ({ page }) => {
      await page.getByRole('link', { name: '返回' }).click()

      await expect(page).toHaveURL(/\/fitness$/)
    })

    test('should navigate to new measurement form', async ({ page }) => {
      await page.getByRole('button', { name: '記錄體態' }).click()

      await expect(page).toHaveURL(/\/fitness\/measurements\/new$/)
    })
  })

  test.describe('New Measurement Page', () => {
    test('should display new measurement form fields', async ({ page }) => {
      await goto(page, '/fitness/measurements/new')

      await expect(page.getByRole('heading', { level: 1, name: '記錄體態' })).toBeVisible()
      await expect(page.getByLabel('日期')).toBeVisible()
      await expect(page.locator('#weight')).toBeVisible()
      await expect(page.locator('#body_fat')).toBeVisible()
      await expect(page.locator('#muscle_mass')).toBeVisible()
      await expect(page.locator('#bmi')).toBeVisible()
    })
  })
})
