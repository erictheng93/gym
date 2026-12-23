import { dropPushSubscription, removePushOnLogout } from '@shared/composables/useWebPush'

/**
 * useCoachAuth - Unified Coach Authentication Composable (Facade)
 *
 * This composable provides a unified interface for all coach authentication functionality.
 * It delegates to specialized composables:
 * - useCoachTokens: Token management (JWT storage, refresh)
 * - useCoachSession: Coach profile and session state
 *
 * @example
 * const { coach, isAuthenticated, login, logout, checkAuth } = useCoachAuth()
 *
 * // Check if user is authenticated
 * await checkAuth()
 *
 * // Login with email/employee_code
 * const result = await login(identifier, password)
 *
 * // Get coach info
 * console.log(coach.value?.full_name)
 */

let checkAuthPromise: Promise<boolean> | null = null

export const useCoachAuth = () => {
  const sessionFetch = useSessionFetch()
  const config = useRuntimeConfig()
  const apiUrl = config.public.apiBaseUrl

  // Get instances of specialized composables
  const tokens = useCoachTokens()
  const session = useCoachSession()

  /**
   * Login with email/employee_code and password
   */
  const login = async (identifier: string, password: string, tenantSlug?: string): Promise<{
    code?: string
    success: boolean
    message?: string
  }> => {
    session.setLoading(true)

    try {
      const isEmail = identifier.includes('@')
      const response = await sessionFetch<{
        success: boolean
        message: string
        coach: {
          id: string
          employee_code: string
          full_name: string
          email?: string
          branch_id: string
          job_title: string
        }
        access_token: string
        refresh_token: string
      }>(`${apiUrl}/api/coach/auth/login`, {
        method: 'POST',
        body: {
          ...(isEmail ? { email: identifier } : { employee_code: identifier }),
          password,
          ...((config.public.tenantSlug || tenantSlug) && { tenantSlug: config.public.tenantSlug || tenantSlug }),
        },
      })

      if (response.success) {
        tokens.setTokens(response.access_token, response.refresh_token)
        await session.fetchCoach(response.access_token)
        return { success: true }
      }

      return { success: false, message: response.message }
    } catch (error: unknown) {
      const message = (error as { data?: { message?: string } })?.data?.message || '登入失敗'
      return { success: false, message, code: (error as { data?: { code?: string } })?.data?.code }
    } finally {
      session.setLoading(false)
    }
  }

  /**
   * Logout - clear tokens and session
   */
  const logout = async () => {
    checkAuthPromise = null
    // Before clearTokens: pending requests still need this coach's token to flush
    await useOfflineSync().resetForLogout()
    // The unsubscribe endpoint authenticates the session that logout revokes.
    await removePushOnLogout(apiUrl, 'coach', sessionFetch, tokens.getAuthHeader()).catch(() => undefined)
    await sessionFetch(`${apiUrl}/api/coach/auth/logout`, {
      method: 'POST',
      timeout: 5000,
      headers: tokens.getAuthHeader(),
      body: { refresh_token: tokens.refreshToken.value },
    }).catch(() => undefined)
    tokens.clearTokens()
    session.clearSession()
    clearNuxtState()
    reloadNuxtApp({ path: '/login', force: true })
  }

  /**
   * Check authentication status and restore session if possible
   */
  const checkAuth = async (): Promise<boolean> => {
    // Already authenticated - skip loading state to avoid flash
    if (session.isAuthenticated.value) {
      session.setAuthChecking(false)
      return true
    }

    if (checkAuthPromise) {
      return checkAuthPromise
    }

    checkAuthPromise = (async () => {
      // Set auth checking state to show loading UI
      session.setAuthChecking(true)

      try {
        if (tokens.hasAccessToken.value) return await session.fetchCoach()
        if (tokens.hasRefreshToken.value) {
          const refreshed = await tokens.refreshAccessToken(true).catch(() => null)
          if (refreshed) return await session.fetchCoach()
          if (refreshed === null) return false // offline or undecided: the session may still be valid
        }
        await dropPushSubscription()
        return false
      } finally {
        // Always clear auth checking state when done
        session.setAuthChecking(false)
      }
    })().finally(() => {
      checkAuthPromise = null
    })

    return checkAuthPromise
  }

  /**
   * Change password
   */
  const changePassword = async (currentPassword: string, newPassword: string): Promise<{
    success: boolean
    message?: string
  }> => {
    try {
      const response = await sessionFetch<{
        success: boolean
        message: string
        access_token?: string
        refresh_token?: string
      }>(`${apiUrl}/api/coach/auth/change-password`, {
        method: 'POST',
        headers: tokens.getAuthHeader(),
        body: {
          current_password: currentPassword,
          new_password: newPassword,
        },
      })

      if (response.success && response.access_token && response.refresh_token) tokens.setTokens(response.access_token, response.refresh_token)
      return { success: response.success, message: response.message }
    } catch (error: unknown) {
      const data = (error as { data?: { error?: string; message?: string } })?.data
      const message = data?.error || data?.message || '修改密碼失敗'
      return { success: false, message }
    }
  }

  return {
    // ============================================
    // State (from useCoachSession)
    // ============================================
    coach: session.coach,
    isAuthenticated: session.isAuthenticated,
    isLoading: session.isLoading,
    isAuthChecking: session.isAuthChecking,
    displayName: session.displayName,
    branchName: session.branchName,
    studentCount: session.studentCount,
    todayClassCount: session.todayClassCount,

    // ============================================
    // Token state (from useCoachTokens)
    // ============================================
    accessToken: tokens.accessToken,

    // ============================================
    // Authentication Methods
    // ============================================
    login,
    logout,
    checkAuth,
    changePassword,

    // ============================================
    // Session Management
    // ============================================
    fetchCoach: session.fetchCoach,

    // ============================================
    // Token Management (from useCoachTokens)
    // ============================================
    refreshAccessToken: tokens.refreshAccessToken,
    getAuthHeader: tokens.getAuthHeader,
  }
}
