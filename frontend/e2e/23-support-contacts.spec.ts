import { test, expect } from '@playwright/test'
import { goto, login } from './fixtures/auth'

// Leaves the seeded gym as it was: the contacts are cleared again at the end.
test('the support contacts and questions set in 系統設定 are saved, checked and can be cleared', async ({ page }) => {
  await login(page)
  const line = page.getByLabel('LINE 官方帳號 ID（以 @ 開頭）'), email = page.getByLabel('客服 Email')
  const save = async (lineId: string, address: string) => {
    await line.fill(lineId)
    await email.fill(address)
    const saved = page.waitForResponse(r => r.url().endsWith('/api/tenant/settings') && r.request().method() === 'PATCH')
    await page.getByRole('button', { name: '儲存變更' }).click()
    expect((await saved).status()).toBe(200)
  }
  await goto(page, '/admin/settings')
  await save('@e2e.gym', 'help@e2e.test')
  try {
    await page.reload()
    await expect(line).toHaveValue('@e2e.gym')
    await expect(email).toHaveValue('help@e2e.test')
    await page.getByRole('button', { name: '新增問題' }).click()
    await page.getByLabel('第 1 題問題').fill('如何退費？')
    await page.getByLabel('第 1 題答案').fill('請洽櫃檯')
    await save('@e2e.gym', 'help@e2e.test')
    await page.reload()
    await expect(page.getByLabel('第 1 題答案')).toHaveValue('請洽櫃檯')
    await line.fill('no-at-sign')
    expect(await line.evaluate((el: HTMLInputElement) => el.checkValidity())).toBe(false)
  } finally {
    await page.reload()
    await expect(line).toHaveValue('@e2e.gym')
    const remove = page.getByRole('button', { name: '刪除第 1 題' })
    if (await remove.count()) await remove.click()
    await save('', '')
  }
})
