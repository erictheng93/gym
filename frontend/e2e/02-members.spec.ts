import { test, expect, type Page } from '@playwright/test'
import { login, TEST_USERS, goto } from './fixtures/auth'

const searchInput = (page: Page) => page.getByRole('textbox', { name: '搜尋會員' })
const memberRow = (page: Page, text: string) => page.getByRole('row').filter({ hasText: text })

test.describe('會員管理', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USERS.admin)
  })

  test('搜尋會員只顯示符合的結果', async ({ page }) => {
    await goto(page, '/members')
    await expect(page.getByRole('heading', { level: 1, name: '會員管理' })).toBeVisible()

    await searchInput(page).fill('趙小明')
    // Header + the one match: an unfiltered first page may not contain 錢美美 either
    await expect(page.getByRole('row')).toHaveCount(2)
    await expect(memberRow(page, '趙小明')).toBeVisible()
  })

  test('新增會員必填欄位未填時顯示驗證錯誤並停留在表單', async ({ page }) => {
    await goto(page, '/members/new')
    await expect(page.getByRole('heading', { level: 1, name: '新增會員' })).toBeVisible()

    await page.locator('button[type="submit"]').click()

    await expect(page.locator('.form-field-error').first()).toBeVisible()
    await expect(page).toHaveURL('/members/new')
  })

  test('新增會員成功後回到列表並可搜尋到', async ({ page }) => {
    const stamp = Date.now().toString()
    const name = `E2E會員${stamp.slice(-6)}`

    await goto(page, '/members/new')
    await page.getByPlaceholder('請輸入會員姓名').fill(name)
    await page.getByPlaceholder('0912345678').fill(`09${stamp.slice(-8)}`)
    await page.locator('button[type="submit"]').click()

    await expect(page).toHaveURL('/members')
    await searchInput(page).fill(name)
    await expect(memberRow(page, name)).toBeVisible()
  })
})
