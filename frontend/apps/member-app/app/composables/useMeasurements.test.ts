/**
 * Tests for useMeasurements composable
 *
 * Tests measurement CRUD, offline caching, trend helpers, and formatting
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock state stores
const stateStore = new Map<string, { value: unknown }>()
const cookieStore = new Map<string, { value: string | null | undefined }>()

// Mock member data
const mockMember = {
  id: 'member-1',
  member_code: 'M001',
  full_name: 'Test User',
}

// Mock measurement data
const mockMeasurement1 = {
  id: 'meas-1',
  member_id: 'member-1',
  date: '2024-01-15',
  weight: 75.5,
  body_fat: 20.0,
  muscle_mass: 35.0,
  bmi: 23.5,
  source: 'MANUAL' as const,
  raw_data: null,
  created_at: '2024-01-15T10:00:00Z',
}

const mockMeasurement2 = {
  id: 'meas-2',
  member_id: 'member-1',
  date: '2024-01-01',
  weight: 77.0,
  body_fat: 21.5,
  muscle_mass: 34.0,
  bmi: 24.0,
  source: 'INBODY' as const,
  raw_data: { device: 'InBody 770' },
  created_at: '2024-01-01T10:00:00Z',
}

const mockStats = {
  total_records: 10,
  period_days: 30,
  weight: { first: 77.0, last: 75.5, change: -1.5, trend: 'down' as const },
  body_fat: { first: 21.5, last: 20.0, change: -1.5, trend: 'down' as const },
  muscle_mass: { first: 34.0, last: 35.0, change: 1.0, trend: 'up' as const },
  bmi: { first: 24.0, last: 23.5, change: -0.5, trend: 'down' as const },
}

// Backend payload shapes (backend/src/routes/member-measurements.ts)
const api = (m: typeof mockMeasurement1 | typeof mockMeasurement2) => ({
  id: m.id,
  date: m.date,
  weight: m.weight,
  bodyFat: m.body_fat,
  muscleMass: m.muscle_mass,
  bmi: m.bmi,
  source: m.source,
  createdAt: m.created_at,
})
const page = (measurements: unknown[]) => ({
  measurements,
  pagination: { total: measurements.length, page: 1, limit: 20, totalPages: 1 },
})
const apiStats = {
  totalRecords: 10,
  periodDays: 30,
  weight: mockStats.weight,
  bodyFat: mockStats.body_fat,
  muscleMass: mockStats.muscle_mass,
  bmi: mockStats.bmi,
}
// raw_data is not part of the list payload
const mapped2 = { ...mockMeasurement2, raw_data: null }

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

// Mock $fetch
const mockFetch = vi.fn()
vi.stubGlobal('$fetch', mockFetch)

// Mock useMemberAuth
const mockMemberRef = { value: mockMember }
const mockGetAuthHeader = vi.fn(() => ({ 'X-Member-Token': 'test-token' }))

vi.stubGlobal('useMemberAuth', () => ({
  member: mockMemberRef,
  getAuthHeader: mockGetAuthHeader,
}))

// Mock useOfflineSync
const mockIsOnline = { value: true }
const mockGetCache = vi.fn().mockResolvedValue(null)
const mockSetCache = vi.fn().mockResolvedValue(undefined)

const mockQueueRequest = vi.fn().mockResolvedValue('queued')
vi.stubGlobal('useOfflineSync', () => ({
  isOnline: mockIsOnline,
  getCache: mockGetCache,
  setCache: mockSetCache,
  getPendingRequests: vi.fn().mockResolvedValue([]),
  queueRequest: mockQueueRequest,
}))

// Import after mocks
import { useMeasurements } from './useMeasurements'

describe('useMeasurements', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stateStore.clear()
    cookieStore.clear()
    mockMemberRef.value = mockMember
    mockIsOnline.value = true
    mockGetCache.mockResolvedValue(null)
  })

  describe('initialization', () => {
    it('should initialize with default state', () => {
      const m = useMeasurements()

      expect(m.measurements).toBeDefined()
      expect(m.latestMeasurement).toBeDefined()
      expect(m.stats).toBeDefined()
      expect(m.isLoading).toBeDefined()
      expect(m.isOfflineData).toBeDefined()
      expect(m.measurements.value).toEqual([])
      expect(m.latestMeasurement.value).toBeNull()
      expect(m.stats.value).toBeNull()
    })

  })

  describe('fetchMeasurements', () => {
    it('should return empty array when no member', async () => {
      mockMemberRef.value = null as never

      const { fetchMeasurements } = useMeasurements()
      const result = await fetchMeasurements()

      expect(result).toEqual([])
      expect(mockFetch).not.toHaveBeenCalled()
    })

    it('should fetch measurements successfully', async () => {
      mockFetch.mockResolvedValueOnce({
        success: true,
        data: page([api(mockMeasurement1), api(mockMeasurement2)]),
      })

      const { fetchMeasurements, measurements, isLoading } = useMeasurements()
      const result = await fetchMeasurements()

      expect(result).toEqual([mockMeasurement1, mapped2])
      expect(measurements.value).toEqual([mockMeasurement1, mapped2])
      expect(isLoading.value).toBe(false)
    })

    it('should pass filter parameters', async () => {
      mockFetch.mockResolvedValueOnce({ success: true, data: page([api(mockMeasurement1)]) })

      const { fetchMeasurements } = useMeasurements()
      const result = await fetchMeasurements({
        start_date: '2024-01-10',
        end_date: '2024-01-31',
        limit: 20,
        offset: 40,
      })

      const url = mockFetch.mock.calls[0]![0] as string
      expect(url).toContain('limit=20')
      expect(url).toContain('page=3')
      expect(url).toContain('startDate=2024-01-10')
      expect(url).toContain('endDate=2024-01-31')
      expect(result).toEqual([mockMeasurement1])
    })

    it('should cache data after successful fetch', async () => {
      mockFetch.mockResolvedValueOnce({
        success: true,
        data: page([api(mockMeasurement1)]),
      })

      const { fetchMeasurements } = useMeasurements()
      await fetchMeasurements()

      expect(mockSetCache).toHaveBeenCalledWith(
        expect.any(String),
        [mockMeasurement1],
        5 * 60 * 1000
      )
    })

    it('should use cached data when offline', async () => {
      mockIsOnline.value = false
      mockGetCache.mockResolvedValueOnce([mockMeasurement1])

      const { fetchMeasurements, measurements, isOfflineData } = useMeasurements()
      const result = await fetchMeasurements()

      expect(result).toEqual([mockMeasurement1])
      expect(measurements.value).toEqual([mockMeasurement1])
      expect(isOfflineData.value).toBe(true)
      expect(mockFetch).not.toHaveBeenCalled()
    })

    it('should return empty array when offline with no cache', async () => {
      mockIsOnline.value = false

      const { fetchMeasurements } = useMeasurements()
      const result = await fetchMeasurements()

      expect(result).toEqual([])
    })

    it('should fall back to cache on network error', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Network error'))
      mockGetCache.mockResolvedValueOnce([mockMeasurement1])

      const { fetchMeasurements, isOfflineData } = useMeasurements()
      const result = await fetchMeasurements()

      expect(result).toEqual([mockMeasurement1])
      expect(isOfflineData.value).toBe(true)
    })

    it('should return empty array on network error with no cache', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Network error'))

      const { fetchMeasurements } = useMeasurements()
      const result = await fetchMeasurements()

      expect(result).toEqual([])
    })

    it('should set loading state during fetch', async () => {
      mockFetch.mockImplementation(() =>
        new Promise((resolve) => {
          setTimeout(() => resolve({ success: true, data: page([]) }), 50)
        })
      )

      const { fetchMeasurements, isLoading } = useMeasurements()
      const promise = fetchMeasurements()

      expect(isLoading.value).toBe(true)

      await promise

      expect(isLoading.value).toBe(false)
    })
  })

  describe('fetchLatestMeasurement', () => {
    it('should return null when no member', async () => {
      mockMemberRef.value = null as never

      const { fetchLatestMeasurement } = useMeasurements()
      const result = await fetchLatestMeasurement()

      expect(result).toBeNull()
    })

    it('should fetch latest measurement', async () => {
      mockFetch.mockResolvedValueOnce({
        success: true,
        data: { measurement: api(mockMeasurement1) },
      })

      const { fetchLatestMeasurement, latestMeasurement } = useMeasurements()
      const result = await fetchLatestMeasurement()

      expect(result).toEqual(mockMeasurement1)
      expect(latestMeasurement.value).toEqual(mockMeasurement1)
      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/member/measurements/latest',
        { headers: { 'X-Member-Token': 'test-token' } }
      )
    })

    it('should return null on error', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Error'))

      const { fetchLatestMeasurement } = useMeasurements()
      const result = await fetchLatestMeasurement()

      expect(result).toBeNull()
    })
  })

  describe('fetchStats', () => {
    it('should return null when no member', async () => {
      mockMemberRef.value = null as never

      const { fetchStats } = useMeasurements()
      const result = await fetchStats()

      expect(result).toBeNull()
    })

    it('should fetch stats with default period', async () => {
      mockFetch.mockResolvedValueOnce({
        success: true,
        data: { stats: apiStats, daily: [] },
      })

      const { fetchStats, stats } = useMeasurements()
      const result = await fetchStats()

      expect(result).toEqual(mockStats)
      expect(stats.value).toEqual(mockStats)
      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/member/measurements/stats?period=30',
        expect.any(Object)
      )
    })

    it('should fetch stats with specified period', async () => {
      mockFetch.mockResolvedValueOnce({
        success: true,
        data: { stats: apiStats, daily: [] },
      })

      const { fetchStats } = useMeasurements()
      await fetchStats('90')

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/member/measurements/stats?period=90',
        expect.any(Object)
      )
    })

    it('should return null on error', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Error'))

      const { fetchStats } = useMeasurements()
      const result = await fetchStats()

      expect(result).toBeNull()
    })
  })

  describe('createMeasurement', () => {
    it('should return error when no member', async () => {
      mockMemberRef.value = null as never

      const { createMeasurement } = useMeasurements()
      const result = await createMeasurement({ weight: 75 })

      expect(result).toEqual({ success: false, message: '請先登入' })
    })

    it('should create measurement successfully', async () => {
      mockFetch.mockResolvedValueOnce({
        success: true,
        message: 'Created',
        data: { measurement: api(mockMeasurement1) },
      })

      const { createMeasurement, measurements, latestMeasurement } = useMeasurements()
      const result = await createMeasurement({
        weight: 75.5,
        body_fat: 20.0,
        source: 'MANUAL',
      })

      expect(result.success).toBe(true)
      expect(result.data).toEqual(mockMeasurement1)
      expect(measurements.value[0]).toEqual(mockMeasurement1)
      expect(latestMeasurement.value).toEqual(mockMeasurement1)
      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/member/measurements',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({ 'X-Member-Token': 'test-token', 'Idempotency-Key': expect.any(String) }),
          body: { date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), weight: 75.5, bodyFat: 20.0, source: 'MANUAL' },
        })
      )
    })

    it('sends camelCase fields and drops empty ones', async () => {
      mockFetch.mockResolvedValueOnce({ success: true, data: { measurement: api(mockMeasurement1) } })

      const { createMeasurement } = useMeasurements()
      await createMeasurement({ date: '2024-02-01', weight: null, body_fat: null, muscle_mass: 33, bmi: undefined })

      expect(mockFetch.mock.calls[0]![1].body).toEqual({ date: '2024-02-01', muscleMass: 33 })
    })

    it('queues a measurement after a network failure with the original key', async () => {
      mockFetch.mockRejectedValueOnce(new TypeError('network error'))

      const { createMeasurement } = useMeasurements()
      const result = await createMeasurement({ weight: 75 })

      expect(result.success).toBe(true)
      expect(mockQueueRequest).toHaveBeenCalledWith(expect.objectContaining({ headers: { 'Idempotency-Key': mockFetch.mock.calls[0]![1].headers['Idempotency-Key'] }, body: { date: expect.any(String), weight: 75 } }))
    })
  })

  describe('deleteMeasurement', () => {
    it('should return error when no member', async () => {
      mockMemberRef.value = null as never

      const { deleteMeasurement } = useMeasurements()
      const result = await deleteMeasurement('meas-1')

      expect(result).toEqual({ success: false, message: '請先登入' })
    })

    it('should delete measurement and update local state', async () => {
      mockFetch.mockResolvedValueOnce({ success: true, message: 'Deleted' })

      stateStore.set('member_measurements', {
        value: [mockMeasurement1, mockMeasurement2],
      })

      const { deleteMeasurement, measurements } = useMeasurements()
      const result = await deleteMeasurement('meas-1')

      expect(result.success).toBe(true)
      expect(measurements.value).toHaveLength(1)
      expect(measurements.value[0]!.id).toBe('meas-2')
    })

    it('should update latestMeasurement when deleting the latest', async () => {
      mockFetch.mockResolvedValueOnce({ success: true, message: 'Deleted' })

      stateStore.set('member_measurements', {
        value: [mockMeasurement1, mockMeasurement2],
      })
      stateStore.set('member_latest_measurement', { value: mockMeasurement1 })

      const { deleteMeasurement, latestMeasurement } = useMeasurements()
      await deleteMeasurement('meas-1')

      expect(latestMeasurement.value).toEqual(mockMeasurement2)
    })

    it('should set latestMeasurement to null when deleting last measurement', async () => {
      mockFetch.mockResolvedValueOnce({ success: true, message: 'Deleted' })

      stateStore.set('member_measurements', { value: [mockMeasurement1] })
      stateStore.set('member_latest_measurement', { value: mockMeasurement1 })

      const { deleteMeasurement, latestMeasurement } = useMeasurements()
      await deleteMeasurement('meas-1')

      expect(latestMeasurement.value).toBeNull()
    })

    it('should not remove from local state on failure', async () => {
      mockFetch.mockResolvedValueOnce({ success: false, message: 'Not found' })

      stateStore.set('member_measurements', { value: [mockMeasurement1] })

      const { deleteMeasurement, measurements } = useMeasurements()
      await deleteMeasurement('meas-1')

      expect(measurements.value).toHaveLength(1)
    })

    it('should handle delete error', async () => {
      mockFetch.mockRejectedValueOnce(Object.assign(new Error('Delete failed'), { status: 400, data: { success: false, error: '記錄不存在' } }))
      stateStore.set('member_measurements', { value: [mockMeasurement1] })

      const { deleteMeasurement, measurements } = useMeasurements()
      const result = await deleteMeasurement('meas-1')

      expect(result).toEqual({ success: false, message: '記錄不存在' })
      expect(mockQueueRequest).not.toHaveBeenCalled()
      expect(measurements.value).toHaveLength(1)
    })
  })

  describe('getTrendIcon', () => {
    it('should return arrow-up for up trend', () => {
      const { getTrendIcon } = useMeasurements()
      expect(getTrendIcon('up')).toBe('arrow-up')
    })

    it('should return arrow-down for down trend', () => {
      const { getTrendIcon } = useMeasurements()
      expect(getTrendIcon('down')).toBe('arrow-down')
    })

    it('should return minus for stable trend', () => {
      const { getTrendIcon } = useMeasurements()
      expect(getTrendIcon('stable')).toBe('minus')
    })

    it('should return minus for null trend', () => {
      const { getTrendIcon } = useMeasurements()
      expect(getTrendIcon(null)).toBe('minus')
    })
  })

  describe('getTrendColor', () => {
    it('should return success for body_fat going down', () => {
      const { getTrendColor } = useMeasurements()
      expect(getTrendColor('down', 'body_fat')).toBe('text-success')
    })

    it('should return warning for body_fat going up', () => {
      const { getTrendColor } = useMeasurements()
      expect(getTrendColor('up', 'body_fat')).toBe('text-warning')
    })

    it('should return success for muscle_mass going up', () => {
      const { getTrendColor } = useMeasurements()
      expect(getTrendColor('up', 'muscle_mass')).toBe('text-success')
    })

    it('should return warning for muscle_mass going down', () => {
      const { getTrendColor } = useMeasurements()
      expect(getTrendColor('down', 'muscle_mass')).toBe('text-warning')
    })

    it('should return success for weight going down', () => {
      const { getTrendColor } = useMeasurements()
      expect(getTrendColor('down', 'weight')).toBe('text-success')
    })

    it('should return warning for weight going up', () => {
      const { getTrendColor } = useMeasurements()
      expect(getTrendColor('up', 'weight')).toBe('text-warning')
    })

    it('should return text-muted for stable trend', () => {
      const { getTrendColor } = useMeasurements()
      expect(getTrendColor('stable', 'weight')).toBe('text-muted')
    })
  })

  describe('formatDate', () => {
    it('should format date in zh-TW locale', () => {
      const { formatDate } = useMeasurements()
      expect(formatDate('2024-01-15')).toBe('2024年1月15日')
      expect(formatDate('not-a-date')).toBe('—')
    })
  })

  describe('optimistic delete', () => {
    const row = (id: string, date: string) => ({ ...mockMeasurement1, id, date })

    it('removes the row before the server answers and puts it back in date order on failure', async () => {
      const m = useMeasurements()
      m.measurements.value = [row('a', '2024-01-03'), row('b', '2024-01-02'), row('c', '2024-01-01')] as never
      m.latestMeasurement.value = m.measurements.value[0]!
      let fail!: (reason: unknown) => void
      mockFetch.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))

      const deletion = m.deleteMeasurement('a')
      expect(m.measurements.value.map(x => x.id)).toEqual(['b', 'c'])
      expect(m.latestMeasurement.value?.id).toBe('b')

      fail({ statusCode: 400 })
      expect((await deletion).success).toBe(false)
      expect(m.measurements.value.map(x => x.id)).toEqual(['a', 'b', 'c'])
      expect(m.latestMeasurement.value?.id).toBe('a')
    })

    it('keeps the rows in memory when offline and the cache has expired', async () => {
      const m = useMeasurements()
      m.measurements.value = [row('a', '2024-01-03')] as never
      mockIsOnline.value = false

      await m.fetchMeasurements()

      expect(m.measurements.value.map(x => x.id)).toEqual(['a'])
    })
  })
})
