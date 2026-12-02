// Two independent JS realms, one real cookie jar and IndexedDB database. The deferred
// API response lets both tabs observe the same unrotated credential deterministically.
import { build, serve } from 'bun'
import { URL } from 'node:url'
import { chromium, webkit, expect } from '@playwright/test'
import { resolve } from 'node:path'

const bundle = await build({
  entrypoints: [resolve(import.meta.dir, '../packages/shared/utils/deviceRefresh.ts')],
  target: 'browser', format: 'esm', define: { 'process.env.NODE_ENV': '"production"' },
})
if (!bundle.success) throw new AggregateError(bundle.logs)
const server = serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
  return new URL(request.url).pathname === '/refresh.js'
    ? new globalThis.Response(bundle.outputs[0], { headers: { 'content-type': 'text/javascript' } })
    : new globalThis.Response('<!doctype html><title>Refresh test</title>', { headers: { 'content-type': 'text/html' } })
} })
const browser = await (process.env.REFRESH_BROWSER === 'webkit' ? webkit : chromium).launch()
const token = (app, session, version) => 'h.' + globalThis.btoa(JSON.stringify({
  type: app + '_refresh', sub: 'employee', sid: session, jti: version,
})) + '.s'

async function scenario(app, mode) {
  const context = await browser.newContext()
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  let calls = 0
  const spent = token(app, 'session', 'old')
  const pair = { access: 'new-access', refresh: token(app, 'session', 'new') }
  const freshLogin = token(app, 'new-login', 'login')
  const freshPair = { access: 'fresh-access', refresh: token(app, 'new-login', 'new') }
  const setRefresh = value => context.addCookies([{ name: app + '_refresh_token', value, url: server.url.origin }])
  try {
    await context.addInitScript(() => Object.defineProperty(globalThis.navigator, 'locks', { value: undefined }))
    await context.exposeFunction('rotate', async tokenToSpend => {
      calls++
      entered.resolve()
      await release.promise
      if (mode === 'retry' && calls === 1) throw new Error('network disconnected')
      return tokenToSpend === freshLogin ? freshPair : pair
    })
    await setRefresh(spent)
    const [owner, waiter] = await Promise.all([context.newPage(), context.newPage()])
    await Promise.all([owner, waiter].map(page => page.goto(server.url.origin)))
    const run = (page, observed = spent) => page.evaluate(async ({ app, spent }) => {
      const { refreshDevice } = await import('/refresh.js')
      try {
        return await refreshDevice(app, spent, globalThis.rotate, (access, refresh) => {
          globalThis.document.cookie = app + '_access_token=' + access + '; path=/'
          globalThis.document.cookie = app + '_refresh_token=' + refresh + '; path=/'
        })
      } catch (error) {
        return { status: error.status }
      }
    }, { app, spent: observed })
    const first = run(owner).catch(() => null)
    await entered.promise
    await waiter.evaluate(() => {
      const transaction = globalThis.IDBDatabase.prototype.transaction
      globalThis.IDBDatabase.prototype.transaction = function (...args) {
        const tx = transaction.apply(this, args)
        tx.addEventListener('complete', () => { globalThis.claimChecked = true })
        return tx
      }
    })
    const second = run(waiter)
    await waiter.waitForFunction(() => globalThis.claimChecked)
    if (mode === 'interrupted') {
      await owner.close()
      // The owner has definitely submitted the credential. Advance the waiter's
      // wall clock beyond the deadline without waiting for a real network timeout.
      await waiter.evaluate(() => { const now = Date.now(); Date.now = () => now + 60_000 })
      expect(await second).toBeNull()
      expect(await run(waiter)).toBeNull()
    } else if (mode === 'retry') {
      release.resolve()
      expect(await first).toEqual({ status: undefined })
      expect(await second).toEqual(pair)
    } else if (mode === 'switch') {
      const another = token(app, 'another-session', 'login')
      await setRefresh(another)
      release.resolve()
      expect(await Promise.all([first, second])).toEqual([{ status: 409 }, { status: 409 }])
      expect((await context.cookies()).find(c => c.name === app + '_refresh_token').value).toBe(another)
    } else {
      release.resolve()
      expect(await Promise.all([first, second])).toEqual([pair, pair])
    }
    expect(calls).toBe(mode === 'retry' ? 2 : 1)
    if (mode === 'interrupted') {
      release.resolve()
      await setRefresh(freshLogin)
      expect(await run(waiter, freshLogin)).toEqual(freshPair)
      expect(calls).toBe(2)
    }
  } finally {
    release.resolve()
    await context.close()
  }
}

try {
  await scenario('member', 'rotate')
  await scenario('coach', 'rotate')
  await scenario('member', 'interrupted')
  await scenario('coach', 'switch')
  await scenario('member', 'retry')
  console.log('Passed five two-tab refresh scenarios without Web Locks')
} finally {
  await browser.close()
  server.stop(true)
}
