import { taipeiDate } from '@shared/utils/date'
import { isRetryableError } from '@shared/composables/useOfflineSyncCore'
/**
 * useGoals composable
 * Handles fitness goal management with offline caching
 */

import type { GoalType, GoalStatus } from '../schemas/goal.schema'
import { extractErrorMessage } from '../utils/apiHelpers'
import { deduplicateRequest } from '../utils/debounce'

// Cache settings
const CACHE_KEY_GOALS = 'member:goals'
const CACHE_TTL = 5 * 60 * 1000 // 5 minutes

export interface Goal {
  id: string
  member_id: string
  goal_type: GoalType
  target_value: Record<string, unknown>
  current_value: Record<string, unknown> | null
  start_date: string
  target_date: string | null
  status: GoalStatus
  notes: string | null
  created_at: string
  updated_at: string
}

/** API returns camelCase wrapped as data.goal(s); older shape is flat snake_case. Accept both. */
export function toGoal(raw: any): Goal {
  return {
    ...raw,
    goal_type: raw.goal_type ?? raw.goalType,
    target_value: raw.target_value ?? raw.targetValue ?? {},
    current_value: raw.current_value ?? raw.currentValue ?? null,
    start_date: raw.start_date ?? raw.startDate,
    target_date: raw.target_date ?? raw.targetDate ?? null,
    created_at: raw.created_at ?? raw.createdAt,
    updated_at: raw.updated_at ?? raw.updatedAt,
  } as Goal
}

const unwrapGoals = (data: any): Goal[] =>
  (Array.isArray(data) ? data : data?.goals ?? []).map(toGoal)
const unwrapGoal = (data: any): Goal | undefined =>
  data ? toGoal(data.goal ?? data) : undefined

interface GoalResult {
  success: boolean
  message: string
  data?: Goal
}

interface GoalsResponse {
  success: boolean
  data: Goal[] | { goals: Goal[] }
}

let fetchGoalsSeq = 0

export const useGoals = () => {
  const sessionFetch = useSessionFetch()
  const config = useRuntimeConfig()
  const apiUrl = config.public.apiBaseUrl
  const { getAuthHeader, member } = useMemberAuth()
  const { isOnline, getCache, setCache } = useOfflineSync()

  const goals = useState<Goal[]>('member_goals', () => [])
  const isLoading = useState('goals_loading', () => false)
  const isOfflineData = useState('goals_is_offline', () => false)
  // Status changes not yet confirmed: a read must show them, not the old status
  const pendingStatus = useState<Record<string, GoalStatus>>('member_goal_pending_status', () => ({}))
  const withPending = (goal: Goal): Goal =>
    pendingStatus.value[goal.id] ? { ...goal, status: pendingStatus.value[goal.id]! } : goal

  /**
   * Fetch member's goals with optional filters (with request deduplication)
   */
  const fetchGoals = async (options?: {
    status?: GoalStatus
    limit?: number
    offset?: number
  }) => {
    if (!member.value) return []

    const dedupKey = `goals:${member.value.id}:${JSON.stringify(options || {})}`
    return deduplicateRequest(dedupKey, async () => {
      const seq = ++fetchGoalsSeq
      isLoading.value = true
      isOfflineData.value = false

      const cacheKey = `${CACHE_KEY_GOALS}:${member.value!.id}:${JSON.stringify(options || {})}`

      try {
        // If offline, try cached data
        if (!isOnline.value) {
          const cached = await getCache<Goal[]>(cacheKey)
          if (cached) {
            if (seq === fetchGoalsSeq) {
              goals.value = cached.map(withPending)
              isOfflineData.value = true
            }
            return cached
          }
          return []
        }

        const params = new URLSearchParams()
        if (options?.status) params.append('status', options.status)
        if (options?.limit) params.append('limit', String(options.limit))
        if (options?.offset) params.append('offset', String(options.offset))

        const response = await sessionFetch<GoalsResponse>(`${apiUrl}/api/member/goals?${params}`, {
          headers: getAuthHeader(),
        })

        const list = response.success ? unwrapGoals(response.data) : []
        if (response.success) {
          if (seq === fetchGoalsSeq) {
            goals.value = list.map(withPending)
          }
          await setCache(cacheKey, list, CACHE_TTL)
        }
        return list
      } catch (error) {
        if (!isRetryableError(error)) return []
        // Try cached data on network error
        const cached = await getCache<Goal[]>(cacheKey)
        if (cached) {
          if (seq === fetchGoalsSeq) {
            goals.value = cached.map(withPending)
            isOfflineData.value = true
          }
          return cached
        }
        return []
      } finally {
        if (seq === fetchGoalsSeq) isLoading.value = false
      }
    })
  }

  /**
   * Get a single goal by ID
   */
  const getGoal = async (id: string): Promise<Goal | null> => {
    if (!member.value) return null

    return deduplicateRequest(`member:goal:${id}`, async () => {
      try {
        const response = await sessionFetch<{ success: boolean; data: Goal }>(`${apiUrl}/api/member/goals/${id}`, {
          headers: getAuthHeader(),
        })

        const goal = response.success ? unwrapGoal(response.data) : undefined
        return goal ? withPending(goal) : null
      } catch {
        return null
      }
    })
  }

  /**
   * Create a new goal
   */
  const createGoal = async (data: {
    goal_type: GoalType
    target_value: Record<string, unknown>
    current_value?: Record<string, unknown>
    start_date?: string
    target_date?: string
    notes?: string
  }): Promise<GoalResult> => {
    if (!member.value) {
      return { success: false, message: '請先登入' }
    }

    try {
      const response = await sessionFetch<GoalResult>(`${apiUrl}/api/member/goals`, {
        method: 'POST',
        headers: getAuthHeader(),
        body: {
          goalType: data.goal_type,
          targetValue: data.target_value,
          currentValue: data.current_value,
          startDate: data.start_date ?? taipeiDate.format(new Date()),
          targetDate: data.target_date,
          notes: data.notes,
        },
      })

      const goal = response.success ? unwrapGoal(response.data) : undefined
      if (goal) goals.value.unshift(goal)

      return { ...response, data: goal }
    } catch (error: unknown) {
      return {
        success: false,
        message: extractErrorMessage(error, '建立目標失敗'),
      }
    }
  }

  /**
   * Update a goal
   */
  const updateGoal = async (
    id: string,
    data: {
      current_value?: Record<string, unknown>
      target_value?: Record<string, unknown>
      target_date?: string | null
      status?: GoalStatus
      notes?: string
    }
  ): Promise<GoalResult> => {
    if (!member.value) {
      return { success: false, message: '請先登入' }
    }

    const { status } = data
    const previous = goals.value.find(g => g.id === id)?.status
    // Replace only this row: the object can be shared with the cache
    const setStatus = (from: GoalStatus | undefined, to: GoalStatus) => {
      const i = goals.value.findIndex(g => g.id === id && g.status === from)
      if (i !== -1) goals.value[i] = { ...goals.value[i]!, status: to }
    }
    if (status && previous) {
      pendingStatus.value[id] = status
      setStatus(previous, status)
    }
    const restore = () => {
      if (status && previous) setStatus(status, previous)
    }

    try {
      const response = await sessionFetch<GoalResult>(`${apiUrl}/api/member/goals/${id}`, {
        method: 'PUT',
        headers: getAuthHeader(),
        body: {
          currentValue: data.current_value,
          targetValue: data.target_value,
          targetDate: data.target_date ?? undefined,
          status: data.status,
          notes: data.notes,
        },
      })

      const goal = response.success ? unwrapGoal(response.data) : undefined
      if (goal) {
        const index = goals.value.findIndex(g => g.id === id)
        if (index !== -1) {
          goals.value[index] = goal
        }
      }
      if (!response.success) restore()

      return { ...response, data: goal }
    } catch (error: unknown) {
      restore()
      return {
        success: false,
        message: extractErrorMessage(error, '更新目標失敗'),
      }
    } finally {
      if (status) delete pendingStatus.value[id]
    }
  }

  /**
   * Delete a goal
   */
  const deleteGoal = async (id: string): Promise<GoalResult> => {
    if (!member.value) {
      return { success: false, message: '請先登入' }
    }

    try {
      const response = await sessionFetch<GoalResult>(`${apiUrl}/api/member/goals/${id}`, {
        method: 'DELETE',
        headers: getAuthHeader(),
      })

      if (response.success) {
        goals.value = goals.value.filter(g => g.id !== id)
      }

      return response
    } catch (error: unknown) {
      return {
        success: false,
        message: extractErrorMessage(error, '刪除目標失敗'),
      }
    }
  }

  /**
   * Calculate progress percentage for a goal
   */
  const calculateProgress = (goal: Goal): number => {
    const current = goal.current_value?.value as number | undefined
    const target = goal.target_value?.value as number | undefined

    if (current === undefined || target === undefined || target === 0) {
      return 0
    }

    // For weight loss, progress is inverse
    if (goal.goal_type === 'WEIGHT_LOSS') {
      const initial = goal.target_value?.initial as number | undefined
      if (initial !== undefined) {
        const totalLoss = initial - target
        if (totalLoss === 0) return current <= target ? 100 : 0
        const currentLoss = initial - current
        return Math.min(100, Math.max(0, (currentLoss / totalLoss) * 100))
      }
    }

    // For muscle gain and other goals
    return Math.min(100, Math.max(0, (current / target) * 100))
  }

  /**
   * Group goals by status in a single pass
   */
  const groupedGoals = computed(() => {
    const active: Goal[] = []
    const achieved: Goal[] = []
    const abandoned: Goal[] = []
    for (const g of goals.value) {
      if (g.status === 'IN_PROGRESS') {
        active.push(g)
      } else if (g.status === 'ACHIEVED') {
        achieved.push(g)
      } else if (g.status === 'ABANDONED') {
        abandoned.push(g)
      }
    }
    return { active, achieved, abandoned }
  })

  const activeGoals = computed(() => groupedGoals.value.active)
  const achievedGoals = computed(() => groupedGoals.value.achieved)
  const abandonedGoals = computed(() => groupedGoals.value.abandoned)

  return {
    goals,
    isLoading,
    isOfflineData,
    isOnline,
    activeGoals,
    achievedGoals,
    abandonedGoals,
    fetchGoals,
    getGoal,
    createGoal,
    updateGoal,
    deleteGoal,
    calculateProgress,
  }
}
