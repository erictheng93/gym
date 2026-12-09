import { getErrorStatus } from '@shared/composables/useOfflineSyncCore'

export function loadErrorMessage(error: unknown, detail = false) {
  if (detail && getErrorStatus(error) === 404) return ''
  return typeof navigator !== 'undefined' && navigator.onLine === false
    ? '目前離線，請連線後重新載入。' : '資料載入失敗，請重試。'
}
