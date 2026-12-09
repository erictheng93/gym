import { afterEach, expect, it, vi } from 'vitest'
import { useWebPush } from './useWebPush'

afterEach(() => vi.unstubAllGlobals())

it('disables push on mount when only the Notification API is unavailable', async () => {
  vi.stubGlobal('Notification', undefined)
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('navigator', { serviceWorker: {} })

  const fetch = vi.fn()
  const push = useWebPush('', 'member', fetch, {
    getAuthHeader: () => ({}),
    isAuthenticated: { value: true },
  })

  expect(push.isSupported.value).toBe(false)
  expect(push.permission.value).toBe('default')
  expect(await push.subscribe()).toBe(false)
  expect(push.errorMessage.value).toBe('此瀏覽器不支援推播通知。')
  expect(fetch).not.toHaveBeenCalled()
})
