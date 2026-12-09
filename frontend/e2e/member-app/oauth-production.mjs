// Run after the member production build, against a disposable Hono test database.
import { spawn } from 'bun'
import { TextEncoder } from 'node:util'
import { createRequire } from 'node:module'
import { URL, URLSearchParams } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to the migrated Hono test database')
const frontend = resolve(import.meta.dir, '../..')
const port = Number(process.env.OAUTH_WORKER_PORT || 18879)
const origin = 'http://127.0.0.1:' + port
Object.assign(process.env, {
  NODE_ENV: 'test', MEMBER_APP_URL: origin,
  GOOGLE_CLIENT_ID: 'test-google', GOOGLE_CLIENT_SECRET: 'mock-google-test-secret', LINE_CHANNEL_ID: 'test-line', LINE_CHANNEL_SECRET: 'mock-line-client-secret-for-tests', APPLE_CLIENT_ID: 'test-apple', APPLE_CLIENT_SECRET: 'mock-apple-test-secret',
})
const { default: oauth } = await import('../../../backend/src/routes/member-oauth.ts')
const user = randomUUID()
const realFetch = globalThis.fetch
const codes = new Map()
const backendRequire = createRequire(resolve(frontend, '../backend/package.json'))
const { generateKeyPair, exportJWK, SignJWT } = await import(backendRequire.resolve('jose'))
const key = await generateKeyPair('RS256')
const jwk = { ...await exportJWK(key.publicKey), kid: 'test' }
globalThis.fetch = async (url, options) => {
  if (['https://www.googleapis.com/oauth2/v3/certs', 'https://appleid.apple.com/auth/keys'].includes(String(url))) {
    return globalThis.Response.json({ keys: [jwk] })
  }
  if (['https://oauth2.googleapis.com/token', 'https://api.line.me/oauth2/v2.1/token', 'https://appleid.apple.com/auth/token'].includes(String(url))) {
    const form = new URLSearchParams(options.body)
    const code = form.get('code')
    const nonce = codes.get(code)
    if (!nonce || !codes.delete(code)) return new globalThis.Response(null, { status: 400 })
    const line = String(url).includes('api.line.me')
    const issuer = line ? 'https://access.line.me' : String(url).includes('appleid') ? 'https://appleid.apple.com' : 'https://accounts.google.com'
    const token = await new SignJWT({ nonce }).setSubject(user).setAudience(form.get('client_id')).setIssuer(issuer)
      .setIssuedAt().setExpirationTime('5m').setProtectedHeader({ alg: line ? 'HS256' : 'RS256', kid: 'test' })
      .sign(line ? new TextEncoder().encode(process.env.LINE_CHANNEL_SECRET) : key.privateKey)
    return globalThis.Response.json({ id_token: token })
  }
  return realFetch(url, options)
}
const sandbox = await mkdtemp(resolve(tmpdir(), 'gym-oauth-pages-'))
const worker = spawn([resolve(frontend, 'node_modules/.bin/wrangler'), 'pages', 'dev', resolve(frontend, 'apps/member-app/dist'),
  '--ip', '127.0.0.1', '--port', String(port), '--compatibility-date', '2025-07-15', '--compatibility-flags', 'nodejs_compat', '--log-level', 'warn'], {
  cwd: sandbox, stdout: 'inherit', stderr: 'inherit',
})
let browser
let exchanges = 0
async function setupContext() {
  const context = await browser.newContext()
  // Dispatch to the real Hono handlers, including single-use state in PostgreSQL.
  await context.route('**/api/member/oauth/**', async route => {
    const req = route.request()
    const url = new URL(req.url())
    const res = await oauth.request(url.pathname.replace('/api/member/oauth', '') + url.search, {
      method: req.method(), headers: req.headers(), body: req.postData() ?? undefined,
    })
    if (url.pathname.endsWith('/callback')) exchanges++
    await route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text(),
      headers: { 'Access-Control-Allow-Origin': origin } })
  })
  await context.route(/^https:\/\/(accounts\.google\.com|access\.line\.me|appleid\.apple\.com)\//, route => {
    const params = new URL(route.request().url()).searchParams
    const state = params.get('state')
    const redirect = new URL(params.get('redirect_uri'))
    expect(redirect.origin).toBe(origin)
    expect(state).toMatch(/^[a-f0-9]{32}$/)
    const code = randomUUID()
    codes.set(code, params.get('nonce'))
    const apple = params.get('response_mode') === 'form_post'
    const newTab = redirect.pathname.endsWith('/line')
    return route.fulfill({ contentType: 'text/html', body:
      `<form action="${redirect.href}" method="${apple ? 'POST' : 'GET'}" ${newTab ? 'target="_blank" rel="noopener"' : ''}>
      <input type="hidden" name="state" value="${state}"><input type="hidden" name="code" value="${code}">
      ${apple ? '<input type="hidden" name="user" value=\'{"name":{"firstName":"Ada"}}\'>' : ''}
      <button>Authorize</button></form>` })
  })
  return context
}

try {
  for (let attempt = 0; ; attempt++) {
    if (worker.exitCode !== null) throw new Error('Pages worker exited during startup')
    if (await realFetch(origin + '/sw.js').then(r => r.ok, () => false)) break
    if (attempt >= 100) throw new Error('Pages worker did not become ready')
    await delay(200)
  }
  browser = await chromium.launch()
  for (const provider of ['google', 'line', 'apple']) {
    const context = await setupContext()
    const page = await context.newPage()
    await page.goto(origin + '/login')
    await page.waitForFunction(() => !!globalThis.navigator.serviceWorker.controller)
    await page.locator('.social-btn-' + provider).click()
    const allow = page.getByRole('button', { name: 'Authorize' })
    await expect(allow).toBeVisible()
    if (provider === 'google') {
      const isolated = await setupContext()
      const other = await isolated.newPage()
      const unbound = await page.locator('form').evaluate(form => form.action + '?' + new globalThis.URLSearchParams(new globalThis.FormData(form)))
      await other.goto(unbound)
      const restart = other.getByRole('button', { name: '重新使用 Google 登入' })
      await expect(restart).toBeVisible()
      expect(exchanges).toBe(0)
      await restart.click()
      await other.getByRole('button', { name: 'Authorize' }).click()
      await expect(other.getByTestId('needs-binding')).toBeVisible()
      await isolated.close()
    }
    const next = provider === 'line' ? context.waitForEvent('page') : Promise.resolve(page)
    const post = provider === 'apple' ? page.waitForResponse(r => r.url() === origin + '/auth/callback/apple' && r.request().method() === 'POST') : null
    await allow.click()
    if (post) {
      await post
      await expect(page).toHaveURL(/\/auth\/callback\/apple#/)
      expect(JSON.parse(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('user'))).toEqual({ name: { firstName: 'Ada' } })
    }
    await expect((await next).getByTestId('needs-binding')).toBeVisible()
    await context.close()
  }
  expect(exchanges).toBe(4)
  console.log('Verified production Pages worker and OAuth redirects for Google, LINE and Apple')
} finally {
  await browser?.close()
  globalThis.fetch = realFetch
  worker.kill('SIGINT')
  await worker.exited
  await rm(sandbox, { recursive: true, force: true })
}
