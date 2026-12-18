import { createSessionFetch } from '@shared/utils/sessionFetch'

export function useSessionFetch() {
  const tokens = useCoachTokens()
  const app = useNuxtApp()
  return createSessionFetch('X-Coach-Token', tokens, () => app.runWithContext(async () => {
    const { clearQueue, clearCache } = useOfflineSync()
    tokens.clearTokens()
    clearNuxtState()
    await Promise.all([clearQueue(), clearCache()])
    app.runWithContext(() => reloadNuxtApp({ path: '/login', force: true }))
  }))
}
