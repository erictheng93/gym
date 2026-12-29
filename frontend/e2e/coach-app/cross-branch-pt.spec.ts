import { expect, test } from '@playwright/test'
import { createCrossBranchFixture } from '../../../backend/tests/e2e-cross-branch-fixture'
import { goto, loginAsCoach, TEST_USERS } from '../fixtures/auth'
import { apiData } from '../fixtures/api'

test('sets visiting hours, takes attendance at the teaching branch and charges one credit', async ({ page, request }) => {
  const data = await createCrossBranchFixture(TEST_USERS.coach.email)
  try {
    await loginAsCoach(page, data.coach)
    await goto(page, '/availability')
    const day = '星期' + '日一二三四五六'[data.dayOfWeek]
    await page.getByRole('group', { name: day }).getByRole('button', { name: '新增時段' }).click()
    await page.getByLabel(day + '分店').selectOption(data.branch.id)
    await page.getByRole('button', { name: '儲存每週時段' }).click()
    await expect(page.getByText('已儲存每週時段')).toBeVisible()
    const { accessToken } = await apiData<{ accessToken: string }>(request, '/member/auth/login', { method: 'POST', data: data.member })
    await apiData(request, '/member/pt/sessions', { method: 'POST', headers: { 'X-Member-Token': accessToken },
      data: { coachId: data.coachId, sessionDate: data.tomorrow, startTime: '09:00' } }, 201)
    await data.moveToCurrentHour()
    await goto(page, '/schedule')
    const lesson = page.locator('details').filter({ hasText: data.branch.name })
    await lesson.locator('summary').click()
    await lesson.getByRole('button', { name: '已到', exact: true }).click()
    await expect(lesson).toContainText('已完成')
    expect(await data.result()).toEqual({ status: 'COMPLETED', branchId: data.branch.id, remaining: 4 })
  } finally {
    await data.cleanup()
  }
})
