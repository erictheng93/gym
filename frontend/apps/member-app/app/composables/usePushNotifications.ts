import type { PushNotificationPreferences } from '../types/notification'
import { useWebPush } from '@shared/composables/useWebPush'

export const usePushNotifications = () => {
  const sessionFetch = useSessionFetch()
  const apiUrl = useRuntimeConfig().public.apiBaseUrl
  const auth = useMemberAuth()
  const { getAuthHeader } = auth
  const push = useWebPush(apiUrl, 'member', sessionFetch, auth)
  const { subscription } = push
  const preferences = useState<PushNotificationPreferences>('push_preferences', () => ({
    notify_booking_reminder: true,
    notify_contract_expiry: true,
    notify_class_cancelled: true,
    notify_promotions: true,
  }))

  /**
   * Update notification preferences
   */
  const updatePreferences = async (newPreferences: Partial<PushNotificationPreferences>): Promise<boolean> => {
    if (!subscription.value) {
      // Just update local state
      preferences.value = { ...preferences.value, ...newPreferences }
      return true
    }

    try {
      const response = await sessionFetch<{ success: boolean }>(
        `${apiUrl}/api/member/push/preferences`,
        {
          method: 'PATCH',
          headers: getAuthHeader(),
          body: {
            notifyBookingReminder: newPreferences.notify_booking_reminder,
            notifyClassCancelled: newPreferences.notify_class_cancelled,
            notifyContractExpiry: newPreferences.notify_contract_expiry,
          },
        }
      )

      if (response.success) {
        preferences.value = { ...preferences.value, ...newPreferences }
        return true
      }

      return false
    } catch {
      return false
    }
  }

  return { ...push, preferences, updatePreferences }
}
