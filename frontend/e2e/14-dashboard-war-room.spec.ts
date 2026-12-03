import { test, expect } from '@playwright/test'
import { login, TEST_USERS, goto } from './fixtures/auth'

test.describe('戰情室 Dashboard', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USERS.admin)
    await goto(page, '/dashboard/war-room')
    await expect(page.getByRole('heading', { level: 1, name: '戰情室' })).toBeVisible()
  })

  test('顯示四張 KPI 卡片', async ({ page }) => {
    const titles = page.locator('.kpi-grid .kpi-title')
    await expect(titles).toHaveText(['今日營收', '活躍會員', '到期警示', '今日入場'])
  })

  test('期間切換按鈕會改變選取狀態', async ({ page }) => {
    const buttons = page.getByRole('group', { name: '期間' }).getByRole('button')
    await expect(buttons).toHaveText(['今日', '本週', '本月', '今年'])
    await expect(buttons.filter({ hasText: '今日' })).toHaveAttribute('aria-pressed', 'true')

    await buttons.filter({ hasText: '本月' }).click()

    await expect(buttons.filter({ hasText: '本月' })).toHaveAttribute('aria-pressed', 'true')
    await expect(buttons.filter({ hasText: '今日' })).toHaveAttribute('aria-pressed', 'false')
  })

  test('顯示合約到期警示區塊', async ({ page }) => {
    await expect(page.getByRole('heading', { name: '合約到期警示' })).toBeVisible()
  })

  test('匯出 KPI 數據 (JSON) 會下載檔案', async ({ page }) => {
    await page.getByRole('button', { name: '匯出', exact: true }).click()
    const downloadPromise = page.waitForEvent('download')
    await page.getByRole('button', { name: 'KPI 數據 (JSON)' }).click()
    const download = await downloadPromise

    expect(download.suggestedFilename()).toMatch(/^kpis-\d{4}-\d{2}-\d{2}\.json$/)
  })

  test('HQ 管理員可看到分店選擇器', async ({ page }) => {
    const select = page.getByRole('combobox', { name: '分店' })
    await expect(select).toBeVisible()
    await expect(select.locator('option')).not.toHaveCount(1)
  })
})
