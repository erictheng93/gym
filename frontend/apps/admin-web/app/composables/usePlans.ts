import { useFetch } from '~/composables/core/useFetch'
import { useErrorHandler } from '~/composables/core/useErrorHandler'
import { MESSAGES } from '~/constants'

// =============================================================================
// Wire format of the staff membership-plans API (backend/src/routes/membership-plans.ts)
// =============================================================================

export type PlanType = 'TIME_BASED' | 'COUNT_BASED'

/** A plan row (MEMBERSHIP_PLAN_SELECT): camelCase, price as a decimal string ("3000.00") */
export interface ApiPlan {
  id: string
  name: string
  code: string
  planType: PlanType
  description: string | null
  durationMonths: number | null
  classCounts: number | null
  price: string | number
  includesGroupClasses: boolean
  allowPause: boolean
  maxPauseDays: number | null
  allowTransfer: boolean
  isActive: boolean
  sort?: number | null
  branchId: string | null
  branch?: { id: string | null; name: string | null } | null
  createdAt?: string | null
  updatedAt?: string | null
}

/** A plan as the pages use it: price as a number */
export interface Plan extends Omit<ApiPlan, 'price'> {
  price: number
}

/** Body of POST /api/membership-plans; field names match the backend zod schema exactly */
export interface PlanInput {
  name: string
  code: string
  planType: PlanType
  /** required for TIME_BASED */
  durationMonths?: number
  /** required for COUNT_BASED */
  classCounts?: number
  price: number
  description?: string
  allowTransfer: boolean
  includesGroupClasses: boolean
  allowPause: boolean
  isActive: boolean
  branchId?: string
}

/** Query of GET /api/membership-plans; names match what the handler reads */
export interface PlanListFilters {
  planType?: PlanType | ''
  branchId?: string
  /** only plans that can be sold (isActive) */
  activeOnly?: boolean
}

const toNumber = (value: unknown) => {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

export const normalizeApiPlan = (row: ApiPlan): Plan => ({ ...row, price: toNumber(row.price) })

import { apiErrorMessage } from '~/utils/api-error'

const MASTER_CACHE_TTL_MS = 60_000
const inFlightPlansMap = new Map<string, Promise<void>>()
const inFlightSinglePlanMap = new Map<string, Promise<Plan | null>>()
// Bumped by every successful plan write: a list read started before it must not write its result
let plansGeneration = 0
let latestPlansSeq = 0

export const usePlans = () => {
  const { apiFetch } = useFetch()
  const { handleError } = useErrorHandler()
  const plans = useState<Plan[]>('plans', () => [])
  const isLoading = useState('plans_loading', () => false)
  const cacheMeta = useState<{ key: string; fetchedAt: number } | null>('plans_cache_meta', () => null)

  /** After a successful write: the next read sends a fresh GET and reads already in flight are discarded */
  const invalidatePlanReads = () => {
    plansGeneration++
    latestPlansSeq++
    inFlightPlansMap.clear()
    inFlightSinglePlanMap.clear()
    cacheMeta.value = null
    isLoading.value = false
  }

  const fetchPlans = async (filters: PlanListFilters = {}, force = false) => {
    const key = JSON.stringify(filters)
    if (
      !force &&
      cacheMeta.value &&
      cacheMeta.value.key === key &&
      Date.now() - cacheMeta.value.fetchedAt < MASTER_CACHE_TTL_MS
    ) {
      return
    }

    if (!force && inFlightPlansMap.has(key)) {
      return inFlightPlansMap.get(key)!
    }

    const generation = plansGeneration
    const seq = ++latestPlansSeq
    const promise = (async () => {
      isLoading.value = true
      const { planType, branchId, activeOnly } = filters

      try {
        const params: Record<string, string> = {}
        if (planType) params.planType = planType
        if (branchId) params.branchId = branchId
        if (activeOnly) params.activeOnly = 'true'

        const { data } = await apiFetch<ApiPlan[]>('/membership-plans', { params })
        if (generation !== plansGeneration || seq !== latestPlansSeq) return // stale
        plans.value = (data || []).map(normalizeApiPlan)
        cacheMeta.value = { key, fetchedAt: Date.now() }
      } catch (error) {
        if (generation !== plansGeneration || seq !== latestPlansSeq) return
        handleError(error, {
          context: 'usePlans.fetchPlans',
          customMessage: MESSAGES.ERRORS.PLAN_FETCH_FAILED
        })
        plans.value = []
        cacheMeta.value = null
      } finally {
        if (inFlightPlansMap.get(key) === promise) {
          inFlightPlansMap.delete(key)
        }
        if (generation === plansGeneration && seq === latestPlansSeq) {
          isLoading.value = false
        }
      }
    })()

    inFlightPlansMap.set(key, promise)
    return promise
  }

  const getPlan = async (id: string) => {
    const existing = inFlightSinglePlanMap.get(id)
    if (existing) return existing

    const generation = plansGeneration
    const promise = (async () => {
      try {
        const { data } = await apiFetch<ApiPlan>(`/membership-plans/${id}`)
        return data ? normalizeApiPlan(data) : null
      } catch (error) {
        handleError(error, {
          context: 'usePlans.getPlan',
          customMessage: apiErrorMessage(error, MESSAGES.ERRORS.PLAN_FETCH_FAILED)
        })
        return null
      } finally {
        if (generation === plansGeneration) inFlightSinglePlanMap.delete(id)
      }
    })()

    inFlightSinglePlanMap.set(id, promise)
    return promise
  }

  /** Returns the created plan, or null after showing the backend's reason */
  const createPlan = async (input: PlanInput): Promise<Plan | null> => {
    try {
      const { data } = await apiFetch<ApiPlan>('/membership-plans', { method: 'POST', body: input })
      if (!data) throw new Error(MESSAGES.ERRORS.PLAN_CREATE_FAILED)
      invalidatePlanReads()
      return normalizeApiPlan(data)
    } catch (error) {
      handleError(error, {
        context: 'usePlans.createPlan',
        customMessage: apiErrorMessage(error, MESSAGES.ERRORS.PLAN_CREATE_FAILED)
      })
      return null
    }
  }

  /** PATCH only changes the fields sent. Returns the updated plan, or null after showing why. */
  const updatePlan = async (id: string, patch: Partial<PlanInput>): Promise<Plan | null> => {
    try {
      const { data } = await apiFetch<ApiPlan>(`/membership-plans/${id}`, { method: 'PATCH', body: patch })
      if (!data) throw new Error(MESSAGES.ERRORS.PLAN_UPDATE_FAILED)
      invalidatePlanReads()
      return normalizeApiPlan(data)
    } catch (error) {
      handleError(error, {
        context: 'usePlans.updatePlan',
        customMessage: apiErrorMessage(error, MESSAGES.ERRORS.PLAN_UPDATE_FAILED)
      })
      return null
    }
  }

  /** DELETE /membership-plans/:id deactivates the plan (isActive=false). Returns false after showing why. */
  const deletePlan = async (id: string): Promise<boolean> => {
    try {
      await apiFetch(`/membership-plans/${id}`, { method: 'DELETE' })
      invalidatePlanReads()
      return true
    } catch (error) {
      handleError(error, {
        context: 'usePlans.deletePlan',
        customMessage: apiErrorMessage(error, MESSAGES.ERRORS.PLAN_DELETE_FAILED)
      })
      return false
    }
  }

  return {
    plans,
    isLoading,
    fetchPlans,
    getPlan,
    createPlan,
    updatePlan,
    deletePlan
  }
}
