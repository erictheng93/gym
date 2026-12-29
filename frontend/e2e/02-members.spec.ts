import { test, expect, type Page } from '@playwright/test'
import { login, TEST_USERS, goto } from './fixtures/auth'

const searchInput = (page: Page) => page.getByRole('textbox', { name: '搜尋會員' })
const memberRow = (page: Page, text: string) => page.getByRole('row').filter({ hasText: text })

test.describe('會員管理', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USERS.admin)
  })

  test('缺電話會員的證號對管理員顯示全碼，櫃檯只看末四碼且更名保留原資料', async ({ page, browser }) => {
    const name = '缺電話測試' + crypto.randomUUID().slice(0, 8)
    const address = '測試街 12 號'
    const notes = '預約前請先確認時段'
    await goto(page, '/members/new')
    await page.getByPlaceholder('請輸入會員姓名').fill(name)
    await page.getByRole('combobox').selectOption({ label: 'Gym Nexus 台北總店' })
    await page.getByLabel('身分證號').fill('A123456789')
    await page.getByLabel('地址').fill(address)
    await page.locator('form textarea').fill(notes)
    await page.locator('button[type="submit"]').click()
    await expect(page).toHaveURL('/members')
    await page.setViewportSize({ width: 390, height: 844 })
    const missing = page.getByRole('button', { name: '缺電話', exact: true })
    await missing.click()
    await expect(missing).toHaveAttribute('aria-pressed', 'true')
    await searchInput(page).fill(name)
    await expect(page.getByRole('row')).toHaveCount(2)
    await expect(memberRow(page, name).getByRole('cell').last()).toBeInViewport({ ratio: 1 })
    await memberRow(page, name).click()
    await page.getByRole('link', { name: '查看完整檔案' }).click()
    await expect(page.getByText('A123456789', { exact: true })).toBeVisible()
    const detail = new URL(page.url()).pathname
    const desk = await browser.newPage({ baseURL: new URL(page.url()).origin })
    try {
      await login(desk, TEST_USERS.frontDesk)
      await goto(desk, detail)
      await expect(desk.getByText('****6789', { exact: true })).toBeVisible()
      await expect(desk.locator('body')).not.toContainText('A123456789')
      await goto(desk, detail + '/edit')
      await expect(desk.getByLabel('身分證號')).toHaveValue('')
      await desk.getByPlaceholder('請輸入會員姓名').fill(name + '更名')
      await desk.getByRole('button', { name: '儲存變更' }).click()
      await expect(desk).toHaveURL(detail)
    } finally {
      await desk.close()
    }
    await goto(page, detail)
    for (const text of [name + '更名', 'A123456789', address, notes]) {
      await expect(page.getByText(text, { exact: true })).toBeVisible()
    }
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
