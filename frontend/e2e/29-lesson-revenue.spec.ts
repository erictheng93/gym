import { expect, test } from '@playwright/test'
import { createCrossBranchFixture } from '../../backend/tests/e2e-cross-branch-fixture'
import { apiData, apiOrigin } from './fixtures/api'
import { goto, login, TEST_USERS } from './fixtures/auth'

test('counts an attended lesson as revenue until its attendance is corrected', async ({ page, request }) => {
  const data = await createCrossBranchFixture(TEST_USERS.coach.email)
  try {
    const id = await data.bookNow(data.homeBranchId)
    // Coach sign-in answers with the token beside `success`, not inside `data`.
    const signIn = await request.post(apiOrigin + '/api/coach/auth/login', { data: data.coach })
    const { access_token: token } = await signIn.json()
    const mark = (body: object) => apiData(request, `/coach/pt/sessions/${id}/attendance`,
      { method: 'POST', headers: { 'X-Coach-Token': token }, data: body })
    await mark({ attended: true })

    await login(page)
    await goto(page, '/reports')
    await page.getByRole('link', { name: '課程認列收入' }).click()
    await expect(page.getByText('依實際出席認列，與收款金額不同')).toBeVisible()
    await page.getByLabel('上課分店').selectOption(data.homeBranchId)
    const row = page.getByRole('row').filter({ hasText: data.contractNo })
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('方小安')
    await expect(row).toContainText('林晴教練')
    await expect(row).toContainText('NT$500')
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: '匯出 Excel' }).click()
    expect((await download).suggestedFilename()).toContain('課程認列收入')

    await mark({ attended: false, reason: '點錯學員' })
    const reloaded = page.waitForResponse(res => res.url().includes('/api/reports/lesson-revenue') && res.ok())
    await page.reload()
    await reloaded
    await expect(row).toHaveCount(0)
  } finally {
    await data.cleanup()
  }
})
