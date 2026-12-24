/**
 * Tests for usePushNotifications composable
 *
 * Tests Web Push notification subscription and management
 * Note: Browser APIs are mocked for unit testing
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock state stores
const stateStore = new Map<string, { value: unknown }>()
const cookieStore = new Map<string, { value: string | null | undefined }>()

// Mock Push Subscription
const mockPushSubscription = {
  endpoint: 'https://push.example.com/subscription/123',
  getKey: vi.fn((name: string) => {
    if (name === 'p256dh') return new ArrayBuffer(8)
    if (name === 'auth') return new ArrayBuffer(8)
    return null
  }),
  unsubscribe: vi.fn().mockResolvedValue(true),
}

// Mock Push Manager
const mockPushManager = {
  subscribe: vi.fn().mockResolvedValue(mockPushSubscription),
  getSubscription: vi.fn().mockResolvedValue(null),
}


// Mock Nuxt composables
vi.stubGlobal('useRuntimeConfig', () => ({
  public: {
    apiBaseUrl: 'http://localhost:8056',
  },
}))

vi.stubGlobal('useState', (key: string, init?: () => unknown) => {
  if (!stateStore.has(key)) {
    stateStore.set(key, { value: init ? init() : undefined })
  }
  return stateStore.get(key)!
})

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

vi.stubGlobal('onMounted', (_fn: () => void) => {
  // Don't auto-execute in tests
})

// Mock $fetch
const mockFetch = vi.fn()
vi.stubGlobal('$fetch', mockFetch)

// Mock useMemberAuth
const mockIsAuthenticated = { value: true }
const mockGetAuthHeader = vi.fn(() => ({ 'X-Member-Token': 'test-token' }))

vi.stubGlobal('useMemberAuth', () => ({
  isAuthenticated: mockIsAuthenticated,
  getAuthHeader: mockGetAuthHeader,
}))

// Import after mocks - note: we'll test the logic without browser APIs
import { usePushNotifications } from './usePushNotifications'

describe('usePushNotifications', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFetch.mockReset()
    stateStore.clear()
    cookieStore.clear()
    mockIsAuthenticated.value = true
    mockPushManager.getSubscription.mockResolvedValue(null)
  })

  it('should have default preferences', () => {
    const { preferences } = usePushNotifications()

    expect(preferences.value).toEqual({
      notify_booking_reminder: true,
      notify_contract_expiry: true,
      notify_class_cancelled: true,
      notify_promotions: true,
    })
  })

  describe('subscribe', () => {
    it('subscribes using the public key returned inside data', async () => {
      stateStore.set('push_supported', { value: true })
      stateStore.set('push_permission', { value: 'granted' })
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve({ pushManager: mockPushManager }) } })
      mockFetch.mockResolvedValueOnce({ success: true, data: { publicKey: 'AQID' } })
        .mockResolvedValueOnce({ success: true })
      const { subscribe, isSubscribed } = usePushNotifications()
      expect(await subscribe()).toBe(true)
      expect(isSubscribed.value).toBe(true)
      expect(mockPushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: new Uint8Array([1, 2, 3]) })
      expect(mockFetch).toHaveBeenLastCalledWith('http://localhost:8056/api/member/push/subscribe', {
        method: 'POST',
        headers: { 'X-Member-Token': 'test-token' },
        body: {
          endpoint: mockPushSubscription.endpoint,
          keys: { p256dh: 'AAAAAAAAAAA=', auth: 'AAAAAAAAAAA=' },
          userAgent: navigator.userAgent,
        },
      })
    })

    it('identifies a missing server configuration and an invalid subscription', async () => {
      stateStore.set('push_supported', { value: true })
      stateStore.set('push_permission', { value: 'granted' })
      const push = usePushNotifications()
      mockFetch.mockRejectedValueOnce({ data: { code: 'PUSH_NOT_CONFIGURED' } })
      expect(await push.subscribe()).toBe(false)
      expect(push.errorMessage.value).toContain('尚未設定')

      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve({ pushManager: mockPushManager }) } })
      mockFetch.mockResolvedValueOnce({ success: true, data: { publicKey: 'AQID' } })
        .mockRejectedValueOnce({ data: { error: '請提供有效的推播端點' } })
      expect(await push.subscribe()).toBe(false)
      expect(push.errorMessage.value).toBe('請提供有效的推播端點')
      expect(push.isSubscribed.value).toBe(false)
      expect(push.isLoading.value).toBe(false)
    })

    it.each([
      ['not supported', false, true, '此瀏覽器不支援推播通知。'],
      ['not authenticated', true, false, '請先登入再開啟推播。'],
    ])('should return false when %s', async (_name, supported, authenticated, message) => {
      stateStore.set('push_supported', { value: supported })
      mockIsAuthenticated.value = authenticated

      const { subscribe, errorMessage } = usePushNotifications()

      expect(await subscribe()).toBe(false)
      expect(errorMessage.value).toBe(message)
      expect(mockFetch).not.toHaveBeenCalled()
    })
  })

  describe('unsubscribe', () => {
    it('should return true when no subscription exists', async () => {
      const { unsubscribe } = usePushNotifications()

      const result = await unsubscribe()

      expect(result).toBe(true)
    })

    it('should attempt to unsubscribe and notify server when subscription exists', async () => {
      stateStore.set('push_subscription', { value: mockPushSubscription })
      stateStore.set('push_subscribed', { value: true })

      mockFetch.mockResolvedValueOnce({ success: true })

      const { unsubscribe, isSubscribed, subscription } = usePushNotifications()
      const result = await unsubscribe()

      expect(result).toBe(true)
      expect(mockPushSubscription.unsubscribe).toHaveBeenCalled()
      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/member/push/unsubscribe',
        expect.objectContaining({
          method: 'DELETE',
          query: { endpoint: 'https://push.example.com/subscription/123' },
        })
      )
      expect(isSubscribed.value).toBe(false)
      expect(subscription.value).toBeNull()
    })

    it('should set loading state during unsubscribe', async () => {
      stateStore.set('push_subscription', { value: mockPushSubscription })

      mockFetch.mockResolvedValueOnce({ success: true })

      const { unsubscribe, isLoading } = usePushNotifications()
      const promise = unsubscribe()

      expect(isLoading.value).toBe(true)

      await promise

      expect(isLoading.value).toBe(false)
    })

    it('should return false on unsubscribe error', async () => {
      stateStore.set('push_subscription', { value: mockPushSubscription })

      mockPushSubscription.unsubscribe.mockRejectedValueOnce(new Error('Failed'))

      const { unsubscribe, subscription, errorMessage } = usePushNotifications()
      const result = await unsubscribe()

      expect(result).toBe(false)
      expect(subscription.value).toStrictEqual(mockPushSubscription)
      expect(errorMessage.value).toContain('關閉推播失敗')
    })
  })

  describe('checkSubscription', () => {
    it('shows unsubscribed when the server does not hold this device for this member', async () => {
      stateStore.set('push_supported', { value: true })
      stateStore.set('push_subscribed', { value: true })
      mockPushManager.getSubscription.mockResolvedValue(mockPushSubscription)
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve({ pushManager: mockPushManager }) } })
      mockFetch.mockResolvedValueOnce({ active: false })

      const { checkSubscription, isSubscribed, subscription } = usePushNotifications()
      await checkSubscription()

      expect(mockFetch).toHaveBeenCalledWith('http://localhost:8056/api/member/push/status', {
        method: 'POST', headers: { 'X-Member-Token': 'test-token' }, body: { endpoint: mockPushSubscription.endpoint },
      })
      expect(isSubscribed.value).toBe(false)
      expect(subscription.value).toBeNull()
    })
  })

  describe('updatePreferences', () => {
    it('should update local preferences when no subscription', async () => {
      const { updatePreferences, preferences } = usePushNotifications()

      const result = await updatePreferences({
        notify_promotions: false,
      })

      expect(result).toBe(true)
      expect(preferences.value.notify_promotions).toBe(false)
    })

    it('should update server preferences when subscribed', async () => {
      stateStore.set('push_subscription', { value: mockPushSubscription })

      mockFetch.mockResolvedValueOnce({ success: true })

      const { updatePreferences, preferences } = usePushNotifications()
      const result = await updatePreferences({
        notify_booking_reminder: false,
      })

      expect(result).toBe(true)
      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/member/push/preferences',
        expect.objectContaining({
          method: 'PATCH',
          headers: { 'X-Member-Token': 'test-token' },
          body: expect.objectContaining({
            notifyBookingReminder: false,
          }),
        })
      )
      expect(preferences.value.notify_booking_reminder).toBe(false)
    })

    it('should return false on server error', async () => {
      stateStore.set('push_subscription', { value: mockPushSubscription })

      mockFetch.mockResolvedValueOnce({ success: false })

      const { updatePreferences } = usePushNotifications()
      const result = await updatePreferences({
        notify_promotions: false,
      })

      expect(result).toBe(false)
    })

    it('should return false on network error', async () => {
      stateStore.set('push_subscription', { value: mockPushSubscription })

      mockFetch.mockRejectedValueOnce(new Error('Network error'))

      const { updatePreferences } = usePushNotifications()
      const result = await updatePreferences({
        notify_promotions: false,
      })

      expect(result).toBe(false)
    })
  })

  describe('computed properties', () => {
    it('canSubscribe should be true when supported, not denied, and not subscribed', () => {
      stateStore.set('push_supported', { value: true })
      stateStore.set('push_permission', { value: 'default' })
      stateStore.set('push_subscribed', { value: false })

      const { canSubscribe } = usePushNotifications()

      expect(canSubscribe.value).toBe(true)
    })

    it('canSubscribe should be false when already subscribed', () => {
      stateStore.set('push_supported', { value: true })
      stateStore.set('push_permission', { value: 'granted' })
      stateStore.set('push_subscribed', { value: true })

      const { canSubscribe } = usePushNotifications()

      expect(canSubscribe.value).toBe(false)
    })

    it('canSubscribe should be false when permission denied', () => {
      stateStore.set('push_supported', { value: true })
      stateStore.set('push_permission', { value: 'denied' })
      stateStore.set('push_subscribed', { value: false })

      const { canSubscribe } = usePushNotifications()

      expect(canSubscribe.value).toBe(false)
    })

    it('isDenied should be true when permission is denied', () => {
      stateStore.set('push_permission', { value: 'denied' })

      const { isDenied } = usePushNotifications()

      expect(isDenied.value).toBe(true)
    })

    it('isDenied should be false when permission is not denied', () => {
      stateStore.set('push_permission', { value: 'granted' })

      const { isDenied } = usePushNotifications()

      expect(isDenied.value).toBe(false)
    })

    it('needsPermission should be true when supported and permission is default', () => {
      stateStore.set('push_supported', { value: true })
      stateStore.set('push_permission', { value: 'default' })

      const { needsPermission } = usePushNotifications()

      expect(needsPermission.value).toBe(true)
    })

    it('needsPermission should be false when permission already granted', () => {
      stateStore.set('push_supported', { value: true })
      stateStore.set('push_permission', { value: 'granted' })

      const { needsPermission } = usePushNotifications()

      expect(needsPermission.value).toBe(false)
    })
  })

  describe('checkSupport and requestPermission', () => {
    it('detects support and syncs Notification.permission when browser APIs exist', () => {
      vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn() })
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve({ pushManager: mockPushManager }) } })
      Object.defineProperty(window, 'PushManager', { configurable: true, value: function PushManager() {} })

      const { checkSupport, isSupported, permission } = usePushNotifications()
      expect(checkSupport()).toBe(true)
      expect(isSupported.value).toBe(true)
      expect(permission.value).toBe('granted')
    })

    it('requests notification permission and updates permission state', async () => {
      const requestPermissionMock = vi.fn().mockResolvedValue('granted')
      vi.stubGlobal('Notification', { permission: 'default', requestPermission: requestPermissionMock })
      stateStore.set('push_supported', { value: true })

      const { requestPermission, permission } = usePushNotifications()
      const result = await requestPermission()

      expect(requestPermissionMock).toHaveBeenCalledTimes(1)
      expect(result).toBe('granted')
      expect(permission.value).toBe('granted')
    })

    it('returns denied without prompting when push is not supported', async () => {
      const requestPermissionMock = vi.fn()
      vi.stubGlobal('Notification', { permission: 'default', requestPermission: requestPermissionMock })
      stateStore.set('push_supported', { value: false })

      const { requestPermission } = usePushNotifications()
      expect(await requestPermission()).toBe('denied')
      expect(requestPermissionMock).not.toHaveBeenCalled()
    })
  })
})
