import { expect, test } from '@playwright/test'
import { createCrossBranchFixture } from '../../../backend/tests/e2e-cross-branch-fixture'
import { goto, loginAsCoach, TEST_USERS } from '../fixtures/auth'

test('previews four weekly pairs, groups the calendar and cancels all eight seats', async ({ page }) => {
  const data = await createCrossBranchFixture(TEST_USERS.coach.email, true)
  try {
    await data.addHours()
    await loginAsCoach(page, data.coach)
    await goto(page, '/students/' + data.memberId)
    await page.locator('details.pt-book summary').click()
    await page.getByLabel('上課日期').fill(data.tomorrow)
    await page.getByLabel('開始時間').selectOption('09:00')
    await page.getByLabel('上課人數').selectOption('2')
    await page.getByRole('checkbox', { name: data.partner!.fullName }).check()
    await page.getByRole('radio', { name: '每週同一時段', exact: true }).check()
    await page.getByLabel(/連續幾週/).fill('4')
    await expect(page.locator('.recurring-date-row')).toHaveCount(4)
    await page.getByRole('button', { name: '安排 4 堂' }).click()
    await expect(page.getByText('已安排 4 堂教練課並通知學員')).toBeVisible()
    const dates = await data.bookedDates()
    expect(dates).toHaveLength(4)
    expect(await data.bookedDates(data.partner!.contractId)).toEqual(dates)

    await goto(page, '/schedule')
    if (data.dayOfWeek === 1) await page.getByRole('button', { name: '下一週' }).click()
    const lesson = page.locator('details.pt-detail')
    await expect(lesson).toHaveCount(1)
    await expect(lesson.locator('summary')).toContainText('一對二・2／2 人')
    await lesson.locator('summary').click()
    await expect(lesson.locator('.pt-seat')).toHaveCount(2)
    await expect(lesson).toContainText(data.partner!.fullName)
    await lesson.locator('.pt-seat').filter({ hasText: '方小安' }).getByRole('button', { name: '取消預約' }).click()
    await page.getByLabel('取消整堂', { exact: true }).check()
    await page.getByLabel('這堂與之後的同一時段').check()
    await expect(page.getByText(/8 人次/)).toBeVisible()
    await page.getByRole('button', { name: '確認取消 4 堂' }).click()
    await expect(page.getByText('已取消 4 堂教練課')).toBeVisible()
    expect(await data.bookedDates()).toEqual([])
    expect(await data.bookedDates(data.partner!.contractId)).toEqual([])
    await expect(lesson.locator('summary')).toContainText('已取消')
    await expect(lesson.locator('summary')).toContainText('0／2 人')
  } finally {
    await data.cleanup()
  }
})
