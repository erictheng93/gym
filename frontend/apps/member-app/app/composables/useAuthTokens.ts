import { refreshDevice, SessionChanged } from '@shared/utils/deviceRefresh'
import { isRetryableError } from '@shared/composables/useOfflineSyncCore'
/**
 * useAuthTokens - Token Management Composable
 *
 * Handles JWT token storage, refresh, and validation.
 * Uses cookies for secure token storage.
 */

import type { TokenState } from '../types/auth'

// In-flight refreshes, keyed by the refresh token being spent (#16). Concurrent 401s
// share one refresh instead of each spending the same token. Keyed by token, not a
// single global, because module state is shared across users during SSR.
const refreshesInFlight = new Map<string, Promise<{ access: string; refresh: string } | null>>()

export const useAuthTokens = () => {
  const config = useRuntimeConfig()
  const apiUrl = config.public.apiBaseUrl

  // Token management - secure only in production (HTTPS)
  const isSecure = import.meta.env.PROD

  const accessToken = useCookie('member_access_token', {
    maxAge: 60 * 60 * 24, // 24 hours
    secure: isSecure,
    sameSite: 'lax',
  })

  const refreshToken = useCookie('member_refresh_token', {
    maxAge: 60 * 60 * 24 * 7, // 7 days
    secure: isSecure,
    sameSite: 'lax',
  })

  /**
   * Check if access token exists
   */
  const hasAccessToken = computed(() => !!accessToken.value)

  /**
   * Check if refresh token exists
   */
  const hasRefreshToken = computed(() => !!refreshToken.value)

  /**
   * Set tokens after successful authentication
   */
  const setTokens = (access: string, refresh: string) => {
    accessToken.value = access
    refreshToken.value = refresh
  }

  /**
   * Clear all tokens (logout)
   */
  const clearTokens = () => {
    accessToken.value = null
    refreshToken.value = null
  }

  /**
   * Refresh access token using refresh token
   * Returns true if refresh was successful
   */
  const refreshAccessToken = async (throwOnNetwork = false): Promise<boolean> => {
    const spent = refreshToken.value
    if (!spent) return false
    let flight = refreshesInFlight.get(spent)
    if (!flight) {
      flight = refreshDevice('member', spent, doRefresh, setTokens).finally(() => refreshesInFlight.delete(spent))
      refreshesInFlight.set(spent, flight)
    }
    try {
      const pair = await flight
      if (!pair) return false
      if (refreshToken.value !== spent) return refreshToken.value === pair.refresh
      setTokens(pair.access, pair.refresh)
      return true
    } catch (error) {
      if (throwOnNetwork && (error instanceof SessionChanged || isRetryableError(error))) throw error
      return false
    }
  }

  const doRefresh = async (spent: string) => {
    const response = await $fetch<{
      success: boolean
      data: {
        accessToken: string
        refreshToken: string
      }
    }>(`${apiUrl}/api/member/otp/refresh`, {
      method: 'POST',
      body: {
        refreshToken: spent,
      },
    })
    return response.success && response.data ? { access: response.data.accessToken, refresh: response.data.refreshToken } : null
  }

  /**
   * Get authorization headers for API calls
   * Uses X-Member-Token header for member authentication
   */
  const getAuthHeader = (): Record<string, string> => {
    if (!accessToken.value) return {}
    return {
      'X-Member-Token': accessToken.value,
    }
  }

  /**
   * Get current token state
   */
  const getTokenState = (): TokenState => ({
    accessToken: accessToken.value ?? null,
    refreshToken: refreshToken.value ?? null,
  })

  return {
    // Reactive state
    accessToken: computed(() => accessToken.value),
    refreshToken: computed(() => refreshToken.value),
    hasAccessToken,
    hasRefreshToken,

    // Actions
    setTokens,
    clearTokens,
    refreshAccessToken,
    getAuthHeader,
    getTokenState,
  }
}
