/**
 * Audit log page against the real API: find a change, undo it, and see who undid it and why.
 */
import { test, expect, type Page } from '@playwright/test'
import { goto, login } from './fixtures/auth'
import { apiData } from './fixtures/api'

type Member = { id: string; fullName: string; phone: string; branchId: string }

/** A member created for this test, then edited once: `phone` is the current value, `before` the original. */
async function editedMember(page: Page) {
  const stamp = Date.now().toString().slice(-7) + Math.floor(Math.random() * 10)
  const [branch] = await apiData<{ id: string }[]>(page.request, '/branches')
  const before = `09${stamp}`, phone = `08${stamp}`
  const member = await apiData<Member>(page.request, '/members', {
    method: 'POST', data: { fullName: `稽核${stamp}`, phone: before, branchId: branch!.id }
  }, 201)
  await apiData(page.request, `/members/${member.id}`, { method: 'PATCH', data: { phone } })
  return { id: member.id, name: `稽核${stamp}`, before, phone }
}
const phoneOf = async (page: Page, id: string) => (await apiData<Member>(page.request, `/members/${id}`)).phone
const entry = (page: Page, name: string, action: string) => page.getByRole('row').filter({ hasText: name }).filter({ hasText: action })

test('還原會員修改：先預覽、填原因，資料回到原值並留下可追查的紀錄', async ({ page }) => {
  await login(page)
  const member = await editedMember(page)
  await goto(page, '/admin/audit-logs')
  await entry(page, member.name, '修改會員').getByRole('button', { name: member.name }).click()
  await page.getByRole('button', { name: '還原此操作' }).click()

  const confirm = page.getByRole('dialog', { name: '確認還原' })
  await expect(confirm.getByRole('row').filter({ hasText: member.phone }).first()).toContainText(member.before)
  await expect(confirm.getByRole('button', { name: '確認還原' })).toBeDisabled()
  await confirm.getByLabel('還原原因').fill('電話登錄錯誤')
  await confirm.getByRole('button', { name: '確認還原' }).click()
  await expect(confirm).toBeHidden()
  expect(await phoneOf(page, member.id)).toBe(member.before)

  const detail = page.getByRole('dialog', { name: '操作明細' })
  await expect(detail.getByRole('button', { name: '還原此操作' })).toHaveCount(0)
  await detail.getByRole('button', { name: '查看還原紀錄' }).click()
  await expect(detail).toContainText('還原原因：電話登錄錯誤')
  await detail.getByRole('button', { name: '查看此筆資料的所有紀錄' }).click()
  await expect(detail).toBeHidden()
  await expect(entry(page, member.name, '已還原')).toHaveCount(1)
  await expect(entry(page, member.name, '還原操作')).toHaveCount(1)
  await expect(entry(page, member.name, '新增會員')).toHaveCount(1)
  await expect(page.locator('.records tbody tr')).toHaveCount(3)
})

test('資料之後又被改過時拒絕還原，指出欄位且不覆蓋', async ({ page }) => {
  await login(page)
  const member = await editedMember(page)
  await goto(page, '/admin/audit-logs')
  await entry(page, member.name, '修改會員').getByRole('button', { name: member.name }).click()
  await page.getByRole('button', { name: '還原此操作' }).click()
  const later = member.phone.replace(/^08/, '07')
  await apiData(page.request, `/members/${member.id}`, { method: 'PATCH', data: { phone: later } })

  const confirm = page.getByRole('dialog', { name: '確認還原' })
  await confirm.getByLabel('還原原因').fill('測試衝突')
  await confirm.getByRole('button', { name: '確認還原' }).click()
  await expect(confirm.getByRole('alert')).toContainText('電話')
  expect(await phoneOf(page, member.id)).toBe(later)
})

test('還原終止合約：預覽列出實際影響，送出後合約恢復', async ({ page }) => {
  await login(page)
  const member = await editedMember(page)
  const [plan] = await apiData<{ id: string }[]>(page.request, '/membership-plans')
  const { branchId } = await apiData<Member>(page.request, `/members/${member.id}`)
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' })
  const endDate = new Date(Date.now() + 30 * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' })
  const contract = await apiData<{ id: string; contractNo: string }>(page.request, '/contracts', {
    method: 'POST', data: { memberId: member.id, planId: plan!.id, branchId, startDate: today, endDate, totalAmount: 5000 }
  }, 201)
  await apiData(page.request, `/contracts/${contract.id}/cancel`, { method: 'POST', data: { reason: '誤按' } })
  await goto(page, '/admin/audit-logs')
  await entry(page, member.name, '修改合約').getByRole('button', { name: member.name }).click()
  await page.getByRole('button', { name: '還原此操作' }).click()
  const confirm = page.getByRole('dialog', { name: '確認還原' })
  await expect(confirm).toContainText(`合約 ${contract.contractNo} 恢復為草稿`)
  await confirm.getByLabel('還原原因').fill('誤按終止')
  await confirm.getByRole('button', { name: '確認還原' }).click()
  await expect(confirm).toBeHidden()
  const restored = await apiData<{ contract: { status: string } }>(page.request, `/contracts/${contract.id}`)
  expect(restored.contract.status).toBe('DRAFT')
})

for (const [name, width, height] of [['手機', 390, 844], ['平板', 820, 1180]] as const) {
  test(`${name}寬度下清單可讀且不需橫向捲動`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await login(page)
    const member = await editedMember(page)
    await goto(page, '/admin/audit-logs')
    const row = entry(page, member.name, '修改會員')
    await expect(row).toBeVisible()
    // The old table squeezed each cell to one character per line.
    expect((await row.boundingBox())!.height).toBeLessThan(130)
    expect(await page.evaluate(() => [document.documentElement, document.querySelector('.records')!]
      .every(el => el.scrollWidth <= el.clientWidth))).toBe(true)
  })
}
