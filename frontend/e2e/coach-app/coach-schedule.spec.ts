/**
 * Coach App Schedule E2E Tests
 *
 * Weekly schedule display and week navigation.
 */
import { test, expect, type Page } from '@playwright/test'
import { loginAsCoach, goto } from '../fixtures/auth'

const dayCards = (page: Page) => page.getByRole('group', { name: /^週[一二三四五六日]/ })
const weekRange = (page: Page) => page.getByText(/^\d+\/\d+ - \d+\/\d+$/)

test.describe('Schedule Page', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsCoach(page)
    await goto(page, '/schedule')
  })

  test('should display schedule page with title', async ({ page }) => {
    await expect(page.locator('h1')).toHaveText('週行事曆')
  })

  test('should display week navigation controls', async ({ page }) => {
    await expect(page.getByRole('button', { name: /^(上一週|下一週)$/ })).toHaveCount(2)
    await expect(page.getByRole('button', { name: '今天' })).toBeVisible()
  })

  test('should display 7 day cards', async ({ page }) => {
    await expect(dayCards(page)).toHaveCount(7)
  })

  test('should highlight today card', async ({ page }) => {
    await expect(dayCards(page).and(page.locator('[aria-current="date"]'))).toHaveCount(1)
  })

  test('should show class count for each day', async ({ page }) => {
    await expect(dayCards(page)).toHaveCount(7)
    await expect(dayCards(page).getByText(/\d+ 堂課/)).toHaveCount(7)
    await expect(dayCards(page).first().getByText(/\d+ 堂課/)).toContainText('堂課')
  })

  test('should display week stats', async ({ page }) => {
    const stats = page.getByRole('region', { name: '本週統計' })
    await expect(stats.getByText('本週課程')).toBeVisible()
    await expect(stats.getByText('已完成')).toBeVisible()
    await expect(stats.getByText('待上課')).toBeVisible()
  })
})

test.describe('Week Navigation', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsCoach(page)
    await goto(page, '/schedule')
  })

  test('should navigate to previous week', async ({ page }) => {
    const initialText = await weekRange(page).innerText()

    await page.getByRole('button', { name: '上一週' }).click()

    await expect(weekRange(page)).not.toHaveText(initialText)
  })

  test('should navigate to next week', async ({ page }) => {
    const initialText = await weekRange(page).innerText()

    await page.getByRole('button', { name: '下一週' }).click()

    await expect(weekRange(page)).not.toHaveText(initialText)
  })

  test('should return to current week when clicking today', async ({ page }) => {
    const initialText = await weekRange(page).innerText()

    await page.getByRole('button', { name: '上一週' }).click()
    await expect(weekRange(page)).not.toHaveText(initialText)

    await page.getByRole('button', { name: '今天' }).click()
    await expect(weekRange(page)).toHaveText(initialText)
  })
})
