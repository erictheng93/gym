import { isRetryableError } from '@shared/composables/useOfflineSyncCore'
import { toLocalDateString } from '@gym-nexus/shared/utils'
/**
 * useMeasurements composable
 * Handles body measurement tracking with offline caching
 */

import type { MeasurementSource } from '../schemas/measurement.schema'
import { extractErrorMessage } from '../utils/apiHelpers'
import { deduplicateRequest } from '../utils/debounce'

// Cache settings
const CACHE_KEY_MEASUREMENTS = 'member:measurements'
const CACHE_TTL = 5 * 60 * 1000 // 5 minutes

// Reusable date formatter to avoid re-instantiating Intl.DateTimeFormat on each call
const measurementDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
})

export interface Measurement {
  id: string
  member_id: string
  date: string
  weight: number | null
  body_fat: number | null
  muscle_mass: number | null
  bmi: number | null
  source: MeasurementSource
  raw_data: Record<string, unknown> | null
  created_at: string
}

export interface MeasurementStats {
  total_records: number
  period_days: number
  weight: TrendData
  body_fat: TrendData
  muscle_mass: TrendData
  bmi: TrendData
}

interface TrendData {
  first: number | null
  last: number | null
  change: number | null
  trend: 'up' | 'down' | 'stable' | null
}

interface MeasurementResult {
  success: boolean
  message: string
  data?: Measurement
}

// --- Backend payloads (backend/src/routes/member-measurements.ts, camelCase) ---

export interface ApiMeasurement {
  id: string
  date: string
  weight: number | null
  bodyFat: number | null
  muscleMass: number | null
  bmi: number | null
  source: MeasurementSource
  createdAt?: string
}

interface MeasurementsResponse {
  success: boolean
  data: {
    measurements: ApiMeasurement[]
    pagination: { total: number; page: number; limit: number; totalPages: number }
  }
}

interface MeasurementResponse {
  success: boolean
  message?: string
  data?: { measurement: ApiMeasurement | null }
}

export interface ApiMeasurementStats {
  totalRecords: number
  periodDays: number
  weight: TrendData
  bodyFat: TrendData
  muscleMass: TrendData
  bmi: TrendData
}

interface StatsResponse {
  success: boolean
  data: {
    stats: ApiMeasurementStats
    daily: Array<{ date: string; weight: number | null; bodyFat: number | null }>
  }
}

export function toMeasurement(m: ApiMeasurement, memberId: string): Measurement {
  return {
    id: m.id,
    member_id: memberId,
    date: m.date,
    weight: m.weight,
    body_fat: m.bodyFat,
    muscle_mass: m.muscleMass,
    bmi: m.bmi,
    source: m.source,
    raw_data: null,
    created_at: m.createdAt ?? '',
  }
}

export function toMeasurementStats(s: ApiMeasurementStats): MeasurementStats {
  return {
    total_records: s.totalRecords,
    period_days: s.periodDays,
    weight: s.weight,
    body_fat: s.bodyFat,
    muscle_mass: s.muscleMass,
    bmi: s.bmi,
  }
}

/** POST body: camelCase, empty values dropped (the backend accepts omitted, not null). */
export function toMeasurementBody(data: {
  date?: string
  weight?: number | null
  body_fat?: number | null
  muscle_mass?: number | null
  bmi?: number | null
  source?: MeasurementSource
  raw_data?: Record<string, unknown>
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    date: data.date || toLocalDateString(),
    weight: data.weight,
    bodyFat: data.body_fat,
    muscleMass: data.muscle_mass,
    bmi: data.bmi,
    source: data.source,
    rawData: data.raw_data,
  }
  for (const key of Object.keys(body)) {
    if (body[key] === null || body[key] === undefined) delete body[key]
  }
  return body
}

let fetchMeasurementsSeq = 0
let fetchMeasurementStatsSeq = 0

export const useMeasurements = () => {
  const sessionFetch = useSessionFetch()
  const config = useRuntimeConfig()
  const apiUrl = config.public.apiBaseUrl
  const { getAuthHeader, member } = useMemberAuth()
  const { isOnline, getCache, setCache, getPendingRequests, queueRequest } = useOfflineSync()

  const measurements = useState<Measurement[]>('member_measurements', () => [])
  const latestMeasurement = useState<Measurement | null>('member_latest_measurement', () => null)
  const stats = useState<MeasurementStats | null>('member_measurement_stats', () => null)
  const isLoading = useState('measurements_loading', () => false)
  const isOfflineData = useState('measurements_is_offline', () => false)
  // Rows removed here (in flight or confirmed): a slower read must not bring them back
  const deletedIds = useState<string[]>('member_deleted_measurements', () => [])

  /**
   * Fetch member's measurements with optional date filter (with request deduplication)
   */
  const fetchMeasurements = async (options?: {
    start_date?: string
    end_date?: string
    limit?: number
    offset?: number
  }) => {
    if (!member.value) return []

    const dedupKey = `measurements:${member.value.id}:${JSON.stringify(options || {})}`
    return deduplicateRequest(dedupKey, async () => {
      const seq = ++fetchMeasurementsSeq
      isLoading.value = true
      isOfflineData.value = false

      const memberId = member.value!.id
      const cacheKey = `${CACHE_KEY_MEASUREMENTS}:${memberId}:${JSON.stringify(options || {})}`

      const showPending = async (list: Measurement[]) => {
        const pending = await getPendingRequests().catch(() => [])
        const rows = new Map(list.map(m => [m.id, m]))
        for (const request of pending.filter(r => r.type === 'measurement')) {
          if (request.method === 'DELETE') rows.delete(request.optimisticId!)
          if (request.method === 'POST') {
            const body = request.body as Partial<ApiMeasurement> & { date: string }
            const measurement = toMeasurement({ weight: null, bodyFat: null, muscleMass: null, bmi: null,
              ...body, source: body.source ?? 'MANUAL', id: 'pending-' + request.id }, memberId)
            if ((!options?.start_date || measurement.date >= options.start_date) && (!options?.end_date || measurement.date <= options.end_date)) {
              rows.set(measurement.id, measurement)
            }
          }
        }
        for (const id of deletedIds.value) rows.delete(id)
        const sorted = [...rows.values()].sort((a, b) => b.date.localeCompare(a.date))
        if (seq === fetchMeasurementsSeq) {
          measurements.value = sorted
        }
        return sorted
      }
      // No cache (expired): keep the rows already in memory for this range
      const inMemory = () => measurements.value.filter(m =>
        (!options?.start_date || m.date >= options.start_date) && (!options?.end_date || m.date <= options.end_date))
      try {
        // If offline, try cached data
        if (!isOnline.value) {
          const cached = await getCache<Measurement[]>(cacheKey)
          if (seq === fetchMeasurementsSeq) isOfflineData.value = !!cached
          return showPending(cached ?? inMemory())
        }

        const fetchRange = !!options?.start_date && !!options.end_date && options.limit === undefined
        const limit = options?.limit ?? (fetchRange ? 100 : 20)
        const startPage = Math.floor((options?.offset ?? 0) / limit) + 1
        const buildParams = (pageNum: number) => {
          const p = new URLSearchParams({ limit: String(limit), page: String(pageNum) })
          if (options?.start_date) p.set('startDate', options.start_date)
          if (options?.end_date) p.set('endDate', options.end_date)
          return p
        }
        const first = await sessionFetch<MeasurementsResponse>(`${apiUrl}/api/member/measurements?${buildParams(startPage)}`, {
          headers: getAuthHeader(),
        })
        if (!first.success) return []
        const list: Measurement[] = first.data.measurements.map(m => toMeasurement(m, memberId))
        const totalPages = first.data.pagination.totalPages
        if (fetchRange && totalPages > startPage) {
          const rest = await Promise.all(
            Array.from({ length: totalPages - startPage }, (_, i) =>
              sessionFetch<MeasurementsResponse>(`${apiUrl}/api/member/measurements?${buildParams(startPage + 1 + i)}`, {
                headers: getAuthHeader(),
              })
            )
          )
          for (const res of rest) {
            if (!res.success) return []
            list.push(...res.data.measurements.map(m => toMeasurement(m, memberId)))
          }
        }
        await setCache(cacheKey, list, CACHE_TTL)
        return showPending(list)
      } catch (error) {
        if (!isRetryableError(error)) return []
        // Try cached data on network error
        const cached = await getCache<Measurement[]>(cacheKey)
        if (seq === fetchMeasurementsSeq) isOfflineData.value = !!cached
        return showPending(cached ?? inMemory())
      } finally {
        if (seq === fetchMeasurementsSeq) isLoading.value = false
      }
    })
  }

  /**
   * Get the latest measurement (with request deduplication)
   */
  const fetchLatestMeasurement = async (): Promise<Measurement | null> => {
    if (!member.value) return null

    const dedupKey = `measurement-latest:${member.value.id}`
    return deduplicateRequest(dedupKey, async () => {
      try {
        const response = await sessionFetch<MeasurementResponse>(
          `${apiUrl}/api/member/measurements/latest`,
          { headers: getAuthHeader() }
        )

        if (!response.success) return null
        const latest = response.data?.measurement
        if (latest && deletedIds.value.includes(latest.id)) return latestMeasurement.value
        latestMeasurement.value = latest ? toMeasurement(latest, member.value!.id) : null
        return latestMeasurement.value
      } catch {
        return null
      }
    })
  }

  /**
   * Get measurement statistics (trends) (with request deduplication)
   */
  const fetchStats = async (period: string = '30'): Promise<MeasurementStats | null> => {
    if (!member.value) return null

    const dedupKey = `measurement-stats:${member.value.id}:${period}`
    return deduplicateRequest(dedupKey, async () => {
      const seq = ++fetchMeasurementStatsSeq
      try {
        const response = await sessionFetch<StatsResponse>(
          `${apiUrl}/api/member/measurements/stats?period=${period}`,
          { headers: getAuthHeader() }
        )

        if (!response.success) return null
        const mapped = toMeasurementStats(response.data.stats)
        if (seq === fetchMeasurementStatsSeq) {
          stats.value = mapped
        }
        return mapped
      } catch {
        return null
      }
    })
  }

  /**
   * Add a new measurement
   */
  const createMeasurement = async (data: {
    date?: string
    weight?: number | null
    body_fat?: number | null
    muscle_mass?: number | null
    bmi?: number | null
    source?: MeasurementSource
    raw_data?: Record<string, unknown>
  }): Promise<MeasurementResult> => {
    if (!member.value) {
      return { success: false, message: '請先登入' }
    }

    const body = toMeasurementBody(data)
    const url = `${apiUrl}/api/member/measurements`
    const key = crypto.randomUUID()
    const enqueue = async () => {
      try {
        await queueRequest({ type: 'measurement', description: '新增體態測量', method: 'POST', url,
          body: JSON.parse(JSON.stringify(body)), headers: { 'Idempotency-Key': key }, maxRetries: 5 })
        return { success: true, message: '體態測量已排入待同步清單' }
      } catch (error) {
        return { success: false, message: extractErrorMessage(error, '無法儲存離線測量') }
      }
    }
    if (!isOnline.value) return enqueue()
    try {
      const response = await sessionFetch<MeasurementResponse>(url, {
        method: 'POST',
        headers: { ...getAuthHeader(), 'Idempotency-Key': key },
        body,
      })

      const created = response.success && response.data?.measurement
        ? toMeasurement(response.data.measurement, member.value.id)
        : undefined
      if (created) {
        measurements.value.unshift(created)
        latestMeasurement.value = created
      }

      return { success: response.success, message: response.message ?? '', data: created }
    } catch (error: unknown) {
      if (isRetryableError(error)) return enqueue()
      return {
        success: false,
        message: extractErrorMessage(error, '記錄數據失敗'),
      }
    }
  }

  /**
   * Delete a measurement
   */
  const deleteMeasurement = async (id: string): Promise<MeasurementResult> => {
    if (!member.value) {
      return { success: false, message: '請先登入' }
    }

    // Remove at once; restore only this row if the delete fails
    const index = measurements.value.findIndex(m => m.id === id)
    const row = measurements.value[index]
    const latest = latestMeasurement.value
    deletedIds.value = [...deletedIds.value, id]
    measurements.value = measurements.value.filter(m => m.id !== id)
    if (latest?.id === id) latestMeasurement.value = measurements.value[0] ?? null
    const replacementId = latestMeasurement.value?.id
    const restore = () => {
      deletedIds.value = deletedIds.value.filter(x => x !== id)
      if (row && !measurements.value.some(m => m.id === id)) {
        const rows = [...measurements.value]
        rows.splice(index, 0, row)
        measurements.value = rows.sort((a, b) => b.date.localeCompare(a.date))
      }
      if (latest?.id === id && latestMeasurement.value?.id === replacementId) latestMeasurement.value = latest
    }

    const url = `${apiUrl}/api/member/measurements/${id}`
    const enqueue = async () => {
      try {
        await queueRequest({ type: 'measurement', description: '刪除體態測量', method: 'DELETE', url, optimisticId: id, maxRetries: 5 })
        // The queue hides the row from here; if the server refuses the delete, a reload shows it again
        deletedIds.value = deletedIds.value.filter(x => x !== id)
        return { success: true, message: '刪除測量已排入待同步清單' }
      } catch (error) {
        restore()
        return { success: false, message: extractErrorMessage(error, '無法儲存離線操作') }
      }
    }
    if (!isOnline.value || id.startsWith('pending-')) return enqueue()
    try {
      const response = await sessionFetch<MeasurementResult>(url, {
        method: 'DELETE',
        headers: getAuthHeader(),
      })

      if (!response.success) restore()
      return response
    } catch (error: unknown) {
      if (isRetryableError(error)) return enqueue()
      restore()
      return {
        success: false,
        message: extractErrorMessage(error, '刪除記錄失敗'),
      }
    }
  }

  /**
   * Format measurement date for display
   */
  const formatDate = (dateStr: string): string => {
    if (!dateStr) return '—'
    const date = new Date(dateStr)
    return isNaN(date.getTime()) ? '—' : measurementDateFormatter.format(date)
  }

  /**
   * Get trend icon name
   */
  const getTrendIcon = (trend: TrendData['trend']): string => {
    switch (trend) {
      case 'up': return 'arrow-up'
      case 'down': return 'arrow-down'
      default: return 'minus'
    }
  }

  /**
   * Get trend color class
   */
  const getTrendColor = (trend: TrendData['trend'], metric: string): string => {
    // For body fat, down is good; for muscle mass, up is good
    const isGoodTrend = (
      (metric === 'body_fat' && trend === 'down') ||
      (metric === 'muscle_mass' && trend === 'up') ||
      (metric === 'weight' && trend === 'down') // Depends on goal, default to weight loss
    )

    if (trend === 'stable') return 'text-muted'
    return isGoodTrend ? 'text-success' : 'text-warning'
  }

  return {
    measurements,
    latestMeasurement,
    stats,
    isLoading,
    isOfflineData,
    isOnline,
    fetchMeasurements,
    fetchLatestMeasurement,
    fetchStats,
    createMeasurement,
    deleteMeasurement,
    formatDate,
    getTrendIcon,
    getTrendColor,
  }
}
