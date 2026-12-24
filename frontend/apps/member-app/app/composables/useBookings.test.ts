/**
 * Unit tests for useBookings composable
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// Create mock state storage
const stateStore = new Map<string, { value: unknown }>()

// Mock Nuxt composables
vi.stubGlobal('useState', (key: string, init?: () => unknown) => {
  if (!stateStore.has(key)) {
    stateStore.set(key, { value: init ? init() : undefined })
  }
  return stateStore.get(key)!
})

vi.stubGlobal('computed', (getter: () => unknown) => ({
  get value() {
    return getter()
  },
}))

vi.stubGlobal('useRuntimeConfig', () => ({
  public: {
    apiBaseUrl: 'http://localhost:8056',
  },
}))

// Mock useOfflineSync
const mockOfflineSync = {
  isOnline: { value: true },
  getCache: vi.fn().mockResolvedValue(null),
  setCache: vi.fn().mockResolvedValue(undefined),
  getPendingRequests: vi.fn().mockResolvedValue([]),
  queueCancelBooking: vi.fn().mockResolvedValue('queue-id'),
}

vi.stubGlobal('useOfflineSync', () => mockOfflineSync)

// Mock $fetch
const mockFetch = vi.fn()
vi.stubGlobal('$fetch', mockFetch)

// Mock useMemberAuth
const mockMember = { value: { id: 'member-1', full_name: 'Test Member' } }
const mockGetAuthHeader = vi.fn(() => ({ 'X-Member-Token': 'test-token' }))

vi.stubGlobal('useMemberAuth', () => ({
  member: mockMember,
  getAuthHeader: mockGetAuthHeader,
}))

// Import after mocking
import { useBookings, type Booking } from './useBookings'

// Backend booking payload (backend/src/routes/member-bookings.ts)
const ab = (o: { id: string; bookingStatus: string; sessionDate?: string; sessionId?: string }) => ({
  id: o.id,
  sessionId: o.sessionId ?? 'session-x',
  contractId: null,
  bookingStatus: o.bookingStatus,
  waitlistPosition: null,
  bookedAt: '2025-01-01T00:00:00Z',
  session: { sessionDate: o.sessionDate ?? '2099-01-01', startTime: '10:00:00', endTime: '11:00:00', room: null, sessionStatus: 'SCHEDULED' },
  class: { id: 'class-1', name: '瑜珈', category: 'YOGA' },
  instructor: null,
  hasReview: false,
})

describe('useBookings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stateStore.clear()
    mockMember.value = { id: 'member-1', full_name: 'Test Member' }
    // Reset mockOfflineSync
    mockOfflineSync.isOnline.value = true
    mockOfflineSync.getCache.mockResolvedValue(null)
    mockOfflineSync.setCache.mockResolvedValue(undefined)
    mockOfflineSync.queueCancelBooking.mockResolvedValue('queue-id')
  })

  describe('fetchMyBookings', () => {
    it('should return empty array if no member', async () => {
      mockMember.value = null as unknown as typeof mockMember.value

      const { fetchMyBookings } = useBookings()
      const result = await fetchMyBookings()

      expect(result).toEqual([])
      expect(mockFetch).not.toHaveBeenCalled()
    })

    it('should fetch bookings with auth header', async () => {
      mockMember.value = { id: 'member-1', full_name: 'Test Member' }
      mockFetch.mockResolvedValue({
        success: true,
        data: { bookings: [
          ab({ id: 'booking-1', bookingStatus: 'CONFIRMED', sessionDate: '2025-12-01' }),
        ] },
      })

      const { fetchMyBookings } = useBookings()
      const result = await fetchMyBookings()

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/member/bookings?',
        expect.objectContaining({
          headers: { 'X-Member-Token': 'test-token' },
        })
      )
      expect(result).toEqual([{
        cancel_before_hours: 0,
        non_cancellable: false,
        id: 'booking-1',
        session_id: 'session-x',
        member_id: 'member-1',
        contract_id: undefined,
        booking_status: 'CONFIRMED',
        waitlist_position: null,
        waitlist_total: null,
        booked_at: '2025-01-01T00:00:00Z',
        cancelled_at: null,
        attended_at: null,
        class_name: '瑜珈',
        session_date: '2025-12-01',
        session_status: 'SCHEDULED',
        start_time: '10:00',
        end_time: '11:00',
        instructor_name: undefined,
        room: undefined,
        has_review: false,
      }])
    })

    it('keeps a pending cancellation visible after an offline reload', async () => {
      mockOfflineSync.isOnline.value = false
      mockOfflineSync.getCache.mockResolvedValueOnce([{ id: 'booking-1', booking_status: 'CONFIRMED' }])
      mockOfflineSync.getPendingRequests.mockResolvedValueOnce([{ type: 'booking', method: 'DELETE', optimisticId: 'booking-1' }])
      const { fetchMyBookings, upcomingBookings } = useBookings()
      expect(await fetchMyBookings()).toMatchObject([{ id: 'booking-1', booking_status: 'CANCELLED' }])
      expect(upcomingBookings.value).toHaveLength(0)
    })

    it('should pass filter options to API', async () => {
      mockMember.value = { id: 'member-1', full_name: 'Test Member' }
      mockFetch.mockResolvedValue({ success: true, data: { bookings: [] } })

      const { fetchMyBookings } = useBookings()
      await fetchMyBookings({ status: 'CONFIRMED', upcoming: true, limit: 10 })
      await fetchMyBookings({ status: 'WAITLISTED' })

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/member/bookings?status=CONFIRMED&upcoming=true&limit=10',
        expect.any(Object)
      )
      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/member/bookings?status=WAITLIST',
        expect.any(Object)
      )
    })

    it('moves a class to past at its Taiwan end time, including on the same day', async () => {
      vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-02T11:00:00+08:00'))
      try {
        const ended = ab({ id: 'finished', bookingStatus: 'CONFIRMED', sessionDate: '2026-12-02' })
        const running = ab({ id: 'running', bookingStatus: 'CONFIRMED', sessionDate: '2026-12-02' })
        running.session.endTime = '11:30:00'
        mockFetch.mockResolvedValueOnce({ success: true, data: { bookings: [ended, running] } })
        const { fetchMyBookings, upcomingBookings, pastBookings } = useBookings()
        await fetchMyBookings()
        expect(upcomingBookings.value.map(b => b.id)).toEqual(['running'])
        expect(pastBookings.value.map(b => b.id)).toEqual(['finished'])
      } finally {
        vi.restoreAllMocks()
      }
    })

    it('should split bookings into upcoming and past', async () => {
      mockMember.value = { id: 'member-1', full_name: 'Test Member' }
      const futureDate = new Date()
      futureDate.setDate(futureDate.getDate() + 7)
      const pastDate = new Date()
      pastDate.setDate(pastDate.getDate() - 7)

      mockFetch.mockResolvedValue({
        success: true,
        data: { bookings: [
          ab({ id: 'upcoming-1', bookingStatus: 'CONFIRMED', sessionDate: futureDate.toISOString() }),
          ab({ id: 'past-1', bookingStatus: 'ATTENDED', sessionDate: pastDate.toISOString() }),
        ] },
      })

      const { fetchMyBookings, upcomingBookings, pastBookings } = useBookings()
      await fetchMyBookings()

      expect(upcomingBookings.value).toHaveLength(1)
      expect(upcomingBookings.value[0]!.id).toBe('upcoming-1')
      expect(pastBookings.value).toHaveLength(1)
      expect(pastBookings.value[0]!.id).toBe('past-1')
    })

    it('should return empty array on error', async () => {
      mockMember.value = { id: 'member-1', full_name: 'Test Member' }
      mockFetch.mockRejectedValue(new Error('Network error'))

      const { fetchMyBookings } = useBookings()
      const result = await fetchMyBookings()

      expect(result).toEqual([])
    })
  })

  describe('bookSession', () => {
    it('should return error if no member', async () => {
      mockMember.value = null as unknown as typeof mockMember.value

      const { bookSession } = useBookings()
      const result = await bookSession('session-1')

      expect(result).toEqual({ success: false, message: '請先登入' })
    })

    it('should send booking request with session and contract IDs', async () => {
      mockMember.value = { id: 'member-1', full_name: 'Test Member' }
      mockFetch.mockResolvedValueOnce({
        success: true,
        message: '預約成功！',
        data: { booking: { ...ab({ id: 'booking-1', bookingStatus: 'CONFIRMED', sessionId: 'session-1' }), session: undefined, class: undefined } },
      })
      mockFetch.mockResolvedValueOnce({ success: true, data: { bookings: [] } })

      const { bookSession } = useBookings()
      const result = await bookSession('session-1', 'contract-1')

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/member/bookings',
        expect.objectContaining({
          method: 'POST',
          body: { sessionId: 'session-1', contractId: 'contract-1' },
        })
      )
      expect(result.success).toBe(true)
      expect(result.message).toBe('預約成功！')
      expect(result.booking?.booking_status).toBe('CONFIRMED')
    })

    it('should add successful booking to myBookings state', async () => {
      mockMember.value = { id: 'member-1', full_name: 'Test Member' }
      mockFetch.mockResolvedValueOnce({
        success: true,
        message: '已加入候補名單，目前排序第 2 位',
        data: { booking: { ...ab({ id: 'booking-new', bookingStatus: 'WAITLIST' }), waitlistPosition: 2 } },
      })
      // the list is reloaded so the new booking carries its session details
      mockFetch.mockResolvedValueOnce({
        success: true,
        data: { bookings: [{ ...ab({ id: 'booking-new', bookingStatus: 'WAITLIST' }), waitlistPosition: 2 }] },
      })

      const { bookSession, myBookings, upcomingBookings } = useBookings()
      const result = await bookSession('session-1')

      expect(mockFetch.mock.calls[0]![1].body).toEqual({ sessionId: 'session-1' })
      expect(result.booking?.booking_status).toBe('WAITLISTED')
      expect(result.waitlist_position).toBe(2)
      expect(myBookings.value[0]).toMatchObject({ id: 'booking-new', class_name: '瑜珈', session_date: '2099-01-01', start_time: '10:00' })
      expect(upcomingBookings.value).toHaveLength(1)
    })

    it('should extract error message on failure', async () => {
      mockMember.value = { id: 'member-1', full_name: 'Test Member' }
      mockFetch.mockRejectedValue({
        statusCode: 409,
        data: { success: false, error: '此課程已額滿', code: 'SESSION_FULL' },
      })

      const { bookSession } = useBookings()
      const result = await bookSession('session-1')

      expect(result).toEqual({ success: false, message: '此課程已額滿' })
    })

    it('should return error message from thrown Error', async () => {
      mockMember.value = { id: 'member-1', full_name: 'Test Member' }
      mockFetch.mockRejectedValue(new Error('Network failure'))

      const { bookSession } = useBookings()
      const result = await bookSession('session-1')

      expect(result.success).toBe(false)
      // extractErrorMessage returns the Error's message when it has one
      expect(result.message).toBe('Network failure')
    })
  })

  describe('cancelBooking', () => {
    it('should send DELETE request', async () => {
      mockFetch.mockResolvedValue({ success: true, message: '取消成功' })

      const { cancelBooking } = useBookings()
      await cancelBooking('booking-1')

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/member/bookings/booking-1',
        {
          method: 'DELETE',
          headers: { 'X-Member-Token': 'test-token', 'Idempotency-Key': expect.any(String) },
        }
      )
    })

    it('should update local state on success', async () => {
      mockMember.value = { id: 'member-1', full_name: 'Test Member' }

      // First set up some bookings
      mockFetch.mockResolvedValueOnce({
        success: true,
        data: { bookings: [
          ab({ id: 'booking-1', bookingStatus: 'CONFIRMED', sessionDate: '2099-01-01' }),
        ] },
      })

      const { fetchMyBookings, cancelBooking, myBookings, upcomingBookings } = useBookings()
      await fetchMyBookings()

      expect(myBookings.value[0]!.booking_status).toBe('CONFIRMED')
      expect(upcomingBookings.value).toHaveLength(1)

      // Now cancel
      mockFetch.mockResolvedValueOnce({ success: true, message: '取消成功' })
      await cancelBooking('booking-1')

      expect(myBookings.value[0]!.booking_status).toBe('CANCELLED')
      expect(upcomingBookings.value).toHaveLength(0)
    })

    it('should extract error message on failure', async () => {
      mockFetch.mockRejectedValue({
        statusCode: 400,
        data: { success: false, error: '已超過取消時限' },
      })

      const { cancelBooking, myBookings } = useBookings()
      myBookings.value = [{ id: 'booking-1', session_id: 's', member_id: 'member-1', booking_status: 'CONFIRMED', booked_at: '' }]
      const result = await cancelBooking('booking-1')

      expect(result).toEqual({ success: false, message: '已超過取消時限' })
      // a refusal from the server is final: nothing is queued and the booking stays
      expect(mockOfflineSync.queueCancelBooking).not.toHaveBeenCalled()
      expect(myBookings.value[0]!.booking_status).toBe('CONFIRMED')
    })

    it('queues a cancellation that failed on the network under the same idempotency key', async () => {
      mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))

      const { cancelBooking } = useBookings()
      const result = await cancelBooking('booking-1')

      expect(result.success).toBe(true)
      expect(mockOfflineSync.queueCancelBooking).toHaveBeenCalledWith(
        'booking-1', mockFetch.mock.calls[0]![1].headers['Idempotency-Key'])
    })
  })

  describe('hasBookedSession', () => {
    it('should return true if session is booked', async () => {
      mockMember.value = { id: 'member-1', full_name: 'Test Member' }
      mockFetch.mockResolvedValue({
        success: true,
        data: { bookings: [
          ab({ id: 'b-1', sessionId: 'session-1', bookingStatus: 'CONFIRMED' }),
        ] },
      })

      const { fetchMyBookings, hasBookedSession } = useBookings()
      await fetchMyBookings()

      expect(hasBookedSession('session-1')).toBe(true)
      expect(hasBookedSession('session-2')).toBe(false)
    })

    it('should not count cancelled bookings', async () => {
      mockMember.value = { id: 'member-1', full_name: 'Test Member' }
      mockFetch.mockResolvedValue({
        success: true,
        data: { bookings: [
          ab({ id: 'b-1', sessionId: 'session-1', bookingStatus: 'CANCELLED' }),
        ] },
      })

      const { fetchMyBookings, hasBookedSession } = useBookings()
      await fetchMyBookings()

      expect(hasBookedSession('session-1')).toBe(false)
    })
  })

  describe('getStatusLabel', () => {
    it('should return Chinese labels for statuses', () => {
      const { getStatusLabel } = useBookings()

      expect(getStatusLabel('CONFIRMED')).toBe('已確認')
      expect(getStatusLabel('WAITLISTED')).toBe('候補中')
      expect(getStatusLabel('CANCELLED')).toBe('已取消')
      expect(getStatusLabel('NO_SHOW')).toBe('未出席')
      expect(getStatusLabel('ATTENDED')).toBe('已出席')
    })

    it('should return original status for unknown', () => {
      const { getStatusLabel } = useBookings()
      expect(getStatusLabel('UNKNOWN')).toBe('UNKNOWN')
    })
  })

  describe('getStatusColor', () => {
    it('should return color classes for statuses', () => {
      const { getStatusColor } = useBookings()

      expect(getStatusColor('CONFIRMED')).toBe('success')
      expect(getStatusColor('WAITLISTED')).toBe('warning')
      expect(getStatusColor('CANCELLED')).toBe('muted')
      expect(getStatusColor('NO_SHOW')).toBe('error')
      expect(getStatusColor('ATTENDED')).toBe('primary')
    })
  })

  describe('canCancel', () => {
    it('should return false for non-active bookings', () => {
      const { canCancel } = useBookings()

      const cancelledBooking: Booking = {
        id: '1',
        session_id: 's1',
        member_id: 'm1',
        booking_status: 'CANCELLED',
        booked_at: '2025-01-01',
      }

      expect(canCancel(cancelledBooking)).toBe(false)
    })

    it('closes cancellation at the notice window before the Taiwan start time', () => {
      const { canCancel } = useBookings()
      const booking: Booking = {
        id: '1',
        session_id: 's1',
        member_id: 'm1',
        booking_status: 'CONFIRMED',
        booked_at: '2025-01-01',
        session_date: '2026-12-02',
        start_time: '10:00',
        cancel_before_hours: 24,
      }
      const deadline = Date.parse('2026-12-01T10:00:00+08:00')

      expect(canCancel(booking, deadline)).toBe(true)
      expect(canCancel(booking, deadline + 1)).toBe(false)
      // a waitlist place can always be given up
      expect(canCancel({ ...booking, booking_status: 'WAITLISTED' }, deadline + 1)).toBe(true)
      // a PT lesson with no notice period still cannot be cancelled once it has started
      const pt: Booking = { ...booking, kind: 'pt', cancel_before_hours: 0 }
      expect(canCancel(pt, Date.parse('2026-12-02T10:00:00+08:00') + 1)).toBe(false)
    })

    it('allows confirmed and waitlisted cancellations less than 2 hours before the session', () => {
      const { canCancel } = useBookings()

      const nearFuture = new Date(Date.now() + 30 * 60_000)
      const date = nearFuture.toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' })
      const time = nearFuture.toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei' })

      const booking: Booking = {
        id: '1',
        session_id: 's1',
        member_id: 'm1',
        booking_status: 'CONFIRMED',
        booked_at: '2025-01-01',
        session_date: date,
        start_time: time,
      }

      expect(canCancel(booking)).toBe(true)
      expect(canCancel({ ...booking, booking_status: 'WAITLISTED' })).toBe(true)
      expect(canCancel({ ...booking, non_cancellable: true })).toBe(false)
      expect(canCancel({ ...booking, non_cancellable: true, booking_status: 'WAITLISTED' })).toBe(true)
      expect(canCancel(booking, Date.now() + 3600_000)).toBe(false)
    })
  })

  describe('formatBookingDate', () => {
    it('should format date with day of week', () => {
      const { formatBookingDate } = useBookings()

      // We test a fixed date to ensure consistent output
      const result = formatBookingDate('2025-01-15')

      expect(result).toMatch(/1\/15/)
      expect(result).toMatch(/週/)
    })
  })

  describe('computed properties', () => {
    it('upcomingCount should reflect upcoming bookings', async () => {
      mockMember.value = { id: 'member-1', full_name: 'Test Member' }
      const futureDate = new Date()
      futureDate.setDate(futureDate.getDate() + 7)

      mockFetch.mockResolvedValue({
        success: true,
        data: { bookings: [
          ab({ id: '1', bookingStatus: 'CONFIRMED', sessionDate: futureDate.toISOString() }),
          ab({ id: '2', bookingStatus: 'WAITLIST', sessionDate: futureDate.toISOString() }),
        ] },
      })

      const { fetchMyBookings, upcomingCount } = useBookings()
      await fetchMyBookings()

      expect(upcomingCount.value).toBe(2)
    })

    it('hasUpcomingBookings should be true when there are upcoming bookings', async () => {
      mockMember.value = { id: 'member-1', full_name: 'Test Member' }
      const futureDate = new Date()
      futureDate.setDate(futureDate.getDate() + 7)

      mockFetch.mockResolvedValue({
        success: true,
        data: { bookings: [
          ab({ id: '1', bookingStatus: 'CONFIRMED', sessionDate: futureDate.toISOString() }),
        ] },
      })

      const { fetchMyBookings, hasUpcomingBookings } = useBookings()
      await fetchMyBookings()

      expect(hasUpcomingBookings.value).toBe(true)
    })
  })
})
