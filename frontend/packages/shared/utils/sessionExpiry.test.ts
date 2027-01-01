import { afterEach, describe, expect, it, vi } from 'vitest'
import { useSessionFetch as useCoachSessionFetch } from '../../../apps/coach-app/app/composables/useSessionFetch'
import { useSessionFetch as useMemberSessionFetch } from '../../../apps/member-app/app/composables/useSessionFetch'

afterEach(() => vi.unstubAllGlobals())

describe('expired app sessions', () => {
  it.each([
    ['member', useMemberSessionFetch, 'useAuthTokens', 'X-Member-Token'],
    ['coach', useCoachSessionFetch, 'useCoachTokens', 'X-Coach-Token'],
  ] as const)('%s clears local session data but keeps the unsent queue, and returns to login after a 401 and failed refresh',
    async (_, useSessionFetch, tokenComposable, header) => {
      const tokens = {
        accessToken: { value: 'expired-access' },
        refreshToken: { value: 'expired-refresh' },
        refreshAccessToken: vi.fn().mockResolvedValue(false),
        clearTokens: vi.fn(),
      }
      const clearQueue = vi.fn().mockResolvedValue(undefined)
      const suspendSync = vi.fn()
      const clearCache = vi.fn().mockResolvedValue(undefined)
      const reload = vi.fn()
      const clearState = vi.fn()
      const denied = { statusCode: 401, data: { code: 'UNAUTHORIZED' } }
      vi.stubGlobal(tokenComposable, () => tokens)
      vi.stubGlobal('useNuxtApp', () => ({ runWithContext: (fn: () => unknown) => fn() }))
      vi.stubGlobal('useOfflineSync', () => ({ clearQueue, suspendSync, clearCache }))
      vi.stubGlobal('clearNuxtState', clearState)
      vi.stubGlobal('reloadNuxtApp', reload)
      vi.stubGlobal('$fetch', vi.fn().mockRejectedValue(denied))

      await expect(useSessionFetch()('/protected', { headers: { [header]: 'expired-access' } })).rejects.toBe(denied)
      expect(tokens.refreshAccessToken).toHaveBeenCalledExactlyOnceWith(true)
      expect(tokens.clearTokens).toHaveBeenCalledTimes(1)
      expect(suspendSync).toHaveBeenCalledTimes(1)
      expect(clearQueue).not.toHaveBeenCalled()
      expect(clearCache).toHaveBeenCalledTimes(1)
      expect(clearState).toHaveBeenCalledTimes(1)
      expect(reload).toHaveBeenCalledExactlyOnceWith({ path: '/login', force: true })
    })
})
