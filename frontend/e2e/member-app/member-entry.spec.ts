/**
 * E2E Tests for Member Home (QR entry code) page
 */
import { test, expect } from '@playwright/test'
import { loginAsMember, goto } from '../fixtures/auth'

test.describe('Member Entry (QR Code)', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsMember(page)
    await goto(page, '/')
  })

  test('should display QR code and member code', async ({ page }) => {
    await expect(page.locator('img.qr-image')).toBeVisible()
    await expect(page.getByLabel('會員編號')).toHaveText('MEM001')
  })

  test('signed-in shell has a working light/dark toggle', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' })
    await page.getByRole('button', { name: '切換深色模式' }).click()
    await expect(page.locator('html')).toHaveClass(/theme-dark/)
    await page.getByRole('button', { name: '切換淺色模式' }).click()
    await expect(page.locator('html')).toHaveClass(/theme-light/)
  })

  test('desktop sidebar links to fitness and keeps it highlighted on sub-pages', async ({ page }) => {
    const fitness = page.getByRole('complementary').getByRole('link', { name: '健身' })
    await fitness.click()
    await expect(page).toHaveURL(/\/fitness$/)
    await goto(page, '/fitness/goals')
    await expect(fitness).toHaveClass(/active/)
  })

  test('should display countdown timer', async ({ page }) => {
    await expect(page.getByRole('timer')).toHaveAccessibleName(/剩餘 \d+ 秒/)
  })

  test('should have an accessible refresh button', async ({ page }) => {
    await expect(page.getByRole('button', { name: '立即刷新 QR Code' })).toBeVisible()
  })

  test('should display active membership status', async ({ page }) => {
    const status = page.getByRole('link', { name: /會籍狀態/ })
    await expect(status).toBeVisible()
    await expect(status).toContainText('有效會員')
  })

  test.describe('Quick Actions', () => {
    test('should navigate to bookings', async ({ page }) => {
      await page.getByRole('navigation', { name: '快速操作' }).getByRole('link', { name: '預約課程' }).click()
      await expect(page).toHaveURL(/\/bookings$/)
    })

    test('should navigate to contracts', async ({ page }) => {
      await page.getByRole('navigation', { name: '快速操作' }).getByRole('link', { name: '我的合約' }).click()
      await expect(page).toHaveURL(/\/contracts$/)
    })

    test('should navigate to fitness tracking', async ({ page }) => {
      await page.getByRole('navigation', { name: '快速操作' }).getByRole('link', { name: '健身追蹤' }).click()
      await expect(page).toHaveURL(/\/fitness$/)
    })
  })
})

test('retired desk links direct the visitor to show their member QR at reception', async ({ page }) => {
  await page.goto('/entry#desk-token')
  await expect(page.getByRole('status')).toHaveText('請在櫃台出示會員入場碼，由櫃台人員掃描。')
  await expect(page).toHaveURL(/\/entry$/)
})

test('a signed-in member can open their personal code from an old desk link', async ({ page }) => {
  await loginAsMember(page)
  await page.goto('/entry#desk-token')
  await expect(page.getByRole('button', { name: '確認入場' })).toHaveCount(0)
  await page.getByRole('link', { name: '開啟會員入場碼' }).click()
  await expect(page.locator('img.qr-image')).toBeVisible()
})
