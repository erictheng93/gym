import { expect, test } from '@playwright/test'
import { createCrossBranchFixture } from '../../../backend/tests/e2e-cross-branch-fixture'
import { goto, loginAsCoach, TEST_USERS } from '../fixtures/auth'

function mondayOf(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`)
  const day = d.getUTCDay()
  d.setUTCDate(d.getUTCDate() - day + (day === 0 ? -6 : 1))
  return d.toISOString().slice(0, 10)
}

function taipeiTodayYmd(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date())
}

test('books 6 weekly PT lessons (5 created, 6th skipped) then cancels from the 3rd onward', async ({ page }) => {
  const data = await createCrossBranchFixture(TEST_USERS.coach.email)
  try {
    await data.addHours()
    await loginAsCoach(page, data.coach)

    await goto(page, `/students/${data.memberId}`)
    await page.locator('details.pt-book summary').click()
    await page.getByLabel('上課日期').fill(data.tomorrow)
    await page.getByLabel('開始時間').selectOption('09:00')
    await page.getByRole('radio', { name: '每週同一時段', exact: true }).check()
    await page.getByLabel(/連續幾週/).fill('6')

    const rows = page.locator('.recurring-date-row')
    await expect(rows).toHaveCount(6)
    await expect(rows.nth(5)).toContainText('當天沒有有效合約')
    const submit = page.getByRole('button', { name: '安排 5 堂' })
    await expect(submit).toBeEnabled()
    await submit.click()
    await expect(page.getByText('已安排 5 堂教練課並通知學員')).toBeVisible()

    const booked = await data.bookedDates()
    expect(booked).toHaveLength(5)

    // Navigate to weekly schedule and advance to the 3rd lesson's week
    await goto(page, '/schedule')
    const thisMonday = mondayOf(taipeiTodayYmd())
    const thirdMonday = mondayOf(booked[2]!)
    const weeksAhead = Math.round((Date.parse(`${thirdMonday}T00:00:00Z`) - Date.parse(`${thisMonday}T00:00:00Z`)) / (7 * 86_400_000))
    for (let i = 0; i < weeksAhead; i++) {
      await page.getByRole('button', { name: '下一週' }).click()
    }

    const lesson = page.locator('details.pt-detail').filter({ hasText: '方小安' })
    await expect(lesson).toBeVisible()
    await lesson.locator('summary').click()
    await lesson.getByRole('button', { name: '取消預約' }).click()

    await page.getByLabel('這堂與之後的同一時段').check()
    await expect(page.getByText('將取消以下 3 堂：')).toBeVisible()
    const confirmCancel = page.getByRole('button', { name: '確認取消 3 堂' })
    await expect(confirmCancel).toBeEnabled()
    await confirmCancel.click()
    await expect(page.getByText('已取消 3 堂教練課')).toBeVisible()

    const remaining = await data.bookedDates()
    expect(remaining).toEqual(booked.slice(0, 2))
  } finally {
    await data.cleanup()
  }
})
