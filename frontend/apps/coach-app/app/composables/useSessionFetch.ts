import { createSessionFetch } from '@shared/utils/sessionFetch'
import { dropPushSubscription } from '@shared/composables/useWebPush'

export function useSessionFetch() {
  const tokens = useCoachTokens()
  const app = useNuxtApp()
  return createSessionFetch('X-Coach-Token', tokens, () => app.runWithContext(async () => {
    const { clearQueue, clearCache } = useOfflineSync()
    tokens.clearTokens()
    clearNuxtState()
    await Promise.all([clearQueue(), clearCache(), dropPushSubscription()])
    app.runWithContext(() => reloadNuxtApp({ path: '/login', force: true }))
  }))
}
