import { expect, test } from '@playwright/test'
import { createLegacyFixture } from '../../backend/tests/e2e-legacy-contract-fixture'
import { goto, login, TEST_USERS } from './fixtures/auth'
import { apiOrigin, staffOrigin } from './fixtures/api'

test('櫃檯無法開啟歷史合約全文，店長改連合約不增加查閱紀錄', async ({ page, browser }) => {
  const { member, rows, id, title, end } = await createLegacyFixture(TEST_USERS.manager.email)
  const path = '/members/' + member.id
  const url = apiOrigin + '/api' + path + '/legacy-contracts/' + id
  const desk = await browser.newPage()
  try {
    await login(desk, TEST_USERS.frontDesk)
    await goto(desk, path)
    const list = desk.getByRole('region', { name: '歷史合約' })
    await expect(list).toContainText(title)
    await expect(list.getByRole('button', { name: '查看' })).toHaveCount(0)
    expect((await desk.request.get(url, { headers: { Origin: staffOrigin } })).status()).toBe(403)
  } finally {
    await desk.close()
  }

  await page.setViewportSize({ width: 375, height: 667 })
  await login(page, TEST_USERS.manager)
  await goto(page, path)
  const history = page.getByRole('region', { name: '歷史合約' })
  const view = history.getByRole('button', { name: '查看' })
  await view.click()
  const dialog = page.getByRole('dialog', { name: '歷史合約' })
  await expect(dialog.getByRole('img', { name: '會員簽名' }).locator('path')).toHaveCount(2)
  await expect(dialog).toContainText(id)
  const article = dialog.getByRole('article')
  expect((await article.innerText()).split('\n')).toHaveLength(201)
  await article.evaluate(el => el.scrollIntoView({ block: 'end' }))
  await expect.poll(() => article.evaluate(el => {
    const box = el.closest('.modal-body')!
    return el.getBoundingClientRect().bottom <= box.getBoundingClientRect().bottom + 1 && box.scrollWidth <= box.clientWidth
  })).toBe(true)
  await expect(article).toContainText(end)
  const link = async (index: number) => {
    const row = rows[index]!
    await dialog.getByRole('combobox').selectOption(row.id)
    await dialog.getByLabel('連結理由').fill('核對虛構合約')
    await dialog.getByRole('button', { name: '連結合約' }).click()
    await expect(dialog.getByRole('link', { name: row.contractNo })).toBeVisible()
    await expect(history).toContainText('已連結')
  }
  await link(0)
  await page.reload()
  await expect(history).toContainText('已連結')
  await view.click()
  await expect(dialog.getByRole('link', { name: rows[0]!.contractNo })).toBeVisible()
  await dialog.getByLabel('解除理由').fill('更正合約編號')
  await dialog.getByRole('button', { name: '解除連結' }).click()
  await expect(history).toContainText('未連結')
  await link(1)

  await goto(page, '/admin/audit-logs')
  await page.getByRole('combobox', { name: '動作' }).selectOption('read')
  const filtered = page.waitForResponse(r => r.url().includes('/audit-logs?') && new URL(r.url()).searchParams.get('action') === 'read')
  await page.getByRole('button', { name: '查詢' }).click()
  expect((await filtered).ok()).toBe(true)
  const reads = page.getByRole('row').filter({ hasText: member.name })
  await expect(reads).toHaveCount(2)
  await expect(reads.first()).toContainText('查閱歷史合約')
  await reads.first().getByRole('button', { name: member.name }).click()
  await expect(page.getByRole('dialog', { name: '操作明細' })).toContainText('文件編號：' + id)
})
