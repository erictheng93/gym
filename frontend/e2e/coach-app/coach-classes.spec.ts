/**
 * Coach App Classes E2E Tests
 *
 * Covers class list filters and attendance on a two-member session.
 */
import { test, expect } from '@playwright/test'
import { loginAsCoach, goto } from '../fixtures/auth'

test.describe('Classes List', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsCoach(page)
    await goto(page, '/classes')
  })

  test('should display classes page with date strip and status filters', async ({ page }) => {
    await expect(page.locator('h1')).toHaveText('課程管理')
    await expect(page.locator('.date-item')).toHaveCount(7)
    await expect(page.locator('.date-item.today')).toHaveCount(1)

    for (const label of ['全部', '待上課', '已完成', '已取消']) {
      await expect(page.locator('.filter-pill', { hasText: label })).toBeVisible()
    }
  })

  test('should select a date from the date strip', async ({ page }) => {
    // Pin the target by index: a `:not(.active)` locator would re-resolve to another
    // date once the clicked one becomes active.
    const items = page.locator('.date-item')
    await expect(items).toHaveCount(7)
    const index = await items.evaluateAll(els => els.findIndex(el => !el.classList.contains('active')))
    const target = items.nth(index)
    await target.click()

    await expect(target).toHaveClass(/active/)
    await expect(page.locator('.date-item.active')).toHaveCount(1)
  })

  test('should highlight the clicked status filter', async ({ page }) => {
    const pill = page.locator('.filter-pill', { hasText: '待上課' })
    await pill.click()

    await expect(pill).toHaveClass(/active/)
    await expect(page.locator('.filter-pill', { hasText: '全部' })).not.toHaveClass(/active/)
  })
})

test('records attendance for the selected booking in a group session', async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: 'coach_access_token', value: 'coach-test-token', url: baseURL! }])
  await page.route('**/api/coach/me', route => route.fulfill({ json: {
    success: true, data: { id: 'coach', full_name: '測試教練', job_title: { code: 'COACH' } },
  } }))
  const group = {
    id: 'group-session', class_name: '團體肌力', scheduled_at: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' }) + 'T10:00:00',
    duration_minutes: 60, status: 'SCHEDULED',
    bookings: [
      { id: 'booking-a', member_code: 'A', member_name: '學員甲', booking_status: 'CONFIRMED' },
      { id: 'booking-b', member_code: 'B', member_name: '學員乙', booking_status: 'CONFIRMED' },
    ],
  }
  await page.route('**/api/coach/classes/group-session', route => route.fulfill({ json: { success: true, data: group } }))
  await page.route('**/api/coach/classes/booking-b/attendance', route => {
    expect(route.request().postDataJSON()).toEqual({ attended: true })
    group.bookings[1]!.booking_status = 'ATTENDED'
    return route.fulfill({ json: { success: true, status: 'ATTENDED', message: '已標記出席' } })
  })
  await goto(page, '/classes/group-session')
  const second = page.locator('.member-profile').filter({ hasText: '學員乙' })
  await second.getByRole('button', { name: '已出席' }).click()
  await page.getByRole('button', { name: '確認', exact: true }).click()
  await expect(second).toContainText('已出席')
  await expect(second.getByRole('button', { name: '未到' })).toBeVisible()
  const first = page.locator('.member-profile').filter({ hasText: '學員甲' })
  await page.route('**/api/coach/classes/booking-a/attendance', route => route.fulfill({ status: 503, json: {} }))
  await first.getByRole('button', { name: '已出席' }).click()
  await page.getByRole('button', { name: '確認', exact: true }).click()
  await expect(first.getByText('點名待同步')).toBeVisible()
  await expect(first.getByRole('button', { name: '已出席' })).toBeDisabled()
  await page.reload()
  await expect(first.getByRole('button', { name: '未到' })).toBeDisabled()
})

test('shows session rosters on the home page and weekly schedule', async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: 'coach_access_token', value: 'coach-test-token', url: baseURL! }])
  await page.route('**/api/coach/me', route => route.fulfill({ json: {
    success: true, data: { id: 'coach', full_name: '測試教練', job_title: { code: 'COACH' } },
  } }))
  const today = new Date().toLocaleDateString('en-CA')
  const session = { id: 'class-group', scheduled_at: `${today}T10:00:00`, duration_minutes: 60,
    class_name: '團體肌力', status: 'SCHEDULED', bookings: [{ member_name: '學員甲' }, { member_name: '學員乙' }] }
  const roster = [session, { ...session, id: 'class-empty', class_name: '伸展課', bookings: [] }]
  await page.route('**/api/coach/classes?*', route => route.fulfill({ json: { success: true, data: roster, meta: { total: 2 } } }))
  await page.route('**/api/coach/schedule?*', route => route.fulfill({ json: { success: true, data: { bookings: roster, availability: [] } } }))
  for (const path of ['/', '/schedule']) {
    await goto(page, path)
    await expect(page.getByText('團體肌力', { exact: true })).toBeVisible()
    await expect(page.getByText('學員甲、學員乙', { exact: true })).toBeVisible()
    await expect(page.getByText('尚無學員', { exact: true })).toBeVisible()
  }
})
