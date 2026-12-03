import { test, expect } from '@playwright/test'
import { login, TEST_USERS, goto } from './fixtures/auth'

test.describe('BI 報表', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USERS.admin)
  })

  test('營運報表顯示營收趨勢、熱門方案與匯出區塊', async ({ page }) => {
    await goto(page, '/reports')

    await expect(page.getByRole('heading', { level: 1, name: '營運報表' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '營收趨勢' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '熱門方案' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '匯出報表' })).toBeVisible()
  })

  test('戰情室的到期合約連結會開啟清單', async ({ page }) => {
    await page.route('**/api/reports/contract-expiry?**', route => route.fulfill({
      json: { success: true, data: [{
        id: 'expiring-contract', contractNo: 'C20260001', member: { fullName: '測試會員' }, endDate: '2026-12-08'
      }] }
    }))
    await goto(page, '/reports?tab=contract-expiry')
    const row = page.getByRole('region', { name: '即將到期合約' }).getByRole('link', { name: /C20260001/ })
    await expect(row).toHaveAttribute('href', '/contracts/expiring-contract')
  })

  test('營運報表期間切換會改變選取狀態', async ({ page }) => {
    await goto(page, '/reports')
    const tabs = page.getByRole('group', { name: '期間' }).getByRole('button')
    await expect(tabs.first()).toBeVisible()

    const last = tabs.last()
    await last.click()
    await expect(last).toHaveAttribute('aria-pressed', 'true')
    await expect(tabs.first()).toHaveAttribute('aria-pressed', 'false')
  })

  test('較慢的舊報表不會覆蓋新期間的數字', async ({ page }) => {
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    let oldRequests = 0
    let finished = 0
    await page.route('**/api/reports/revenue?**', async route => {
      const old = oldRequests < 2
      oldRequests++
      if (old) await held
      await route.fulfill({ json: { success: true, data: { total: old ? 123 : 456 } } })
      if (old) finished++
    })
    try {
      await goto(page, '/reports')
      await expect.poll(() => oldRequests).toBe(2)
      await page.getByRole('group', { name: '期間' }).getByRole('button').first().click()
      const revenue = page.locator('.hero-number .display-number')
      await expect(revenue).toContainText('456')
      release()
      await expect.poll(() => finished).toBe(2)
      await page.waitForLoadState('networkidle')
      await expect(revenue).toContainText('456')
    } finally {
      release()
    }
  })

  test('會員分析顯示統計卡與分佈圖', async ({ page }) => {
    await goto(page, '/admin/member-analytics')

    await expect(page.getByRole('heading', { level: 1, name: '會員分析' })).toBeVisible()
    // Stat tiles are labelled cards, not headings; chart cards have h2 titles
    for (const label of ['總會員數', '活躍會員', '流失率']) {
      await expect(page.getByText(label).first()).toBeVisible()
    }
    for (const name of ['年齡分佈', '性別分佈']) {
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
    }
  })

  test('系統分析：管理員可看到 API 使用統計', async ({ page }) => {
    await goto(page, '/admin/analytics')

    await expect(page.getByRole('heading', { level: 1, name: '系統分析' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'API 使用統計' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '權限不足' })).toHaveCount(0)
  })
})

test.describe('系統分析權限', () => {
  test('非管理員/店長（教練帳號）看到權限不足', async ({ page }) => {
    await login(page, TEST_USERS.coach)
    await goto(page, '/admin/analytics')

    await expect(page.getByRole('heading', { name: '權限不足' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'API 使用統計' })).toHaveCount(0)
  })
})
