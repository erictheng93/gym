import { expect, test } from '@playwright/test'
import { createCrossBranchFixture } from '../../../backend/tests/e2e-cross-branch-fixture'
import { goto, loginAsMember, TEST_USERS } from '../fixtures/auth'

test('shows the teaching branch in the slot and the saved booking', async ({ page }) => {
  const data = await createCrossBranchFixture(TEST_USERS.coach.email)
  try {
    await data.addHours()
    await loginAsMember(page, data.member)
    await goto(page, '/bookings')
    const form = page.getByRole('region', { name: '預約教練課' })
    await form.getByRole('combobox', { name: '教練', exact: true }).selectOption(data.coachId)
    await form.getByLabel('上課日期').fill(data.tomorrow)
    await form.getByRole('combobox', { name: /開始時間/ }).selectOption({ label: '09:00 · ' + data.branch.name })
    await form.getByRole('button', { name: '確認預約教練課' }).click()
    await expect(page.getByRole('tab', { name: /我的預約/ })).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('article').filter({ hasText: '一對一教練課' })).toContainText(data.branch.name)
    expect(await data.result()).toEqual({ status: 'BOOKED', branchId: data.branch.id, remaining: 5 })
  } finally {
    await data.cleanup()
  }
})
