import { afterEach, describe, it, expect, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { refreshDevice } from './deviceRefresh'

const token = (sid: string, jti: string) => `h.${btoa(JSON.stringify({ type: 'member_refresh', sub: 'a', sid, jti }))}.s`

describe('browser device refresh lock', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    document.cookie = 'member_refresh_token=; Max-Age=0'
    document.cookie = 'member_access_token=; Max-Age=0'
  })

  it('coalesces two tabs that observed the same old cookie before either refreshed', async () => {
    let tail = Promise.resolve<unknown>(null)
    vi.stubGlobal('navigator', { locks: { request: (_: string, run: () => Promise<unknown>) => (tail = tail.then(run)) } })
    const old = token('session', 'old')
    const pair = { access: 'new-access', refresh: token('session', 'new') }
    document.cookie = `member_refresh_token=${old}`
    const rotate = vi.fn(async () => pair)
    const save = (access: string, refresh: string) => {
      document.cookie = `member_access_token=${access}`
      document.cookie = `member_refresh_token=${refresh}`
    }
    const results = await Promise.all([refreshDevice('member', old, rotate, save), refreshDevice('member', old, rotate, save)])
    expect(rotate).toHaveBeenCalledOnce()
    expect(results).toEqual([pair, pair])
  })

  it('spends the token once when two tabs race without Web Locks', async () => {
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('indexedDB', new IDBFactory())
    const old = token('session', 'old')
    const pair = { access: 'new-access', refresh: token('session', 'new') }
    document.cookie = 'member_refresh_token=' + old
    // Still in flight when the second tab looks for the claim
    const rotate = vi.fn(() => new Promise<typeof pair>(resolve => setTimeout(resolve, 50, pair)))
    const save = (access: string, refresh: string) => {
      document.cookie = 'member_access_token=' + access
      document.cookie = 'member_refresh_token=' + refresh
    }
    const results = await Promise.all([refreshDevice('member', old, rotate, save), refreshDevice('member', old, rotate, save)])
    expect(rotate).toHaveBeenCalledOnce()
    expect(results).toEqual([pair, pair])
  })

  it('does not spend credentials after the browser has switched login sessions', async () => {
    vi.stubGlobal('navigator', { locks: { request: (_: string, run: () => unknown) => run() } })
    document.cookie = `member_refresh_token=${token('new-session', 'current')}`
    const rotate = vi.fn()
    await expect(refreshDevice('member', token('previous-session', 'old'), rotate, vi.fn())).rejects.toMatchObject({ status: 409 })
    expect(rotate).not.toHaveBeenCalled()
  })

  it('leaves the replacement account signed in if the old refresh failed after the switch', async () => {
    vi.stubGlobal('navigator', { locks: { request: (_: string, run: () => unknown) => run() } })
    const old = token('old-session', 'old')
    const current = token('next-session', 'fresh')
    document.cookie = 'member_refresh_token=' + old
    const rotate = async () => {
      document.cookie = 'member_refresh_token=' + current
      throw Object.assign(new Error('expired'), { status: 401 })
    }
    const save = vi.fn()
    await expect(refreshDevice('member', old, rotate, save)).rejects.toMatchObject({ status: 409 })
    expect(save).not.toHaveBeenCalled()
    expect(document.cookie).toContain('member_refresh_token=' + current)
  })

  it.each([new TypeError('offline'), { response: { status: 503 } }])('releases the fallback claim after %s', async error => {
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('indexedDB', new IDBFactory())
    const old = token('session', 'old')
    const pair = { access: 'new-access', refresh: token('session', 'new') }
    document.cookie = 'member_refresh_token=' + old
    const rotate = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce(pair)
    await expect(refreshDevice('member', old, rotate, vi.fn())).rejects.toBe(error)
    await expect(refreshDevice('member', old, rotate, vi.fn())).resolves.toEqual(pair)
    expect(rotate).toHaveBeenCalledTimes(2)
  })

  it('requires sign-in when both Web Locks and shared storage are unavailable', async () => {
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('indexedDB', undefined)
    const old = token('old-session', 'old')
    document.cookie = 'member_refresh_token=' + old
    const rotate = vi.fn()
    expect(await refreshDevice('member', old, rotate, vi.fn())).toBeNull()
    expect(rotate).not.toHaveBeenCalled()
  })
})
