import { createSessionFetch } from '@shared/utils/sessionFetch'
import { dropPushSubscription } from '@shared/composables/useWebPush'

export function useSessionFetch() {
  const tokens = useAuthTokens()
  const app = useNuxtApp()
  return createSessionFetch('X-Member-Token', tokens, () => app.runWithContext(async () => {
    const { suspendSync, clearCache } = useOfflineSync()
    suspendSync() // the queue stays: this account's unsent work goes out after it signs in again
    tokens.clearTokens()
    clearNuxtState()
    await Promise.all([clearCache(), dropPushSubscription()])
    app.runWithContext(() => reloadNuxtApp({ path: '/login', force: true }))
  }))
}
