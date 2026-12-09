import { useFetch as useSharedFetch } from '@gym-nexus/shared/composables/useFetch'
import { useAuthV2 } from '../useAuthV2'

export { ApiError } from '@gym-nexus/shared/composables/useFetch'
export type { ApiResponse, FetchClient, FetchOptions } from '@gym-nexus/shared/composables/useFetch'

export function useFetch() {
  const app = typeof window === 'undefined' ? undefined : tryUseNuxtApp()
  return useSharedFetch(async () => {
    await app?.runWithContext(() => useAuthV2().expireSession())
  })
}
