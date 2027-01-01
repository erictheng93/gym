import { toLocalDateString } from '@gym-nexus/shared/utils'
import { isRetryableError } from '@shared/composables/useOfflineSyncCore'
/**
 * useWorkouts composable
 * Handles workout logging with offline caching
 */

import type { Exercise, WorkoutStatsPeriod } from '../schemas/workout.schema'
import { extractErrorMessage } from '../utils/apiHelpers'
import { deduplicateRequest } from '../utils/debounce'
import { formatDateWithDay } from '@gym-nexus/shared'

// Cache settings
const CACHE_KEY_WORKOUTS = 'member:workouts'
const CACHE_TTL = 5 * 60 * 1000 // 5 minutes

export interface Workout {
  id: string
  member_id: string
  date: string
  duration: number | null
  calories: number | null
  exercises: Exercise[] | null
  notes: string | null
  created_at: string
}

export interface WorkoutStats {
  period: WorkoutStatsPeriod
  total_workouts: number
  total_duration: number
  total_calories: number
  avg_duration: number
  avg_calories: number
  workout_days: number
}

export interface DailyWorkoutData {
  date: string
  duration: number
  calories: number
  count: number
}

interface WorkoutResult {
  success: boolean
  message: string
  data?: Workout
}

// --- Backend payloads (backend/src/routes/member-workouts.ts, camelCase) ---

export interface ApiWorkout {
  id: string
  date: string
  duration: number | null
  calories: number | null
  exercises: Exercise[] | null
  notes: string | null
  createdAt?: string
}

interface WorkoutsResponse {
  success: boolean
  data: {
    workouts: ApiWorkout[]
    pagination: { total: number; page: number; limit: number; totalPages: number }
  }
}

interface WorkoutResponse {
  success: boolean
  message?: string
  data?: { workout: ApiWorkout }
}

export interface ApiWorkoutStats {
  period: WorkoutStatsPeriod
  totalWorkouts: number
  totalDuration: number
  totalCalories: number
  avgDuration: number
  avgCalories: number
  workoutDays: number
}

interface StatsResponse {
  success: boolean
  data: {
    stats: ApiWorkoutStats
    daily: DailyWorkoutData[]
  }
}

export function toWorkout(w: ApiWorkout, memberId: string): Workout {
  return {
    id: w.id,
    member_id: memberId,
    date: w.date,
    duration: w.duration,
    calories: w.calories,
    exercises: w.exercises,
    notes: w.notes,
    created_at: w.createdAt ?? '',
  }
}

export function toWorkoutStats(s: ApiWorkoutStats): WorkoutStats {
  return {
    period: s.period,
    total_workouts: s.totalWorkouts,
    total_duration: s.totalDuration,
    total_calories: s.totalCalories,
    avg_duration: s.avgDuration,
    avg_calories: s.avgCalories,
    workout_days: s.workoutDays,
  }
}

let fetchWorkoutsSeq = 0
let fetchWorkoutStatsSeq = 0
let statsPeriod: WorkoutStatsPeriod = 'week'
// Bumped by a confirmed delete, so the next stats read does not join an older one
let statsRevision = 0

export const useWorkouts = () => {
  const sessionFetch = useSessionFetch()
  const config = useRuntimeConfig()
  const apiUrl = config.public.apiBaseUrl
  const { getAuthHeader, member } = useMemberAuth()
  const { isOnline, getCache, setCache, getPendingRequests, queueCreateWorkout: queueCreate, queueUpdateWorkout: queueUpdate, queueDeleteWorkout: queueDelete } = useOfflineSync()

  const workouts = useState<Workout[]>('member_workouts', () => [])
  const totalWorkouts = useState<number>('member_workouts_total', () => 0)
  const stats = useState<WorkoutStats | null>('member_workout_stats', () => null)
  const dailyData = useState<DailyWorkoutData[]>('member_workout_daily', () => [])
  const isLoading = useState('workouts_loading', () => false)
  const isOfflineData = useState('workouts_is_offline', () => false)
  // Last page of the unfiltered history that was fetched; null when there is nothing more to page through
  const pagination = useState<{ page: number; limit: number; total: number } | null>('member_workouts_page', () => null)
  const isLoadingMore = useState('workouts_loading_more', () => false)
  const loadMoreError = useState('workouts_load_more_error', () => '')
  // Rows removed here (in flight or confirmed): a slower read must not bring them back
  const deletedIds = useState<string[]>('member_deleted_workouts', () => [])
  const hasMoreWorkouts = computed(() => !!pagination.value && pagination.value.page * pagination.value.limit < pagination.value.total)

  /**
   * Fetch member's workout logs with pagination (with request deduplication)
   */
  const fetchWorkouts = async (options?: {
    start_date?: string
    end_date?: string
    limit?: number
    offset?: number
  }) => {
    if (!member.value) return []

    const dedupKey = `workouts:${member.value.id}:${JSON.stringify(options || {})}`
    return deduplicateRequest(dedupKey, async () => {
      const seq = ++fetchWorkoutsSeq
      isLoading.value = true
      isOfflineData.value = false
      pagination.value = null
      loadMoreError.value = ''

      const cacheKey = `${CACHE_KEY_WORKOUTS}:${member.value!.id}:${JSON.stringify(options || {})}`

      const showWorkouts = async (list: Workout[], total = list.length) => {
        const rows = new Map(list.map(w => [w.id, w]))
        for (const request of await getPendingRequests().catch(() => [])) {
          if (request.type !== 'workout') continue
          const body = request.body as Partial<Workout>
          if (request.method === 'POST') {
            const workout = createOptimisticWorkout(request.id, body as Parameters<typeof createOptimisticWorkout>[1])
            if (options?.start_date && workout.date < options.start_date || options?.end_date && workout.date > options.end_date) continue
            rows.set(workout.id, workout)
          } else if (request.optimisticId) {
            if (request.method === 'DELETE') rows.delete(request.optimisticId)
            else if (rows.has(request.optimisticId)) Object.assign(rows.get(request.optimisticId)!, body)
          }
        }
        for (const id of deletedIds.value) rows.delete(id)
        const sorted = [...rows.values()].sort((a, b) => b.date.localeCompare(a.date))
        if (seq === fetchWorkoutsSeq) {
          workouts.value = sorted
          totalWorkouts.value = total + rows.size - list.length
        }
        return sorted
      }
      // No cache (expired): keep the rows already in memory for this range
      const showCached = (cached: Workout[] | null) => {
        if (cached) return showWorkouts(cached)
        const ranged = !!(options?.start_date || options?.end_date)
        const rows = workouts.value.filter(w =>
          (!options?.start_date || w.date >= options.start_date) && (!options?.end_date || w.date <= options.end_date))
        return showWorkouts(rows, ranged ? rows.length : totalWorkouts.value)
      }
      try {
        // If offline, try cached data
        if (!isOnline.value) {
          const cached = await getCache<Workout[]>(cacheKey)
          if (seq === fetchWorkoutsSeq) isOfflineData.value = !!cached
          return showCached(cached)
        }

        const limit = options?.limit ?? 20
        const params = new URLSearchParams()
        if (options?.start_date) params.append('startDate', options.start_date)
        if (options?.end_date) params.append('endDate', options.end_date)
        params.append('limit', String(limit))
        params.append('page', String(Math.floor((options?.offset ?? 0) / limit) + 1))

        const response = await sessionFetch<WorkoutsResponse>(`${apiUrl}/api/member/workouts?${params}`, {
          headers: getAuthHeader(),
        })

        if (!response.success) return []
        const list = response.data.workouts.map(w => toWorkout(w, member.value!.id))
        await setCache(cacheKey, list, CACHE_TTL)
        if (seq === fetchWorkoutsSeq && !options?.start_date && !options?.end_date) {
          pagination.value = { page: Number(params.get('page')), limit, total: response.data.pagination.total }
        }
        return showWorkouts(list, response.data.pagination.total)
      } catch (error) {
        if (!isRetryableError(error)) return []
        // Try cached data on network error
        const cached = await getCache<Workout[]>(cacheKey)
        if (seq === fetchWorkoutsSeq) isOfflineData.value = !!cached
        return showCached(cached)
      } finally {
        if (seq === fetchWorkoutsSeq) isLoading.value = false
      }
    })
  }

  /**
   * Append the next page of history. A failure keeps the list and sets loadMoreError for a retry.
   */
  const loadMoreWorkouts = async () => {
    if (!member.value || isLoadingMore.value || !hasMoreWorkouts.value) return
    const seq = fetchWorkoutsSeq
    const { page, limit, total } = pagination.value!
    isLoadingMore.value = true
    loadMoreError.value = ''
    try {
      const response = await sessionFetch<WorkoutsResponse>(
        `${apiUrl}/api/member/workouts?limit=${limit}&page=${page + 1}`,
        { headers: getAuthHeader() },
      )
      if (!response.success) throw new Error('load more failed')
      const pending = await getPendingRequests().catch(() => [])
      // A full reload started meanwhile; it owns the list now
      if (seq !== fetchWorkoutsSeq) return

      // A record added since the last page shifts rows down, so a page can repeat one
      const rows = new Map(workouts.value.map(w => [w.id, w]))
      for (const w of response.data.workouts) {
        if (!rows.has(w.id)) rows.set(w.id, toWorkout(w, member.value.id))
      }
      for (const request of pending) {
        if (request.type !== 'workout' || request.method === 'POST' || !request.optimisticId) continue
        if (request.method === 'DELETE') rows.delete(request.optimisticId)
        else if (rows.has(request.optimisticId)) Object.assign(rows.get(request.optimisticId)!, request.body)
      }
      for (const id of deletedIds.value) rows.delete(id)
      workouts.value = [...rows.values()].sort((a, b) => b.date.localeCompare(a.date))
      totalWorkouts.value += response.data.pagination.total - total
      pagination.value = { page: page + 1, limit, total: response.data.pagination.total }
    } catch {
      if (seq === fetchWorkoutsSeq) loadMoreError.value = '無法載入更多紀錄，請稍後再試'
    } finally {
      isLoadingMore.value = false
    }
  }

  /**
   * Get a single workout by ID (with request deduplication)
   */
  const getWorkout = async (id: string): Promise<Workout | null> => {
    if (!member.value) return null

    const local = async () =>
      workouts.value.find(w => w.id === id) ?? (await fetchWorkouts({ limit: 20 })).find(w => w.id === id) ?? null
    if (!isOnline.value || id.startsWith('pending-')) return local()
    const dedupKey = `workout:${member.value.id}:${id}`
    return deduplicateRequest(dedupKey, async () => {
      let workout: Workout | null
      try {
        const response = await sessionFetch<WorkoutResponse>(
          `${apiUrl}/api/member/workouts/${id}`,
          { headers: getAuthHeader() }
        )

        workout = response.success && response.data ? toWorkout(response.data.workout, member.value!.id) : null
      } catch (error) {
        workout = isRetryableError(error) ? await local() : null
      }
      if (!workout) return null
      // A queued edit is newer than what the server or the list has
      for (const request of await getPendingRequests().catch(() => [])) {
        if (request.type !== 'workout' || request.method === 'POST' || request.optimisticId !== id) continue
        if (request.method === 'DELETE') return null
        workout = { ...workout, ...(request.body as Partial<Workout>) }
      }
      return workout
    })
  }

  /**
   * Get workout statistics (with request deduplication)
   */
  const fetchStats = async (period: WorkoutStatsPeriod = 'week'): Promise<WorkoutStats | null> => {
    if (!member.value) return null

    statsPeriod = period
    const dedupKey = `workout-stats:${member.value.id}:${period}:${statsRevision}`
    return deduplicateRequest(dedupKey, async () => {
      const seq = ++fetchWorkoutStatsSeq
      try {
        const response = await sessionFetch<StatsResponse>(
          `${apiUrl}/api/member/workouts/stats?period=${period}`,
          { headers: getAuthHeader() }
        )

        if (!response.success) return null
        const mapped = toWorkoutStats(response.data.stats)
        if (seq === fetchWorkoutStatsSeq) {
          stats.value = mapped
          dailyData.value = response.data.daily
        }
        return mapped
      } catch {
        return null
      }
    })
  }

  /**
   * Create an optimistic workout entry for offline use
   */
  const createOptimisticWorkout = (queueId: string, data: {
    date?: string
    duration?: number | null
    calories?: number | null
    exercises?: Exercise[]
    notes?: string
  }): Workout => ({
    id: `pending-${queueId}`,
    member_id: member.value!.id,
    date: data.date || toLocalDateString(),
    duration: data.duration ?? null,
    calories: data.calories ?? null,
    exercises: data.exercises ?? null,
    notes: data.notes ?? null,
    created_at: new Date().toISOString(),
  })

  /**
   * Record a new workout (with offline queue support)
   */
  const createWorkout = async (data: {
    date?: string
    duration?: number | null
    calories?: number | null
    exercises?: Exercise[]
    notes?: string
  }): Promise<WorkoutResult> => {
    if (!member.value) {
      return { success: false, message: '請先登入' }
    }

    const key = crypto.randomUUID()
    // If offline, queue the request
    if (!isOnline.value) {
      try {
        const queueId = await queueCreate(data as Record<string, unknown>, key)
        const optimistic = createOptimisticWorkout(queueId, data)
        workouts.value.unshift(optimistic)
        totalWorkouts.value++
        return { success: true, message: '已排入待同步', data: optimistic }
      } catch (error: unknown) {
        return { success: false, message: extractErrorMessage(error, '無法排入待同步清單') }
      }
    }

    try {
      const response = await sessionFetch<WorkoutResponse>(`${apiUrl}/api/member/workouts`, {
        method: 'POST',
        headers: { ...getAuthHeader(), 'Idempotency-Key': key },
        body: data,
      })

      const created = response.success && response.data ? toWorkout(response.data.workout, member.value.id) : undefined
      if (created) {
        workouts.value.unshift(created)
        totalWorkouts.value++
      }

      return { success: response.success, message: response.message ?? '', data: created }
    } catch (error: unknown) {
      if (!isRetryableError(error)) return { success: false, message: extractErrorMessage(error, '記錄運動失敗') }
      // Network error fallback: queue the request
      try {
        const queueId = await queueCreate(data as Record<string, unknown>, key)
        const optimistic = createOptimisticWorkout(queueId, data)
        workouts.value.unshift(optimistic)
        totalWorkouts.value++
        return { success: true, message: '網路異常，已排入待同步', data: optimistic }
      } catch {
        return { success: false, message: extractErrorMessage(error, '記錄運動失敗') }
      }
    }
  }

  /**
   * Optimistically merge update data into local workout
   */
  const optimisticMergeWorkout = (id: string, data: Record<string, unknown>) => {
    const index = workouts.value.findIndex(w => w.id === id)
    if (index !== -1) {
      workouts.value[index] = { ...workouts.value[index]!, ...data } as Workout
    }
  }

  /**
   * Update a workout (with offline queue support)
   */
  const updateWorkout = async (
    id: string,
    data: {
      date?: string
      duration?: number | null
      calories?: number | null
      exercises?: Exercise[]
      notes?: string
    }
  ): Promise<WorkoutResult> => {
    if (!member.value) {
      return { success: false, message: '請先登入' }
    }

    // If offline, queue the request
    if (!isOnline.value || id.startsWith('pending-')) {
      try {
        await queueUpdate(id, data as Record<string, unknown>)
        optimisticMergeWorkout(id, data as Record<string, unknown>)
        return { success: true, message: '已排入待同步' }
      } catch (error: unknown) {
        return { success: false, message: extractErrorMessage(error, '無法排入待同步清單') }
      }
    }

    try {
      const response = await sessionFetch<WorkoutResponse>(`${apiUrl}/api/member/workouts/${id}`, {
        method: 'PUT',
        headers: getAuthHeader(),
        body: data,
      })

      const updated = response.success && response.data ? toWorkout(response.data.workout, member.value.id) : undefined
      if (updated) {
        const index = workouts.value.findIndex(w => w.id === id)
        if (index !== -1) {
          workouts.value[index] = { ...workouts.value[index]!, ...updated, created_at: workouts.value[index]!.created_at }
        }
      }

      return { success: response.success, message: response.message ?? '', data: updated }
    } catch (error: unknown) {
      if (!isRetryableError(error)) return { success: false, message: extractErrorMessage(error, '更新運動記錄失敗') }
      // Network error fallback: queue the request
      try {
        await queueUpdate(id, data as Record<string, unknown>)
        optimisticMergeWorkout(id, data as Record<string, unknown>)
        return { success: true, message: '網路異常，已排入待同步' }
      } catch {
        return { success: false, message: extractErrorMessage(error, '更新運動記錄失敗') }
      }
    }
  }

  /**
   * Delete a workout (with offline queue support). The row leaves at once and comes back on failure.
   * `known` covers a caller that opened the record while the list did not hold it.
   */
  const deleteWorkout = async (id: string, known?: Workout): Promise<WorkoutResult> => {
    if (!member.value) {
      return { success: false, message: '請先登入' }
    }

    const index = workouts.value.findIndex(w => w.id === id)
    const row = workouts.value[index] ?? known
    const counted = totalWorkouts.value > 0 ? 1 : 0
    deletedIds.value = [...deletedIds.value, id]
    workouts.value = workouts.value.filter(w => w.id !== id)
    totalWorkouts.value -= counted
    const restore = () => {
      deletedIds.value = deletedIds.value.filter(x => x !== id)
      if (!row) {
        totalWorkouts.value += counted
      } else if (!workouts.value.some(w => w.id === id)) {
        const rows = [...workouts.value]
        rows.splice(Math.max(0, index), 0, row)
        workouts.value = rows.sort((a, b) => b.date.localeCompare(a.date))
        totalWorkouts.value++
      }
    }

    const enqueue = async (message: string, failure: () => string) => {
      try {
        await queueDelete(id)
        // The queue hides the row from here; if the server refuses the delete, a reload shows it again
        deletedIds.value = deletedIds.value.filter(x => x !== id)
        return { success: true, message }
      } catch (error: unknown) {
        restore()
        return { success: false, message: failure() || extractErrorMessage(error, '無法排入待同步清單') }
      }
    }

    // If offline, queue the request
    if (!isOnline.value || id.startsWith('pending-')) return enqueue('已排入待同步', () => '')

    try {
      const response = await sessionFetch<WorkoutResult>(`${apiUrl}/api/member/workouts/${id}`, {
        method: 'DELETE',
        headers: getAuthHeader(),
      })

      if (!response.success) restore()
      else {
        statsRevision++
        void fetchStats(statsPeriod)
      }

      return response
    } catch (error: unknown) {
      if (!isRetryableError(error)) {
        restore()
        return { success: false, message: extractErrorMessage(error, '刪除運動記錄失敗') }
      }
      // Network error fallback: queue the request
      return enqueue('網路異常，已排入待同步', () => extractErrorMessage(error, '刪除運動記錄失敗'))
    }
  }

  const formatWorkoutDate = formatDateWithDay

  /**
   * Format duration for display
   */
  const formatDuration = (minutes: number | null): string => {
    if (!minutes) return '-'
    if (minutes < 60) return `${minutes} 分鐘`
    const hours = Math.floor(minutes / 60)
    const mins = minutes % 60
    return mins > 0 ? `${hours} 小時 ${mins} 分鐘` : `${hours} 小時`
  }

  /**
   * Format calories for display
   */
  const formatCalories = (calories: number | null): string => {
    if (!calories) return '-'
    return `${calories} 大卡`
  }

  /**
   * Get recent workouts (last 7 days)
   */
  const recentWorkouts = computed(() => {
    const weekAgo = new Date()
    weekAgo.setDate(weekAgo.getDate() - 7)
    const weekAgoMs = weekAgo.getTime()
    return workouts.value.filter(w => new Date(w.date).getTime() >= weekAgoMs)
  })

  /**
   * Check if member has workout today
   */
  const hasWorkoutToday = computed(() => {
    const today = toLocalDateString()
    return workouts.value.some(w => w.date === today)
  })

  return {
    workouts,
    totalWorkouts,
    stats,
    dailyData,
    isLoading,
    isOfflineData,
    isOnline,
    recentWorkouts,
    hasWorkoutToday,
    fetchWorkouts,
    hasMoreWorkouts,
    isLoadingMore,
    loadMoreError,
    loadMoreWorkouts,
    getWorkout,
    fetchStats,
    createWorkout,
    updateWorkout,
    deleteWorkout,
    formatDate: formatWorkoutDate,
    formatDuration,
    formatCalories,
  }
}
