/**
 * useLessonPlans - Lesson Plans Management Composable
 *
 * Handles creating, editing, and managing lesson plans.
 */

import type { LessonPlan, Exercise } from '../types/coach'
import { actionErrorMessage, loadErrorMessage } from '../utils/loadError'
import { deduplicateRequest } from '../utils/debounce'

interface LessonPlansResponse {
  success: boolean
  data: LessonPlan[]
  meta: {
    total: number
    limit: number
    offset: number
  }
}

interface TemplatesResponse {
  success: boolean
  data: LessonPlan[]
  categories: string[]
  meta?: {
    total: number
    limit: number
    offset: number
  }
}

interface LessonPlanResponse {
  success: boolean
  data: LessonPlan
}

export const useLessonPlans = () => {
  const sessionFetch = useSessionFetch()
  const config = useRuntimeConfig()
  const apiUrl = config.public.apiBaseUrl
  const { getAuthHeader } = useCoachAuth()

  const plans = ref<LessonPlan[]>([])
  const templates = ref<LessonPlan[]>([])
  const categories = ref<string[]>([])
  const loading = ref(false)
  const templatesLoading = ref(false)
  const listError = ref('')
  const templatesError = ref('')
  const detailError = ref('')
  const total = ref(0)
  const templatesTotal = ref(0)

  let fetchPlansSeq = 0
  let fetchTemplatesSeq = 0

  /**
   * Fetch lesson plans
   */
  const fetchPlans = async (params?: {
    is_template?: boolean
    category?: string
    difficulty?: string
    search?: string
    limit?: number
    offset?: number
  }): Promise<void> => {
    const seq = ++fetchPlansSeq
    listError.value = ''
    loading.value = true
    const dedupKey = `coach:lesson-plans:${JSON.stringify(params || {})}`
    try {
      const response = await deduplicateRequest(dedupKey, () =>
        sessionFetch<LessonPlansResponse>(`${apiUrl}/api/coach/lesson-plans`, {
          headers: getAuthHeader(),
          query: params,
        })
      )

      if (seq !== fetchPlansSeq) return

      if (response.success) {
        plans.value = params?.offset && params.offset > 0
          ? [...plans.value, ...response.data]
          : response.data
        total.value = response.meta.total
      }
    } catch (error) {
      if (seq !== fetchPlansSeq) return
      console.error('Failed to fetch lesson plans:', error)
      listError.value = loadErrorMessage(error)
    } finally {
      if (seq === fetchPlansSeq) loading.value = false
    }
  }

  /** Tops the list up after a removal, behind the rows: no spinner and no error screen. */
  const refillPlans = async (params: { is_template?: boolean; search?: string; limit: number; offset: number }): Promise<void> => {
    const seq = fetchPlansSeq
    try {
      const response = await sessionFetch<LessonPlansResponse>(`${apiUrl}/api/coach/lesson-plans`, {
        headers: getAuthHeader(),
        query: params,
      })
      if (seq !== fetchPlansSeq || !response.success) return
      plans.value = [...plans.value, ...response.data.filter(row => !plans.value.some(plan => plan.id === row.id))]
      total.value = response.meta.total
    } catch (error) {
      console.error('Failed to refill lesson plans:', error)
    }
  }

  /**
   * Fetch templates
   */
  const fetchTemplates = async (params?: {
    category?: string
    difficulty?: string
    limit?: number
    offset?: number
  }): Promise<void> => {
    const seq = ++fetchTemplatesSeq
    templatesError.value = ''
    templatesLoading.value = true
    const dedupKey = `coach:lesson-plan-templates:${JSON.stringify(params || {})}`
    try {
      const response = await deduplicateRequest(dedupKey, () =>
        sessionFetch<TemplatesResponse>(`${apiUrl}/api/coach/lesson-plans/templates`, {
          headers: getAuthHeader(),
          query: params,
        })
      )

      if (seq !== fetchTemplatesSeq) return

      if (response.success) {
        templates.value = params?.offset && params.offset > 0
          ? [...templates.value, ...response.data]
          : response.data
        categories.value = response.categories || []
        templatesTotal.value = response.meta?.total ?? templates.value.length
      }
    } catch (error) {
      if (seq !== fetchTemplatesSeq) return
      console.error('Failed to fetch templates:', error)
      templatesError.value = loadErrorMessage(error)
    } finally {
      if (seq === fetchTemplatesSeq) templatesLoading.value = false
    }
  }

  /**
   * Get lesson plan details
   */
  const getPlan = async (id: string): Promise<LessonPlan | null> => {
    detailError.value = ''
    return deduplicateRequest(`coach:lesson-plan:${id}`, async () => {
      try {
        const response = await sessionFetch<LessonPlanResponse>(
          `${apiUrl}/api/coach/lesson-plans/${id}`,
          {
            headers: getAuthHeader(),
          }
        )

        return response.success ? response.data : null
      } catch (error) {
        console.error('Failed to fetch lesson plan:', error)
        detailError.value = loadErrorMessage(error, true)
        return null
      }
    })
  }

  /**
   * Create lesson plan
   */
  const createPlan = async (data: {
    title: string
    objectives?: string[]
    warmup_exercises?: Exercise[]
    main_exercises?: Exercise[]
    cooldown_exercises?: Exercise[]
    notes?: string
    is_template?: boolean
    template_category?: string
    difficulty?: string
    duration_minutes?: number
    session_id?: string
  }): Promise<{ success: boolean; message?: string; data?: { id: string } }> => {
    try {
      const response = await sessionFetch<{
        success: boolean
        message: string
        data: { id: string; title: string }
      }>(`${apiUrl}/api/coach/lesson-plans`, {
        method: 'POST',
        headers: getAuthHeader(),
        body: data,
      })

      return response
    } catch (error: unknown) {
      const message = actionErrorMessage(error, '建立教案失敗')
      return { success: false, message }
    }
  }

  /**
   * Update lesson plan
   */
  const updatePlan = async (
    id: string,
    data: Partial<{
      title: string
      objectives: string[]
      warmup_exercises: Exercise[]
      main_exercises: Exercise[]
      cooldown_exercises: Exercise[]
      notes: string | null
      is_template: boolean
      template_category: string | null
      difficulty: string | null
      duration_minutes: number
      session_id: string
    }>
  ): Promise<{ success: boolean; message?: string }> => {
    try {
      const response = await sessionFetch<{
        success: boolean
        message: string
      }>(`${apiUrl}/api/coach/lesson-plans/${id}`, {
        method: 'PATCH',
        headers: getAuthHeader(),
        body: data,
      })

      return response
    } catch (error: unknown) {
      const message = actionErrorMessage(error, '更新教案失敗')
      return { success: false, message }
    }
  }

  /**
   * Delete lesson plan
   */
  const deletePlan = async (id: string): Promise<{ success: boolean; message?: string }> => {
    try {
      const response = await sessionFetch<{
        success: boolean
        message: string
      }>(`${apiUrl}/api/coach/lesson-plans/${id}`, {
        method: 'DELETE',
        headers: getAuthHeader(),
      })

      return response
    } catch (error: unknown) {
      const message = actionErrorMessage(error, '刪除教案失敗')
      return { success: false, message }
    }
  }

  /**
   * Copy a template to create a new plan
   */
  const copyPlan = async (
    id: string,
    data?: {
      title?: string
      session_id?: string
    }
  ): Promise<{ success: boolean; message?: string; data?: { id: string } }> => {
    try {
      const response = await sessionFetch<{
        success: boolean
        message: string
        data: { id: string; title: string }
      }>(`${apiUrl}/api/coach/lesson-plans/${id}/copy`, {
        method: 'POST',
        headers: getAuthHeader(),
        body: data || {},
      })

      return response
    } catch (error: unknown) {
      const message = actionErrorMessage(error, '複製教案失敗')
      return { success: false, message }
    }
  }

  return {
    // State
    plans,
    templates,
    categories,
    loading,
    templatesLoading,
    listError,
    templatesError,
    detailError,
    total,
    templatesTotal,

    // Actions
    fetchPlans,
    refillPlans,
    fetchTemplates,
    getPlan,
    createPlan,
    updatePlan,
    deletePlan,
    copyPlan,
  }
}
