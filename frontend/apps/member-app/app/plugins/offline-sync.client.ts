/**
 * Offline Sync Plugin
 * Initializes online/offline detection and background sync capabilities
 */

export default defineNuxtPlugin(() => {
  const { setupListeners, syncPendingRequests, hasPendingRequests } = useOfflineSync()

  // Set up online/offline listeners
  setupListeners()

  // Sync on visibility change (when user returns to the app)
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && hasPendingRequests.value) {
        syncPendingRequests()
      }
    })
  }
})
