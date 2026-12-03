/**
 * E2E Tests for Member Issue Reports
 * Seed: member1 has 2 open (SUBMITTED / IN_PROGRESS) and 1 RESOLVED issue.
 * The empty state is asserted with the issues list mocked empty.
 */
import { test, expect, type Page } from '@playwright/test'
import { loginAsMember, goto } from '../fixtures/auth'

const statusTabs = (page: Page) => page.getByRole('group', { name: '問題狀態' })

test.describe('Member Issue Reports', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsMember(page)
  })

  test.describe('Issues List Page', () => {
    test.beforeEach(async ({ page }) => {
      await goto(page, '/profile/issues')
    })

    test('should display issues page with tabs and open issues', async ({ page }) => {
      await expect(page.getByRole('heading', { level: 1, name: '問題回報' })).toBeVisible()
      await expect(statusTabs(page).getByRole('button', { name: /處理中/ })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByRole('button', { name: /櫃檯對課程取消通知不夠即時/ })).toBeVisible()
    })

    test('should show the empty state when there are no open issues', async ({ page }) => {
      await page.route(/\/api\/member\/issues(\?|$)/, route => route.fulfill({ json: { success: true, data: { issues: [] } } }))
      await goto(page, '/profile/issues')

      await expect(page.getByRole('heading', { name: '沒有處理中的問題' })).toBeVisible()
    })

    test('should switch to resolved tab', async ({ page }) => {
      const resolvedTab = statusTabs(page).getByRole('button', { name: '已結案' })
      await resolvedTab.click()

      await expect(resolvedTab).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByRole('button', { name: /更衣室淋浴間熱水不足/ })).toBeVisible()
    })

    test('should navigate back to profile', async ({ page }) => {
      await page.getByRole('link', { name: '返回' }).click()

      await expect(page).toHaveURL(/\/profile$/)
    })

    test('should navigate to new issue form', async ({ page }) => {
      await page.getByRole('button', { name: '提交問題' }).click()

      await expect(page).toHaveURL(/\/profile\/issues\/new$/)
    })
  })

  test.describe('New Issue Page', () => {
    test('should display the new issue form', async ({ page }) => {
      await goto(page, '/profile/issues/new')

      await expect(page.getByRole('heading', { level: 1, name: '提交問題' })).toBeVisible()
      await expect(page.getByLabel('標題')).toBeVisible()
      await expect(page.getByLabel('詳細說明')).toBeVisible()
      await expect(page.getByRole('button', { name: '提交問題' })).toBeVisible()
    })
  })
})
