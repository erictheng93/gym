import { expect, test } from '@playwright/test'
import { createCrossBranchFixture } from '../../backend/tests/e2e-cross-branch-fixture'
import { apiData, apiOrigin } from './fixtures/api'
import { goto, login, TEST_USERS } from './fixtures/auth'

test('a manager can look at the signature of a completed lesson', async ({ page, request }) => {
  const data = await createCrossBranchFixture(TEST_USERS.coach.email)
  try {
    const id = await data.bookNow(data.homeBranchId)
    // Coach sign-in answers with the token beside `success`, not inside `data`.
    const signIn = await request.post(apiOrigin + '/api/coach/auth/login', { data: data.coach })
    const { access_token: token } = await signIn.json()
    await apiData(request, `/coach/pt/sessions/${id}/signature`, { method: 'POST', headers: { 'X-Coach-Token': token },
      data: { strokes: [[{ x: 120, y: 210 }, { x: 300, y: 60 }, { x: 480, y: 210 }], [{ x: 200, y: 150 }, { x: 400, y: 150 }]] } })

    await login(page)
    await goto(page, '/pt')
    const row = page.getByRole('row').filter({ hasText: '方小安' }).filter({ has: page.getByRole('button', { name: '查看簽名' }) })
    await expect(row.locator('.method')).toHaveText('簽名')
    await row.getByRole('button', { name: '查看簽名' }).click()
    const dialog = page.getByRole('dialog', { name: '學員簽名' })
    await expect(dialog.getByRole('img', { name: '會員簽名' }).locator('path')).toHaveCount(2)
    await expect(dialog).toContainText('方小安')
    await expect(dialog).toContainText('簽署時間')
  } finally {
    await data.cleanup()
  }
})
