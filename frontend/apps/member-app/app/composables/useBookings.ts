import { isRetryableError } from '@shared/composables/useOfflineSyncCore'
/**
 * useBookings composable
 * Handles booking, canceling, and managing class reservations
 * Supports offline caching and queued operations
 */

import type { ClassSession } from './useClasses'
import { extractErrorMessage } from '../utils/apiHelpers'
import { deduplicateRequest } from '../utils/debounce'
import { formatDateWithDay } from '@gym-nexus/shared'

// Cache keys
const CACHE_KEY_MY_BOOKINGS = 'member:bookings'
const CACHE_TTL = 5 * 60 * 1000 // 5 minutes

const ACTIVE_BOOKING_STATUSES = new Set(['CONFIRMED', 'WAITLISTED'])

const BOOKING_STATUS_LABELS: Record<string, string> = {
  'CONFIRMED': '已確認',
  'WAITLISTED': '候補中',
  'CANCELLED': '已取消',
  'NO_SHOW': '未出席',
  'ATTENDED': '已出席',
}

const BOOKING_STATUS_COLORS: Record<string, string> = {
  'CONFIRMED': 'success',
  'WAITLISTED': 'warning',
  'CANCELLED': 'muted',
  'NO_SHOW': 'error',
  'ATTENDED': 'primary',
}

export interface Booking {
  kind?: 'pt'
  group_id?: string | null
  group_size?: number
  group_count?: number
  cancel_before_hours?: number
  non_cancellable?: boolean
  id: string
  session_id: string
  session?: ClassSession
  member_id: string
  contract_id?: string
  contract?: {
    id: string
    contract_no: string
    remaining_counts?: number | null
  }
  booking_status: 'CONFIRMED' | 'WAITLISTED' | 'CANCELLED' | 'NO_SHOW' | 'ATTENDED'
  waitlist_position?: number | null
  waitlist_total?: number | null
  booked_at: string
  cancelled_at?: string | null
  attended_at?: string | null
  // Extended session info
  class_name?: string
  session_date?: string
  session_status?: string
  start_time?: string
  end_time?: string
  branch_name?: string
  instructor_name?: string
  room?: string
  // Review status
  has_review?: boolean
}

interface BookingResult {
  success: boolean
  message: string
  booking?: Booking
  waitlist_position?: number
}

// --- Backend payloads (backend/src/routes/member-bookings.ts, camelCase) ---

type ApiBookingStatus = 'CONFIRMED' | 'WAITLIST' | 'CANCELLED' | 'ATTENDED' | 'NO_SHOW'

export interface ApiBooking {
  cancelBeforeHours?: number
  nonCancellable?: boolean
  id: string
  sessionId: string
  contractId: string | null
  bookingStatus: ApiBookingStatus
  waitlistPosition: number | null
  waitlistTotal?: number | null
  bookedAt: string | null
  cancelledAt?: string | null
  attendedAt?: string | null
  session?: { sessionDate: string; startTime: string; endTime: string; room: string | null; sessionStatus: string }
  class?: { id: string; name: string; category: string | null }
  instructor?: { id: string; fullName: string } | null
  hasReview?: boolean
}

interface BookingsResponse {
  success: boolean
  data: { bookings: ApiBooking[] }
}

interface CreateBookingResponse {
  success: boolean
  message?: string
  data?: { booking: ApiBooking }
}

/** The backend calls the waitlist state WAITLIST; the app uses WAITLISTED. */
const toBookingStatus = (status: ApiBookingStatus): Booking['booking_status'] =>
  status === 'WAITLIST' ? 'WAITLISTED' : status

export function toBooking(b: ApiBooking, memberId: string): Booking {
  return {
    id: b.id,
    session_id: b.sessionId,
    member_id: memberId,
    cancel_before_hours: b.cancelBeforeHours ?? 0,
    non_cancellable: b.nonCancellable ?? false,
    contract_id: b.contractId ?? undefined,
    booking_status: toBookingStatus(b.bookingStatus),
    waitlist_position: b.waitlistPosition,
    waitlist_total: b.waitlistTotal ?? null,
    booked_at: b.bookedAt ?? '',
    cancelled_at: b.cancelledAt ?? null,
    attended_at: b.attendedAt ?? null,
    class_name: b.class?.name,
    session_date: b.session?.sessionDate,
    session_status: b.session?.sessionStatus,
    start_time: b.session?.startTime?.slice(0, 5),
    end_time: b.session?.endTime?.slice(0, 5),
    instructor_name: b.instructor?.fullName,
    room: b.session?.room ?? undefined,
    has_review: b.hasReview ?? false,
  }
}

export const byStart = (a: Booking, b: Booking) => (a.session_date + ' ' + a.start_time).localeCompare(b.session_date + ' ' + b.start_time)

export function bookingEndTime(b: Booking) {
  const day = b.session_date || b.session?.session_date
  const end = b.end_time || b.session?.end_time || b.session?.schedule?.end_time || '24:00'
  return day ? Date.parse(day.slice(0, 10) + 'T' + end + '+08:00') : NaN
}

let fetchMyBookingsSeq = 0

export const useBookings = () => {
  const sessionFetch = useSessionFetch()
  const config = useRuntimeConfig()
  const apiUrl = config.public.apiBaseUrl
  const { getAuthHeader, member } = useMemberAuth()
  const { isOnline, getCache, setCache, getPendingRequests, queueCancelBooking } = useOfflineSync()

  const myBookings = useState<Booking[]>('my_bookings', () => [])
  const upcomingBookings = useState<Booking[]>('upcoming_bookings', () => [])
  const pastBookings = useState<Booking[]>('past_bookings', () => [])
  const isLoading = useState('bookings_loading', () => false)
  const isOfflineData = useState('bookings_is_offline', () => false)

  /**
   * Split bookings into upcoming and past (single-pass partition)
   */
  const splitBookings = (bookings: Booking[]) => {
    const now = Date.now()
    const upcoming: Booking[] = []
    const past: Booking[] = []

    for (const b of bookings) {
      const isUpcomingStatus = b.booking_status === 'CONFIRMED' || b.booking_status === 'WAITLISTED'

      const status = b.session_status || b.session?.session_status
      if (bookingEndTime(b) > now && isUpcomingStatus && status !== 'COMPLETED' && status !== 'CANCELLED') {
        upcoming.push(b)
      } else {
        past.push(b)
      }
    }

    upcomingBookings.value = upcoming
    pastBookings.value = past
  }

  /**
   * Fetch member's bookings with offline support (with request deduplication)
   */
  const fetchMyBookings = async (options?: {
    status?: string
    upcoming?: boolean
    limit?: number
  }) => {
    if (!member.value) return []

    const dedupKey = `bookings:${member.value.id}:${JSON.stringify(options || {})}`
    return deduplicateRequest(dedupKey, async () => {
      const seq = ++fetchMyBookingsSeq
      isLoading.value = true
      isOfflineData.value = false

      const showBookings = async (list: Booking[]) => {
        const pending = await getPendingRequests().catch(() => [])
        const cancelled = new Set(pending.filter(r => r.type === 'booking' && r.method === 'DELETE').map(r => r.optimisticId))
        // A queued review counts: the card must not offer a second one
        const reviewed = new Set(pending.filter(r => r.type === 'review').map(r => r.optimisticId))
        const resolved = list.map(b => ({
          ...b,
          ...(cancelled.has(b.id) && { booking_status: 'CANCELLED' as const }),
          ...(reviewed.has(b.id) && { has_review: true }),
        }))
        if (seq === fetchMyBookingsSeq) {
          myBookings.value = resolved
          splitBookings(resolved)
        }
        return resolved
      }

      // Build cache key based on options
      const cacheKey = `${CACHE_KEY_MY_BOOKINGS}:${member.value!.id}:${JSON.stringify(options || {})}`

      try {
        // If offline, try to use cached data
        if (!isOnline.value) {
          const cached = await getCache<Booking[]>(cacheKey)
          if (cached) {
            if (seq === fetchMyBookingsSeq) isOfflineData.value = true
            return showBookings(cached)
          }
          // No cached data available
          return []
        }

        const params = new URLSearchParams()
        if (options?.status) params.append('status', options.status === 'WAITLISTED' ? 'WAITLIST' : options.status)
        if (options?.upcoming !== undefined) params.append('upcoming', String(options.upcoming))
        if (options?.limit) params.append('limit', String(options.limit))

        const response = await sessionFetch<BookingsResponse>(`${apiUrl}/api/member/bookings?${params}`, {
          headers: getAuthHeader(),
        })

        if (!response.success) return []
        const list = response.data.bookings.map(b => toBooking(b, member.value!.id))

        // Cache the response for offline use
        await setCache(cacheKey, list, CACHE_TTL)
        return showBookings(list)
      } catch (error) {
        if (!isRetryableError(error)) return []
        // On network error, try to use cached data
        const cached = await getCache<Booking[]>(cacheKey)
        if (cached) {
          if (seq === fetchMyBookingsSeq) isOfflineData.value = true
          return showBookings(cached)
        }
        return []
      } finally {
        if (seq === fetchMyBookingsSeq) isLoading.value = false
      }
    })
  }

  /**
   * Book a class session
   */
  const bookSession = async (sessionId: string, contractId?: string, acceptNonCancellable?: boolean): Promise<BookingResult> => {
    if (!member.value) {
      return { success: false, message: '請先登入' }
    }

    try {
      const response = await sessionFetch<CreateBookingResponse>(`${apiUrl}/api/member/bookings`, {
        method: 'POST',
        headers: getAuthHeader(),
        body: { sessionId, ...(contractId && { contractId }), ...(acceptNonCancellable && { acceptNonCancellable }) },
      })

      const booking = response.success && response.data ? toBooking(response.data.booking, member.value.id) : undefined
      if (booking) {
        // Mark the session as booked at once; the reload brings the class details for the card
        myBookings.value = [...myBookings.value, booking]
        // A card without a date would sort into history
        if (booking.session_date) splitBookings(myBookings.value)
        void fetchMyBookings()
      }

      return {
        success: response.success,
        message: response.message ?? '',
        booking,
        waitlist_position: booking?.waitlist_position ?? undefined,
      }
    } catch (error: unknown) {
      return {
        success: false,
        message: extractErrorMessage(error, '預約失敗'),
      }
    }
  }

  /**
   * Cancel a booking with offline queue support
   */
  const cancelBooking = async (bookingId: string): Promise<BookingResult> => {
    const key = crypto.randomUUID()
    // Optimistically update local state
    const updateLocalState = () => {
      const index = myBookings.value.findIndex(b => b.id === bookingId)
      const booking = myBookings.value[index]
      if (index !== -1 && booking) {
        booking.booking_status = 'CANCELLED'
      }
      splitBookings(myBookings.value)
    }

    // If offline, queue the cancellation
    if (!isOnline.value) {
      try {
        await queueCancelBooking(bookingId, key)
        // Optimistically update local state
        updateLocalState()
        return {
          success: true,
          message: '取消預約已排入待同步清單，將在連線後自動處理',
        }
      } catch (error: unknown) {
        return {
          success: false,
          message: extractErrorMessage(error, '無法排入待同步清單'),
        }
      }
    }

    try {
      const response = await sessionFetch<BookingResult>(`${apiUrl}/api/member/bookings/${bookingId}`, {
        method: 'DELETE',
        headers: { ...getAuthHeader(), 'Idempotency-Key': key },
      })

      if (response.success) {
        updateLocalState()
      }

      return response
    } catch (error: unknown) {
      if (!isRetryableError(error)) return { success: false, message: extractErrorMessage(error, '取消失敗') }
      // On network error, queue the cancellation
      try {
        await queueCancelBooking(bookingId, key)
        // Optimistically update local state
        updateLocalState()
        return {
          success: true,
          message: '網路異常，取消預約已排入待同步清單',
        }
      } catch {
        return {
          success: false,
          message: extractErrorMessage(error, '取消失敗'),
        }
      }
    }
  }

  const activeBookedSessionIds = computed(() => {
    const ids = new Set<string>()
    for (const b of myBookings.value) {
      if (ACTIVE_BOOKING_STATUSES.has(b.booking_status)) {
        ids.add(b.session_id)
      }
    }
    return ids
  })

  /**
   * Check if member has booked a specific session
   */
  const hasBookedSession = (sessionId: string): boolean => {
    return activeBookedSessionIds.value.has(sessionId)
  }

  /**
   * Get booking for a specific session
   */
  const getBookingForSession = (sessionId: string): Booking | undefined => {
    return myBookings.value.find(
      b => b.session_id === sessionId && ACTIVE_BOOKING_STATUSES.has(b.booking_status)
    )
  }

  /**
   * Get booking status label
   */
  const getStatusLabel = (status: string): string => {
    return BOOKING_STATUS_LABELS[status] || status
  }

  /**
   * Get booking status color class
   */
  const getStatusColor = (status: string): string => {
    return BOOKING_STATUS_COLORS[status] || 'muted'
  }

  const canCancel = (booking: Booking, now = Date.now()): boolean => {
    if (!ACTIVE_BOOKING_STATUSES.has(booking.booking_status)) return false
    const hours = booking.cancel_before_hours ?? 0
    if (booking.booking_status === 'WAITLISTED') return true
    if (booking.non_cancellable) return false
    const date = booking.session_date || booking.session?.session_date
    const start = booking.start_time || booking.session?.start_time || booking.session?.schedule?.start_time
    return !!date && !!start && now + hours * 3600_000 <= Date.parse(`${date.slice(0, 10)}T${start}+08:00`)
  }

  const formatBookingDate = formatDateWithDay

  /**
   * Get upcoming bookings count
   */
  const upcomingCount = computed(() => upcomingBookings.value.length)

  /**
   * Check if member has any upcoming bookings
   */
  const hasUpcomingBookings = computed(() => upcomingBookings.value.length > 0)

  return {
    myBookings,
    upcomingBookings,
    pastBookings,
    isLoading,
    isOfflineData,
    isOnline,
    refreshBookingTimes: () => splitBookings(myBookings.value),
    upcomingCount,
    hasUpcomingBookings,
    fetchMyBookings,
    bookSession,
    cancelBooking,
    hasBookedSession,
    getBookingForSession,
    getStatusLabel,
    getStatusColor,
    canCancel,
    formatBookingDate,
  }
}
