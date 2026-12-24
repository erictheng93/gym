/**
 * Tests for useMemberAuth composable (Facade)
 *
 * This tests the unified authentication facade that delegates to:
 * - useAuthTokens
 * - useAuthSession
 * - useAuthMethods
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock state stores
const cookieStore = new Map<string, { value: string | null | undefined }>()

// Mock member data
const mockMember = {
  id: 'member-1',
  member_code: 'M001',
  full_name: 'Test User',
  phone: '0912345678',
  email: 'test@example.com',
  branch_id: 'branch-1',
  branch_name: 'Main Branch',
  member_status: 'ACTIVE' as const,
  activeContract: null,
}

// Mock Nuxt composables
vi.stubGlobal('useRuntimeConfig', () => ({
  public: {
    apiBaseUrl: 'http://localhost:8056',
  },
}))

vi.stubGlobal('useCookie', (name: string) => {
  if (!cookieStore.has(name)) {
    cookieStore.set(name, { value: null })
  }
  return cookieStore.get(name)!
})

vi.stubGlobal('computed', (getter: () => unknown) => ({
  get value() {
    return getter()
  },
}))

// Mock $fetch
const mockFetch = vi.fn()
vi.stubGlobal('$fetch', mockFetch)

const dropPush = vi.hoisted(() => vi.fn(() => Promise.resolve()))
vi.mock('@shared/composables/useWebPush', () => ({ dropPushSubscription: dropPush }))

// Mock navigateTo
const mockNavigateTo = vi.fn()
vi.stubGlobal('navigateTo', mockNavigateTo)

// Mock useRouter
vi.stubGlobal('useRouter', () => ({
  push: vi.fn(),
  replace: vi.fn(),
}))

// Mock import.meta.env
vi.stubGlobal('import', {
  meta: {
    env: { PROD: false },
  },
})

// Mock child composables for facade testing
const mockTokens = {
  accessToken: { value: null as string | null },
  refreshToken: { value: null as string | null },
  hasAccessToken: { get value() { return !!cookieStore.get('member_access_token')?.value } },
  hasRefreshToken: { get value() { return !!cookieStore.get('member_refresh_token')?.value } },
  setTokens: vi.fn(),
  clearTokens: vi.fn(),
  refreshAccessToken: vi.fn().mockResolvedValue(true),
  getAuthHeader: () => {
    const token = cookieStore.get('member_access_token')?.value
    return token ? { 'X-Member-Token': token } : {}
  },
  getTokenState: () => ({
    accessToken: cookieStore.get('member_access_token')?.value ?? null,
    refreshToken: cookieStore.get('member_refresh_token')?.value ?? null,
  }),
}

const mockSession = {
  member: { value: null as typeof mockMember | null },
  isAuthenticated: { get value() { return !!mockSession.member.value } },
  isLoading: { value: false },
  isAuthChecking: { value: true },
  activeContract: { value: null },
  displayName: { value: '會員' },
  memberStatus: { value: null },
  fetchMember: vi.fn().mockResolvedValue(true),
  setAuthChecking: vi.fn(),
}

const mockMethods = {
  otpLoading: { value: false },
  sendOtp: vi.fn(),
  verifyOtp: vi.fn(),
  loginWithOtp: vi.fn(),
  login: vi.fn(),
  loginWithOAuth: vi.fn(),
  completeOAuthLogin: vi.fn(),
  initiateOAuth: vi.fn(),
  changePhone: vi.fn(),
  sendEmailVerification: vi.fn(),
  changeEmail: vi.fn(),
  forgotPassword: vi.fn(),
  resetPassword: vi.fn(),
  changePassword: vi.fn(),
  sendPhoneVerification: vi.fn(),
  completeProfile: vi.fn(),
  logout: vi.fn(),
}

vi.stubGlobal('useAuthTokens', () => mockTokens)
vi.stubGlobal('useAuthSession', () => mockSession)
vi.stubGlobal('useAuthMethods', () => mockMethods)

// Import after mocks are set up
import { useMemberAuth } from './useMemberAuth'

describe('useMemberAuth', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    cookieStore.clear()
    mockSession.member.value = null
  })

  it('passes through the session, token and method composables unchanged', () => {
    const auth = useMemberAuth() as unknown as Record<string, unknown>
    const sources: [object, string[]][] = [
      [mockSession, ['member', 'isAuthenticated', 'isLoading', 'isAuthChecking', 'activeContract', 'displayName', 'memberStatus', 'fetchMember']],
      [mockTokens, ['accessToken', 'refreshAccessToken', 'getAuthHeader']],
      [mockMethods, Object.keys(mockMethods)],
    ]
    for (const [source, keys] of sources) {
      for (const key of keys) expect(auth[key], key).toBe((source as Record<string, unknown>)[key])
    }
  })

  describe('checkAuth', () => {
    it('rechecks after an anonymous visit when a token becomes available', async () => {
      expect(await useMemberAuth().checkAuth()).toBe(false)
      cookieStore.set('member_access_token', { value: 'valid-token' })
      expect(await useMemberAuth().checkAuth()).toBe(true)
      expect(mockSession.fetchMember).toHaveBeenCalledTimes(1)
    })

    it('stops push on a shared device when no session is left, and not while one may be', async () => {
      await useMemberAuth().checkAuth()
      expect(dropPush).toHaveBeenCalledOnce()
      cookieStore.set('member_refresh_token', { value: 'maybe-valid' })
      mockSession.fetchMember.mockResolvedValueOnce(false)
      expect(await useMemberAuth().checkAuth()).toBe(false)
      expect(dropPush).toHaveBeenCalledOnce()
    })

    it('should return true if already authenticated', async () => {
      mockSession.member.value = mockMember

      const auth = useMemberAuth()
      const result = await auth.checkAuth()

      expect(result).toBe(true)
      expect(mockSession.fetchMember).not.toHaveBeenCalled()
    })

    it('should try to fetch member with access token', async () => {
      cookieStore.set('member_access_token', { value: 'valid-token' })
      mockSession.fetchMember.mockResolvedValueOnce(true)

      const auth = useMemberAuth()
      const result = await auth.checkAuth()

      expect(result).toBe(true)
      expect(mockSession.fetchMember).toHaveBeenCalled()
    })

    it('restores the session from a refresh token when the access cookie expired', async () => {
      cookieStore.set('member_refresh_token', { value: 'valid-refresh-token' })
      mockSession.fetchMember.mockResolvedValueOnce(true)

      const auth = useMemberAuth()
      const result = await auth.checkAuth()

      expect(result).toBe(true)
      expect(mockSession.fetchMember).toHaveBeenCalledOnce()
    })

    it('should return false when the tokens no longer yield a member', async () => {
      cookieStore.set('member_access_token', { value: 'stale' })
      mockSession.fetchMember.mockResolvedValueOnce(false)

      expect(await useMemberAuth().checkAuth()).toBe(false)
      expect(mockSession.setAuthChecking).toHaveBeenLastCalledWith(false)
    })
  })
})
