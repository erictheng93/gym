/**
 * useTeachingMaterials - Teaching Materials Library Composable
 *
 * Handles fetching and managing teaching materials (exercises, videos, templates).
 */

import type { TeachingMaterial } from '../types/coach'
import { loadErrorMessage } from '../utils/loadError'
import { deduplicateRequest } from '../utils/debounce'

interface MaterialsResponse {
  success: boolean
  data: TeachingMaterial[]
  meta: {
    total: number
    limit: number
    offset: number
  }
}

interface CategoriesResponse {
  success: boolean
  data: Record<string, Array<{ category: string; count: number }>>
}

interface MaterialDetailResponse {
  success: boolean
  data: TeachingMaterial & {
    related: Array<{
      id: string
      type: string
      name: string
      category: string
      difficulty?: string
      muscle_groups?: string[]
    }>
  }
}

export const useTeachingMaterials = () => {
  const sessionFetch = useSessionFetch()
  const config = useRuntimeConfig()
  const apiUrl = config.public.apiBaseUrl
  const { getAuthHeader } = useCoachAuth()

  const materials = ref<TeachingMaterial[]>([])
  const loading = ref(false)
  const listError = ref('')
  const detailError = ref('')
  const total = ref(0)
  const categoriesByType = ref<Record<string, Array<{ category: string; count: number }>>>({})
  const muscleGroups = ref<string[]>([])
  const equipment = ref<string[]>([])

  /**
   * Fetch teaching materials
   */
  const fetchMaterials = async (params?: {
    type?: string
    category?: string
    difficulty?: string
    muscle_groups?: string
    equipment?: string
    search?: string
    limit?: number
    offset?: number
  }): Promise<void> => {
    listError.value = ''
    loading.value = true
    const dedupKey = `coach:teaching-materials:${JSON.stringify(params || {})}`
    try {
      await deduplicateRequest(dedupKey, async () => {
        const response = await sessionFetch<MaterialsResponse>(`${apiUrl}/api/coach/teaching-materials`, {
          headers: getAuthHeader(),
          query: params,
        })

        if (response.success) {
          materials.value = response.data
          total.value = response.meta.total
        }
      })
    } catch (error) {
      console.error('Failed to fetch materials:', error)
      listError.value = loadErrorMessage(error)
    } finally {
      loading.value = false
    }
  }

  /**
   * Fetch categories grouped by type
   */
  const fetchCategories = async (): Promise<void> => {
    return deduplicateRequest('coach:material-categories', async () => {
      try {
        const response = await sessionFetch<CategoriesResponse>(
          `${apiUrl}/api/coach/teaching-materials/categories`,
          {
            headers: getAuthHeader(),
          }
        )

        if (response.success) {
          categoriesByType.value = response.data
        }
      } catch (error) {
        console.error('Failed to fetch categories:', error)
      }
    })
  }

  /**
   * Fetch muscle groups
   */
  const fetchMuscleGroups = async (): Promise<void> => {
    return deduplicateRequest('coach:muscle-groups', async () => {
      try {
        const response = await sessionFetch<{ success: boolean; data: string[] }>(
          `${apiUrl}/api/coach/teaching-materials/muscle-groups`,
          {
            headers: getAuthHeader(),
          }
        )

        if (response.success) {
          muscleGroups.value = response.data
        }
      } catch (error) {
        console.error('Failed to fetch muscle groups:', error)
      }
    })
  }

  /**
   * Fetch equipment types
   */
  const fetchEquipment = async (): Promise<void> => {
    return deduplicateRequest('coach:equipment-types', async () => {
      try {
        const response = await sessionFetch<{ success: boolean; data: string[] }>(
          `${apiUrl}/api/coach/teaching-materials/equipment`,
          {
            headers: getAuthHeader(),
          }
        )

        if (response.success) {
          equipment.value = response.data
        }
      } catch (error) {
        console.error('Failed to fetch equipment:', error)
      }
    })
  }

  /**
   * Search materials
   */
  const searchMaterials = async (params: {
    q?: string
    muscle_groups?: string
    equipment?: string
    difficulty?: string
    types?: string
    limit?: number
  }): Promise<TeachingMaterial[]> => {
    const dedupKey = `coach:teaching-materials:search:${JSON.stringify(params || {})}`
    return deduplicateRequest(dedupKey, async () => {
      try {
        const response = await sessionFetch<{ success: boolean; data: TeachingMaterial[] }>(
          `${apiUrl}/api/coach/teaching-materials/search`,
          {
            headers: getAuthHeader(),
            query: params,
          }
        )

        return response.success ? response.data : []
      } catch (error) {
        console.error('Failed to search materials:', error)
        return []
      }
    })
  }

  /**
   * Get material details
   */
  const getMaterial = async (id: string): Promise<MaterialDetailResponse['data'] | null> => {
    detailError.value = ''
    return deduplicateRequest(`coach:teaching-material:${id}`, async () => {
      try {
        const response = await sessionFetch<MaterialDetailResponse>(
          `${apiUrl}/api/coach/teaching-materials/${id}`,
          {
            headers: getAuthHeader(),
          }
        )

        return response.success ? response.data : null
      } catch (error) {
        console.error('Failed to fetch material:', error)
        detailError.value = loadErrorMessage(error, true)
        return null
      }
    })
  }

  /**
   * Create teaching material
   */
  const createMaterial = async (data: {
    type: string
    category?: string
    name: string
    description?: string
    file_id?: string
    video_url?: string
    muscle_groups?: string[]
    equipment?: string[]
    difficulty?: string
    template_content?: Record<string, unknown>
  }): Promise<{ success: boolean; message?: string; data?: { id: string } }> => {
    try {
      const response = await sessionFetch<{
        success: boolean
        message: string
        data: { id: string; type: string; name: string }
      }>(`${apiUrl}/api/coach/teaching-materials`, {
        method: 'POST',
        headers: getAuthHeader(),
        body: data,
      })

      return response
    } catch (error: unknown) {
      const message = (error as { data?: { message?: string } })?.data?.message || '建立教學資源失敗'
      return { success: false, message }
    }
  }

  /**
   * Update teaching material
   */
  const updateMaterial = async (
    id: string,
    data: Partial<{
      category: string
      name: string
      description: string
      file_id: string
      video_url: string
      thumbnail_url: string | null
      muscle_groups: string[]
      equipment: string[]
      difficulty: string
      instructions: string[]
      tips: string[]
      common_mistakes: string[]
      template_content: Record<string, unknown>
      is_active: boolean
    }>
  ): Promise<{ success: boolean; message?: string }> => {
    try {
      const response = await sessionFetch<{
        success: boolean
        message: string
      }>(`${apiUrl}/api/coach/teaching-materials/${id}`, {
        method: 'PATCH',
        headers: getAuthHeader(),
        body: data,
      })

      return response
    } catch (error: unknown) {
      const message = (error as { data?: { message?: string } })?.data?.message || '更新教學資源失敗'
      return { success: false, message }
    }
  }

  /**
   * Delete teaching material (soft delete)
   */
  const deleteMaterial = async (id: string): Promise<{ success: boolean; message?: string }> => {
    try {
      const response = await sessionFetch<{
        success: boolean
        message: string
      }>(`${apiUrl}/api/coach/teaching-materials/${id}`, {
        method: 'DELETE',
        headers: getAuthHeader(),
      })

      return response
    } catch (error: unknown) {
      const message = (error as { data?: { message?: string } })?.data?.message || '刪除教學資源失敗'
      return { success: false, message }
    }
  }

  return {
    // State
    materials,
    loading,
    listError,
    detailError,
    total,
    categoriesByType,
    muscleGroups,
    equipment,

    // Actions
    fetchMaterials,
    fetchCategories,
    fetchMuscleGroups,
    fetchEquipment,
    searchMaterials,
    getMaterial,
    createMaterial,
    updateMaterial,
    deleteMaterial,
  }
}
