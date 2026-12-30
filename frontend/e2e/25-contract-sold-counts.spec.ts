import { randomInt } from 'node:crypto'
import { test, expect } from '@playwright/test'
import { addDays, localToday } from '../../backend/src/utils/report-dates'
import { goto, login } from './fixtures/auth'
import { apiData } from './fixtures/api'

test('editing a plan preserves the sold lessons and end date on an existing contract', async ({ page }) => {
  await login(page)
  const suffix = crypto.randomUUID().slice(0, 8)
  const { employee: { branchId } } = await apiData<{ employee: { branchId: string } }>(page.request, '/auth/me')
  const member = await apiData<{ id: string }>(page.request, '/members', {
    method: 'POST',
    data: { branchId, fullName: `堂數會員 ${suffix}`, phone: `09${randomInt(10_000_000, 100_000_000)}`, status: 'EXPIRED' },
  }, 201)

  const name = `教練課 ${suffix}`
  await goto(page, '/plans/new')
  await page.locator('#plan-name').fill(name)
  await page.locator('#plan-code').fill(`PT-${suffix}`)
  await page.getByRole('button', { name: '計次制' }).click()
  await page.locator('#plan-price').fill('4000')
  await page.locator('#plan-classes').fill('4')
  await page.getByLabel('每堂有效天數').fill('10')
  await expect(page.getByText('4 堂，有效 40 天')).toBeVisible()
  await page.locator('form button[type="submit"]').click()
  await expect(page).toHaveURL(/\/plans$/)

  await goto(page, `/contracts/new?member=${member.id}`)
  const planId = await page.locator('option').filter({ hasText: name }).getAttribute('value')
  await page.locator('select').filter({ hasText: name }).selectOption(planId!)
  await page.locator('select').filter({ has: page.locator(`option[value="${branchId}"]`) }).selectOption(branchId)
  const start = addDays(localToday(), 1)
  const end = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'long', timeZone: 'Asia/Taipei' }).format(new Date(addDays(start, 40)))
  await page.locator('input[type="date"]').fill(start)
  await expect(page.getByText(`40 天，至 ${end}`)).toBeVisible()
  const next = page.getByRole('button', { name: '下一步' })
  await next.click()
  await next.click()
  await page.getByRole('button', { name: '先存草稿' }).click()
  await expect(page).toHaveURL(/\/contracts\/[\da-f-]{36}$/)
  const contractPath = new URL(page.url()).pathname
  const checkContract = async () => {
    await expect(page.getByText('4 / 4', { exact: true })).toBeVisible()
    await expect(page.getByText(end, { exact: true }).first()).toBeVisible()
  }
  await checkContract()

  await goto(page, `/plans/${planId}/edit`)
  await expect(page.getByLabel('每堂有效天數')).toHaveValue('10')
  await page.locator('#plan-classes').fill('8')
  await page.locator('form button[type="submit"]').click()
  await expect(page).toHaveURL(/\/plans$/)
  await expect(page.locator('article').filter({ hasText: name })).toContainText('有效 80 天')

  await goto(page, contractPath)
  await checkContract()
  await goto(page, `/members/${member.id}`)
  await expect(page.getByRole('link', { name: new RegExp(name) })).toContainText('剩 4／共 4 堂')
})
