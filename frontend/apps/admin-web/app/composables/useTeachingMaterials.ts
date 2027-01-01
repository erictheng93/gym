/**
 * useTeachingMaterials - 公用教材 composable（決策 22）
 *
 * Wire format of backend/src/routes/teaching-materials.ts: snake_case rows shared with the
 * coach API. Only public materials are reachable here; coach-private ones never are.
 */

import { useFetch } from '~/composables/core/useFetch'
import { useErrorHandler } from '~/composables/core/useErrorHandler'
import { apiErrorMessage } from '~/utils/api-error'

export type MaterialType = 'EXERCISE' | 'VIDEO' | 'DOCUMENT' | 'TEMPLATE'

export interface TeachingMaterial {
  id: string
  type: MaterialType
  category: string
  name: string
  description: string | null
  video_url: string | null
  thumbnail_url: string | null
  muscle_groups: string[] | null
  equipment: string[] | null
  difficulty: string | null
  instructions: string[] | null
  tips: string[] | null
  common_mistakes: string[] | null
  is_public: boolean
  created_at: string | null
  updated_at: string | null
}

/** Body of POST /api/teaching-materials (createMaterialSchema) */
export interface TeachingMaterialInput {
  type: MaterialType
  category: string
  name: string
  description?: string
  video_url?: string
  difficulty?: string
  muscle_groups?: string[]
  equipment?: string[]
  instructions?: string[]
  tips?: string[]
  common_mistakes?: string[]
}

export const MATERIAL_TYPE_LABELS: Record<MaterialType, string> = {
  EXERCISE: '動作',
  VIDEO: '影片',
  DOCUMENT: '文件',
  TEMPLATE: '範本'
}

export const DIFFICULTY_LABELS: Record<string, string> = {
  BEGINNER: '初階',
  INTERMEDIATE: '中階',
  ADVANCED: '進階'
}

export const useTeachingMaterials = () => {
  const { apiFetch } = useFetch()
  const { handleError } = useErrorHandler()

  const materials = useState<TeachingMaterial[]>('teaching_materials', () => [])
  const isLoading = useState('teaching_materials_loading', () => false)

  /** Each action shows the backend's reason itself and resolves null / false on failure. */
  const run = async <T>(context: string, fallback: string, action: () => Promise<T>): Promise<T | null> => {
    try {
      return await action()
    } catch (error) {
      handleError(error, { context: `useTeachingMaterials.${context}`, customMessage: apiErrorMessage(error, fallback) })
      return null
    }
  }

  const fetchMaterials = async () => {
    isLoading.value = true
    const data = await run('fetchMaterials', '取得教材列表失敗', async () =>
      (await apiFetch<TeachingMaterial[]>('/teaching-materials')).data ?? [])
    if (data) materials.value = data
    isLoading.value = false
  }

  const getMaterial = (id: string) => run('getMaterial', '取得教材失敗', async () =>
    (await apiFetch<TeachingMaterial>(`/teaching-materials/${id}`)).data ?? null)

  const createMaterial = (input: TeachingMaterialInput) => run('createMaterial', '建立教材失敗', async () =>
    (await apiFetch<{ id: string }>('/teaching-materials', { method: 'POST', body: input })).data ?? null)

  const updateMaterial = async (id: string, input: Partial<Omit<TeachingMaterialInput, 'type' | 'video_url'>> & { video_url?: string | null }) =>
    (await run('updateMaterial', '更新教材失敗', () =>
      apiFetch(`/teaching-materials/${id}`, { method: 'PATCH', body: input }))) !== null

  const deleteMaterial = async (id: string) => {
    const deleted = (await run('deleteMaterial', '刪除教材失敗', () =>
      apiFetch(`/teaching-materials/${id}`, { method: 'DELETE' }))) !== null
    if (deleted) materials.value = materials.value.filter(m => m.id !== id)
    return deleted
  }

  return { materials, isLoading, fetchMaterials, getMaterial, createMaterial, updateMaterial, deleteMaterial }
}

export default useTeachingMaterials
