/* global navigator, document, window */
// Run against a seeded QA database with the same VAPID keys as its API.
import { URL } from 'node:url'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { chromium, expect } from '@playwright/test'
import { TestEnv } from './config/test-env'
import { db } from '../../backend/src/db/index'
import { pushService } from '../../backend/src/services/push'

const api = process.env.API_BASE_URL || 'http://localhost:8056'
const key = pushService.getPublicKey()
if (!key || !process.env.DATABASE_URL) throw new Error('Set DATABASE_URL and the QA API VAPID keys')

// Each worker has its own scope, just like the deployed member and coach apps.
const server = createServer((req, res) => {
  const match = /^\/(member|coach)\/worker\.js$/.exec(req.url)
  if (match) {
    res.setHeader('Content-Type', 'application/javascript')
    res.end(readFileSync(new URL(`../apps/${match[1]}-app/public/push-events.js`, import.meta.url)))
  } else {
    res.setHeader('Content-Type', 'text/html')
    res.end('<button>Subscribe</button>')
  }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
let browser
try {
  browser = await chromium.launchPersistentContext('', {
    channel: 'chrome', headless: false, permissions: ['notifications'],
    ignoreDefaultArgs: ['--disable-background-networking'],
  })
  for (const account of ['member', 'coach']) {
    const page = await browser.newPage()
    const member = account === 'member'
    const login = await page.request.post(`${api}/api/${account}/auth/login`, {
      data: { ...TestEnv.users[account], tenantSlug: process.env.TEST_TENANT_SLUG || 'gym-nexus' },
    })
    expect(login.status()).toBe(200)
    const auth = await login.json()
    const headers = member ? { 'X-Member-Token': auth.data.accessToken } : { 'X-Coach-Token': auth.access_token }
    const base = `${api}/api/${member ? 'member/push' : 'coach/notifications/push'}`
    await page.goto(`http://127.0.0.1:${server.address().port}/${account}/`)
    await page.evaluate(async publicKey => {
      await navigator.serviceWorker.register('./worker.js')
      const worker = await navigator.serviceWorker.ready
      document.querySelector('button').onclick = () => {
        window.testSubscription = worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey })
          .then(subscription => subscription.toJSON())
      }
    }, key)
    await page.getByRole('button').click()
    const subscription = await page.evaluate(() => window.testSubscription)
    const enrolled = await page.request.post(base + '/subscribe', { headers, data: subscription })
    expect(enrolled.status()).toBe(200)
    try {
      const row = await db.query.pushSubscriptions.findFirst({
        where: (subscriptions, { eq }) => eq(subscriptions.endpoint, subscription.endpoint),
      })
      expect(row).toBeDefined()
      const payload = { title: 'Gym Nexus 推播測試', body: account }
      const sent = member
        ? await pushService.sendReminder(row.id, row.memberId, payload)
        : await pushService.sendStaffReminder(row.id, row.userId, payload)
      expect(sent).toBe(true)
      await page.waitForFunction(async ({ title, body }) =>
        (await (await navigator.serviceWorker.ready).getNotifications()).some(n => n.title === title && n.body === body),
      payload, { timeout: 45000 })
      console.log(account, 'received the test notification')
    } finally {
      await page.request.delete(base + '/unsubscribe', { headers, params: { endpoint: subscription.endpoint } })
      await page.close()
    }
  }
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
}
