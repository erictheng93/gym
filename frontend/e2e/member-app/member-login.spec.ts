/**
 * E2E Tests for Member Login Flows
 * Covers email/password, OTP tab validation, social buttons and route protection.
 */
import { test, expect } from '@playwright/test'
import { loginAsMember, goto } from '../fixtures/auth'

test.describe('Member Login', () => {
  test.describe('Email Login', () => {
    test('should display login form', async ({ page }) => {
      await goto(page, '/login')

      await expect(page.getByRole('heading', { name: 'GYM NEXUS' })).toBeVisible()
      await expect(page.locator('#email')).toBeVisible()
      await expect(page.locator('#password')).toBeVisible()
      await expect(page.getByRole('button', { name: '登入', exact: true })).toBeVisible()
    })

    test('theme toggle switches to dark and back', async ({ page }) => {
      await goto(page, '/login')

      await page.getByRole('button', { name: '切換深色模式' }).click()
      await expect(page.locator('html')).toHaveClass(/theme-dark/)
      await page.getByRole('button', { name: '切換淺色模式' }).click()
      await expect(page.locator('html')).toHaveClass(/theme-light/)
    })

    test('should show error for invalid credentials', async ({ page }) => {
      await goto(page, '/login')

      await page.locator('#email').fill(`invalid-${Date.now()}@example.com`) // fresh: repeated failures lock the address
      await page.locator('#password').fill('wrongpassword')
      await page.getByRole('button', { name: '登入', exact: true }).click()

      await expect(page.locator('.error-message')).toContainText('帳號或密碼錯誤')
      await expect(page).toHaveURL(/\/login/)
    })

    test('should navigate to forgot password', async ({ page }) => {
      await goto(page, '/login')

      await page.getByRole('link', { name: '忘記密碼？' }).click()

      await expect(page).toHaveURL(/\/auth\/forgot-password/)
    })

    test('should redirect to home after successful login', async ({ page }) => {
      await loginAsMember(page)

      await expect(page).toHaveURL('/')
    })
  })

  test.describe('OTP Login', () => {
    test('should validate phone number format', async ({ page }) => {
      await goto(page, '/login')

      await page.getByRole('button', { name: '手機驗證' }).click()
      await page.locator('#phone').fill('12345')
      await page.getByRole('button', { name: '發送驗證碼' }).click()

      await expect(page.locator('.error-message')).toContainText('手機號碼')
    })
  })

  test.describe('Social Login', () => {
    for (const provider of ['google', 'line', 'apple']) {
      test(`returns from ${provider} to the initiating tab with its private verifier`, async ({ page, baseURL }) => {
        const origin = new URL(baseURL!).origin
        const state = 'a'.repeat(32)
        const browserVerifier = 'b'.repeat(32)
        const authorize = `https://provider.example.test/authorize?state=${state}`
        const path = `/auth/callback/${provider}`
        const headers = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Content-Type' }
        await page.route('**/api/member/oauth/providers', route => route.fulfill({
          headers, json: { success: true, data: { providers: [{ provider }] } },
        }))
        await page.route(`**/api/member/oauth/${provider}/init?**`, route => route.fulfill({
          headers, json: { success: true, data: { authUrl: authorize, state, browserVerifier } },
        }))
        await page.route('https://provider.example.test/**', route => route.fulfill({ contentType: 'text/html', body: '<p>Provider</p>' }))
        await page.route(`**/api/member/oauth/${provider}/callback`, route => route.fulfill({
          headers, json: { success: true, data: { needsRegistration: true } },
        }))
        await goto(page, '/login')
        await page.locator(`.social-btn-${provider}`).click()
        await expect(page).toHaveURL(authorize)
        const posted = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith(`/api/member/oauth/${provider}/callback`))
        if (provider === 'apple') {
          await page.evaluate(({ callback, state }) => {
            const form = document.createElement('form')
            form.action = callback
            form.method = 'POST'
            for (const [name, value] of Object.entries({ code: 'issued', state, user: '{"name":{"firstName":"Ada"}}' })) {
              const input = document.createElement('input')
              Object.assign(input, { type: 'hidden', name, value })
              form.append(input)
            }
            document.body.append(form)
            form.submit()
          }, { callback: origin + path, state })
        } else {
          await page.goto(`${origin}${path}?state=${state}&code=issued`)
        }
        expect((await posted).postDataJSON()).toMatchObject({
          code: 'issued', state, browserVerifier, ...(provider === 'apple' && { user: '{"name":{"firstName":"Ada"}}' }),
        })
        await expect(page.getByTestId('needs-binding')).toBeVisible()
        expect(await page.evaluate(() => sessionStorage.getItem('oauth_verifier'))).toBeNull()
      })
    }
    test('hides social login when no providers are configured', async ({ page }) => {
      await page.route('**/api/member/oauth/providers', route => route.fulfill({
        json: { success: true, data: { providers: [] } },
      }))
      const loaded = page.waitForResponse('**/api/member/oauth/providers')
      await goto(page, '/login')
      await loaded
      await expect(page.locator('.social button')).toHaveCount(0)
    })
  })

  test.describe('Authentication Flow', () => {
    test('should redirect to login when accessing protected route', async ({ page }) => {
      await goto(page, '/')

      await expect(page).toHaveURL(/\/login/)
    })
  })
})
