import { toLocalDateString } from '@gym-nexus/shared/utils'
/**
 * Dashboard API Composable
 * 提供戰情室 Dashboard 資料查詢與即時更新功能
 */

import { MESSAGES } from '~/constants'
import { useErrorHandler } from '~/composables/core'

// ============================================
// Types
// ============================================


export interface DashboardPeriod {
  type: 'today' | 'week' | 'month' | 'year'
  start_date: string
  end_date: string
}

export interface RevenueKPIs {
  today: number
  mtd: number
  ytd: number
  period: number
  change: number
  transactions: {
    today: number
    period: number
  }
  by_payment_method: Array<{
    payment_method: string
    amount: number
    count: number
  }>
  by_branch: Array<{
    branch_id: string
    branch_name: string
    revenue: number
    transactions: number
  }>
}

export interface MemberKPIs {
  total: number
  active: number
  new: number
  churned: number
  active_rate: number
  by_gender: {
    male: number
    female: number
  }
  by_age: Array<{
    age_group: string
    count: number
  }>
  by_branch: Array<{
    branch_id: string
    branch_name: string
    total: number
    active: number
  }>
}

export interface ContractKPIs {
  active: number
  expiring_7: number
  expiring_30: number
  expiring_90: number
  renewal_rate: number
  avg_value: number
  by_type: Array<{
    contract_type: string
    plan_name: string
    count: number
    total_value: number
  }>
}

export interface OperationsKPIs {
  today_checkins: number
  period_checkins: number
  peak_hour: number
  hourly_distribution: number[]
  class_attendance_rate: number
  by_branch: Array<{
    branch_id: string
    branch_name: string
    today_checkins: number
    period_checkins: number
  }>
}

export interface DashboardKPIs {
  success: boolean
  period: DashboardPeriod
  revenue: RevenueKPIs
  members: MemberKPIs
  contracts: ContractKPIs
  operations: OperationsKPIs
  generated_at: string
}

export interface LiveMetrics {
  timestamp: string
  today_checkins: number
  today_revenue: number
  recent_checkins: Array<{
    id: string
    name: string
    time: string
    branch: string
  }>
}

export interface ContractAlert {
  contract_id: string
  contract_no: string
  days_until_expiry: number
  member_name: string
  member_phone: string
  plan_name: string
  plan_type?: 'TIME_BASED' | 'COUNT_BASED'
  branch_name: string
  urgency: 'URGENT' | 'SOON' | 'UPCOMING'
}

export interface ContractAlertsResponse {
  success: boolean
  summary: {
    total: number
    urgent: number
    soon: number
    upcoming: number
  }
  grouped: {
    urgent: ContractAlert[]
    soon: ContractAlert[]
    upcoming: ContractAlert[]
  }
  alerts: ContractAlert[]
}

export interface RevenueTarget {
  id: string
  branch_id: string
  branch_name: string
  year: number
  month: number
  target_amount: number
  actual_amount?: number
  achievement_percent?: number
}

// Each dashboard instance owns its filters and in-flight reads.
function latestQuery<T>(loading?: { value: boolean }) {
  const pending = new Map<string, Promise<T>>()
  let latestKey: string
  const run = (key: string, load: (isCurrent: () => boolean) => Promise<T>) => {
    latestKey = key
    if (loading) loading.value = true
    const existing = pending.get(key)
    if (existing) return existing
    const promise = load(() => key === latestKey).finally(() => {
      pending.delete(key)
      if (loading && key === latestKey) loading.value = false
    })
    pending.set(key, promise)
    return promise
  }
  // After a write: reads already in flight must not write their result
  run.discard = () => {
    pending.clear()
    latestKey = ''
  }
  return run
}

// ============================================
// Composable
// ============================================

export const useDashboard = () => {
  const config = useRuntimeConfig()
  const baseURL = config.public.apiBaseUrl || 'http://localhost:8056'
  const { handleError } = useErrorHandler()

  // State
  const isLoading = ref(false)
  const kpis = ref<DashboardKPIs | null>(null)
  const liveMetrics = ref<LiveMetrics | null>(null)
  const contractAlerts = ref<ContractAlertsResponse | null>(null)
  const revenueTargets = ref<RevenueTarget[]>([])
  /** Targets shown before the server confirmed them, by branch */
  const savingTargets = ref(new Map<string, RevenueTarget>())
  // Replaces one branch's target; without a target the branch is removed
  const putTarget = (branchId: string, target?: RevenueTarget) => {
    const others = revenueTargets.value.filter(t => t.branch_id !== branchId)
    revenueTargets.value = target ? [...others, target] : others
  }

  const loadKPIs = latestQuery<DashboardKPIs | null>(isLoading)
  const loadAlerts = latestQuery<ContractAlertsResponse | null>()
  const loadTargets = latestQuery<RevenueTarget[]>()

  /**
   * 帶認證的 fetch 請求 (使用 session cookies)
   */
  const authFetch = async (url: string, options: RequestInit = {}): Promise<Response> => {
    const { headers: optionHeaders, ...rest } = options
    const headers: HeadersInit = {
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...optionHeaders
    }
    return fetch(url, {
      ...rest,
      credentials: 'include',
      ...(Object.keys(headers).length > 0 ? { headers } : {})
    })
  }

  /**
   * 獲取 Dashboard KPIs
   */
  const fetchKPIs = async (
    period: 'today' | 'week' | 'month' | 'year' = 'today',
    branchId?: string
  ): Promise<DashboardKPIs | null> => {
    const key = `${period}:${branchId || ''}`
    return loadKPIs(key, async isCurrent => {
      try {
        const params = new URLSearchParams()
        params.append('period', period)
        if (branchId) params.append('branch_id', branchId)

        const response = await authFetch(`${baseURL}/api/admin/dashboard/kpis?${params}`)
        if (!response.ok) throw new Error(`HTTP ${response.status}`)

        const data = await response.json()
        if (isCurrent()) kpis.value = data
        return data
      } catch (error) {
        if (isCurrent()) handleError(error, {
          context: 'useDashboard.fetchKPIs',
          customMessage: MESSAGES.ERRORS.DASHBOARD_LOAD_FAILED
        })
        return null
      }
    })
  }

  /**
   * 獲取合約到期警示
   */
  const fetchContractAlerts = async (
    daysAhead: number = 30,
    branchId?: string,
    limit: number = 50
  ): Promise<ContractAlertsResponse | null> => {
    const key = `${daysAhead}:${branchId || ''}:${limit}`
    return loadAlerts(key, async isCurrent => {
      try {
        const params = new URLSearchParams()
        params.append('days_ahead', daysAhead.toString())
        if (branchId) params.append('branch_id', branchId)
        params.append('limit', limit.toString())

        const response = await authFetch(`${baseURL}/api/admin/dashboard/contract-alerts?${params}`)
        if (!response.ok) throw new Error(`HTTP ${response.status}`)

        const data = await response.json()
        if (isCurrent()) contractAlerts.value = data
        return data
      } catch (error) {
        if (isCurrent()) handleError(error, {
          context: 'useDashboard.fetchContractAlerts',
          customMessage: MESSAGES.ERRORS.REPORT_FETCH_FAILED
        })
        return null
      }
    })
  }

  /**
   * 獲取營收目標
   */
  const fetchRevenueTargets = async (
    year?: number,
    branchId?: string,
    month?: number
  ): Promise<RevenueTarget[]> => {
    const key = `${year || ''}:${branchId || ''}:${month || ''}`
    return loadTargets(key, async isCurrent => {
      try {
        const params = new URLSearchParams()
        if (year && month) params.append('month', `${year}-${String(month).padStart(2, '0')}`)
        else if (year) params.append('year', year.toString())
        if (branchId) params.append('branch_id', branchId)

        const response = await authFetch(`${baseURL}/api/admin/dashboard/revenue-targets?${params}`)
        if (!response.ok) throw new Error(`HTTP ${response.status}`)

        const data = await response.json()
        const targets = data.targets || []
        if (isCurrent()) {
          revenueTargets.value = targets
          savingTargets.value.forEach((target, id) => putTarget(id, target))
        }
        return targets
      } catch (error) {
        if (isCurrent()) handleError(error, {
          context: 'useDashboard.fetchRevenueTargets',
          customMessage: MESSAGES.ERRORS.REPORT_FETCH_FAILED
        })
        return []
      }
    })
  }

  /**
   * 設定營收目標 (管理員)
   */
  const setRevenueTarget = async (
    branchId: string,
    year: number,
    month: number,
    targetAmount: number
  ): Promise<boolean> => {
    const previous = revenueTargets.value.find(t => t.branch_id === branchId)
    const actual = previous?.actual_amount
    const next: RevenueTarget = {
      ...(previous ?? { id: `temp-${branchId}`, branch_id: branchId, branch_name: '', year, month }),
      target_amount: targetAmount,
      // Same rounding as percentage() in the backend; unknown until the server answers for a new target
      achievement_percent: actual === undefined ? undefined : targetAmount > 0 ? Math.round((actual / targetAmount) * 1000) / 10 : 0
    }
    savingTargets.value.set(branchId, next)
    putTarget(branchId, next)
    try {
      const response = await authFetch(`${baseURL}/api/admin/dashboard/revenue-targets`, {
        method: 'PUT',
        body: JSON.stringify({
          branch_id: branchId,
          year,
          month,
          target_amount: targetAmount
        })
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)

      savingTargets.value.delete(branchId)
      // 重新載入目標 (該月份)，不讓畫面等待
      loadTargets.discard()
      void fetchRevenueTargets(year, undefined, month)
      return true
    } catch (error) {
      savingTargets.value.delete(branchId)
      if (revenueTargets.value.find(t => t.branch_id === branchId)?.target_amount === targetAmount) putTarget(branchId, previous)
      handleError(error, {
        context: 'useDashboard.setRevenueTarget',
        customMessage: '設定營收目標失敗'
      })
      return false
    }
  }

  const liveStatus = ref<'off' | 'connecting' | 'live' | 'retrying' | 'paused' | 'unauthorized'>('off')
  let stopPolling: (() => void) | undefined

  const stopLiveUpdates = () => {
    stopPolling?.()
    stopPolling = undefined
    liveStatus.value = 'off'
  }

  const startLiveUpdates = (branchId?: string) => {
    stopLiveUpdates()
    liveMetrics.value = null
    const params = new URLSearchParams()
    if (branchId) params.set('branch_id', branchId)
    let request: AbortController | undefined
    let timer: ReturnType<typeof setTimeout>
    let delay = 30_000

    const poll = async () => {
      if (document.hidden) {
        liveStatus.value = 'paused'
        return
      }
      request = new AbortController()
      const { signal } = request
      try {
        const response = await authFetch(`${baseURL}/api/admin/dashboard/live?${params}`, { signal })
        if (signal.aborted) return
        if (response.status === 401 || response.status === 403) {
          stopLiveUpdates()
          liveStatus.value = 'unauthorized'
          return
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const data: LiveMetrics = await response.json()
        if (signal.aborted) return
        liveMetrics.value = data
        liveStatus.value = 'live'
        delay = 30_000
      } catch {
        if (signal.aborted) return
        liveStatus.value = 'retrying'
        delay = Math.min(delay * 2, 300_000)
      }
      timer = setTimeout(poll, delay)
    }

    const refresh = () => {
      request?.abort()
      clearTimeout(timer)
      liveStatus.value = 'connecting'
      void poll()
    }
    stopPolling = () => {
      document.removeEventListener('visibilitychange', refresh)
      request?.abort()
      clearTimeout(timer)
    }
    document.addEventListener('visibilitychange', refresh)
    refresh()
  }

  /**
   * 刷新所有數據
   */
  const refreshAll = async (
    period: 'today' | 'week' | 'month' | 'year' = 'today',
    branchId?: string
  ) => {
    await Promise.all([
      fetchKPIs(period, branchId),
      fetchContractAlerts(30, branchId),
      fetchRevenueTargets(new Date().getFullYear(), branchId, new Date().getMonth() + 1)
    ])
  }

  /**
   * 匯出報表數據
   */
  const exportData = async (
    type: 'kpis' | 'member-analytics' | 'revenue' | 'contracts' | 'checkins',
    format: 'csv' | 'json' = 'csv',
    days: number = 30,
    branchId?: string
  ): Promise<boolean> => {
    try {
      const params = new URLSearchParams()
      params.append('type', type)
      params.append('format', format)
      params.append('days', days.toString())
      if (branchId) params.append('branch_id', branchId)

      const response = await authFetch(`${baseURL}/api/admin/dashboard/export?${params}`)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)

      const blob = await response.blob()
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${type}-${toLocalDateString()}.${format}`
      document.body.appendChild(a)
      a.click()
      window.URL.revokeObjectURL(url)
      document.body.removeChild(a)

      return true
    } catch (error) {
      handleError(error, {
        context: 'useDashboard.exportData',
        customMessage: '匯出失敗'
      })
      return false
    }
  }

  // 清理
  onUnmounted(() => {
    stopLiveUpdates()
  })

  return {
    // State
    isLoading,
    kpis,
    liveMetrics,
    liveStatus,
    contractAlerts,
    revenueTargets,
    savingTargets,

    // Methods
    fetchKPIs,
    fetchContractAlerts,
    fetchRevenueTargets,
    setRevenueTarget,
    startLiveUpdates,
    stopLiveUpdates,
    refreshAll,
    exportData
  }
}
