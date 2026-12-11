/**
 * useCheckInQr composable
 * The entry QR is a short-lived token signed by the backend (GET /api/member/check-in/qr-token,
 * 30 s). It cannot be made offline, so there is no cache: offline shows a message instead.
 * start() fetches now and every QR_REFRESH_MS while the page is visible; stop() ends it.
 */
import { ref, computed } from 'vue'

export const QR_REFRESH_MS = 25_000

export type CheckInQrStatus = 'idle' | 'loading' | 'ready' | 'expired' | 'offline' | 'error' | 'inactive'

interface QrTokenResponse {
  success: boolean
  data: { token: string; expiresAt: string; ttlSeconds: number }
}

export const useCheckInQr = () => {
  const sessionFetch = useSessionFetch()
  const config = useRuntimeConfig()
  const apiUrl = config.public.apiBaseUrl
  const { getAuthHeader } = useMemberAuth()

  const token = ref('')
  const expiresAt = ref<Date | null>(null)
  const status = ref<CheckInQrStatus>('idle')
  const isOffline = computed(() => status.value === 'offline')

  let timer: ReturnType<typeof setInterval> | null = null
  let expiryTimer: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let started = false
  let inFlight: Promise<void> | null = null

  const clear = (next: CheckInQrStatus) => {
    clearTimeout(expiryTimer)
    token.value = ''
    expiresAt.value = null
    status.value = next
  }

  const refresh = (): Promise<void> => {
    if (inFlight) return inFlight
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      clear('offline')
      return Promise.resolve()
    }
    if (expiresAt.value && expiresAt.value.getTime() <= Date.now()) clear('expired')
    if (!token.value && status.value !== 'expired') status.value = 'loading'

    const request = generation
    inFlight = (async () => {
      try {
        const response = await sessionFetch<QrTokenResponse>(`${apiUrl}/api/member/check-in/qr-token`, {
          headers: getAuthHeader(), timeout: 15_000
        })
        if (request !== generation) return
        const remaining = Date.parse(response.data.expiresAt) - Date.now()
        if (!(remaining > 0)) return clear('expired')
        clearTimeout(expiryTimer)
        expiryTimer = setTimeout(() => clear('expired'), remaining)
        token.value = response.data.token
        expiresAt.value = new Date(response.data.expiresAt)
        status.value = 'ready'
      } catch (error) {
        if (request !== generation) return
        // No HTTP response at all means the network is down; a stale token must not stay on screen
        const hasResponse = Boolean((error as { response?: unknown; statusCode?: number })?.response
          || (error as { statusCode?: number })?.statusCode)
        // 403 MEMBER_NOT_ACTIVATED (decision 65): no entry code until the first contract is active
        const code = (error as { data?: { code?: string } })?.data?.code
        clear(code === 'MEMBER_NOT_ACTIVATED' ? 'inactive' : hasResponse ? 'error' : 'offline')
      } finally {
        if (request === generation) inFlight = null
      }
    })()
    return inFlight
  }

  const stopTimer = () => {
    if (timer) clearInterval(timer)
    timer = null
  }

  const startTimer = () => {
    stopTimer()
    timer = setInterval(() => { void refresh() }, QR_REFRESH_MS)
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      stopTimer()
    } else {
      void refresh()
      startTimer()
    }
  }
  const onOnline = () => { void refresh() }
  const invalidate = (next: CheckInQrStatus) => {
    generation++
    inFlight = null
    clear(next)
  }
  const onOffline = () => invalidate('offline')

  const start = () => {
    if (started) return
    started = true
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
      void refresh()
      startTimer()
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange)
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline)
      window.addEventListener('offline', onOffline)
    }
  }

  const stop = () => {
    started = false
    invalidate('idle')
    stopTimer()
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange)
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }

  return { token, expiresAt, status, isOffline, refresh, start, stop }
}
