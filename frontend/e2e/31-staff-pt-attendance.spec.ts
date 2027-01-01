import { expect, test } from '@playwright/test'
import { createCrossBranchFixture } from '../../backend/tests/e2e-cross-branch-fixture'
import { goto, login, TEST_USERS } from './fixtures/auth'

test('a manager marks a lesson the coach forgot, and it charges one lesson', async ({ page }) => {
  // Its own name: other specs put 方小安 on the same page.
  const data = await createCrossBranchFixture(TEST_USERS.coach.email, false, '周小宇')
  try {
    await data.bookNow(data.homeBranchId)
    await login(page)
    await goto(page, '/pt')
    const row = page.getByRole('row').filter({ hasText: '周小宇' })
    await row.getByRole('button', { name: '補點名' }).click()
    const dialog = page.getByRole('dialog', { name: '補點名' })
    await dialog.getByLabel('已到').check()
    await expect(dialog).toContainText('會扣 1 堂')
    await expect(dialog.getByRole('button', { name: '確認補點' })).toBeDisabled()
    await dialog.getByLabel('補點原因').fill('教練忘記點名')
    await dialog.getByRole('button', { name: '確認補點' }).click()
    await expect(dialog).toBeHidden()
    await expect.poll(data.result).toMatchObject({ status: 'COMPLETED', remaining: 4 })
  } finally {
    await data.cleanup()
  }
})
