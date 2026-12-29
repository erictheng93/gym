import { useFetch } from '~/composables/core/useFetch'
import { useErrorHandler } from '~/composables/core/useErrorHandler'
import { apiErrorMessage } from '~/utils/api-error'

export interface BranchMemberships {
  mainBranch: { id: string; name: string }
  branches: { branchId: string; name: string; canTeach?: boolean }[]
}

export function useBranchRequest<T extends BranchMemberships>(resource: 'employees' | 'members') {
  const { apiFetch } = useFetch()
  const { handleError } = useErrorHandler()
  return async (id: string, body?: Record<string, unknown>): Promise<T | null> => {
    const message = body ? '無法更新其他分店' : '無法載入其他分店'
    try {
      const { data } = await apiFetch<T>(`/${resource}/${id}/branches`, body ? { method: 'PUT', body } : {})
      if (!data) throw new Error(message)
      return data
    } catch (error) {
      handleError(error, { context: `${resource}.branches`, customMessage: apiErrorMessage(error, message) })
      return null
    }
  }
}

export const BRANCH_SAVE_ERROR = '基本資料已儲存，但其他分店未更新，請再試一次'

export function useOtherBranches<T extends BranchMemberships>(load: (id: string) => Promise<T | null>) {
  const original = shallowRef<T | null>(null)
  const teachable = ref<string[]>([])
  const selected = ref<string[]>([])
  const { user } = useAuth()
  const canEdit = computed(() => user.value?.role === 'admin')

  async function loadBranches(id: string) {
    if (!canEdit.value) return
    const result = await load(id)
    original.value = result
    teachable.value = result?.branches.filter(b => b.canTeach).map(b => b.branchId) ?? []
    selected.value = result?.branches.map(b => b.branchId) ?? []
  }

  function changedIds(mainId: string) {
    // A failed read must never become a request to clear the list.
    const saved: BranchMemberships | null = original.value
    if (!canEdit.value || !saved) return null
    const ids = selected.value.filter(id => id !== mainId)
    if (ids.length === saved.branches.length && saved.branches.every(b =>
      ids.includes(b.branchId) && !!b.canTeach === teachable.value.includes(b.branchId)
    )) return null
    return ids
  }

  return { canEdit, original, selected, teachable, loadBranches, changedIds }
}
