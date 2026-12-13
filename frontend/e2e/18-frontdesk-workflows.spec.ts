import { randomInt } from 'node:crypto'
import { test, expect, type Page } from '@playwright/test'
import { createStaffBookingSession } from '../../backend/tests/e2e-staff-booking-fixture'
import { goto, login, TEST_USERS } from './fixtures/auth'
import { apiData } from './fixtures/api'

// The seed gives the front desk employee (EMP007) her own login (decision 62)
const frontDesk = {
  email: process.env.TEST_FRONTDESK_EMAIL || 'frontdesk@gym.com',
  password: process.env.TEST_FRONTDESK_PASSWORD || 'staff123',
}

function posted(page: Page, path: string | RegExp) {
  return page.waitForResponse(response => {
    const pathname = new URL(response.url()).pathname
    return response.request().method() === 'POST' && (typeof path === 'string' ? pathname === path : path.test(pathname))
  })
}

test('front desk signs and activates a new member contract, collects payment, and both desk roles book and cancel', async ({ page, browser }) => {
  test.setTimeout(120_000)
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to the seeded E2E database')
  const homeRequests: string[] = []
  page.on('request', request => homeRequests.push(new URL(request.url()).pathname))
  await login(page, frontDesk)
  await expect(page.locator('.feed-row').first()).toBeVisible()
  await expect(page.locator('.hero-revenue')).toHaveCount(0)
  expect(homeRequests).not.toContain('/api/dashboard/overview')
  expect(homeRequests).not.toContain('/api/reports/revenue')
  await test.step('櫃檯無法查看系統分析', async () => {
    await goto(page, '/admin/analytics')
    await expect(page.getByRole('heading', { name: /^(權限不足|存取被拒)$/ })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'API 使用統計' })).toHaveCount(0)
  })
  const memberName = '櫃台會員' + crypto.randomUUID().slice(0, 8)
  await goto(page, '/members/new')
  await expect(page.getByRole('navigation').locator('a[href="/hr/employees"], a[href="/admin/users"], a[href="/admin/settings"]')).toHaveCount(0)
  await page.getByPlaceholder('請輸入會員姓名').fill(memberName)
  await page.getByPlaceholder('0912345678').fill('09' + randomInt(10_000_000, 100_000_000))
  const memberCreated = posted(page, '/api/members')
  await page.locator('button[type=submit]').click()
  const memberResponse = await memberCreated
  expect(memberResponse.status()).toBe(201)
  const member = (await memberResponse.json()).data
  await expect(page).toHaveURL('/members')

  await goto(page, '/contracts/new?member=' + member.id)
  await page.getByRole('combobox').nth(1).selectOption({
    label: await page.getByRole('combobox').nth(1).locator('option').filter({ hasText: '月費會員' }).innerText(),
  })
  await page.getByRole('button', { name: '下一步' }).click()
  await page.getByRole('button', { name: '下一步' }).click()
  await expect(page.locator('canvas')).toHaveCount(2)
  for (const canvas of await page.locator('canvas').all()) {
    await canvas.scrollIntoViewIfNeeded()
    const box = (await canvas.boundingBox())!
    await page.mouse.move(box.x + 20, box.y + 40)
    await page.mouse.down()
    await page.mouse.move(box.x + 50, box.y + 20, { steps: 5 })
    await page.mouse.move(box.x + 95, box.y + 55, { steps: 5 })
    await page.mouse.up()
  }
  const draftCreated = posted(page, '/api/contracts')
  const signed = posted(page, /\/api\/contracts\/[^/]+\/signature$/)
  await page.locator('button[type=submit]').click()
  const draft = await draftCreated
  expect(draft.status()).toBe(201)
  const contract = (await draft.json()).data
  expect(contract).toMatchObject({ memberId: member.id, status: 'DRAFT' })
  const signedResponse = await signed
  expect(signedResponse.status(), await signedResponse.text()).toBe(200)
  expect((await signedResponse.json()).data).toMatchObject({ digitalSignature: expect.any(String), contractPdf: expect.any(String) })
  await expect(page).toHaveURL('/contracts/' + contract.id)
  const pdfLink = page.getByRole('link', { name: '下載簽署版 PDF' })
  await expect(pdfLink).toBeVisible()
  const archive = await page.request.get((await pdfLink.getAttribute('href'))!)
  expect(archive.status()).toBe(200)
  expect(archive.headers()['content-type']).toBe('application/pdf')
  expect((await archive.body()).subarray(0, 5).toString()).toBe('%PDF-')
  await page.getByRole('button', { name: '啟用合約' }).click()
  const activated = posted(page, '/api/contracts/' + contract.id + '/activate')
  await page.getByRole('alertdialog').getByRole('button', { name: '啟用合約' }).click()
  expect((await activated).status()).toBe(200)

  await goto(page, '/payments/new?member=' + member.id + '&contract=' + contract.id)
  await page.getByRole('spinbutton').fill('1500')
  const collected = posted(page, '/api/payments')
  await page.locator('button[type=submit]').click()
  const payment = await collected
  expect(payment.status()).toBe(201)
  expect((await payment.json()).data).toMatchObject({ contractId: contract.id, amount: '1500.00', status: 'COMPLETED' })
  await expect(page).toHaveURL('/payments')
  expect(await apiData(page.request, '/contracts/' + contract.id)).toMatchObject({
    contract: { status: 'ACTIVE', digitalSignature: expect.any(String), paidAmount: '1500.00' },
  })

  const managerPage = await browser.newPage({ baseURL: new URL(page.url()).origin })
  try {
    await login(managerPage, TEST_USERS.manager)
    for (const staffPage of [page, managerPage]) {
      const fixture = await createStaffBookingSession(TEST_USERS.coach.email)
      try {
        await goto(staffPage, '/classes/' + fixture.course.id)
        await staffPage.locator('.book-btn').click()
        await staffPage.getByPlaceholder('會員姓名、編號或電話').fill(memberName)
        await staffPage.getByRole('button', { name: '搜尋', exact: true }).click()
        await staffPage.getByRole('button', { name: new RegExp(memberName) }).click()
        await expect(staffPage.getByLabel('預約合約')).toHaveValue('')
        const created = posted(staffPage, '/api/bookings')
        await staffPage.getByRole('button', { name: '確認預約' }).click()
        const booked = await created
        expect(booked.status()).toBe(201)
        const booking = (await booked.json()).data
        expect(booking).toMatchObject({ bookingStatus: 'CONFIRMED', sessionId: fixture.session.id, memberId: member.id, contractId: contract.id })
        await goto(staffPage, '/classes/bookings')
        const row = staffPage.getByRole('row').filter({ hasText: fixture.course.name })
        await row.getByRole('button', { name: '取消預約' }).click()
        const cancelled = posted(staffPage, '/api/bookings/' + booking.id + '/cancel')
        await staffPage.getByRole('alertdialog').getByRole('button', { name: '確定取消' }).click()
        expect((await cancelled).status()).toBe(200)
        await expect(row).toContainText('已取消')
      } finally {
        await fixture.cleanup()
      }
    }
  } finally {
    await managerPage.close()
  }
})

test('manager adds and cancels a single class session', async ({ page }) => {
  const fixture = await createStaffBookingSession(TEST_USERS.coach.email)
  try {
    await login(page, TEST_USERS.manager)
    await goto(page, '/classes/' + fixture.course.id)
    await page.getByText('新增單筆場次', { exact: true }).click()
    await page.getByLabel('日期', { exact: true }).fill(fixture.session.sessionDate)
    await page.getByLabel('開始', { exact: true }).fill('05:00')
    await page.getByLabel('結束', { exact: true }).fill('06:00')
    await page.getByRole('button', { name: '新增場次' }).click()
    await expect(page.locator('.list-row').filter({ hasText: '05:00' })).toHaveCount(1)
    await page.getByRole('button', { name: '換教練或取消場次' }).first().click()
    await page.getByLabel('取消原因').fill('臨時休館')
    await page.getByRole('button', { name: '取消場次並通知學員' }).click()
    await expect(page.locator('.list-row').filter({ hasText: '05:00' })).toContainText('已取消')
  } finally {
    await fixture.cleanup()
  }
})

test('manager edits and disables a weekly schedule without changing existing sessions', async ({ page }) => {
  const fixture = await createStaffBookingSession(TEST_USERS.coach.email)
  try {
    await login(page, TEST_USERS.manager)
    await goto(page, '/classes/' + fixture.course.id)
    await page.getByRole('button', { name: '新增排程' }).click()
    await page.getByRole('button', { name: '儲存排程' }).click()
    await page.getByRole('button', { name: '修改', exact: true }).click()
    await page.locator('.schedule-form input[type="time"]').first().fill('08:30')
    await page.getByRole('button', { name: '儲存排程' }).click()
    await expect(page.locator('.week')).toContainText('08:30')
    await page.locator('.week').getByRole('button', { name: '停用' }).click()
    await expect(page.locator('.week')).toContainText('已停用')
    await page.reload()
    await expect(page.locator('.week')).toContainText('已停用')
    await expect(page.getByRole('button', { name: '換教練或取消場次' })).toHaveCount(1)
    await page.locator('.week').getByRole('button', { name: '啟用' }).click()
    await expect(page.locator('.week')).not.toContainText('已停用')
  } finally {
    await fixture.cleanup()
  }
})
