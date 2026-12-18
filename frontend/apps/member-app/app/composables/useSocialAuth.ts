import { extractErrorMessage } from '../utils/apiHelpers'

/**
 * Social Authentication Composable
 *
 * 處理社群登入 (Google, LINE, Apple) 的 OAuth 流程
 * 使用 backend-v2 OAuth 端點進行認證
 */

export interface SocialProvider {
  id: string
  name: string
  icon: string
  color: string
  textColor: string
}

export interface SocialAuthResult {
  success: boolean
  isNewMember?: boolean
  needsRegistration?: boolean
  accessToken?: string
  refreshToken?: string
  expiresIn?: number
  member?: {
    id: string
    memberCode: string
    fullName: string
    status: string
  }
  branch?: {
    name: string
  }
  socialInfo?: {
    provider: string
    providerUserId: string
    email?: string
    displayName?: string
    avatarUrl?: string
  }
  error?: string
  restartLogin?: boolean
}

// 可用的社群登入提供者
export const SOCIAL_PROVIDERS: SocialProvider[] = [
  {
    id: 'line',
    name: 'LINE',
    icon: 'line',
    color: '#00c300',
    textColor: '#ffffff',
  },
  {
    id: 'google',
    name: 'Google',
    icon: 'google',
    color: '#ffffff',
    textColor: '#757575',
  },
  {
    id: 'apple',
    name: 'Apple',
    icon: 'apple',
    color: '#000000',
    textColor: '#ffffff',
  },
]

// A provider can return to another tab. Keep a separate, origin-bound proof for
// each pending login, with the same ten-minute validity as the API state.
const proofPrefix = 'gym.oauth.login.'
const proofTTL = 10 * 60_000

function rememberProof(provider: string, state: string, verifier: string) {
  try {
    const now = Date.now()
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(proofPrefix) && Number(key.slice(proofPrefix.length).split('.')[0]) <= now) localStorage.removeItem(key)
    }
    localStorage.setItem(`${proofPrefix}${now + proofTTL}.${provider}.${state}`, verifier)
  } catch { /* The initiating tab still has its sessionStorage copy. */ }
}

function takeProof(provider: string, state: string) {
  if (!/^[a-f0-9]{32}$/.test(state)) return null
  try {
    const suffix = `.${provider}.${state}`
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(proofPrefix) || !key.endsWith(suffix)) continue
      const verifier = localStorage.getItem(key)
      localStorage.removeItem(key)
      if (Number(key.slice(proofPrefix.length).split('.')[0]) > Date.now()) return verifier
    }
  } catch { /* Shared storage can be disabled in private browsing. */ }
  return null
}

const PROVIDERS_CACHE_TTL = 5 * 60 * 1000
let inFlightProvidersPromise: Promise<SocialProvider[]> | null = null

export const useSocialAuth = () => {
  const sessionFetch = useSessionFetch()
  const config = useRuntimeConfig()
  const apiBaseUrl = config.public.apiBaseUrl as string

  // 正在處理的 provider
  const loadingProvider = ref<string | null>(null)

  // 錯誤訊息
  const error = ref<string | null>(null)

  // 儲存 OAuth state 用於驗證
  const oauthState = ref<string | null>(null)

  /**
   * 取得可用的社群登入提供者
   * 從後端 API 獲取已啟用的提供者（5 分鐘快取 + 併發去重）
   */
  const availableProviders = useState<SocialProvider[]>('social_available_providers', () => [])
  const providersFetchedAt = useState<number>('social_providers_fetched_at', () => 0)

  /**
   * 從 API 獲取已啟用的提供者列表
   */
  const fetchEnabledProviders = async (): Promise<SocialProvider[]> => {
    if (providersFetchedAt.value > 0 && Date.now() - providersFetchedAt.value < PROVIDERS_CACHE_TTL) {
      return availableProviders.value
    }

    if (inFlightProvidersPromise) {
      return inFlightProvidersPromise
    }

    const promise = (async (): Promise<SocialProvider[]> => {
      try {
        const response = await fetch(`${apiBaseUrl}/api/member/oauth/providers`, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
          },
        })

        if (!response.ok) {
          availableProviders.value = []
          return []
        }

        const result = await response.json()
        if (result.success && result.data?.providers) {
          const enabledIds = result.data.providers.map((p: { provider: string }) => p.provider)
          availableProviders.value = SOCIAL_PROVIDERS.filter(p => enabledIds.includes(p.id))
          providersFetchedAt.value = Date.now()
          return availableProviders.value
        }

        availableProviders.value = []
        return []
      }
      catch {
        availableProviders.value = []
        return []
      }
      finally {
        if (inFlightProvidersPromise === promise) {
          inFlightProvidersPromise = null
        }
      }
    })()

    inFlightProvidersPromise = promise
    return promise
  }

  /**
   * 開始 OAuth 登入流程
   * 從 backend-v2 獲取授權 URL 後導向
   *
   * @param providerId - 提供者 ID (google, line, apple)
   */
  const loginWithProvider = async (providerId: string, intent: 'login' | 'link' = 'login') => {
    error.value = null
    loadingProvider.value = providerId

    try {
      // 計算 redirect URL (OAuth 完成後返回的頁面)
      const currentOrigin = window.location.origin
      const redirectUrl = `${currentOrigin}/auth/callback/${providerId}`

      // 從 backend-v2 獲取 OAuth 授權 URL
      // 綁定流程使用綁定會員的 state (link-init 需要會員登入)
      const query = new URLSearchParams({ redirect: redirectUrl })
      if (config.public.tenantSlug) query.set('tenantSlug', String(config.public.tenantSlug))
      const headers: Record<string, string> = { Accept: 'application/json' }
      if (intent === 'link') {
        const memberToken = useAuthTokens().accessToken.value
        if (!memberToken) throw new Error('請先登入會員後再綁定社群帳號')
        headers['X-Member-Token'] = memberToken
      }
      const result = await sessionFetch<{ success: boolean; error?: string; data?: { authUrl: string; state: string; browserVerifier?: string } }>(
        `${apiBaseUrl}/api/member/oauth/${providerId}/${intent === 'link' ? 'link-init' : 'init'}?${query}`,
        {
          method: 'GET',
          headers,
        },
      )

      if (!result.success || !result.data?.authUrl) {
        throw new Error(result.error || '無法取得授權 URL')
      }

      if (intent === 'login' && !result.data.browserVerifier) throw new Error('授權狀態無效，請重新登入')
      // 儲存 state 用於 callback 驗證
      oauthState.value = result.data.state

      // 儲存 state 到 sessionStorage (用於跨頁面傳遞)
      if (typeof window !== 'undefined') {
        sessionStorage.setItem('oauth_state', result.data.state)
        sessionStorage.setItem('oauth_provider', providerId)
        if (intent === 'login') {
          sessionStorage.setItem('oauth_verifier', result.data.browserVerifier!)
          rememberProof(providerId, result.data.state, result.data.browserVerifier!)
        }
        else sessionStorage.removeItem('oauth_verifier')
        // 綁定流程：callback 頁面看到 link 意圖時呼叫 /link 而非登入
        if (intent === 'link') sessionStorage.setItem('oauth_intent', 'link')
        else sessionStorage.removeItem('oauth_intent')
      }

      // 使用 location.href 進行導向 (PWA 相容，避免 popup)
      window.location.href = result.data.authUrl
    }
    catch (err) {
      const message = extractErrorMessage(err, '登入失敗，請重試')
      error.value = message
      loadingProvider.value = null
    }
  }

  /**
   * 處理 OAuth callback
   * 在 /auth/callback/:provider 頁面呼叫
   *
   * @param providerId - 提供者 ID
   * @param code - OAuth 授權碼
   * @param state - OAuth state (用於驗證)
   * @param appleUser - Apple 登入時的用戶資訊 (僅首次授權)
   */
  const handleCallback = async (
    providerId: string,
    code: string,
    state?: string,
    appleUser?: string,
  ): Promise<SocialAuthResult> => {
    loadingProvider.value = providerId

    try {
      // 從 sessionStorage 獲取儲存的 state
      const storedState = typeof window !== 'undefined'
        ? sessionStorage.getItem('oauth_state')
        : null

      const sameTab = !!state && state === storedState && sessionStorage.getItem('oauth_provider') === providerId
      const sharedProof = state && takeProof(providerId, state)
      const browserVerifier = sharedProof || (sameTab && sessionStorage.getItem('oauth_verifier'))
      if (!browserVerifier) {
        error.value = '授權狀態無效，請重新登入'
        return { success: false, error: error.value, restartLogin: true }
      }
      if (sameTab) {
        sessionStorage.removeItem('oauth_state')
        sessionStorage.removeItem('oauth_provider')
        sessionStorage.removeItem('oauth_verifier')
      }
      // 呼叫 backend-v2 處理 OAuth callback
      const response = await fetch(`${apiBaseUrl}/api/member/oauth/${providerId}/callback`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          code,
          state,
          browserVerifier,
          user: appleUser, // Apple 登入時的用戶資訊
        }),
      })

      const result = await response.json()

      if (!response.ok || !result.success) {
        throw new Error(result.error || '登入失敗')
      }

      // 返回結果
      return {
        success: true,
        isNewMember: result.data.isNewMember,
        needsRegistration: result.data.needsRegistration,
        accessToken: result.data.accessToken,
        refreshToken: result.data.refreshToken,
        expiresIn: result.data.expiresIn,
        member: result.data.member,
        branch: result.data.branch,
        socialInfo: result.data.socialInfo,
      }
    }
    catch (err) {
      const message = extractErrorMessage(err, '登入失敗，請重試')
      error.value = message
      return { success: false, error: message }
    }
    finally {
      loadingProvider.value = null
    }
  }

  /**
   * 連結社交帳號 (已登入的會員)
   *
   * @param providerId - 提供者 ID
   * @param code - OAuth 授權碼
   * @param state - link-init 發出並綁定此會員的 state
   * @param memberToken - 會員 JWT token
   */
  const linkSocialAccount = async (
    providerId: string,
    code: string,
    state: string,
    memberToken: string,
  ): Promise<{ success: boolean; error?: string }> => {
    loadingProvider.value = providerId

    try {
      // 先比對 init 時存下的 state / provider，再清除；不符就不呼叫 API (防綁定 CSRF)
      const storedState = typeof window !== 'undefined' ? sessionStorage.getItem('oauth_state') : null
      const storedProvider = typeof window !== 'undefined' ? sessionStorage.getItem('oauth_provider') : null
      if (typeof window !== 'undefined') {
        sessionStorage.removeItem('oauth_intent')
        sessionStorage.removeItem('oauth_state')
        sessionStorage.removeItem('oauth_provider')
      }
      if (!state || !storedState || state !== storedState || storedProvider !== providerId) {
        throw new Error('授權狀態無效，請重新綁定')
      }

      const result = await sessionFetch<{ success: boolean; error?: string }>(`${apiBaseUrl}/api/member/oauth/link`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Member-Token': memberToken,
        },
        body: JSON.stringify({
          provider: providerId,
          code,
          state,
        }),
      })

      if (!result.success) {
        throw new Error(result.error || '連結失敗')
      }

      return { success: true }
    }
    catch (err) {
      const message = extractErrorMessage(err, '連結失敗，請重試')
      error.value = message
      return { success: false, error: message }
    }
    finally {
      loadingProvider.value = null
    }
  }

  /**
   * 取消連結社交帳號
   *
   * @param providerId - 提供者 ID
   * @param memberToken - 會員 JWT token
   */
  const unlinkSocialAccount = async (
    providerId: string,
    memberToken: string,
  ): Promise<{ success: boolean; error?: string }> => {
    loadingProvider.value = providerId

    try {
      const result = await sessionFetch<{ success: boolean; error?: string }>(`${apiBaseUrl}/api/member/oauth/${providerId}`, {
        method: 'DELETE',
        headers: {
          Accept: 'application/json',
          'X-Member-Token': memberToken,
        },
      })

      if (!result.success) {
        throw new Error(result.error || '取消連結失敗')
      }

      return { success: true }
    }
    catch (err) {
      const message = extractErrorMessage(err, '取消連結失敗，請重試')
      error.value = message
      return { success: false, error: message }
    }
    finally {
      loadingProvider.value = null
    }
  }

  /**
   * 清除錯誤狀態
   */
  const clearError = () => {
    error.value = null
  }

  return {
    // State
    loadingProvider: readonly(loadingProvider),
    error: readonly(error),
    availableProviders,

    // Methods
    loginWithProvider,
    handleCallback,
    linkSocialAccount,
    unlinkSocialAccount,
    fetchEnabledProviders,
    clearError,
  }
}
