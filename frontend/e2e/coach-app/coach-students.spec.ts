/**
 * Coach App Students Management E2E Tests
 *
 * Student list page: search and filter controls.
 */
import { test, expect } from '@playwright/test'
import { loginAsCoach, goto } from '../fixtures/auth'

test.describe('Students List', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsCoach(page)
    await goto(page, '/students')
  })

  test('should display students page with title', async ({ page }) => {
    await expect(page.locator('h1')).toHaveText('學員管理')
  })

  test('signed-in shell has a working light/dark toggle', async ({ page }) => {
    const wasDark = await page.locator('html').evaluate(el => el.classList.contains('dark'))
    await page.getByRole('button', { name: wasDark ? '切換淺色模式' : '切換深色模式' }).click()
    await expect(page.locator('html')).toHaveClass(wasDark ? /^(?!.*\bdark\b)/ : /\bdark\b/)
  })

  test('should display search bar', async ({ page }) => {
    await expect(page.getByPlaceholder('搜尋學員姓名、電話或會員編號')).toBeVisible()
  })

  test('should display filter pills', async ({ page }) => {
    for (const label of ['全部', '主教練', '副教練', '有效合約']) {
      await expect(page.getByRole('button', { name: label, exact: true })).toBeVisible()
    }
  })

  test('should mark the role filter pill active when clicked', async ({ page }) => {
    const primary = page.getByRole('button', { name: '主教練', exact: true })
    await primary.click()

    await expect(primary).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('button', { name: '全部', exact: true })).toHaveAttribute('aria-pressed', 'false')
  })

  // The redesign dropped the custom clear button; the type=search input clears natively with Escape
  test('should clear the search query with Escape once typed', async ({ page }) => {
    const searchInput = page.getByRole('searchbox', { name: '搜尋學員' })
    await searchInput.fill('測試')
    await expect(searchInput).toHaveValue('測試')

    await searchInput.press('Escape')
    await expect(searchInput).toHaveValue('')
  })

  // Seed: 趙小明 is assigned to coach.chen, 鄭美麗 to coach.lin
  test('should list only the coach\'s own students', async ({ page }) => {
    await expect(page.locator('.list-row').filter({ hasText: '趙小明' })).toBeVisible()
    await expect(page.getByText('鄭美麗')).toHaveCount(0)
  })
})
