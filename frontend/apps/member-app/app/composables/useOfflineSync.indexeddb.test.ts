/**
 * Comprehensive tests for useOfflineSync composable with real IndexedDB
 * Uses fake-indexeddb to test actual IndexedDB operations
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import 'fake-indexeddb/auto'
import { reactive } from 'vue'

// Create mock state storage - fresh for each test
let stateStore: Map<string, { value: unknown }>

// Setup global mocks
vi.stubGlobal('navigator', { onLine: true })

vi.stubGlobal('useRuntimeConfig', () => ({
  public: { apiBaseUrl: 'http://localhost:8056' },
}))

const tokenOf = (sub: string) => `h.${btoa(JSON.stringify({ sub, type: 'refresh', jti: 'j' }))}.s`
let refreshToken: string | null = null
vi.stubGlobal('useAuthTokens', () => ({
  accessToken: { value: null },
  refreshToken: { value: refreshToken },
  getAuthHeader: () => ({ 'X-Member-Token': 'token123' }),
}))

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

const mockFetch = vi.fn()
vi.stubGlobal('$fetch', mockFetch)

// Import after mocks but with real indexedDB available
import { useOfflineSync } from './useOfflineSync'
import { createOfflineSync } from '@shared/composables/useOfflineSyncCore'

describe('useOfflineSync with IndexedDB', () => {
  afterEach(() => { vi.restoreAllMocks() })

  beforeEach(async () => {
    vi.clearAllMocks()
    // Create fresh state store for each test
    stateStore = new Map<string, { value: unknown }>()
    mockFetch.mockReset()

    // Reset navigator.onLine
    Object.defineProperty(navigator, 'onLine', {
      value: true,
      writable: true,
      configurable: true,
    })

    // Clean up queue and cache before each test
    const { clearQueue, clearCache } = useOfflineSync()
    await clearQueue()
    await clearCache()
  })

  describe('Queue Operations', () => {
    it('allows logout to finish when a queued clear transaction aborts', async () => {
      const original = IDBObjectStore.prototype.getAll
      const abort = vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementationOnce(function (this: IDBObjectStore) {
        const request = original.call(this)
        this.transaction.abort()
        return request
      })
      try {
        await expect(useOfflineSync().clearQueue()).resolves.toBeUndefined()
      } finally {
        abort.mockRestore()
      }
    })

    it('keeps unsent work through a session expiry and sends it only for the account that queued it', async () => {
      const sync = useOfflineSync()
      try {
        refreshToken = tokenOf('member-a')
        const id = await sync.queueCancelBooking('booking-1')
        mockFetch.mockImplementationOnce(() => { sync.suspendSync(); return Promise.reject({ status: 401 }) })
        await sync.syncPendingRequests()
        mockFetch.mockClear()

        refreshToken = tokenOf('member-b')
        await sync.loadPendingCount()
        expect(await sync.getPendingRequests()).toEqual([])
        await sync.syncPendingRequests()
        await sync.clearQueue()
        expect(mockFetch).not.toHaveBeenCalled()

        refreshToken = tokenOf('member-a')
        expect((await sync.getPendingRequests()).map(row => row.id)).toEqual([id])
        mockFetch.mockResolvedValue({ success: true })
        await sync.syncPendingRequests()
        expect(mockFetch).toHaveBeenCalledTimes(1)
        expect(await sync.getPendingRequests()).toEqual([])
      } finally {
        refreshToken = null
      }
    })

    it('announces a sync only when it settled something', async () => {
      const sync = useOfflineSync()
      await sync.queueCancelBooking('booking-1')
      mockFetch.mockRejectedValueOnce({ status: 503 })
      await sync.syncPendingRequests()
      expect(sync.lastSyncAt.value).toBeNull()
      mockFetch.mockResolvedValue({ success: true })
      await sync.syncPendingRequests()
      expect(sync.lastSyncAt.value).not.toBeNull()
    })

    it('shares one database open across concurrent startup operations', async () => {
      const open = vi.spyOn(indexedDB, 'open')
      try {
        const sync = createOfflineSync({
          dbName: 'concurrent-startup', stateKeyPrefix: 'startup_', getAuthHeaders: () => ({}), getOwner: () => null,
        })()
        await Promise.all([sync.getCache('first'), sync.getPendingRequests(), sync.pruneExpiredCache()])
        expect(open).toHaveBeenCalledTimes(1)
      } finally {
        open.mockRestore()
      }
    })

    it('queues a workout with reactive exercises and empty calories', async () => {
      const { queueCreateWorkout, getPendingRequests } = useOfflineSync()
      const exercises = reactive([{ name: '深蹲', sets: 3 }])

      await queueCreateWorkout({ date: '2026-12-09', calories: null, exercises }, 'workout-1')

      expect((await getPendingRequests())[0]?.body).toEqual({
        date: '2026-12-09', calories: null, exercises: [{ name: '深蹲', sets: 3 }],
      })
    })

    it('should queue a request successfully', async () => {
      const { queueRequest, pendingCount } = useOfflineSync()

      const requestId = await queueRequest({
        url: 'http://localhost:8056/api/member/test',
        method: 'POST',
        body: { data: 'test' },
        headers: { 'X-Member-Token': 'token123' },
        maxRetries: 3,
        type: 'booking',
      })

      expect(requestId).toBeDefined()
      expect(typeof requestId).toBe('string')
      expect(pendingCount.value).toBe(1)
    })

    it('should queue multiple requests', async () => {
      const { queueRequest, pendingCount, getPendingRequests } = useOfflineSync()

      await queueRequest({
        url: 'http://localhost:8056/api/member/test1',
        method: 'POST',
        maxRetries: 3,
        type: 'booking',
      })

      await queueRequest({
        url: 'http://localhost:8056/api/member/test2',
        method: 'DELETE',
        maxRetries: 3,
        type: 'booking',
      })

      expect(pendingCount.value).toBe(2)

      const pending = await getPendingRequests()
      expect(pending).toHaveLength(2)
    })

    it('should preserve request data', async () => {
      const { queueRequest, getPendingRequests } = useOfflineSync()

      const testData = { booking_id: 'b123', note: 'Test note' }
      await queueRequest({
        url: 'http://localhost:8056/api/member/test',
        method: 'POST',
        body: testData,
        headers: { 'X-Member-Token': 'token123' },
        maxRetries: 5,
        type: 'review',
        optimisticId: 'opt-123',
      })

      const pending = await getPendingRequests()
      expect(pending).toHaveLength(1)

      const request = pending[0]!
      expect(request.url).toBe('http://localhost:8056/api/member/test')
      expect(request.method).toBe('POST')
      expect(request.body).toEqual(testData)
      expect(request.headers).toEqual({ 'X-Member-Token': 'token123' })
      expect(request.maxRetries).toBe(5)
      expect(request.type).toBe('review')
      expect(request.optimisticId).toBe('opt-123')
      expect(request.retryCount).toBe(0)
    })

    it('should remove request from queue', async () => {
      const { queueRequest, removeFromQueue, pendingCount, getPendingRequests } = useOfflineSync()

      const requestId = await queueRequest({
        url: 'http://localhost:8056/api/member/test',
        method: 'POST',
        maxRetries: 3,
        type: 'booking',
      })

      expect(pendingCount.value).toBe(1)

      await removeFromQueue(requestId)

      expect(pendingCount.value).toBe(0)

      const pending = await getPendingRequests()
      expect(pending).toHaveLength(0)
    })

    it('should clear all queued requests', async () => {
      const { queueRequest, clearQueue, pendingCount, getPendingRequests } = useOfflineSync()

      await queueRequest({
        url: 'http://localhost:8056/api/member/test1',
        method: 'POST',
        maxRetries: 3,
        type: 'booking',
      })

      await queueRequest({
        url: 'http://localhost:8056/api/member/test2',
        method: 'DELETE',
        maxRetries: 3,
        type: 'booking',
      })

      expect(pendingCount.value).toBe(2)

      await clearQueue()

      expect(pendingCount.value).toBe(0)

      const pending = await getPendingRequests()
      expect(pending).toHaveLength(0)
    })
  })

  describe('Cache Operations', () => {
    it('should set and get cached data', async () => {
      const { setCache, getCache } = useOfflineSync()

      const testData = { id: 1, name: 'Test', items: [1, 2, 3] }
      await setCache('test-key', testData, 60000) // 1 minute TTL

      const cached = await getCache<typeof testData>('test-key')
      expect(cached).toEqual(testData)
    })

    it('should return null for non-existent cache key', async () => {
      const { getCache } = useOfflineSync()

      const result = await getCache('non-existent-key')
      expect(result).toBeNull()
    })

    it('should return null for expired cache', async () => {
      const { setCache, getCache } = useOfflineSync()

      await setCache('expired-key', { data: 'test' }, 1) // 1ms TTL

      // Wait for expiration
      await new Promise(resolve => setTimeout(resolve, 10))

      const result = await getCache('expired-key')
      expect(result).toBeNull()
    })

    it('keeps a concurrent refresh when a reader observes an expired entry', async () => {
      const { setCache, getCache } = useOfflineSync()
      await setCache('workouts', 'old', -1)
      const [previous] = await Promise.all([getCache('workouts'), setCache('workouts', 'new')])
      expect(previous).toBeNull()
      expect(await getCache('workouts')).toBe('new')
    })

    // Keys embed query options (date ranges, filters), so most are never read
    // again and still need to be pruned.
    it('prunes expired entries that are never read again, keeping live ones', async () => {
      const { setCache, getCache, pruneExpiredCache } = useOfflineSync()

      await setCache('classes:{"from":"2026-01-01"}', ['old'], 1)
      await setCache('classes:{"from":"2026-01-08"}', ['old'], 1)
      await setCache('live-key', ['fresh'], 60_000)
      await new Promise(resolve => setTimeout(resolve, 10))

      expect(await pruneExpiredCache()).toBe(2)
      // Physically removed: a second pass finds nothing left to prune
      expect(await pruneExpiredCache()).toBe(0)
      expect(await getCache('live-key')).toEqual(['fresh'])
    })

    it('should delete specific cache entry', async () => {
      const { setCache, getCache, deleteCache } = useOfflineSync()

      await setCache('key-to-delete', { data: 'test' })

      // Verify it's cached
      let cached = await getCache('key-to-delete')
      expect(cached).toEqual({ data: 'test' })

      await deleteCache('key-to-delete')

      cached = await getCache('key-to-delete')
      expect(cached).toBeNull()
    })

    it('should clear all cache', async () => {
      const { setCache, getCache, clearCache } = useOfflineSync()

      await setCache('key1', { data: 1 })
      await setCache('key2', { data: 2 })
      await setCache('key3', { data: 3 })

      // Verify all cached
      expect(await getCache('key1')).toEqual({ data: 1 })
      expect(await getCache('key2')).toEqual({ data: 2 })
      expect(await getCache('key3')).toEqual({ data: 3 })

      await clearCache()

      expect(await getCache('key1')).toBeNull()
      expect(await getCache('key2')).toBeNull()
      expect(await getCache('key3')).toBeNull()
    })
  })

  describe('resetForLogout', () => {
    // Queued requests read auth headers at sync time, so leftovers would replay
    // under whichever account logs in next on this device.
    it('flushes pending requests with the current token, then wipes queue and cache', async () => {
      const { queueRequest, setCache, getCache, getPendingRequests, syncPendingRequests, pendingCount, resetForLogout, failures } = useOfflineSync()
      mockFetch.mockRejectedValueOnce({ status: 422 }).mockResolvedValue({ success: true })
      await queueRequest({ url: 'http://localhost:8056/api/member/workouts', method: 'POST', maxRetries: 3, type: 'workout' })
      await syncPendingRequests()
      expect(failures.value).toHaveLength(1)
      mockFetch.mockClear()
      await queueRequest({ url: 'http://localhost:8056/api/member/workouts', method: 'POST', body: { a: 1 }, maxRetries: 3, type: 'workout' })
      await setCache('workouts', [{ id: 'w1' }])

      await resetForLogout()

      // Failure notices belong to this member too
      expect(useOfflineSync().failures.value).toEqual([])

      expect(mockFetch).toHaveBeenCalledTimes(1)
      expect(mockFetch.mock.calls[0]![1].headers).toMatchObject({ 'X-Member-Token': 'token123' })
      expect(await getPendingRequests()).toHaveLength(0)
      expect(pendingCount.value).toBe(0)
      expect(await getCache('workouts')).toBeNull()
    })

    it('warns before logout only while items are pending, saying they will be lost', async () => {
      const { queueRequest, isOnline, pendingLogoutWarning } = useOfflineSync()
      expect(pendingLogoutWarning()).toBeNull()

      await queueRequest({ url: 'http://localhost:8056/api/member/workouts', method: 'POST', body: { a: 1 }, maxRetries: 3, type: 'workout' })
      expect(pendingLogoutWarning()).toMatch(/1 筆資料尚未上傳.*刪除且無法復原/)

      isOnline.value = false
      expect(pendingLogoutWarning()).toMatch(/目前沒有網路.*1 筆/)
    })

    it('discards late sync results and remaining requests after logout', async () => {
      const { queueCreateWorkout, syncPendingRequests, isOnline, resetForLogout, getPendingRequests } = useOfflineSync()
      await queueCreateWorkout({ notes: 'first' })
      await queueCreateWorkout({ notes: 'second' })

      let rejectRequest!: (error: Error) => void
      mockFetch.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectRequest = reject }))
      const sync = syncPendingRequests()
      await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1))
      isOnline.value = false
      await resetForLogout()
      rejectRequest(new Error('late network error'))
      await sync

      expect(mockFetch).toHaveBeenCalledTimes(1)
      expect(await getPendingRequests()).toEqual([])
    })

    it('drops queued requests without sending them when offline', async () => {
      const { queueRequest, getPendingRequests, isOnline, resetForLogout } = useOfflineSync()
      await queueRequest({ url: 'http://localhost:8056/api/member/workouts', method: 'POST', body: { a: 1 }, maxRetries: 3, type: 'workout' })
      isOnline.value = false

      await resetForLogout()

      expect(mockFetch).not.toHaveBeenCalled()
      expect(await getPendingRequests()).toHaveLength(0)
    })
  })

  describe('Sync Operations', () => {
    it('should sync pending requests when online', async () => {
      const { queueRequest, syncPendingRequests, pendingCount, isOnline } = useOfflineSync()

      isOnline.value = true
      mockFetch.mockResolvedValue({ success: true })

      const id = await queueRequest({
        url: 'http://localhost:8056/api/member/test',
        method: 'POST',
        body: { data: 'test' },
        maxRetries: 3,
        type: 'booking',
      })

      expect(pendingCount.value).toBe(1)

      const result = await syncPendingRequests()

      expect(result.success).toBe(true)
      expect(result.synced).toBe(1)
      expect(result.failed).toBe(0)
      expect(pendingCount.value).toBe(0)
      expect(mockFetch).toHaveBeenCalledTimes(1)
      expect(mockFetch).toHaveBeenCalledWith('http://localhost:8056/api/member/test', expect.objectContaining({
        method: 'POST', body: { data: 'test' }, headers: { 'X-Member-Token': 'token123', 'Idempotency-Key': id },
      }))
      expect(await useOfflineSync().getPendingRequests()).toEqual([])
    })

    it('shares one run between concurrent sync calls, so nothing is sent twice', async () => {
      const sync = useOfflineSync()
      await sync.queueCreateWorkout({ notes: 'once' })
      mockFetch.mockResolvedValue({ success: true })

      const results = await Promise.all([sync.syncPendingRequests(), sync.syncPendingRequests()])

      expect(mockFetch).toHaveBeenCalledTimes(1)
      expect(results[1]).toBe(results[0])
    })

    it('waits for another tab to finish before reading the shared queue', async () => {
      const sync = useOfflineSync()
      const id = await sync.queueCreateWorkout({ notes: 'shared' })
      let release!: () => void
      const held = new Promise<void>(resolve => { release = resolve })
      const request = vi.fn((_name, _options, callback) => held.then(callback))
      Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } })
      try {
        const waiting = sync.syncPendingRequests()
        expect(request).toHaveBeenCalledOnce()
        // Simulate the other tab committing its successful create.
        await sync.removeFromQueue(id)
        release()
        expect((await waiting).synced).toBe(0)
        expect(mockFetch).not.toHaveBeenCalled()
      } finally {
        release()
        Reflect.deleteProperty(navigator, 'locks')
      }
    })

    it('should not sync when offline', async () => {
      const { queueRequest, syncPendingRequests, pendingCount, isOnline } = useOfflineSync()

      isOnline.value = false

      await queueRequest({
        url: 'http://localhost:8056/api/member/test',
        method: 'POST',
        maxRetries: 3,
        type: 'booking',
      })

      const result = await syncPendingRequests()

      expect(result.success).toBe(false)
      expect(result.synced).toBe(0)
      expect(pendingCount.value).toBe(1)
      expect(mockFetch).not.toHaveBeenCalled()
    })

    it('should handle sync failures and retry', async () => {
      const { queueRequest, syncPendingRequests, getPendingRequests, isOnline } = useOfflineSync()

      isOnline.value = true
      mockFetch.mockRejectedValue(new Error('Network error'))

      await queueRequest({
        url: 'http://localhost:8056/api/member/test',
        method: 'POST',
        maxRetries: 3,
        type: 'booking',
      })

      const result = await syncPendingRequests()

      expect(result.success).toBe(false)
      expect(result.failed).toBe(1)

      // No HTTP response: another network outage must not exhaust the request.
      const pending = await getPendingRequests()
      expect(pending).toHaveLength(1)
      expect(pending[0]!.retryCount).toBe(0)
      mockFetch.mockResolvedValueOnce({ success: true })
      await syncPendingRequests()
      const keys = mockFetch.mock.calls.map(call => call[1].headers['Idempotency-Key'])
      expect(keys).toEqual([pending[0]!.id, pending[0]!.id])
    })

    it('gives up only after max retries AND 24 hours in the queue', async () => {
      const { queueRequest, syncPendingRequests, getPendingRequests, isOnline } = useOfflineSync()

      isOnline.value = true
      mockFetch.mockRejectedValue(Object.assign(new Error('Unavailable'), { statusCode: 503 }))

      await queueRequest({
        url: 'http://localhost:8056/api/member/test',
        method: 'POST',
        maxRetries: 1, // Only 1 retry allowed
        type: 'booking',
      })

      // First sync - retryCount becomes 1
      await syncPendingRequests()

      // After reaching maxRetries, request should be removed on next sync
      let pending = await getPendingRequests()
      expect(pending).toHaveLength(1)
      expect(pending[0]!.retryCount).toBe(1)

      // At the limit but still young (e.g. a deploy): kept and retried
      await syncPendingRequests()
      expect(await getPendingRequests()).toHaveLength(1)

      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 25 * 3600_000)
      const result = await syncPendingRequests()
      expect(result.failed).toBe(1)

      pending = await getPendingRequests()
      expect(pending).toHaveLength(0)
    })

    it('should sync multiple requests in order', async () => {
      const { queueRequest, syncPendingRequests, pendingCount, isOnline } = useOfflineSync()

      isOnline.value = true
      mockFetch.mockResolvedValue({ success: true })

      await queueRequest({
        url: 'http://localhost:8056/api/member/test1',
        method: 'POST',
        maxRetries: 3,
        type: 'booking',
      })

      await queueRequest({
        url: 'http://localhost:8056/api/member/test2',
        method: 'DELETE',
        maxRetries: 3,
        type: 'booking',
      })

      await queueRequest({
        url: 'http://localhost:8056/api/member/test3',
        method: 'POST',
        maxRetries: 3,
        type: 'review',
      })

      expect(pendingCount.value).toBe(3)

      const result = await syncPendingRequests()

      expect(result.success).toBe(true)
      expect(result.synced).toBe(3)
      expect(pendingCount.value).toBe(0)
      expect(mockFetch.mock.calls.map(c => c[0])).toEqual(
        ['test1', 'test2', 'test3'].map(p => `http://localhost:8056/api/member/${p}`))
    })
  })

  describe('FIFO ordering of dependent mutations', () => {
    const base = 'http://localhost:8056/api/member'

    it('sends a create before a later update even when the create is slower', async () => {
      const { queueRequest, syncPendingRequests, isOnline } = useOfflineSync()
      isOnline.value = true

      const calls: string[] = []
      let inFlight = 0
      let maxInFlight = 0
      mockFetch.mockImplementation(async (url: string, opts: { method: string }) => {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        if (opts.method === 'POST') await new Promise(r => setTimeout(r, 30))
        calls.push(`${opts.method} ${url}`)
        inFlight--
        return { success: true }
      })

      await queueRequest({ url: `${base}/workouts`, method: 'POST', maxRetries: 3, type: 'workout' })
      await queueRequest({ url: `${base}/workouts/w1`, method: 'PUT', maxRetries: 3, type: 'workout' })
      await queueRequest({ url: `${base}/workouts/w1`, method: 'DELETE', maxRetries: 3, type: 'workout' })

      const result = await syncPendingRequests()

      expect(result.synced).toBe(3)
      expect(maxInFlight).toBe(1)
      expect(calls).toEqual([
        `POST ${base}/workouts`,
        `PUT ${base}/workouts/w1`,
        `DELETE ${base}/workouts/w1`,
      ])
    })

    it('holds back later requests to the same resource after a retryable failure, but not unrelated ones', async () => {
      const { queueRequest, syncPendingRequests, getPendingRequests, isOnline } = useOfflineSync()
      isOnline.value = true

      mockFetch.mockImplementation(async (url: string) => {
        if (url.endsWith('/workouts/w1') && mockFetch.mock.calls.length === 1) {
          throw Object.assign(new Error('Bad gateway'), { statusCode: 502 })
        }
        return { success: true }
      })

      await queueRequest({ url: `${base}/workouts/w1`, method: 'PUT', maxRetries: 3, type: 'workout' })
      await queueRequest({ url: `${base}/workouts/w1`, method: 'DELETE', maxRetries: 3, type: 'workout' })
      await queueRequest({ url: `${base}/bookings/b1`, method: 'DELETE', maxRetries: 3, type: 'booking' })

      const result = await syncPendingRequests()

      expect(mockFetch).toHaveBeenCalledTimes(2) // PUT w1 (failed) + DELETE b1
      expect(result.synced).toBe(1)
      expect(result.failed).toBe(2)

      const pending = await getPendingRequests()
      expect(pending.map(p => p.method)).toEqual(['PUT', 'DELETE'])
      expect(pending[0]!.retryCount).toBe(1)
      expect(pending[1]!.retryCount).toBe(0) // held back, not counted as an attempt
    })

    it('does not hold back later requests after a non-retryable 4xx failure', async () => {
      const { queueRequest, syncPendingRequests, isOnline, failures, dismissFailures } = useOfflineSync()
      isOnline.value = true

      mockFetch
        .mockRejectedValueOnce(Object.assign(new Error('Unprocessable'), { statusCode: 422 }))
        .mockResolvedValue({ success: true })

      await queueRequest({ url: `${base}/workouts/w1`, method: 'PUT', maxRetries: 3, type: 'workout' })
      await queueRequest({ url: `${base}/workouts/w1`, method: 'DELETE', maxRetries: 3, type: 'workout' })

      const result = await syncPendingRequests()

      expect(mockFetch).toHaveBeenCalledTimes(2)
      expect(result.synced).toBe(1)
      expect(result.failed).toBe(1)
      expect(failures.value).toHaveLength(1)
      expect(failures.value[0]?.operation).toBe('運動紀錄')
      await dismissFailures()
      expect(failures.value).toHaveLength(0)
    })

    it.each([0, 3])('rejects an entire dependency chain when its create fails (maxRetries=%i)', async (maxRetries) => {
      const { queueRequest, getPendingRequests, syncPendingRequests, failures, isOnline } = useOfflineSync()
      isOnline.value = true
      const create = await queueRequest({ url: base + '/workouts', method: 'POST', maxRetries, type: 'workout' })
      const child = await queueRequest({ url: base + '/notes', body: { workout: 'pending-' + create }, method: 'POST', maxRetries: 3, type: 'note' })
      await queueRequest({ url: base + '/notes/' + child, method: 'DELETE', maxRetries: 3, type: 'note' })
      await queueRequest({ url: base + '/bookings/other', method: 'DELETE', maxRetries: 3, type: 'booking' })
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 25 * 3600_000)
      mockFetch.mockImplementation(async (url: string) => {
        if (url.endsWith('/workouts')) throw Object.assign(new Error('invalid'), { statusCode: 422 })
        return { success: true }
      })
      expect(await syncPendingRequests()).toMatchObject({ synced: 1, failed: 3 })
      expect(mockFetch.mock.calls.map(c => c[0])).toEqual(maxRetries ? [base + '/workouts', base + '/bookings/other'] : [base + '/bookings/other'])
      expect(await getPendingRequests()).toHaveLength(0)
      expect(failures.value.filter(entry => entry.message.includes('前置操作'))).toHaveLength(2)
    })

    it('does not send an edit queued from a stale optimistic item after dismissing its failed create', async () => {
      const { queueCreateWorkout, queueUpdateWorkout, dismissFailures, syncPendingRequests, isOnline } = useOfflineSync()
      isOnline.value = true
      const id = await queueCreateWorkout({})
      mockFetch.mockRejectedValueOnce({ status: 422 })
      await syncPendingRequests()
      await dismissFailures()
      await queueUpdateWorkout('pending-' + id, { notes: 'edit' })
      expect(await syncPendingRequests()).toMatchObject({ synced: 0, failed: 1 })
      expect(mockFetch).toHaveBeenCalledTimes(1)
    })

    it('queues only the first pending attendance for a booking across concurrent writes', async () => {
      const { queueRequest, getPendingRequests } = useOfflineSync()
      const attendance = { type: 'attendance', optimisticId: 'b1', method: 'POST' as const, url: base + '/attendance', maxRetries: 3 }
      const ids = await Promise.all([true, false].map(attended => queueRequest({ ...attendance, body: { attended } }, true)))
      expect(ids[0]).toBe(ids[1])
      expect(await getPendingRequests()).toMatchObject([{ body: { attended: true } }])
    })

    it('resolves an offline temp id to the server id for later queued requests', async () => {
      const { queueCreateWorkout, queueUpdateWorkout, queueDeleteWorkout, syncPendingRequests, isOnline } = useOfflineSync()
      isOnline.value = true

      const tempId = await queueCreateWorkout({ notes: 'a' })
      await queueUpdateWorkout(`pending-${tempId}`, { notes: 'b' })
      await queueDeleteWorkout(tempId)

      mockFetch.mockImplementation(async (_url: string, opts: { method: string }) =>
        opts.method === 'POST' ? { success: true, data: { id: 'server-1' } } : { success: true })

      const result = await syncPendingRequests()

      expect(result.synced).toBe(3)
      expect(mockFetch.mock.calls[1]![0]).toBe(`${base}/workouts/server-1`)
      expect(mockFetch.mock.calls[2]![0]).toBe(`${base}/workouts/server-1`)
    })

    it('rewrites edits and deletes queued while the workout create is in flight', async () => {
      const { queueCreateWorkout, queueUpdateWorkout, queueDeleteWorkout, syncPendingRequests, getPendingRequests } = useOfflineSync()
      const optimisticId = 'pending-' + await queueCreateWorkout({ notes: 'a' })
      mockFetch.mockImplementationOnce(async () => {
        await queueUpdateWorkout(optimisticId, { notes: 'b' })
        await queueDeleteWorkout(optimisticId)
        return { data: { id: 'server-1' } }
      }).mockResolvedValue({ success: true })

      expect(await syncPendingRequests()).toMatchObject({ synced: 1, failed: 0 })
      const url = base + '/workouts/server-1'
      expect(await getPendingRequests()).toMatchObject([
        { method: 'PUT', url, body: { notes: 'b' } },
        { method: 'DELETE', url },
      ])
      expect(await syncPendingRequests()).toMatchObject({ synced: 2, failed: 0 })
      expect(mockFetch.mock.calls.slice(1).map(call => call[0])).toEqual([url, url])
      expect(await getPendingRequests()).toHaveLength(0)
    })

    it('persists the server id into queued follow-ups so a later sync still resolves it', async () => {
      const { queueCreateWorkout, queueUpdateWorkout, syncPendingRequests, getPendingRequests, isOnline } = useOfflineSync()
      isOnline.value = true

      const tempId = await queueCreateWorkout({ notes: 'a' })
      await queueUpdateWorkout(`pending-${tempId}`, { notes: 'b' })

      // Create succeeds, the follow-up update hits a transient 502 in the same run
      mockFetch
        .mockResolvedValueOnce({ success: true, data: { id: 'server-1' } })
        .mockRejectedValueOnce(Object.assign(new Error('Bad gateway'), { statusCode: 502 }))
      await syncPendingRequests()

      const pending = await getPendingRequests()
      expect(pending).toHaveLength(1)
      expect(pending[0]!.url).toBe(`${base}/workouts/server-1`)

      // Next sync (fresh run, no in-memory state) sends the server id
      mockFetch.mockResolvedValueOnce({ success: true })
      const result = await syncPendingRequests()
      expect(result.synced).toBe(1)
      expect(mockFetch.mock.calls[2]![0]).toBe(`${base}/workouts/server-1`)
    })

    it('holds back follow-ups that reference a temp id whose create failed transiently', async () => {
      const { queueCreateWorkout, queueUpdateWorkout, syncPendingRequests, getPendingRequests, isOnline } = useOfflineSync()
      isOnline.value = true

      const tempId = await queueCreateWorkout({ notes: 'a' })
      await queueUpdateWorkout(`pending-${tempId}`, { notes: 'b' })
      mockFetch.mockRejectedValue(new Error('Network error'))

      await syncPendingRequests()

      expect(mockFetch).toHaveBeenCalledTimes(1)
      expect(await getPendingRequests()).toHaveLength(2)
    })
  })

  describe('High-level Helpers', () => {
    it('queues workout writes to the member workout routes', async () => {
      const { queueCreateWorkout, queueUpdateWorkout, queueDeleteWorkout, getPendingRequests } = useOfflineSync()
      await queueCreateWorkout({ date: '2026-12-01' })
      await queueUpdateWorkout('w1', { duration: 30 })
      await queueDeleteWorkout('w2')

      const url = 'http://localhost:8056/api/member/workouts'
      expect(await getPendingRequests()).toMatchObject([
        { method: 'POST', url, body: { date: '2026-12-01' }, type: 'workout' },
        { method: 'PUT', url: `${url}/w1`, body: { duration: 30 }, type: 'workout', optimisticId: 'w1' },
        { method: 'DELETE', url: `${url}/w2`, type: 'workout', optimisticId: 'w2' },
      ])
    })

    // The first attempt may have reached the server; a new key would apply it twice
    it('replays with the idempotency key of the original attempt', async () => {
      const { queueCreateWorkout, queueSubmitReview, queueCancelBooking, syncPendingRequests } = useOfflineSync()
      await queueCreateWorkout({}, 'workout-key')
      await queueSubmitReview({ booking_id: 'b1', rating: 5 }, 'review-key')
      await queueCancelBooking('b2', 'cancel-key')
      mockFetch.mockResolvedValue({ success: true })

      await syncPendingRequests()

      expect(mockFetch.mock.calls.map(c => c[1].headers['Idempotency-Key']))
        .toEqual(['workout-key', 'review-key', 'cancel-key'])
    })

    it('should queue booking cancellation', async () => {
      const { queueCancelBooking, getPendingRequests } = useOfflineSync()

      const requestId = await queueCancelBooking(
        'booking-123',
      )

      expect(requestId).toBeDefined()

      const pending = await getPendingRequests()
      expect(pending).toHaveLength(1)
      expect(pending[0]!.url).toBe('http://localhost:8056/api/member/bookings/booking-123')
      expect(pending[0]!.method).toBe('DELETE')
      expect(pending[0]!.type).toBe('booking')
      expect(pending[0]!.optimisticId).toBe('booking-123')
    })

    it('should queue review submission', async () => {
      const { queueSubmitReview, getPendingRequests } = useOfflineSync()

      const reviewPayload = {
        booking_id: 'b123',
        rating: 5,
        comment: 'Great class!',
      }

      const requestId = await queueSubmitReview(
        reviewPayload,
      )

      expect(requestId).toBeDefined()

      const pending = await getPendingRequests()
      expect(pending).toHaveLength(1)
      expect(pending[0]!.url).toBe('http://localhost:8056/api/member/reviews')
      expect(pending[0]!.method).toBe('POST')
      expect(pending[0]!.body).toEqual({ bookingId: 'b123', rating: 5, comment: 'Great class!' })
      expect(pending[0]!.type).toBe('review')
      expect(pending[0]!.optimisticId).toBe('b123')
    })
  })
})
