/**
 * E2E Tests for Member Notification Settings
 */
import { test, expect } from '@playwright/test'
import { loginAsMember, goto } from '../fixtures/auth'

test.describe('Member Notifications', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsMember(page)
    await goto(page, '/profile/notifications')
  })

  test('should display settings tab with channels and notification types', async ({ page }) => {
    await expect(page.getByRole('heading', { level: 1, name: '通知設定' })).toBeVisible()
    await expect(page.getByRole('button', { name: '設定', exact: true })).toHaveClass(/active/)

    await expect(page.getByRole('heading', { name: '通知管道' })).toBeVisible()
    for (const channel of ['推播通知', 'Email', '簡訊']) {
      await expect(page.getByRole('heading', { name: channel, exact: true })).toBeVisible()
    }
    await expect(page.getByRole('switch', { name: 'LINE 通知' })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: '通知類型' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '勿擾時段' })).toBeVisible()
  })

  // The demo seed gives this member notification history; the empty state must not flash while it loads
  test('should show seeded notification history with read badges', async ({ page }) => {
    await page.getByRole('button', { name: '歷史紀錄' }).click()

    await expect(page.getByText('歡迎使用 Gym Nexus')).toBeVisible()
    await expect(page.getByText('已讀', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('未讀', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('尚無通知紀錄')).toHaveCount(0)
  })
})

test('home and notification settings load without the Notification API', async ({ page }) => {
  await page.addInitScript(() => { Reflect.deleteProperty(window, 'Notification') })
  await loginAsMember(page)
  await expect(page.locator('img.qr-image')).toBeVisible()
  await goto(page, '/profile/notifications')
  await expect(page.getByRole('heading', { name: '通知設定' })).toBeVisible()
})
