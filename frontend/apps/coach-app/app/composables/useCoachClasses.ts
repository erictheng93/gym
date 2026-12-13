import { isRetryableError } from '@shared/composables/useOfflineSyncCore'
/**
 * useCoachClasses - Coach Classes Management Composable
 *
 * Handles fetching and managing coach's classes and attendance.
 * Supports offline caching and attendance queue for unreliable network conditions.
 */

import type { CoachSession } from '../types/coach'
import { deduplicateRequest } from '../utils/debounce'

interface ClassesResponse {
  success: boolean
  data: CoachSession[]
  meta: {
    total: number
    limit: number
    offset: number
  }
}

interface ClassDetailResponse {
  success: boolean
  data: Omit<CoachSession, 'bookings'> & {
    bookings: (CoachSession['bookings'][number] & {
      id: string
      member_phone?: string
      member_email?: string
      record?: { coach_notes?: string; next_plan?: string }
    })[]
    lesson_plan?: {
      id: string
      title: string
      objectives?: string[]
      warmup_exercises?: unknown[]
      main_exercises?: unknown[]
      cooldown_exercises?: unknown[]
    }
  }
}

interface ScheduleResponse {
  success: boolean
  data: {
    bookings: CoachSession[]
    availability: Array<{
      day_of_week: number
      start_time: string
      end_time: string
      is_available: boolean
    }>
  }
}

const CACHE_KEYS = {
  classes: 'coach:classes',
  classDetail: 'coach:class',
  schedule: 'coach:schedule:v2',
} as const

const CACHE_TTL = {
  classes: 2 * 60 * 1000,     // 2 min (attendance changes status quickly)
  classDetail: 5 * 60 * 1000, // 5 min
  schedule: 15 * 60 * 1000,   // 15 min
} as const

function actionError(error: unknown, fallback: string) {
  const data = (error as { data?: { message?: string; error?: string } })?.data
  return { success: false, message: data?.message || data?.error || fallback }
}

export const useCoachClasses = () => {
  const sessionFetch = useSessionFetch()
  const config = useRuntimeConfig()
  const apiUrl = config.public.apiBaseUrl
  const { getAuthHeader } = useCoachAuth()
  const { isOnline, getCache, setCache, queueMarkAttendance, queueCancelClass } = useOfflineSync()

  const classes = ref<CoachSession[]>([])
  let latestListRequest = 0
  const schedule = ref<{ classes: CoachSession[]; availability: Array<{ day_of_week: number; start_time: string; end_time: string; is_available: boolean }> } | null>(null)
  const loading = ref(false)
  const total = ref(0)
  const isOfflineData = ref(false)

  /**
   * Fetch classes with offline cache fallback
   */
  const fetchClasses = async (params?: {
    date?: string
    status?: string
    limit?: number
    offset?: number
  }): Promise<void> => {
    const request = ++latestListRequest
    const offset = params?.offset ?? 0
    const cacheKey = `${CACHE_KEYS.classes}:${JSON.stringify(params || {})}`
    loading.value = true
    try {
      let response: ClassesResponse | null = null
      let fromCache = false
      try {
        if (isOnline.value) {
          response = await deduplicateRequest(cacheKey, () => sessionFetch<ClassesResponse>(`${apiUrl}/api/coach/classes`, {
            headers: getAuthHeader(), query: params,
          }))
          if (response.success) await setCache(cacheKey, response, CACHE_TTL.classes)
        }
      } catch (error) {
        if (!isRetryableError(error)) throw error
      }
      if (!response) {
        response = await getCache<ClassesResponse>(cacheKey)
        fromCache = true
      }
      if (request !== latestListRequest) return
      if (response?.success) {
        classes.value = offset ? [...classes.value.slice(0, offset), ...response.data] : response.data
        total.value = response.meta.total
        isOfflineData.value = fromCache
      } else if (!offset) {
        classes.value = []
        total.value = 0
      }
    } catch {
      if (request === latestListRequest && !offset) {
        classes.value = []
        total.value = 0
      }
    } finally {
      if (request === latestListRequest) loading.value = false
    }
  }

  /**
   * Get class details with offline cache fallback
   */
  const getClass = async (id: string): Promise<ClassDetailResponse['data'] | null> => {
    return deduplicateRequest(`coach:classDetail:${id}`, async () => {
      const cacheKey = `${CACHE_KEYS.classDetail}:${id}`

      try {
        if (!isOnline.value) {
          return await getCache<ClassDetailResponse['data']>(cacheKey)
        }

        const response = await sessionFetch<ClassDetailResponse>(
          `${apiUrl}/api/coach/classes/${id}`,
          {
            headers: getAuthHeader(),
          }
        )

        if (response.success) {
          await setCache(cacheKey, response.data, CACHE_TTL.classDetail)
          return response.data
        }
        return null
      } catch (error) {
        if (!isRetryableError(error)) return null
        // Network error: fallback to cache
        return await getCache<ClassDetailResponse['data']>(cacheKey)
      }
    })
  }

  /**
   * Get weekly schedule with offline cache fallback
   */
  const getSchedule = async (params?: {
    start_date?: string
    end_date?: string
  }): Promise<ScheduleResponse['data'] | null> => {
    loading.value = true
    const cacheKey = `${CACHE_KEYS.schedule}:${JSON.stringify(params || {})}`

    try {
      if (!isOnline.value) {
        const cached = await getCache<ScheduleResponse['data']>(cacheKey)
        if (cached) {
          schedule.value = {
            classes: cached.bookings,
            availability: cached.availability,
          }
          isOfflineData.value = true
          return cached
        }
        return null
      }

      const response = await deduplicateRequest(`coach:schedule:${JSON.stringify(params || {})}`, () =>
        sessionFetch<ScheduleResponse>(
          `${apiUrl}/api/coach/schedule`,
          {
            headers: getAuthHeader(),
            query: params,
          }
        )
      )

      if (response.success) {
        schedule.value = {
          classes: response.data.bookings,
          availability: response.data.availability,
        }
        await setCache(cacheKey, response.data, CACHE_TTL.schedule)
        return response.data
      }
      return null
    } catch (error) {
      if (!isRetryableError(error)) return null
      const cached = await getCache<ScheduleResponse['data']>(cacheKey)
      if (cached) {
        schedule.value = {
          classes: cached.bookings,
          availability: cached.availability,
        }
        isOfflineData.value = true
        return cached
      }
      schedule.value = null
      return null
    } finally {
      loading.value = false
    }
  }

  /**
   * Mark attendance with offline queue fallback
   */
  const markAttendance = async (
    bookingId: string,
    data: {
      attended: boolean
      notes?: string
      class_record?: {
        warmup?: string
        main?: Record<string, unknown>
        cooldown?: string
        member_condition?: string
        coach_notes?: string
        next_plan?: string
      }
    }
  ): Promise<{ success: boolean; message?: string; status?: string; queued?: boolean }> => {
    const key = crypto.randomUUID()
    // Offline: queue directly
    if (!isOnline.value) {
      try {
        await queueMarkAttendance(bookingId, data, key)
        return {
          success: true,
          message: '點名已排入待同步清單，將在連線後自動處理',
          queued: true,
        }
      } catch {
        return { success: false, message: '無法排入待同步清單' }
      }
    }

    // Online: try direct API call
    try {
      const response = await sessionFetch<{
        success: boolean
        message: string
        status: string
      }>(`${apiUrl}/api/coach/classes/${bookingId}/attendance`, {
        method: 'POST',
        headers: { ...getAuthHeader(), 'Idempotency-Key': key },
        body: data,
      })

      return response
    } catch (error: unknown) {
      if (!isRetryableError(error)) return actionError(error, '點名失敗')
      // Network error while online: queue as fallback
      try {
        await queueMarkAttendance(bookingId, data, key)
        return {
          success: true,
          message: '網路異常，點名已排入待同步清單',
          queued: true,
        }
      } catch {
        return actionError(error, '點名失敗')
      }
    }
  }

  /**
   * Cancel class with offline queue fallback
   */
  const cancelClass = async (
    classId: string,
    reason: string
  ): Promise<{ success: boolean; message?: string }> => {
    const key = crypto.randomUUID()
    // Offline: queue directly
    if (!isOnline.value) {
      try {
        await queueCancelClass(classId, reason, key)
        return {
          success: true,
          message: '取消請求已排入待同步清單，將在連線後自動處理',
        }
      } catch {
        return { success: false, message: '無法排入待同步清單' }
      }
    }

    // Online: try direct API call
    try {
      const response = await sessionFetch<{
        success: boolean
        message: string
      }>(`${apiUrl}/api/coach/classes/${classId}/cancel`, {
        method: 'POST',
        headers: { ...getAuthHeader(), 'Idempotency-Key': key },
        body: { reason },
      })

      return response
    } catch (error: unknown) {
      if (!isRetryableError(error)) return actionError(error, '取消課程失敗')
      // Network error while online: queue as fallback
      try {
        await queueCancelClass(classId, reason, key)
        return {
          success: true,
          message: '網路異常，取消請求已排入待同步清單',
        }
      } catch {
        return actionError(error, '取消課程失敗')
      }
    }
  }

  const completeClass = async (sessionId: string) => {
    if (!isOnline.value) return { success: false, message: '請連線後完成課程' }
    try {
      return await sessionFetch<{ success: boolean; message: string }>(
        `${apiUrl}/api/coach/classes/${sessionId}/complete`, { method: 'POST', headers: getAuthHeader() },
      )
    } catch (error) {
      return actionError(error, '完成課程失敗')
    }
  }

  return {
    // State
    classes,
    schedule,
    loading,
    total,
    isOnline,
    isOfflineData,

    // Actions
    fetchClasses,
    classQr: (id: string) => sessionFetch<{ data: { token: string; expiresAt: string } }>(
      `${apiUrl}/api/coach/classes/${id}/qr-token`, { headers: getAuthHeader() }
    ),
    getClass,
    getSchedule,
    markAttendance,
    cancelClass,
    completeClass,
  }
}
