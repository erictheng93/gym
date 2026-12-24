import { getErrorStatus } from '@shared/composables/useOfflineSyncCore'

export function loadErrorMessage(error: unknown, detail = false) {
  if (detail && getErrorStatus(error) === 404) return ''
  return typeof navigator !== 'undefined' && navigator.onLine === false
    ? '目前離線，請連線後重新載入。' : '資料載入失敗，請重試。'
}

/** Most routes send `error`; coach-auth sends `message`. */
export function actionErrorMessage(error: unknown, fallback: string) {
  const data = (error as { data?: { error?: string; message?: string } } | null)?.data
  return data?.error || data?.message || fallback
}
