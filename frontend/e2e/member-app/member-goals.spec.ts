/**
 * E2E Tests for Member Fitness Goals
 * Seed: member1 has 2 IN_PROGRESS goals and 1 ACHIEVED goal, none abandoned.
 * The empty state of the active tab is asserted with the goals list mocked empty.
 */
import { test, expect, type Page } from '@playwright/test'
import { loginAsMember, goto } from '../fixtures/auth'

test.describe('Member Fitness Goals', () => {
  const statusTabs = (page: Page) => page.getByRole('group', { name: '目標狀態' })

  test.beforeEach(async ({ page }) => {
    await loginAsMember(page)
    await goto(page, '/fitness/goals')
  })

  test('should display goals page with status tabs', async ({ page }) => {
    await expect(page.getByRole('heading', { level: 1, name: '健身目標' })).toBeVisible()
    await expect(statusTabs(page).getByRole('button', { name: /進行中/ })).toHaveAttribute('aria-pressed', 'true')
    await expect(statusTabs(page).getByRole('button', { name: '已達成' })).toBeVisible()
    await expect(statusTabs(page).getByRole('button', { name: '已放棄' })).toBeVisible()
  })

  test('should show empty state with create button on active tab', async ({ page }) => {
    await page.route(/\/api\/member\/goals(\?|$)/, route => route.fulfill({ json: { success: true, data: { goals: [] } } }))
    await goto(page, '/fitness/goals')
    await expect(page.getByRole('heading', { name: '沒有進行中的目標' })).toBeVisible()
    // the header add button is also named 設定目標; the empty-state CTA is the one with visible text
    await expect(page.getByRole('button', { name: '設定目標' }).filter({ hasText: '設定目標' })).toBeVisible()
  })

  test('should switch between tabs', async ({ page }) => {
    const achievedTab = statusTabs(page).getByRole('button', { name: '已達成' })
    await achievedTab.click()
    await expect(achievedTab).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('heading', { name: '十月每週至少運動 3 次' })).toBeVisible()

    const abandonedTab = statusTabs(page).getByRole('button', { name: '已放棄' })
    await abandonedTab.click()
    await expect(abandonedTab).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('heading', { name: '沒有放棄的目標' })).toBeVisible()
  })

  test('should navigate back to fitness page', async ({ page }) => {
    await page.getByRole('link', { name: '返回' }).click()
    await expect(page).toHaveURL(/\/fitness$/)
  })

  test('should navigate to new goal form and show its fields', async ({ page }) => {
    await page.getByRole('button', { name: '設定目標' }).click()

    await expect(page).toHaveURL(/\/fitness\/goals\/new$/)
    await expect(page.getByRole('heading', { name: '設定目標' })).toBeVisible()
    await expect(page.getByLabel('目標描述')).toBeVisible()
    await expect(page.getByLabel('目標日期（選填）')).toBeVisible()
  })
})
