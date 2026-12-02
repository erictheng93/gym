// The dev server disables the service worker. Exercise the built Workbox manifest with real IndexedDB.
import { serve, file } from 'bun'
import { URL } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { resolve, sep } from 'node:path'
import { TestEnv } from '../config/test-env'

const dist = resolve(import.meta.dir, '../../apps/member-app/dist')
const server = serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(req) {
    const pathname = new URL(req.url).pathname
    const path = resolve(dist, '.' + pathname)
    if (path !== dist && !path.startsWith(dist + sep)) return new globalThis.Response(null, { status: 404 })
    const asset = file(pathname === '/' ? resolve(dist, 'index.html') : path)
    return await asset.exists() ? new globalThis.Response(asset) : new globalThis.Response(null, { status: 404 })
  }
})

try {
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext()
    const api = process.env.API_BASE_URL || 'http://localhost:8056'
    const login = await context.request.post(api + '/api/member/auth/login', { data: TestEnv.users.member })
    expect(login.ok()).toBe(true)
    const { data } = await login.json()
    const url = server.url.origin
    await context.addCookies([
      { name: 'member_access_token', value: data.accessToken, url },
      { name: 'member_refresh_token', value: data.refreshToken, url }
    ])

    const page = await context.newPage()
    // A slow optional SDK must not hold up authentication or rendering the entry QR.
    let releaseSentry
    const delaySentry = new Promise(resolve => { releaseSentry = resolve })
    await page.route('**/sentry-vendor.*.js', async route => {
      await delaySentry
      await route.abort()
    })
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !!globalThis.navigator.serviceWorker.controller)
    try {
      await expect(page.locator('.qr-image')).toBeVisible()
    } finally {
      releaseSentry()
    }
    await context.setOffline(true)
    await page.close()
    const reopened = await context.newPage()
    await reopened.goto(url)
    await expect(reopened.getByText('請連線後顯示入場碼')).toBeVisible()
    expect(new URL(reopened.url()).pathname).toBe('/')
    console.log('會員 App 通過離線冷啟動測試')
  } finally {
    await browser.close()
  }
} finally {
  server.stop(true)
}
