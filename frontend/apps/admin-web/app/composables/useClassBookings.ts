/**
 * 課程預約 Composable
 *
 * Mirrors the staff bookings API (backend/src/routes/bookings.ts), camelCase:
 * - GET  /api/bookings?memberId=&sessionId=&status=&date=&page=&limit=   totals in `meta`
 * - GET  /api/bookings/stats?date=   counts for all statuses
 * - POST /api/bookings              { sessionId, memberId, contractId? } or, manager+ only,
 *                                   { sessionId, memberId, override: { reason } } (no contract, never deducts)
 * - POST /api/bookings/:id/cancel   { reason? } (refused after the start, inside the tenant's deadline, or for a non-cancellable class; promotes the waitlist)
 * - POST /api/bookings/:id/attend   { attended?: boolean } (session day only)
 */

import { useFetch } from '~/composables/core/useFetch'
import { useErrorHandler } from '~/composables/core/useErrorHandler'
import type { ActionResult } from '~/composables/useClasses'

export type BookingStatus = 'CONFIRMED' | 'WAITLIST' | 'CANCELLED' | 'ATTENDED' | 'NO_SHOW'

/** A row of GET /api/bookings: the booking with its session, class and member joined */
export interface ApiBooking {
  id: string
  sessionId: string
  memberId: string
  contractId: string | null
  bookingStatus: BookingStatus | null
  waitlistPosition: number | null
  bookedAt: string | null
  cancelledAt: string | null
  cancelReason: string | null
  attendedAt: string | null
  attendanceMethod?: 'QR' | 'MANUAL' | null
  countDeducted: boolean | null
  session: { id: string; sessionDate: string; startTime: string; endTime: string; sessionStatus: string | null }
  class: { id: string; name: string; category: string | null }
  member: { id: string; fullName: string; memberCode: string }
}

export interface BookingListFilters {
  page?: number
  limit?: number
  memberId?: string
  sessionId?: string
  status?: BookingStatus | ''
  /** Session day, YYYY-MM-DD */
  date?: string
}

export interface BookingStats {
  confirmed: number
  waitlist: number
  attended: number
  noShow: number
  cancelled: number
}

import { apiErrorMessage } from '~/utils/api-error'

type ListBody = { data?: ApiBooking[]; meta?: { total?: number } }

let latestListRequest = 0

/** Backend answer when a member has no ACTIVE, in-date contract (offer the manager override) */
export const NO_VALID_CONTRACT = 'NO_VALID_CONTRACT'
export const BOOKING_OVERRIDE_ROLES: readonly string[] = ['super_admin', 'admin', 'manager']

export type BookSessionResult = { ok: true; data: { message: string } } | { ok: false; error: string; code?: string }

export const useClassBookings = () => {
  const { user } = useAuth()
  const { apiFetch } = useFetch()
  const { handleError } = useErrorHandler()

  const bookings = useState<ApiBooking[]>('class_bookings', () => [])
  const isLoading = useState('class_bookings_loading', () => false)
  const totalCount = useState('class_bookings_total', () => 0)

  const fetchBookings = async (filters: BookingListFilters = {}) => {
    const request = ++latestListRequest
    isLoading.value = true
    try {
      const { page = 1, limit = 20, memberId, sessionId, status, date } = filters
      const response = await apiFetch<ApiBooking[]>('/bookings', {
        params: { page, limit, memberId, sessionId, status: status || undefined, date }
      }) as ListBody
      if (request !== latestListRequest) return
      bookings.value = response.data ?? []
      totalCount.value = response.meta?.total ?? 0
    } catch (error) {
      if (request !== latestListRequest) return
      handleError(error, { context: 'useClassBookings.fetchBookings', customMessage: '載入預約資料失敗' })
    } finally {
      if (request === latestListRequest) isLoading.value = false
    }
  }

  /** Counts are scoped by session date, independently of pagination and selected status. */
  const getBookingStats = async (date?: string): Promise<BookingStats> => {
    try {
      const response = await apiFetch<BookingStats>('/bookings/stats', { params: { date } })
      if (response.data) return response.data
    } catch (error) {
      handleError(error, { context: 'useClassBookings.getBookingStats', showToast: false })
    }
    return { confirmed: 0, waitlist: 0, attended: 0, noShow: 0, cancelled: 0 }
  }

  /** Book a member into a session; the backend puts them on the waitlist when it is full */
  const bookSession = async (input: {
    sessionId: string
    memberId: string
    contractId?: string | null
    /** The desk told the member this class cannot be cancelled */
    acceptNonCancellable?: boolean
    /** Manager+ only: book without a valid contract (trial / make-up class); the reason is required */
    override?: { reason: string }
  }): Promise<BookSessionResult> => {
    try {
      const response = await apiFetch('/bookings', { method: 'POST', body: input }) as { message?: string }
      return { ok: true, data: { message: response.message ?? '預約成功' } }
    } catch (error) {
      const code = (error as { code?: string } | null)?.code
      return { ok: false, error: apiErrorMessage(error, '預約失敗'), code }
    }
  }

  /** super_admin / admin / manager may book without a valid contract (with a reason) */
  const canOverrideBooking = computed(() => BOOKING_OVERRIDE_ROLES.includes(user.value?.role ?? ''))

  const cancelBooking = async (bookingId: string, reason?: string): Promise<ActionResult> => {
    try {
      await apiFetch(`/bookings/${bookingId}/cancel`, { method: 'POST', body: reason ? { reason } : {} })
      return { ok: true, data: undefined }
    } catch (error) {
      return { ok: false, error: apiErrorMessage(error, '取消預約失敗') }
    }
  }

  /** Returns the balance after a deduction or refund. Correcting a recorded attendance needs a reason. */
  const attendClass = async (bookingId: string, attended = true, reason?: string): Promise<ActionResult<{ remainingCounts: number | null }>> => {
    try {
      const response = await apiFetch<{ remainingCounts: number | null }>(`/bookings/${bookingId}/attend`, { method: 'POST', body: { attended, reason } })
      return { ok: true, data: { remainingCounts: response.data?.remainingCounts ?? null } }
    } catch (error) {
      return { ok: false, error: apiErrorMessage(error, '點名失敗') }
    }
  }

  return {
    bookings,
    isLoading,
    totalCount,
    fetchBookings,
    getBookingStats,
    bookSession,
    canOverrideBooking,
    cancelBooking,
    attendClass
  }
}
