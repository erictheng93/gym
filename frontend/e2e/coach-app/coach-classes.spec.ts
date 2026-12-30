/**
 * Coach App Classes E2E Tests
 *
 * Covers class list filters and attendance on a two-member session.
 */
import { test as base, expect, type Page } from '@playwright/test'
import { loginAsCoach, goto, TEST_USERS } from '../fixtures/auth'
import { apiData, staffSession } from '../fixtures/api'
import { createCoachRollCallFixture } from '../../../backend/tests/e2e-coach-fixture'

const test = base.extend<{ rollCall: Awaited<ReturnType<typeof createCoachRollCallFixture>> }>({
  rollCall: async ({ page }, use) => {
    if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to the seeded E2E database')
    const fixture = await createCoachRollCallFixture(TEST_USERS.coach.email)
    try {
      await loginAsCoach(page)
      await use(fixture)
    } finally {
      await fixture.cleanup()
    }
  },
})

const dateStrip = (page: Page) => page.getByRole('group', { name: '日期' })
const statusFilters = (page: Page) => page.getByRole('group', { name: '課程狀態' })

test.describe('Classes List', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsCoach(page)
    await goto(page, '/classes')
  })

  test('should display classes page with date strip and status filters', async ({ page }) => {
    await expect(page.locator('h1')).toHaveText('課程管理')
    await expect(dateStrip(page).getByRole('button')).toHaveCount(7)
    await expect(dateStrip(page).locator('[aria-current="date"]')).toHaveCount(1)

    for (const label of ['全部', '待上課', '已完成', '已取消']) {
      await expect(statusFilters(page).getByRole('button', { name: label })).toBeVisible()
    }
  })

  test('should select a date from the date strip', async ({ page }) => {
    // Pin the target by index: a `:not(.active)` locator would re-resolve to another
    // date once the clicked one becomes active.
    const items = dateStrip(page).getByRole('button')
    await expect(items).toHaveCount(7)
    const index = await items.evaluateAll(els => els.findIndex(el => el.getAttribute('aria-pressed') !== 'true'))
    const target = items.nth(index)
    await target.click()

    await expect(target).toHaveAttribute('aria-pressed', 'true')
    await expect(dateStrip(page).getByRole('button', { pressed: true })).toHaveCount(1)
  })

  test('should highlight the clicked status filter', async ({ page }) => {
    const pill = statusFilters(page).getByRole('button', { name: '待上課' })
    await pill.click()

    await expect(pill).toHaveAttribute('aria-pressed', 'true')
    await expect(statusFilters(page).getByRole('button', { name: '全部' })).toHaveAttribute('aria-pressed', 'false')
  })
})

test('records attendance for only the selected booking and adjusts the pass', async ({ page, request, rollCall }) => {
  await staffSession(request)
  await goto(page, `/classes/${rollCall.session.id}`)
  await page.getByRole('button', { name: '顯示簽到 QR' }).click()
  await expect(page.getByAltText('團課簽到 QR')).toHaveAttribute('src', /^data:image/)
  await page.getByRole('button', { name: '關閉簽到 QR' }).click()

  const [first, second] = rollCall.roster.map(member => page.getByRole('group', { name: member.fullName }))
  const [firstBooking, secondBooking] = rollCall.reservations
  const [firstPass, secondPass] = rollCall.passes
  const readBooking = (id: string) => apiData(request, `/bookings/${id}`)
  const readPass = async (id: string) => (await apiData<{ contract: object }>(request, `/contracts/${id}`)).contract

  expect(await readPass(secondPass.id)).toMatchObject({ remainingCounts: 5 })
  await second.getByRole('button', { name: '已出席' }).click()
  await page.getByRole('button', { name: '確認', exact: true }).click()
  await expect(second.getByRole('button', { name: '未到' })).toBeVisible()
  await expect.poll(() => readBooking(secondBooking.id)).toMatchObject({
    bookingStatus: 'ATTENDED', countDeducted: true, attendedAt: expect.any(String),
  })
  expect(await readPass(secondPass.id)).toMatchObject({ remainingCounts: 4 })
  expect(await readBooking(firstBooking.id)).toMatchObject({ bookingStatus: 'CONFIRMED', countDeducted: false })
  expect(await readPass(firstPass.id)).toMatchObject({ remainingCounts: 5 })

  await goto(page, `/classes/${rollCall.session.id}`)
  await expect(first.getByRole('button', { name: '已出席' })).toBeVisible()
  await second.getByRole('button', { name: '未到' }).click()
  await page.getByLabel('更正原因').fill('點錯學員')
  await page.getByRole('button', { name: '確認', exact: true }).click()
  await expect.poll(() => readBooking(secondBooking.id)).toMatchObject({
    bookingStatus: 'NO_SHOW', countDeducted: false, attendedAt: null,
  })
  expect(await readPass(secondPass.id)).toMatchObject({ remainingCounts: 5 })
})

test('shows the persisted session rosters on the home page and weekly schedule', async ({ page, rollCall }) => {
  for (const path of ['/', '/schedule']) {
    await goto(page, path)
    const group = page.getByRole('button', { name: new RegExp(rollCall.group.name) })
    await expect(group).toBeVisible()
    for (const member of rollCall.roster) await expect(group).toHaveAccessibleName(new RegExp(member.fullName))
    const empty = page.getByRole('button', { name: new RegExp(rollCall.empty.name) })
    await expect(empty).toBeVisible()
    await expect(empty).toHaveAccessibleName(/尚無學員/)
  }
})

test('personal training appears on both daily views and opens the selected roll call', async ({ page }) => {
  await loginAsCoach(page)
  const sessionDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date())
  await page.context().route('**/api/coach/pt/sessions?*', route => route.fulfill({ json: { success: true, data: [
    { id: 'pt', sessionDate, memberName: '測試私教學員', startTime: '09:00', endTime: '10:00', status: 'BOOKED' },
  ] } }))
  await goto(page, '/')
  await expect(page.getByRole('button', { name: /測試私教學員/ })).toBeVisible()
  await goto(page, '/classes')
  const row = page.getByRole('link', { name: /測試私教學員/ })
  await expect(row).toBeVisible()
  await statusFilters(page).getByRole('button', { name: '已完成' }).click()
  await expect(page.getByText('載入課程中...')).toBeHidden()
  await expect(row).toHaveCount(0)
  await statusFilters(page).getByRole('button', { name: '待上課' }).click()
  await row.click()
  await expect(page.getByRole('button', { name: '顯示簽到 QR' })).toBeVisible()
})
