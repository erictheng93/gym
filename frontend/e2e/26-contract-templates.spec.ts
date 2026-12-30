import { randomInt } from 'node:crypto'
import { test, expect, type Page } from '@playwright/test'
import { addDays, localToday } from '../../backend/src/utils/report-dates'
import { backdateReview } from '../../backend/tests/e2e-contract-review-fixture'
import { apiData } from './fixtures/api'
import { goto, login, TEST_USERS } from './fixtures/auth'
import { signPad } from './fixtures/signature'

async function draft(page: Page, birthday?: string) {
  await login(page, TEST_USERS.frontDesk)
  const { employee: { branchId } } = await apiData<{ employee: { branchId: string } }>(page.request, '/auth/me')
  const plans = await apiData<{ id: string; code: string }[]>(page.request, '/membership-plans')
  const planId = plans.find(p => p.code === 'CLASS10')!.id
  const fullName = '審閱會員' + crypto.randomUUID().slice(0, 8)
  const member = await apiData<{ id: string }>(page.request, '/members', {
    method: 'POST', data: { branchId, fullName, birthday, phone: '09' + randomInt(10_000_000, 100_000_000) },
  }, 201)
  const startDate = localToday()
  const { id } = await apiData<{ id: string }>(page.request, '/contracts', {
    method: 'POST',
    data: { memberId: member.id, branchId, planId, startDate, endDate: addDays(startDate, 61), totalAmount: 5000 },
  }, 201)
  return { id, fullName, memberId: member.id, path: '/contracts/' + id }
}

async function publish(admin: Page, title: string) {
  await admin.getByLabel('範本名稱').fill(title)
  await admin.getByLabel('合約條款').fill(title + '，會員 {{會員姓名}} 同意示範條款。\n簽約日 {{簽約日}}')
  const button = admin.getByRole('button', { name: '發布新版本' })
  await button.click()
  await admin.getByRole('alertdialog').getByRole('button', { name: '發布' }).click()
  await expect(admin.getByText('尚未發布')).toHaveCount(0)
  await expect(button).toBeDisabled()
}

test('a minor signs after review at 375 × 667 and the archived PDF survives a new version', async ({ page, browser }) => {
  test.setTimeout(90_000)
  const admin = await browser.newPage()
  await login(admin)
  await goto(admin, '/admin/contract-templates')
  const title = '虛構條款' + crypto.randomUUID().slice(0, 8)
  await publish(admin, title)

  await page.setViewportSize({ width: 375, height: 667 })
  const today = localToday()
  const { id, fullName, path } = await draft(page, (Number(today.slice(0, 4)) - 17) + '-01-01')
  await goto(page, path)
  const sign = page.getByRole('button', { name: '合約簽署' })
  await expect(page.getByText('尚未交付')).toBeVisible()
  await expect(sign).toHaveCount(0)
  await page.getByRole('button', { name: '交付合約供審閱' }).click()
  const earliest = addDays(today, 4)
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText(earliest)
  await confirm.getByRole('button', { name: '確認交付' }).click()
  await expect(page.getByText(`已於 ${today} 交付，最早 ${earliest} 可簽名`)).toBeVisible()
  await expect(sign).toBeDisabled()
  const delivered = new Date(await backdateReview(id))
  await goto(page, path)
  await sign.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(`${earliest} 至 ${addDays(today, 65)}`)
  await expect(dialog).toContainText(`${title}，會員 ${fullName}`)
  await expect(dialog).toContainText('NT$ 5,000')
  await expect(dialog).toContainText('簽約日 ' + today)
  await expect(dialog).toContainText(`${delivered.getUTCFullYear() - 1911} 年 ${delivered.getUTCMonth() + 1} 月 ${delivered.getUTCDate()} 日交由消費者審閱`)
  await dialog.getByRole('checkbox').check()
  await signPad(page, 0)
  const save = dialog.getByRole('button', { name: '儲存簽名' })
  await expect(save).toBeDisabled()
  await dialog.getByLabel('法定代理人姓名').fill('王家長')
  await dialog.getByLabel('法定代理人電話').fill('0900000000')
  await signPad(page, 1)
  await signPad(page, 2)
  await save.click()
  const pdf = page.getByRole('link', { name: '下載簽署版 PDF' })
  await expect(pdf).toBeVisible()
  const url = (await pdf.getAttribute('href'))!
  const download = async () => {
    const response = await page.request.get(url)
    expect(response.status()).toBe(200)
    const bytes = await response.body()
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-')
    return bytes
  }
  const original = await download()
  await publish(admin, title + '新版')
  expect((await download()).equals(original)).toBe(true)
  await admin.close()
})

test('adding a missing birthday enables signing and a name change clears all ink and consent', async ({ page }) => {
  const { id, memberId, path, fullName } = await draft(page)
  await backdateReview(id)
  await goto(page, path)
  await page.getByRole('button', { name: '合約簽署' }).click()
  const dialog = page.getByRole('dialog')
  const pads = dialog.locator('canvas')
  await dialog.getByLabel('會員生日').fill('1990-01-01')
  await expect(pads).toHaveCount(0)
  await dialog.getByRole('button', { name: '儲存生日' }).click()
  await expect(pads).toHaveCount(2)
  const ink = () => pads.evaluateAll(canvases => canvases.map(canvas => {
    const pad = canvas as HTMLCanvasElement
    return pad.getContext('2d')!.getImageData(0, 0, pad.width, pad.height).data.some(value => value !== 0)
  }))
  await dialog.getByRole('checkbox').check()
  await signPad(page, 0)
  await signPad(page, 1)
  expect(await ink()).toEqual([true, true])
  const newName = fullName + '更名'
  await apiData(page.request, '/members/' + memberId, { method: 'PATCH', data: { fullName: newName } })
  await dialog.getByRole('button', { name: '儲存簽名' }).click()
  await expect(dialog).toContainText(newName)
  await expect(dialog.getByRole('checkbox')).not.toBeChecked()
  expect(await ink()).toEqual([false, false])
})
