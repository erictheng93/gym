import { expect, test } from '@playwright/test'
import { createCrossBranchFixture } from '../../../backend/tests/e2e-cross-branch-fixture'
import { goto, loginAsCoach, TEST_USERS } from '../fixtures/auth'

test('takes attendance, writes the lesson record and finds it again after signing in anew', async ({ page, context }) => {
  const data = await createCrossBranchFixture(TEST_USERS.coach.email)
  try {
    await data.bookNow()
    await loginAsCoach(page, data.coach)
    await goto(page, '/schedule')
    const lesson = page.locator('details.pt-detail')
    await lesson.locator('summary').click()
    await lesson.getByRole('button', { name: '已到', exact: true }).click()
    await expect(lesson).toContainText('已完成')

    await lesson.locator('summary').click()
    const openRecord = async () => {
      if (!await lesson.evaluate(el => (el as HTMLDetailsElement).open)) await lesson.locator('summary').click()
      await lesson.getByRole('button', { name: '執課紀錄' }).click()
    }
    await openRecord()
    const dialog = page.getByRole('dialog', { name: '執課紀錄 · 方小安' })
    await dialog.getByLabel('主要內容').fill('深蹲 5 組 60 公斤')
    await dialog.getByLabel('當日狀況').fill('左膝微痛')
    await dialog.getByRole('button', { name: '關閉' }).click()
    await expect(dialog.getByText('內容尚未儲存')).toBeVisible()
    await dialog.getByRole('button', { name: '繼續編輯' }).click()

    await context.setOffline(true)
    await dialog.getByRole('button', { name: '儲存紀錄' }).click()
    await expect(dialog.getByRole('alert')).toBeVisible()
    await expect(dialog.getByLabel('主要內容')).toHaveValue('深蹲 5 組 60 公斤')
    await context.setOffline(false)
    await dialog.getByRole('button', { name: '儲存紀錄' }).click()
    await expect(page.getByText('已儲存執課紀錄')).toBeVisible()
    await expect(dialog).toBeHidden()
    expect(await data.result()).toMatchObject({ status: 'COMPLETED', remaining: 4 })

    await context.clearCookies()
    await page.evaluate(() => localStorage.clear())
    await loginAsCoach(page, data.coach)
    await goto(page, '/schedule')
    await openRecord()
    await expect(dialog.getByLabel('主要內容')).toHaveValue('深蹲 5 組 60 公斤')
    await expect(dialog.getByLabel('當日狀況')).toHaveValue('左膝微痛')
    await dialog.getByRole('button', { name: '返回' }).click()

    await goto(page, '/students/' + data.memberId)
    await page.getByRole('button', { name: '歷史' }).click()
    await expect(page.getByText('深蹲 5 組 60 公斤')).toBeVisible()
  } finally {
    await context.setOffline(false)
    await data.cleanup()
  }
})
