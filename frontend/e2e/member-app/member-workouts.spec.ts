/**
 * E2E Tests for Member Workouts
 * Seed: member1 has 7 workouts (3 this week: 3 days / 155 min).
 * The empty state is asserted with the workouts list mocked empty.
 */
import { test, expect } from '@playwright/test'
import { loginAsMember, goto } from '../fixtures/auth'

test.describe('Member Workouts', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsMember(page)
  })

  test.describe('Workouts List Page', () => {
    test.beforeEach(async ({ page }) => {
      await goto(page, '/fitness/workouts')
    })

    test('should display page with period selector, stats and history', async ({ page }) => {
      await expect(page.getByRole('heading', { level: 1, name: '運動紀錄' })).toBeVisible()
      const period = page.getByRole('group', { name: '統計期間' })
      await expect(period.getByRole('button', { name: '本週' })).toHaveAttribute('aria-pressed', 'true')
      await expect(period.getByRole('button', { name: '本月' })).toBeVisible()
      await expect(page.getByText('運動次數')).toBeVisible()
      await expect(page.getByRole('heading', { name: '歷史紀錄' })).toBeVisible()
    })

    test('should show the empty state when there are no workouts', async ({ page }) => {
      await page.route(/\/api\/member\/workouts(\?|$)/, route => route.fulfill({
        json: { success: true, data: { workouts: [], pagination: { total: 0, page: 1, limit: 20, totalPages: 0 } } }
      }))
      await goto(page, '/fitness/workouts')

      await expect(page.getByRole('heading', { name: '還沒有運動紀錄' })).toBeVisible()
    })

    test('should switch period to monthly', async ({ page }) => {
      const period = page.getByRole('group', { name: '統計期間' })
      const monthBtn = period.getByRole('button', { name: '本月' })
      await monthBtn.click()

      await expect(monthBtn).toHaveAttribute('aria-pressed', 'true')
      await expect(period.getByRole('button', { name: '本週' })).toHaveAttribute('aria-pressed', 'false')
    })

    test('should navigate back to fitness page', async ({ page }) => {
      await page.getByRole('link', { name: '返回' }).click()

      await expect(page).toHaveURL(/\/fitness$/)
    })

    test('should navigate to new workout form', async ({ page }) => {
      await page.getByRole('button', { name: '記錄運動' }).click()

      await expect(page).toHaveURL(/\/fitness\/workouts\/new$/)
    })
  })

  test.describe('New Workout Page', () => {
    test('should display new workout form fields', async ({ page }) => {
      await goto(page, '/fitness/workouts/new')

      await expect(page.getByRole('heading', { level: 1, name: '記錄運動' })).toBeVisible()
      await expect(page.getByLabel('日期')).toBeVisible()
      await expect(page.locator('#duration')).toBeVisible()
      await expect(page.locator('#calories')).toBeVisible()
      await expect(page.getByRole('button', { name: '新增' })).toBeVisible()
    })
  })
})
