/**
 * useOfflineSync composable (coach-app)
 * Thin wrapper over shared createOfflineSync with coach-specific queue helpers
 */
import { createOfflineSync } from '@shared/composables/useOfflineSyncCore'
import { tokenSubject } from '@shared/utils/sessionFetch'

const useOfflineSyncCore = createOfflineSync({
  getFetch: () => useSessionFetch(),
  dbName: 'gym-nexus-coach',
  stateKeyPrefix: 'coach_offline_sync_',
  getAuthHeaders: () => useCoachTokens().getAuthHeader(),
  getOwner: () => {
    const { refreshToken, accessToken } = useCoachTokens()
    return tokenSubject(refreshToken.value) ?? tokenSubject(accessToken.value)
  },
})

export const useOfflineSync = () => {
  const core = useOfflineSyncCore()
  const apiUrl = useRuntimeConfig().public.apiBaseUrl

  const queueMarkAttendance = async (
    bookingId: string,
    data: { attended: boolean; reason?: string; notes?: string; class_record?: Record<string, unknown> },
    key?: string,
    memberName?: string
  ): Promise<string> => {
    return core.queueRequest({
      headers: key ? { 'Idempotency-Key': key } : undefined,
      url: `${apiUrl}/api/coach/classes/${bookingId}/attendance`,
      method: 'POST',
      body: data,
      maxRetries: 3,
      type: 'attendance',
      optimisticId: bookingId,
      // A refused roll call is shown later by this text alone, so it must say whose it was.
      description: (memberName ? memberName + '：' : '') + (data.attended ? '標記出席' : '標記未到'),
    }, true)
  }

  const queueCancelClass = async (
    sessionId: string,
    reason: string,
    key?: string
  ): Promise<string> => {
    return core.queueRequest({
      headers: key ? { 'Idempotency-Key': key } : undefined,
      url: `${apiUrl}/api/coach/classes/${sessionId}/cancel`,
      method: 'POST',
      body: { reason },
      maxRetries: 3,
      type: 'cancel_class',
      optimisticId: sessionId,
      description: '取消課程',
    })
  }

  return {
    ...core,
    queueMarkAttendance,
    queueCancelClass,
  }
}
