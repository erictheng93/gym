import { expect, test } from '@playwright/test'
import { createCrossBranchFixture } from '../../backend/tests/e2e-cross-branch-fixture'
import { goto, login, TEST_USERS } from './fixtures/auth'

test.use({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true })

test('can tap confirm pause on a small phone with five PT lessons in the preview', async ({ page }) => {
  const data = await createCrossBranchFixture(TEST_USERS.coach.email)
  try {
    await data.bookForPause()
    await login(page)
    await goto(page, `/contracts/${data.contractId}`)
    await page.getByRole('button', { name: '暫停合約' }).tap()
    await page.locator('input[type="date"][min]').fill(data.endDate)
    await expect(page.getByTestId('pause-preview-list').getByRole('listitem')).toHaveCount(5)

    const confirm = page.getByRole('button', { name: '確定暫停' })
    await confirm.scrollIntoViewIfNeeded()
    await expect(confirm).toBeInViewport({ ratio: 1 })
    await confirm.tap()
    await expect(page.getByRole('button', { name: '恢復合約' })).toBeVisible()
    expect(await data.bookedDates()).toEqual([])
  } finally {
    await data.cleanup()
  }
})
