/**
 * Tests for useCoachClasses composable
 *
 * Tests class management functionality including:
 * - Fetching classes list
 * - Getting class details
 * - Marking attendance
 * - Cancelling classes
 * - Getting schedule
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

import { coachSessionSchema, coachSessionDetailSchema } from '../../../../../backend/src/api-contracts/coach-session'
import type { CoachSession } from '../types/coach'

const mockClasses = coachSessionSchema.array().parse([
  {
    id: '00000000-0000-4000-8000-000000000001',
    class_name: '團體肌力',
    scheduled_at: '2024-01-20T10:00:00',
    duration_minutes: 60,
    status: 'SCHEDULED',
    bookings: [{
      member_id: '00000000-0000-4000-8000-000000000011',
      member_name: 'Student One',
      member_code: 'M001',
      booking_status: 'CONFIRMED',
    }],
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    class_name: '伸展課',
    scheduled_at: '2024-01-20T14:00:00',
    duration_minutes: 60,
    status: 'COMPLETED',
    bookings: [],
  },
])

const mockClassDetail = coachSessionDetailSchema.parse({
  ...mockClasses[0],
  bookings: [{
    ...mockClasses[0]!.bookings[0],
    id: '00000000-0000-4000-8000-000000000021',
  }],
})

const mockSchedule = {
  bookings: mockClasses,
  availability: [
    { day_of_week: 1, start_time: '09:00', end_time: '18:00', is_available: true },
    { day_of_week: 2, start_time: '09:00', end_time: '18:00', is_available: true },
  ],
}

// Mock Nuxt composables
vi.stubGlobal('useRuntimeConfig', () => ({
  public: {
    apiBaseUrl: 'http://localhost:8056',
  },
}))

vi.stubGlobal('ref', (initial: unknown) => ({ value: initial }))

// Mock $fetch
const mockFetch = vi.fn()
vi.stubGlobal('$fetch', mockFetch)

// Mock useCoachAuth
vi.stubGlobal('useCoachAuth', () => ({
  getAuthHeader: () => ({ 'X-Coach-Token': 'test-token' }),
}))

// Mock useOfflineSync
const mockGetCache = vi.fn().mockResolvedValue(null)
const mockSetCache = vi.fn().mockResolvedValue(undefined)
const mockQueueMarkAttendance = vi.fn().mockResolvedValue('queue-id-1')
const mockQueueCancelClass = vi.fn().mockResolvedValue('queue-id-2')
vi.stubGlobal('useOfflineSync', () => ({
  isOnline: { value: true },
  getCache: mockGetCache,
  setCache: mockSetCache,
  queueMarkAttendance: mockQueueMarkAttendance,
  queueCancelClass: mockQueueCancelClass,
}))

// Import after mocks
import { useCoachClasses } from './useCoachClasses'

describe('useCoachClasses', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFetch.mockReset()
    mockGetCache.mockReset().mockResolvedValue(null)
    mockSetCache.mockReset().mockResolvedValue(undefined)
    mockQueueMarkAttendance.mockReset().mockResolvedValue('queue-id-1')
    mockQueueCancelClass.mockReset().mockResolvedValue('queue-id-2')
  })

  describe('fetchClasses', () => {
    it('should fetch classes list successfully', async () => {
      mockFetch.mockResolvedValueOnce({
        success: true,
        data: mockClasses,
        meta: { total: 2, limit: 20, offset: 0 },
      })

      const { classes, total, fetchClasses } = useCoachClasses()
      await fetchClasses()

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/coach/classes',
        expect.objectContaining({
          headers: { 'X-Coach-Token': 'test-token' },
        })
      )
      expect(classes.value).toEqual(mockClasses)
      const firstClass: Pick<CoachSession, 'class_name'> = mockClasses[0]!
      expect(classes.value[0]?.class_name).toBe(firstClass.class_name)
      expect(total.value).toBe(2)
    })

    it('appends additional pages and resets the list when filters change', async () => {
      const { classes, fetchClasses } = useCoachClasses()
      for (const offset of [0, 1, 0]) {
        mockFetch.mockResolvedValueOnce({ success: true, data: [mockClasses[offset]], meta: { total: 2 } })
        await fetchClasses({ offset, limit: 1 })
        expect(classes.value).toEqual(mockClasses.slice(0, offset + 1))
      }
    })

    it('should support filtering by date', async () => {
      mockFetch.mockResolvedValueOnce({
        success: true,
        data: mockClasses,
        meta: { total: 2, limit: 20, offset: 0 },
      })

      const { fetchClasses } = useCoachClasses()
      await fetchClasses({ date: '2024-01-20' })

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/coach/classes',
        expect.objectContaining({
          query: { date: '2024-01-20' },
        })
      )
    })

    it('should support filtering by status', async () => {
      mockFetch.mockResolvedValueOnce({
        success: true,
        data: [mockClasses[0]],
        meta: { total: 1, limit: 20, offset: 0 },
      })

      const { fetchClasses } = useCoachClasses()
      await fetchClasses({ status: 'SCHEDULED' })

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/coach/classes',
        expect.objectContaining({
          query: { status: 'SCHEDULED' },
        })
      )
    })

    it('should handle fetch error', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Network error'))

      const { classes, total, listError, fetchClasses } = useCoachClasses()
      await fetchClasses()

      expect(classes.value).toEqual([])
      expect(total.value).toBe(0)
      expect(listError.value).toBe(true)
    })
  })

  describe('getClass', () => {
    it('should fetch class details successfully', async () => {
      mockFetch.mockResolvedValueOnce({
        success: true,
        data: mockClassDetail,
      })

      const { getClass } = useCoachClasses()
      const result = await getClass('class-1')

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/coach/classes/class-1',
        expect.objectContaining({
          headers: { 'X-Coach-Token': 'test-token' },
        })
      )
      expect(result).toEqual(mockClassDetail)
    })

    it('should return null on error', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Not found'))

      const { getClass } = useCoachClasses()
      const result = await getClass('nonexistent')

      expect(result).toBeNull()
    })
  })

  describe('getSchedule', () => {
    it('keeps the selected week when an earlier request finishes last', async () => {
      let finish!: (value: unknown) => void
      mockFetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
        .mockResolvedValueOnce({ success: true, data: { ...mockSchedule, bookings: [] } })
      const { schedule, getSchedule } = useCoachClasses()
      const previous = getSchedule({ start_date: '2026-12-07' })
      await getSchedule({ start_date: '2026-12-14' })
      finish({ success: true, data: mockSchedule })
      await previous
      expect(schedule.value?.classes).toEqual([])
    })

    it('should fetch schedule successfully', async () => {
      mockFetch.mockResolvedValueOnce({
        success: true,
        data: mockSchedule,
      })

      const { schedule, getSchedule } = useCoachClasses()
      await getSchedule({ start_date: '2024-01-15', end_date: '2024-01-21' })

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/coach/schedule',
        expect.objectContaining({
          headers: { 'X-Coach-Token': 'test-token' },
          query: { start_date: '2024-01-15', end_date: '2024-01-21' },
        })
      )
      expect(schedule.value).toEqual({
        classes: mockSchedule.bookings,
        availability: mockSchedule.availability,
      })
    })

    it('should handle fetch error', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Network error'))

      const { schedule, getSchedule } = useCoachClasses()
      await getSchedule()

      expect(schedule.value).toBeNull()
    })
  })

  describe('markAttendance', () => {
    it('should mark attendance as attended successfully', async () => {
      mockFetch.mockResolvedValueOnce({
        success: true,
        message: '已標記出席',
        status: 'COMPLETED',
      })

      const { markAttendance } = useCoachClasses()
      const result = await markAttendance('class-1', { attended: true })

      expect(result.success).toBe(true)
      expect(result.status).toBe('COMPLETED')
      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/coach/classes/class-1/attendance',
        expect.objectContaining({
          method: 'POST',
          body: { attended: true },
        })
      )
    })

    it('should mark attendance as no-show', async () => {
      mockFetch.mockResolvedValueOnce({
        success: true,
        message: '已標記未到',
        status: 'NO_SHOW',
      })

      const { markAttendance } = useCoachClasses()
      const result = await markAttendance('class-1', { attended: false })

      expect(result.success).toBe(true)
      expect(result.status).toBe('NO_SHOW')
      expect(mockFetch.mock.calls[0]![1].body).toEqual({ attended: false })
    })

    it('should include notes when provided', async () => {
      mockFetch.mockResolvedValueOnce({
        success: true,
        message: '已標記出席',
        status: 'COMPLETED',
      })

      const { markAttendance } = useCoachClasses()
      await markAttendance('class-1', {
        attended: true,
        notes: 'Great session today',
      })

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/coach/classes/class-1/attendance',
        expect.objectContaining({
          body: {
            attended: true,
            notes: 'Great session today',
          },
        })
      )
    })

    it('should queue attendance when network fails (offline fallback)', async () => {
      mockFetch.mockRejectedValueOnce({
        data: { message: '點名失敗' },
      })

      const { markAttendance } = useCoachClasses()
      const result = await markAttendance('class-1', { attended: false, reason: '點錯人' }, '王小安')

      // Network error triggers offline queue fallback
      expect(result.success).toBe(true)
      expect(result.message).toBe('網路異常，點名已排入待同步清單')
      // Same key as the failed request, so a punch that did reach the server is not counted twice
      const key = mockFetch.mock.calls[0]![1].headers['Idempotency-Key']
      expect(key).toBeTruthy()
      expect(mockQueueMarkAttendance).toHaveBeenCalledWith('class-1', { attended: false, reason: '點錯人' }, key, '王小安')
    })

    it('should return error when both network and queue fail', async () => {
      mockFetch.mockRejectedValueOnce({
        data: { message: '點名失敗' },
      })
      mockQueueMarkAttendance.mockRejectedValueOnce(new Error('Queue failed'))

      const { markAttendance } = useCoachClasses()
      const result = await markAttendance('class-1', { attended: true })

      expect(result.success).toBe(false)
      expect(result.message).toBe('點名失敗')
    })
  })

  describe('cancelClass', () => {
    it('should cancel class successfully', async () => {
      mockFetch.mockResolvedValueOnce({
        success: true,
        message: '課程已取消',
      })

      const { cancelClass } = useCoachClasses()
      const result = await cancelClass('class-1', '教練臨時有事')

      expect(result.success).toBe(true)
      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/coach/classes/class-1/cancel',
        expect.objectContaining({
          method: 'POST',
          body: { reason: '教練臨時有事' },
        })
      )
    })

    it('should queue cancel when network fails (offline fallback)', async () => {
      mockFetch.mockRejectedValueOnce({
        data: { message: '取消課程失敗' },
      })

      const { cancelClass } = useCoachClasses()
      const result = await cancelClass('class-1', 'reason')

      // Network error triggers offline queue fallback
      expect(result.success).toBe(true)
      expect(result.message).toBe('網路異常，取消請求已排入待同步清單')
      const key = mockFetch.mock.calls[0]![1].headers['Idempotency-Key']
      expect(key).toBeTruthy()
      expect(mockQueueCancelClass).toHaveBeenCalledWith('class-1', 'reason', key)
    })

    it('should return error when both network and queue fail', async () => {
      mockFetch.mockRejectedValueOnce({
        data: { message: '取消課程失敗' },
      })
      mockQueueCancelClass.mockRejectedValueOnce(new Error('Queue failed'))

      const { cancelClass } = useCoachClasses()
      const result = await cancelClass('class-1', 'reason')

      expect(result.success).toBe(false)
      expect(result.message).toBe('取消課程失敗')
    })
  })

  it('reports a server refusal and does not queue it for retry', async () => {
    const refusal = { statusCode: 409, data: { success: false, error: '請先完成所有已確認預約的點名' } }
    mockFetch.mockRejectedValue(refusal)
    const { markAttendance, cancelClass } = useCoachClasses()

    expect(await markAttendance('class-1', { attended: true })).toEqual({ success: false, message: refusal.data.error })
    expect(await cancelClass('class-1', 'reason')).toEqual({ success: false, message: refusal.data.error })
    expect(mockQueueMarkAttendance).not.toHaveBeenCalled()
    expect(mockQueueCancelClass).not.toHaveBeenCalled()
  })
})
