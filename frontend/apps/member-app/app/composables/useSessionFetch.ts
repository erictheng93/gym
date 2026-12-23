import { createSessionFetch } from '@shared/utils/sessionFetch'
import { dropPushSubscription } from '@shared/composables/useWebPush'

export function useSessionFetch() {
  const tokens = useAuthTokens()
  const app = useNuxtApp()
  return createSessionFetch('X-Member-Token', tokens, () => app.runWithContext(async () => {
    const { clearQueue, clearCache } = useOfflineSync()
    tokens.clearTokens()
    clearNuxtState()
    await Promise.all([clearQueue(), clearCache(), dropPushSubscription()])
    app.runWithContext(() => reloadNuxtApp({ path: '/login', force: true }))
  }))
}
