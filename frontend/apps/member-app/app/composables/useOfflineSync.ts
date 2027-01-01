/**
 * useOfflineSync composable (member-app)
 * Thin wrapper over shared createOfflineSync with member-specific queue helpers
 */
import { createOfflineSync } from '@shared/composables/useOfflineSyncCore'
import { tokenSubject } from '@shared/utils/sessionFetch'

const useOfflineSyncCore = createOfflineSync({
  getFetch: () => useSessionFetch(),
  dbName: 'gym-nexus-member',
  stateKeyPrefix: 'offline_sync_',
  getAuthHeaders: () => useAuthTokens().getAuthHeader(),
  getOwner: () => {
    const { refreshToken, accessToken } = useAuthTokens()
    return tokenSubject(refreshToken.value) ?? tokenSubject(accessToken.value)
  },
})

export const useOfflineSync = () => {
  const core = useOfflineSyncCore()
  const apiUrl = useRuntimeConfig().public.apiBaseUrl

  const queueCancelBooking = async (bookingId: string, key?: string): Promise<string> => {
    return core.queueRequest({
      headers: key ? { 'Idempotency-Key': key } : undefined,
      url: `${apiUrl}/api/member/bookings/${bookingId}`,
      method: 'DELETE',
      maxRetries: 3,
      type: 'booking',
      optimisticId: bookingId,
    })
  }

  const queueSubmitReview = async (
    payload: { booking_id: string; rating: number; comment?: string }, key?: string
  ): Promise<string> => {
    return core.queueRequest({
      headers: key ? { 'Idempotency-Key': key } : undefined,
      url: `${apiUrl}/api/member/reviews`,
      method: 'POST',
      body: { bookingId: payload.booking_id, rating: payload.rating, comment: payload.comment },
      maxRetries: 3,
      type: 'review',
      optimisticId: payload.booking_id,
    })
  }

  const queueCreateWorkout = async (
    payload: Record<string, unknown>, idempotencyKey?: string
  ): Promise<string> => {
    return core.queueRequest({
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      url: `${apiUrl}/api/member/workouts`,
      method: 'POST',
      body: JSON.parse(JSON.stringify(payload)),
      maxRetries: 5,
      type: 'workout',
    })
  }

  const queueUpdateWorkout = async (
    workoutId: string,
    payload: Record<string, unknown>
  ): Promise<string> => {
    return core.queueRequest({
      url: `${apiUrl}/api/member/workouts/${workoutId}`,
      method: 'PUT',
      body: JSON.parse(JSON.stringify(payload)),
      maxRetries: 5,
      type: 'workout',
      optimisticId: workoutId,
    })
  }

  const queueDeleteWorkout = async (workoutId: string): Promise<string> => {
    return core.queueRequest({
      url: `${apiUrl}/api/member/workouts/${workoutId}`,
      method: 'DELETE',
      maxRetries: 3,
      type: 'workout',
      optimisticId: workoutId,
    })
  }

  return {
    ...core,
    queueCancelBooking,
    queueSubmitReview,
    queueCreateWorkout,
    queueUpdateWorkout,
    queueDeleteWorkout,
  }
}
