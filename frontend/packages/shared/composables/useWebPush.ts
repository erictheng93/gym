import type { createSessionFetch } from '../utils/sessionFetch'

function pushUrl(apiUrl: string, role: 'member' | 'coach') {
  return role === 'coach' ? `${apiUrl}/api/coach/notifications/push` : `${apiUrl}/api/member/push`
}

export async function removePushOnLogout(apiUrl: string, role: 'member' | 'coach', sessionFetch: ReturnType<typeof createSessionFetch>, headers: Record<string, string>) {
  if (typeof navigator === 'undefined') return
  const registration = await navigator.serviceWorker?.getRegistration?.()
  const device = await registration?.pushManager?.getSubscription()
  if (!device) return
  await Promise.allSettled([
    device.unsubscribe(),
    sessionFetch(`${pushUrl(apiUrl, role)}/unsubscribe`, { method: 'DELETE', headers, query: { endpoint: device.endpoint }, timeout: 5000 }),
  ])
}

/**
 * Session expiry: there is no token left to tell the server, so drop the browser subscription only,
 * which stops this user's notifications on a shared device. Never rejects; the wait is bounded so
 * the caller's redirect is not held up.
 */
export async function dropPushSubscription(timeoutMs = 1000) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const drop = async () => {
    const registration = await navigator.serviceWorker?.getRegistration?.()
    const device = await registration?.pushManager?.getSubscription()
    await device?.unsubscribe()
  }
  await Promise.race([
    drop().catch(() => undefined),
    new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs) }),
  ])
  clearTimeout(timer)
}

export function useWebPush(
  apiUrl: string,
  role: 'member' | 'coach',
  sessionFetch: ReturnType<typeof createSessionFetch>,
  { getAuthHeader, isAuthenticated }: { getAuthHeader: () => Record<string, string>; isAuthenticated: { readonly value: boolean } },
) {
  const baseUrl = pushUrl(apiUrl, role)
  const isSupported = useState('push_supported', () => false)
  const isSubscribed = useState('push_subscribed', () => false)
  const permission = useState<NotificationPermission>('push_permission', () => 'default')
  const subscription = useState<PushSubscription | null>('push_subscription', () => null)
  const errorMessage = useState('push_error', () => '')
  const isLoading = useState('push_loading', () => false)
  // Monotonic operation version so stale checkSubscription() responses cannot overwrite newer subscribe/unsubscribe results
  const operationVersion = useState('push_operation_version', () => 0)

  /**
   * Check if push notifications are supported
   */
  const checkSupport = () => {
    if (typeof window !== 'undefined') {
      isSupported.value = typeof Notification !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window
      permission.value = isSupported.value ? Notification.permission : 'default'
    }
    return isSupported.value
  }

  /**
   * Get VAPID public key from server
   */
  const getVapidKey = async (): Promise<string | null> => {
    const response = await sessionFetch<{ success: boolean; data: { publicKey: string } }>(
      `${apiUrl}/api/member/push/vapid-public-key`
    )
    return response.success ? response.data.publicKey : null
  }

  /**
   * Request notification permission
   */
  const requestPermission = async (): Promise<NotificationPermission> => {
    if (!isSupported.value) {
      return 'denied'
    }

    try {
      const result = await Notification.requestPermission()
      permission.value = result
      return result
    } catch {
      return 'denied'
    }
  }

  /**
   * Subscribe to push notifications
   */
  const subscribe = async (): Promise<boolean> => {
    errorMessage.value = ''
    if (!isSupported.value || !isAuthenticated.value) {
      errorMessage.value = isSupported.value ? '請先登入再開啟推播。' : '此瀏覽器不支援推播通知。'
      return false
    }

    const version = ++operationVersion.value
    isLoading.value = true

    try {
      // Request permission if not granted
      if (permission.value !== 'granted') {
        const result = await requestPermission()
        if (result !== 'granted') {
          errorMessage.value = result === 'denied' ? '通知權限已封鎖，請到瀏覽器設定允許通知。' : '請允許通知後再試一次。'
          return false
        }
      }

      // Get VAPID key
      const vapidKey = await getVapidKey()
      if (!vapidKey) {
        errorMessage.value = '推播服務尚未設定，請聯絡管理員。'
        return false
      }

      // Register service worker if not already registered
      const registration = await activeRegistration()
      if (!registration) {
        errorMessage.value = '推播元件尚未就緒，請重新載入頁面後再試。'
        return false
      }

      // Subscribe to push
      const applicationServerKey = urlBase64ToUint8Array(vapidKey)
      const pushSubscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey as BufferSource,
      })

      // Send subscription to server
      const p256dh = arrayBufferToBase64(pushSubscription.getKey('p256dh'))
      const auth = arrayBufferToBase64(pushSubscription.getKey('auth'))

      const response = await sessionFetch<{ success: boolean }>(
        `${baseUrl}/subscribe`,
        {
          method: 'POST',
          headers: getAuthHeader(),
          body: {
            endpoint: pushSubscription.endpoint,
            keys: {
              p256dh,
              auth,
            },
            userAgent: navigator.userAgent,
          },
        }
      )

      if (response.success) {
        if (version === operationVersion.value) {
          subscription.value = pushSubscription
          isSubscribed.value = true
          // Bump version on commit so any checkSubscription() started during this operation is invalidated
          operationVersion.value++
        }
        return true
      }

      errorMessage.value = '伺服器未接受推播訂閱，請稍後重試。'
      return false
    } catch (error) {
      const data = (error as { data?: { error?: string; code?: string } })?.data
      errorMessage.value = data?.code === 'PUSH_NOT_CONFIGURED' ? '推播服務尚未設定，請聯絡管理員。'
        : data?.error || '無法連線至推播服務，請確認網路及瀏覽器通知設定後重試。'
      return false
    } finally {
      isLoading.value = false
    }
  }

  /**
   * Unsubscribe from push notifications
   */
  const unsubscribe = async (): Promise<boolean> => {
    errorMessage.value = ''
    if (!subscription.value) {
      return true
    }

    const version = ++operationVersion.value
    const currentSubscription = subscription.value
    isLoading.value = true

    try {
      // Notify server
      await sessionFetch(`${baseUrl}/unsubscribe`, {
        method: 'DELETE',
        headers: getAuthHeader(),
        query: { endpoint: currentSubscription.endpoint },
      })

      await currentSubscription.unsubscribe()
      if (version === operationVersion.value) {
        subscription.value = null
        isSubscribed.value = false
        // Bump version on commit so any checkSubscription() started during this operation is invalidated
        operationVersion.value++
      }
      return true
    } catch {
      errorMessage.value = '關閉推播失敗，請確認網路連線後重試。'
      return false
    } finally {
      isLoading.value = false
    }
  }

  /**
   * Check current subscription status
   */
  const checkSubscription = async () => {
    if (!isSupported.value || isLoading.value) return
    const version = ++operationVersion.value

    try {
      const registration = await activeRegistration()
      if (!registration || isLoading.value || version !== operationVersion.value) return
      const existingSubscription = await registration.pushManager.getSubscription()
      if (isLoading.value || version !== operationVersion.value) return

      if (existingSubscription) {
        const result = await sessionFetch<{ active: boolean }>(`${baseUrl}/status`, {
          method: 'POST', headers: getAuthHeader(), body: { endpoint: existingSubscription.endpoint },
        })
        if (isLoading.value || version !== operationVersion.value) return
        subscription.value = result.active ? existingSubscription : null
        isSubscribed.value = result.active
      } else {
        subscription.value = null
        isSubscribed.value = false
      }
    } catch {
      // Subscription check failed
    }
  }

  async function activeRegistration() {
    // Nuxt registers the worker after mount. Bound the wait if registration failed.
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 8000) }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  // Helper functions
  const urlBase64ToUint8Array = (base64String: string): Uint8Array => {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
    const rawData = atob(base64)
    const outputArray = new Uint8Array(rawData.length)
    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i)
    }
    return outputArray
  }

  const arrayBufferToBase64 = (buffer: ArrayBuffer | null): string => {
    if (!buffer) return ''
    const bytes = new Uint8Array(buffer)
    let binary = ''
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]!)
    }
    return btoa(binary)
  }

  // Initialize on client
  onMounted(() => {
    checkSupport()
    if (isSupported.value && isAuthenticated.value) {
      checkSubscription()
    }
  })

  // Computed properties
  const canSubscribe = computed(() =>
    isSupported.value && permission.value !== 'denied' && !isSubscribed.value
  )

  const isDenied = computed(() => permission.value === 'denied')

  const needsPermission = computed(() =>
    isSupported.value && permission.value === 'default'
  )

  return {
    errorMessage,
    isSupported,
    isSubscribed,
    permission,
    subscription,
    isLoading,
    canSubscribe,
    isDenied,
    needsPermission,
    checkSupport,
    requestPermission,
    subscribe,
    unsubscribe,
    checkSubscription,
  }
}
