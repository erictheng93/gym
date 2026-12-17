/**
 * E2E Tests for Member Profile page
 * Seed: member1 = 趙小明 / MEM001 / member1@example.com. Edits are never saved.
 */
import { test, expect } from '@playwright/test'
import { loginAsMember, goto } from '../fixtures/auth'

test.describe('Member Profile', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsMember(page)
    await goto(page, '/profile')
  })

  test('should display profile header with member info', async ({ page }) => {
    await expect(page.getByRole('heading', { level: 1, name: '趙小明' })).toBeVisible()
    await expect(page.getByRole('main').getByText('MEM001', { exact: true })).toBeVisible()
    await expect(page.getByText('有效會員', { exact: true })).toBeVisible()
  })

  test('should display member details', async ({ page }) => {
    const row = (label: string) => page.locator('.list-row').filter({ hasText: label })
    await expect(row('姓名')).toContainText('趙小明')
    await expect(row('手機')).toContainText('0911111111')
    await expect(row('Email')).toContainText('member1@example.com')
  })

  test('should display stats card', async ({ page }) => {
    const stats = page.getByRole('region', { name: '會員概況' })
    await expect(stats.getByText('會員年資')).toBeVisible()
    await expect(stats.getByText('合約狀態')).toBeVisible()
    await expect(stats.getByText('所屬分店')).toBeVisible()
  })

  test('should enter and cancel edit mode', async ({ page }) => {
    await page.getByRole('button', { name: '編輯' }).click()

    await expect(page.locator('#edit-name')).toHaveValue('趙小明')
    // Phone is not a plain edit field: it changes only through SMS verification
    await expect(page.locator('#edit-phone')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '儲存' })).toBeVisible()

    await page.getByRole('button', { name: '取消' }).click()

    await expect(page.getByRole('button', { name: '編輯' })).toBeVisible()
    await expect(page.locator('#edit-name')).toBeHidden()
  })

  test('should open the verified phone change and cancel it', async ({ page }) => {
    await page.getByRole('button', { name: '變更手機號碼' }).click()

    await expect(page.locator('#change-phone')).toBeVisible()
    await expect(page.getByRole('button', { name: '發送驗證碼' })).toBeVisible()

    // Invalid number is refused client-side, no code is requested
    await page.locator('#change-phone').fill('12345')
    await page.getByRole('button', { name: '發送驗證碼' }).click()
    await expect(page.locator('#change-phone-error')).toContainText('請輸入有效的手機號碼')

    await page.getByRole('button', { name: '取消' }).click()
    await expect(page.getByRole('button', { name: '編輯' })).toBeVisible()
    await expect(page.locator('#change-phone')).toHaveCount(0)
  })

  test('should show theme options', async ({ page }) => {
    await expect(page.getByText('外觀主題')).toBeVisible()
    await expect(page.getByRole('button', { name: '淺色', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '深色', exact: true })).toBeVisible()
  })

  test('should show menu items', async ({ page }) => {
    for (const label of ['健身追蹤', '入場紀錄', '付款紀錄', '通知設定', '問題回報', '聯絡客服']) {
      await expect(page.getByRole('link', { name: new RegExp(label) })).toBeVisible()
    }
  })

  test('should navigate to fitness tracking', async ({ page }) => {
    await page.getByRole('link', { name: /健身追蹤/ }).click()

    await expect(page).toHaveURL(/\/fitness$/)
  })

  test('should show logout button', async ({ page }) => {
    await expect(page.getByRole('button', { name: '登出' })).toBeVisible()
  })
})
