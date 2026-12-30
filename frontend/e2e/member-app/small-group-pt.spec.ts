import { expect, test, type Page } from '@playwright/test'
import { createCrossBranchFixture } from '../../../backend/tests/e2e-cross-branch-fixture'
import { goto, loginAsMember, TEST_USERS } from '../fixtures/auth'

async function bookPair(page: Page, data: Awaited<ReturnType<typeof createCrossBranchFixture>>) {
  await data.addHours()
  await loginAsMember(page, data.member)
  await goto(page, '/bookings')
  const form = page.getByRole('region', { name: '預約教練課' })
  await form.getByRole('combobox', { name: '教練', exact: true }).selectOption(data.coachId)
  await form.getByRole('button', { name: '一對二' }).click()
  await form.getByLabel('上課日期').fill(data.tomorrow)
  await form.getByRole('combobox', { name: /開始時間/ }).selectOption({ label: '09:00 · ' + data.branch.name })
  await form.getByRole('button', { name: '確認預約教練課' }).click()
  const card = page.locator('article').filter({ hasText: '小班課・一對二' })
  await expect(card).toContainText('1／2 人')
  await card.getByRole('button', { name: '邀請夥伴' }).click()
}

for (const via of ['link', 'phone']) {
  test('a partner joins privately by ' + via, async ({ page, browser, baseURL }) => {
    const data = await createCrossBranchFixture(TEST_USERS.coach.email, true)
    const partner = data.partner!
    const guest = await browser.newContext({ baseURL, timezoneId: 'Asia/Taipei' })
    try {
      // Keep the test link in this page instead of overwriting the system clipboard.
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'share', { value: undefined })
        Object.defineProperty(navigator, 'clipboard', { value: {
          writeText: async (url: string) => { sessionStorage.setItem('test-link', url) },
        } })
      })
      const second = await guest.newPage()
      await bookPair(page, data)
      if (via === 'link') {
        const link = await page.evaluate(() => sessionStorage.getItem('test-link'))
        expect(link).toMatch(/\/bookings\?join=[\da-f-]{36}&openExternalBrowser=1$/)
        await goto(second, link!)
        await expect(second).toHaveURL(/\/login/)
        await second.locator('#email').fill(partner.email)
        await second.locator('#password').fill(partner.password)
        await second.locator('button[type="submit"]').click()
        await expect(second).toHaveURL(new URL(link!).origin + '/bookings?join=' + new URL(link!).searchParams.get('join'))
      } else {
        await page.getByLabel('夥伴手機號碼').fill(partner.phone)
        await page.getByRole('button', { name: '傳送 APP 通知' }).click()
        await expect(page.getByText('若對方是本館會員，會收到通知')).toBeVisible()
        await loginAsMember(second, partner)
        await second.getByRole('link', { name: /小班課邀請/ }).click()
      }

      await expect(second.getByRole('button', { name: '確認加入' })).toBeVisible()
      await expect(second.locator('body')).not.toContainText('方小安')
      await second.getByRole('button', { name: '確認加入' }).click()
      await expect(second.locator('article').filter({ hasText: '小班課・一對二' })).toContainText('2／2 人')
      await expect(second.locator('body')).not.toContainText('方小安')
      await goto(page, '/bookings')
      await expect(page.locator('article').filter({ hasText: '小班課・一對二' })).toContainText('2／2 人')
      await expect(page.locator('body')).not.toContainText(partner.fullName)
      if (via === 'phone') {
        await goto(second, '/')
        await expect(second.getByRole('link', { name: /小班課邀請/ })).toHaveCount(0)
      }
    } finally {
      await guest.close()
      await data.cleanup()
    }
  })
}
