import { test, expect } from '@playwright/test'
import { loginAsMember, goto } from '../fixtures/auth'

// The service worker would answer /me before page.route sees it
test.use({ serviceWorkers: 'block' })

test('the support page shows only what the gym has set', async ({ page }) => {
  let contacts = { lineId: '@e2e.gym', email: '', faq: [{ question: '如何退費？', answer: '請洽櫃檯' }] }
  let openingHours = { weekday: '09:00-22:00', weekend: '公休', holiday: '' }
  await page.route('**/api/member/me', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch(), body = await response.json()
    if (body.data) {
      body.data.support = contacts
      body.data.branch = { ...body.data.branch, phone: '02-8765-0000', address: '測試路 1 號', openingHours }
    }
    await route.fulfill({ response, json: body })
  })
  await loginAsMember(page)
  await goto(page, '/profile/support')
  const main = page.getByRole('main')
  await expect(main.getByText('02-8765-0000')).toBeVisible()
  await expect(main.getByText('@e2e.gym')).toBeVisible()
  await expect(main.getByText('Email 客服')).toHaveCount(0)
  await expect(main.getByText('09:00 – 22:00')).toBeVisible()
  await expect(main.getByText('公休')).toBeVisible()
  await expect(main.getByText('國定假日')).toHaveCount(0)

  await main.getByRole('button', { name: '常見問題' }).click()
  await main.getByRole('button', { name: '如何退費？' }).click()
  await expect(main.getByText('請洽櫃檯')).toBeVisible()

  contacts = { lineId: '', email: 'help@e2e.test', faq: [] }
  openingHours = { weekday: '', weekend: '', holiday: '' }
  await page.reload()
  await expect(main.getByText('help@e2e.test')).toBeVisible()
  await expect(main.getByText('LINE 客服')).toHaveCount(0)
  await expect(main.getByText('測試路 1 號')).toBeVisible()
  await expect(main.getByText('營業時間')).toHaveCount(0)
  await main.getByRole('button', { name: '常見問題' }).click()
  await expect(main.getByText('目前沒有常見問題')).toBeVisible()
})
