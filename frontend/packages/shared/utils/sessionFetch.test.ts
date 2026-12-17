import { afterEach, describe, it, expect, vi } from 'vitest'
import { createSessionFetch } from './sessionFetch'

afterEach(() => vi.unstubAllGlobals())

const header = 'X-Member-Token'
const denied = { statusCode: 401, data: { code: 'UNAUTHORIZED' } }
const refreshToken = (sub: string, jti: string, tokenVersion = 0, sid = 'original-session') =>
  `header.${btoa(JSON.stringify({ sub, jti, sid, tokenVersion, type: 'member_refresh' }))}.signature`

describe('sessionFetch', () => {
  it.each([
    ['same member after refresh', 'a', 0, 'original-session', true],
    ['different member', 'b', 0, 'other-session', false],
    ['new login after revocation', 'a', 1, 'original-session', false],
    ['new login for same member', 'a', 0, 'other-session', false],
  ] as const)('handles a late 401 for %s', async (_, nextMember, version, sid, shouldRetry) => {
    const tokens = {
      refreshAccessToken: vi.fn(), accessToken: { value: 'old' }, refreshToken: { value: refreshToken('a', 'old') },
    }
    let reject!: (reason: unknown) => void
    const fetch = vi.fn().mockImplementationOnce(() => new Promise((_, fail) => { reject = fail })).mockResolvedValueOnce('ok')
    vi.stubGlobal('$fetch', fetch)
    const expire = vi.fn()
    const result = createSessionFetch(header, tokens, expire)('/me', { headers: { [header]: 'old' } })
    tokens.refreshToken.value = refreshToken(nextMember, 'new', version, sid)
    tokens.accessToken.value = 'new'
    reject(denied)
    if (shouldRetry) {
      await expect(result).resolves.toBe('ok')
      expect(fetch.mock.calls[1]![1].headers.get(header)).toBe('new')
    } else {
      await expect(result).rejects.toBe(denied)
      expect(fetch).toHaveBeenCalledOnce()
    }
    expect(tokens.refreshAccessToken).not.toHaveBeenCalled()
    expect(expire).not.toHaveBeenCalled()
  })

  it.each([{ statusCode: 503 }, new TypeError('offline'), { statusCode: 401, data: { code: 'WRONG_PASSWORD' } }])('preserves the session on transport and business errors', async (error) => {
    const tokens = { accessToken: { value: 'old' }, refreshToken: { value: 'refresh' }, refreshAccessToken: vi.fn() }
    const expire = vi.fn()
    vi.stubGlobal('$fetch', vi.fn().mockRejectedValue(error))
    await expect(createSessionFetch(header, tokens, expire)('/me', { headers: { [header]: 'old' } })).rejects.toBe(error)
    expect(tokens.refreshAccessToken).not.toHaveBeenCalled()
    expect(expire).not.toHaveBeenCalled()
  })

  it('expires the session only after a retried request is denied', async () => {
    const tokens = { accessToken: { value: 'old' }, refreshToken: { value: 'refresh' }, refreshAccessToken: vi.fn().mockResolvedValue(true) }
    const expire = vi.fn()
    const fetch = vi.fn().mockRejectedValue(denied)
    vi.stubGlobal('$fetch', fetch)
    await expect(createSessionFetch(header, tokens, expire)('/me')).rejects.toBe(denied)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(expire).toHaveBeenCalledOnce()
  })

  it('restores a protected request after the access cookie has expired', async () => {
    const accessToken = { value: '' }
    const tokens = {
      accessToken, refreshToken: { value: 'refresh' },
      refreshAccessToken: vi.fn(async () => { accessToken.value = 'fresh'; return true }),
    }
    const fetch = vi.fn().mockRejectedValueOnce(denied).mockResolvedValueOnce('ok')
    vi.stubGlobal('$fetch', fetch)
    await expect(createSessionFetch(header, tokens, vi.fn())('/me')).resolves.toBe('ok')
    expect(fetch.mock.calls[1]![1].headers.get(header)).toBe('fresh')
  })
})
