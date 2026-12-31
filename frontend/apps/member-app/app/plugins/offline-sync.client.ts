/**
 * Offline Sync Plugin
 * Initializes online/offline detection and background sync capabilities
 */

export default defineNuxtPlugin(() => {
  const { setupListeners, syncPendingRequests, hasPendingRequests, loadPendingCount } = useOfflineSync()

  // Set up online/offline listeners
  setupListeners()

  // Work kept through a session expiry goes out once its owner is signed in again
  const account = useAuthSession().member
  watch(() => account.value?.id, id => { if (id) loadPendingCount() })

  // Sync on visibility change (when user returns to the app)
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && hasPendingRequests.value) {
        syncPendingRequests()
      }
    })
  }
})
