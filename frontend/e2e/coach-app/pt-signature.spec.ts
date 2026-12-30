import { expect, test, type Locator, type Page } from '@playwright/test'
import { createCrossBranchFixture } from '../../../backend/tests/e2e-cross-branch-fixture'
import { goto, loginAsCoach, TEST_USERS } from '../fixtures/auth'

async function draw(page: Page, pad: Locator) {
  await pad.scrollIntoViewIfNeeded()
  const box = (await pad.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.7)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.2, { steps: 8 })
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.7, { steps: 8 })
}

test('a member signs on the coach’s phone and the lesson is completed', async ({ page, context }) => {
  await page.setViewportSize({ width: 375, height: 667 })
  const data = await createCrossBranchFixture(TEST_USERS.coach.email)
  try {
    await data.bookNow()
    await loginAsCoach(page, data.coach)
    await goto(page, '/schedule')
    const lesson = page.locator('details.pt-detail')
    await lesson.locator('summary').click()
    await lesson.getByRole('button', { name: '學員簽名' }).click()
    const dialog = page.getByRole('dialog', { name: '學員簽名' })
    await expect(dialog).toContainText('方小安')
    const confirm = dialog.getByRole('button', { name: '確認簽到' })
    await expect(confirm).toBeDisabled()
    // Escape leaves it open; the keyboard way out is the focused back button.
    await page.keyboard.press('Escape')
    await expect(dialog.getByRole('button', { name: '返回' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(dialog).toBeHidden()
    await lesson.getByRole('button', { name: '學員簽名' }).click()

    await draw(page, dialog.getByRole('img', { name: '簽名區' }))
    await page.mouse.move(5, 5) // a stroke that ends beside the sheet must not close it
    await page.mouse.up()
    await expect(dialog.locator('.pad path')).toHaveCount(1)
    await expect(confirm).toBeInViewport({ ratio: 1 })

    await context.setOffline(true)
    await confirm.click()
    await expect(dialog.getByRole('alert')).toBeVisible()
    await expect(dialog.locator('.pad path')).toHaveCount(1)
    await context.setOffline(false)
    await confirm.click()
    await expect(page.getByText('方小安 已簽名，完成簽到')).toBeVisible()
    expect(await data.result()).toMatchObject({ status: 'COMPLETED', remaining: 4 })

    await page.reload()
    await expect(lesson.locator('summary')).toContainText('簽名')
    await expect(lesson.locator('summary')).toContainText('已完成')
  } finally {
    await context.setOffline(false)
    await data.cleanup()
  }
})
