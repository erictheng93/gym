import { test, expect, type Page, type Route } from '@playwright/test'
import { loginAsMember, goto } from '../fixtures/auth'

const memberA = { email: 'member1@example.com', password: 'member123' }
const memberB = { email: 'member3@example.com', password: 'member123' }

// In-app (SPA) navigation: avoids page.goto reload so module state persists across routes
async function nav(page: Page, path: string) {
  await page.evaluate(p => (window as unknown as { useNuxtApp: () => { $router: { push: (target: string) => Promise<unknown> } } }).useNuxtApp().$router.push(p), path)
  await expect(page).toHaveURL(url => url.pathname === path)
}

async function spaLogin(page: Page, user: { email: string; password: string }) {
  await expect(page.locator('#email')).toBeVisible()
  await page.locator('#email').fill(user.email)
  await page.locator('#password').fill(user.password)
  await page.locator('button[type="submit"]').click()
  await expect(page).not.toHaveURL(/\/login/)
}

async function logout(page: Page) {
  await nav(page, '/profile')
  page.once('dialog', d => d.accept())
  await page.getByRole('button', { name: '登出' }).click()
  await expect(page).toHaveURL(/\/login/)
  await page.waitForFunction(() => window.useNuxtApp?.().isHydrating === false)
}

// Delay only the first matching response (member A's) while letting later requests pass through.
async function holdFirst(page: Page, pattern: string) {
  let release!: () => void
  const released = new Promise<void>(resolve => { release = resolve })
  let count = 0
  let delivered = false
  await page.route(pattern, async (route: Route) => {
    count++
    if (count !== 1) return route.continue()
    // Fetch immediately before logout so only response delivery to the browser is delayed
    const res = await route.fetch()
    const body = await res.json()
    await released
    await route.fulfill({ response: res, json: body }).catch(() => undefined)
    delivered = true
  })
  // The assertions that follow are negative: without this they run before A's response arrives
  const deliver = async () => {
    release()
    await expect.poll(() => delivered).toBe(true)
    await page.waitForTimeout(500)
  }
  return { deliver, count: () => count }
}

test.describe('Cross-member data isolation on logout', () => {
  test('history: member A in-flight response does not leak into member B', async ({ page }) => {
    await loginAsMember(page, memberA)
    await goto(page, '/profile/notifications')
    const hold = await holdFirst(page, '**/api/member/notifications/history**')
    await page.getByRole('button', { name: '歷史紀錄' }).click()
    await expect.poll(hold.count).toBe(1)
    await logout(page)

    await spaLogin(page, memberB)
    await nav(page, '/profile/notifications')
    await page.getByRole('button', { name: '歷史紀錄' }).click()
    await page.waitForTimeout(500)
    await hold.deliver()

    await expect(page.locator('.loading-state')).toHaveCount(0)
    await expect(page.getByText('尚無通知紀錄')).toBeVisible()
    await expect(page.getByText('歡迎使用 Gym Nexus')).toHaveCount(0)
  })

  test('channels: member A in-flight response does not leak into member B', async ({ page }) => {
    await loginAsMember(page, memberA)
    const hold = await holdFirst(page, '**/api/member/notifications/channels**')
    await nav(page, '/profile/notifications')
    await expect.poll(hold.count).toBe(1)
    await logout(page)

    await spaLogin(page, memberB)
    await nav(page, '/profile/notifications')
    await page.waitForTimeout(500)
    await hold.deliver()

    await expect(page.locator('.chc__status.ok', { hasText: '0933***333' })).toBeVisible()
    await expect(page.getByText('0911***111')).toHaveCount(0)
  })
})
