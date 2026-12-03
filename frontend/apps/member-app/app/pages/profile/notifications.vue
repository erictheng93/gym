<script lang="ts">
const notificationDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

const NOTIFICATION_STATUS_LABEL_MAP: Record<string, string> = {
  sent: '已發送',
  delivered: '已送達',
  failed: '失敗',
  pending: '待發送',
}

const NOTIFICATION_STATUS_CLASS_MAP: Record<string, string> = {
  sent: 'badge-success',
  delivered: 'badge-success',
  failed: 'badge-error',
  pending: 'badge-warning',
}

// Channel icons
const channelIcons = {
  line: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 5.94 2 10.7c0 4.18 3.71 7.68 8.72 8.52.34.07.8.22.92.51.11.26.07.66.04.93l-.15.91c-.05.28-.22 1.08.95.59 1.17-.49 6.31-3.72 8.61-6.36C22.61 13.13 22 11.02 22 10.7 22 5.94 17.52 2 12 2z"/></svg>`,
  push: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>`,
  email: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>`,
  sms: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
}

// Notification type keys
type NotificationTypeKey =
  | 'notify_booking_confirmation'
  | 'notify_booking_reminder'
  | 'notify_booking_cancelled'
  | 'notify_contract_expiry'
  | 'notify_payment_confirmation'
  | 'notify_promotions'
  | 'notify_system'

// Notification types configuration
const notificationTypes: Array<{
  key: NotificationTypeKey
  label: string
  description: string
  icon: string
}> = [
  {
    key: 'notify_booking_confirmation',
    label: '預約確認',
    description: '預約課程成功時通知',
    icon: 'calendar-check',
  },
  {
    key: 'notify_booking_reminder',
    label: '課程提醒',
    description: '課程開始前 24 小時和 2 小時提醒',
    icon: 'clock',
  },
  {
    key: 'notify_booking_cancelled',
    label: '預約取消',
    description: '課程取消或您取消預約時通知',
    icon: 'calendar-x',
  },
  {
    key: 'notify_contract_expiry',
    label: '會籍到期提醒',
    description: '會籍到期前 7 天、3 天、1 天提醒',
    icon: 'alert-circle',
  },
  {
    key: 'notify_payment_confirmation',
    label: '付款確認',
    description: '付款成功時通知',
    icon: 'credit-card',
  },
  {
    key: 'notify_promotions',
    label: '優惠活動',
    description: '接收最新優惠和活動資訊',
    icon: 'gift',
  },
  {
    key: 'notify_system',
    label: '系統通知',
    description: '重要系統公告和維護通知',
    icon: 'info',
  },
]
</script>

<script setup lang="ts">
definePageMeta({
  middleware: 'auth'
})

const { addToast } = useToast()

// Push notifications composable (existing)
const {
  isSupported: pushSupported,
  isSubscribed: pushSubscribed,
  isLoading: pushLoading,
  canSubscribe: pushCanSubscribe,
  isDenied: pushDenied,
  subscribe: subscribePush,
  unsubscribe: unsubscribePush,
} = usePushNotifications()

// Multi-channel notification preferences (new)
const {
  preferences,
  availableChannels,
  channelDetails,
  history,
  isLoading,
  fetchPreferences,
  updatePreferences,
  togglePreference,
  fetchChannelDetails,
  fetchHistory,
  loadMoreHistory,
  hasMoreHistory,
  getChannelLabel,
  getNotificationTypeLabel,
} = useNotificationPreferences()

const isSaving = ref(false)
const activeTab = ref<'settings' | 'history'>('settings')

// Load data on mount
onMounted(async () => {
  await Promise.all([
    fetchPreferences(),
    fetchChannelDetails(),
  ])
})

// Handle push subscription
const handlePushSubscribe = async () => {
  const success = await subscribePush()
  if (success) {
    addToast({ message: '推播通知已開啟', type: 'success' })
    await fetchPreferences()
  } else {
    addToast({ message: '開啟推播通知失敗', type: 'error' })
  }
}

const handlePushUnsubscribe = async () => {
  if (confirm('確定要關閉推播通知嗎？')) {
    const success = await unsubscribePush()
    if (success) {
      addToast({ message: '推播通知已關閉', type: 'success' })
      await fetchPreferences()
    }
  }
}

// Handle channel toggle
const handleChannelToggle = async (channel: 'line' | 'push' | 'email' | 'sms') => {
  if (!preferences.value) return

  const key = `enable_${channel}` as keyof typeof preferences.value
  const newValue = !preferences.value[key]

  isSaving.value = true
  const success = await togglePreference(key, newValue)
  isSaving.value = false

  if (success) {
    addToast({
      message: `${getChannelLabel(channel)} 通知已${newValue ? '開啟' : '關閉'}`,
      type: 'success'
    })
  } else {
    addToast({ message: '更新失敗，請稍後再試', type: 'error' })
  }
}

// Handle notification type toggle
const handleTypeToggle = async (key: NotificationTypeKey) => {
  if (!preferences.value) return

  const newValue = !preferences.value[key]

  isSaving.value = true
  const toggleSuccess = await togglePreference(key, newValue)
  isSaving.value = false

  if (toggleSuccess) {
    addToast({ message: '設定已儲存', type: 'success' })
  } else {
    addToast({ message: '更新失敗，請稍後再試', type: 'error' })
  }
}

// Handle quiet hours toggle
const handleQuietHoursToggle = async () => {
  if (!preferences.value) return

  const newValue = !preferences.value.quiet_hours_enabled

  isSaving.value = true
  const success = await togglePreference('quiet_hours_enabled', newValue)
  isSaving.value = false

  if (success) {
    addToast({
      message: `勿擾時段已${newValue ? '開啟' : '關閉'}`,
      type: 'success'
    })
  }
}

// Handle quiet hours time update
const handleQuietHoursUpdate = async () => {
  if (!preferences.value) return

  isSaving.value = true
  const success = await updatePreferences({
    quiet_hours_start: preferences.value.quiet_hours_start,
    quiet_hours_end: preferences.value.quiet_hours_end,
  })
  isSaving.value = false

  if (success) {
    addToast({ message: '勿擾時段已更新', type: 'success' })
  }
}

// Handle SMS fallback toggle
const handleSmsFallbackToggle = async () => {
  if (!preferences.value) return

  isSaving.value = true
  const success = await togglePreference('sms_fallback_enabled', !preferences.value.sms_fallback_enabled)
  isSaving.value = false

  if (success) {
    addToast({ message: '備用簡訊設定已更新', type: 'success' })
  }
}

// Load history when tab switches
watch(activeTab, async (tab) => {
  if (tab === 'history' && history.value.length === 0) {
    await fetchHistory()
  }
})

// Format date for display
const formatDate = (dateStr: string) => {
  if (!dateStr) return '-'
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return '-'
  return notificationDateFormatter.format(d)
}

// Get status badge class
const getStatusClass = (status: string) => {
  return NOTIFICATION_STATUS_CLASS_MAP[status] || ''
}

// Get status label
const getStatusLabel = (status: string) => {
  return NOTIFICATION_STATUS_LABEL_MAP[status] || status
}
</script>

<template>
  <main class="page--mobile">
    <div class="topbar">
      <NuxtLink to="/profile" class="icon-btn back-btn" aria-label="返回個人資料">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M19 12H5M12 19l-7-7 7-7" />
        </svg>
      </NuxtLink>
    </div>
    <h1 class="ptitle">通知設定</h1>

    <div class="segmented tabs" role="group" aria-label="通知設定分頁">
      <button type="button" :class="{ active: activeTab === 'settings' }" :aria-pressed="activeTab === 'settings'" @click="activeTab = 'settings'">設定</button>
      <button type="button" :class="{ active: activeTab === 'history' }" :aria-pressed="activeTab === 'history'" @click="activeTab = 'history'">歷史紀錄</button>
    </div>

    <div v-if="isLoading && !preferences" class="loading-state">
      <div class="spinner"></div>
      <p>載入中...</p>
    </div>

    <div v-else-if="activeTab === 'settings'">
      <div class="sec">
        <h2>通知管道</h2>
        <p>選擇您希望接收通知的方式</p>
      </div>

      <div class="ch">
        <!-- LINE -->
        <section class="card chc">
          <div class="chc__head">
            <span class="chc__icon line" v-html="channelIcons.line"></span>
            <h3>LINE</h3>
          </div>
          <p v-if="channelDetails?.line.available" class="chc__status ok">
            已連結<span v-if="channelDetails.line.displayName"> ({{ channelDetails.line.displayName }})</span>
          </p>
          <p v-else class="chc__status">未連結</p>
          <div class="chc__foot">
            <button
              v-if="availableChannels.line"
              type="button"
              class="switch"
              role="switch"
              aria-label="LINE 通知"
              :aria-checked="!!preferences?.enable_line"
              :disabled="isSaving"
              @click="handleChannelToggle('line')"
            ></button>
            <NuxtLink v-else to="/profile/security" class="btn btn-tinted-gray">前往綁定</NuxtLink>
          </div>
        </section>

        <!-- Push -->
        <section class="card chc">
          <div class="chc__head">
            <span class="chc__icon push" v-html="channelIcons.push"></span>
            <h3>推播通知</h3>
          </div>
          <p v-if="pushDenied" class="chc__status bad">權限已封鎖</p>
          <p v-else-if="pushSubscribed" class="chc__status ok">已開啟</p>
          <p v-else-if="!pushSupported" class="chc__status">不支援</p>
          <p v-else class="chc__status">未開啟</p>
          <div class="chc__foot">
            <button
              v-if="pushCanSubscribe"
              type="button"
              class="btn btn-primary"
              :disabled="pushLoading"
              @click="handlePushSubscribe"
            >
              開啟
            </button>
            <button
              v-else-if="pushSubscribed"
              type="button"
              class="switch"
              role="switch"
              aria-label="推播通知"
              aria-checked="true"
              :disabled="pushLoading"
              @click="handlePushUnsubscribe"
            ></button>
            <span v-else-if="pushDenied" class="badge badge-error badge--dot">已封鎖</span>
          </div>
        </section>

        <!-- Email -->
        <section class="card chc">
          <div class="chc__head">
            <span class="chc__icon email" v-html="channelIcons.email"></span>
            <h3>Email</h3>
          </div>
          <p v-if="channelDetails?.email.available" class="chc__status ok">{{ channelDetails.email.address }}</p>
          <p v-else class="chc__status">未設定</p>
          <div class="chc__foot">
            <button
              v-if="availableChannels.email"
              type="button"
              class="switch"
              role="switch"
              aria-label="Email 通知"
              :aria-checked="!!preferences?.enable_email"
              :disabled="isSaving"
              @click="handleChannelToggle('email')"
            ></button>
            <NuxtLink v-else to="/profile" class="btn btn-tinted-gray">設定 Email</NuxtLink>
          </div>
        </section>

        <!-- SMS -->
        <section class="card chc">
          <div class="chc__head">
            <span class="chc__icon sms" v-html="channelIcons.sms"></span>
            <h3>簡訊</h3>
          </div>
          <p v-if="channelDetails?.sms.available" class="chc__status ok">{{ channelDetails.sms.phone }}</p>
          <p v-else class="chc__status">未設定</p>
          <div class="chc__foot">
            <button
              v-if="availableChannels.sms"
              type="button"
              class="switch"
              role="switch"
              aria-label="簡訊通知"
              :aria-checked="!!preferences?.enable_sms"
              :disabled="isSaving"
              @click="handleChannelToggle('sms')"
            ></button>
          </div>
        </section>
      </div>

      <template v-if="preferences">
        <div class="sec">
          <h2>通知類型</h2>
          <p>選擇您想要接收的通知類型</p>
        </div>
        <div class="list tl">
          <div v-for="option in notificationTypes" :key="option.key" class="list-row">
            <span class="list-row__main">
              <span class="list-row__title">{{ option.label }}</span>
              <span class="list-row__sub sub-block">{{ option.description }}</span>
            </span>
            <button
              type="button"
              class="switch"
              role="switch"
              :aria-label="option.label"
              :aria-checked="!!preferences[option.key]"
              :disabled="isSaving"
              @click="handleTypeToggle(option.key)"
            ></button>
          </div>
        </div>

        <div class="sec">
          <h2>勿擾時段</h2>
          <p>在指定時段內暫停非緊急通知</p>
        </div>
        <section class="card quiet">
          <div class="quiet__top">
            <span class="tile">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            </span>
            <div class="quiet__text">
              <b>勿擾模式</b>
              <span>{{ preferences.quiet_hours_enabled ? `${preferences.quiet_hours_start} - ${preferences.quiet_hours_end}` : '已關閉' }}</span>
            </div>
            <button
              type="button"
              class="switch"
              role="switch"
              aria-label="勿擾模式"
              :aria-checked="!!preferences.quiet_hours_enabled"
              :disabled="isSaving"
              @click="handleQuietHoursToggle"
            ></button>
          </div>
          <div v-if="preferences.quiet_hours_enabled" class="times">
            <div class="field">
              <label class="field__label" for="quiet-start">開始時間</label>
              <input id="quiet-start" v-model="preferences.quiet_hours_start" class="input" type="time" @change="handleQuietHoursUpdate" />
            </div>
            <span class="sep">至</span>
            <div class="field">
              <label class="field__label" for="quiet-end">結束時間</label>
              <input id="quiet-end" v-model="preferences.quiet_hours_end" class="input" type="time" @change="handleQuietHoursUpdate" />
            </div>
          </div>
        </section>

        <template v-if="availableChannels.sms">
          <div class="sec">
            <h2>備用設定</h2>
          </div>
          <div class="list tl">
            <div class="list-row">
              <span class="list-row__main">
                <span class="list-row__title">簡訊備用</span>
                <span class="list-row__sub sub-block">當 LINE 和推播無法送達時，使用簡訊發送重要通知</span>
              </span>
              <button
                type="button"
                class="switch"
                role="switch"
                aria-label="簡訊備用"
                :aria-checked="!!preferences.sms_fallback_enabled"
                :disabled="isSaving"
                @click="handleSmsFallbackToggle"
              ></button>
            </div>
          </div>
          <p class="note">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="16" x2="12" y2="12" />
              <line x1="12" y1="8" x2="12.01" y2="8" />
            </svg>
            簡訊僅用於重要通知（如 OTP 驗證碼、會籍到期提醒），每日發送有上限
          </p>
        </template>
      </template>

      <div class="alert alert--info help">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" class="help__icon">
          <circle cx="12" cy="12" r="10" />
          <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
          <line x1="12" y1="17" x2="12.01" y2="17" />
        </svg>
        <span>建議開啟 LINE 通知以獲得最佳體驗。若尚未綁定 LINE 帳號，可前往「安全設定」進行綁定。</span>
      </div>
    </div>

    <div v-else-if="activeTab === 'history'">
      <div v-if="isLoading && history.length === 0" class="loading-state">
        <div class="spinner"></div>
        <p>載入中...</p>
      </div>

      <div v-else-if="history.length === 0" class="empty-state">
        <div class="empty-state__art">
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
            <path d="M13.73 21a2 2 0 0 1-3.46 0" />
          </svg>
        </div>
        <p class="empty-state__title">尚無通知紀錄</p>
      </div>

      <div v-else class="history-list">
        <div v-for="item in history" :key="item.id" class="card history-item">
          <div class="history-header">
            <span class="history-type">{{ getNotificationTypeLabel(item.notification_type) }}</span>
            <span class="history-date">{{ formatDate(item.date_created) }}</span>
          </div>
          <p v-if="item.title" class="history-title">{{ item.title }}</p>
          <p v-if="item.body" class="history-text">{{ item.body }}</p>
          <div class="history-footer">
            <span v-if="item.successful_channel" class="history-channel">
              透過 {{ getChannelLabel(item.successful_channel) }}
            </span>
            <span class="badge" :class="getStatusClass(item.overall_status)">
              {{ getStatusLabel(item.overall_status) }}
            </span>
          </div>
        </div>

        <button v-if="hasMoreHistory" type="button" class="btn btn-tinted-gray btn-large" :disabled="isLoading" @click="loadMoreHistory">
          {{ isLoading ? '載入中...' : '載入更多' }}
        </button>
      </div>
    </div>
  </main>
</template>

<style scoped>
.topbar { display: flex; align-items: center; padding: 14px 0 4px; }
.back-btn { width: 44px; height: 44px; background: var(--color-bg-primary); box-shadow: var(--shadow-sm); color: var(--color-text-primary); }
.ptitle { font-size: 34px; line-height: 1.2; font-weight: 700; letter-spacing: -0.01em; margin: 8px 0 14px; }
.tabs { display: flex; width: 100%; margin-bottom: 4px; }
.tabs button { flex: 1; height: 40px; }

.loading-state { display: flex; flex-direction: column; align-items: center; padding: 60px 20px; color: var(--color-text-secondary); }
.spinner { width: 32px; height: 32px; border: 3px solid var(--color-bg-tertiary); border-top-color: var(--color-accent); border-radius: 50%; animation: spin 1s linear infinite; margin-bottom: 16px; }

.sec { margin: 26px 0 4px; }
.sec h2 { font-size: 22px; font-weight: 600; }
.sec p { margin: 2px 0 12px; font-size: 14px; color: var(--color-text-secondary); }
.sec:has(h2:only-child) { margin-bottom: 12px; }

.ch { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.chc { padding: 16px; display: flex; flex-direction: column; gap: 6px; min-height: 132px; }
.chc__head { display: flex; align-items: center; gap: 8px; }
.chc__head h3 { font-size: 16px; font-weight: 600; }
.chc__icon { display: inline-flex; flex-shrink: 0; color: var(--color-accent); }
.chc__icon.line { color: var(--color-success-ink); }
.chc__icon.email { color: var(--pastel-peach-ink); }
.chc__icon.sms { color: var(--pastel-lavender-ink); }
.chc__icon :deep(svg) { width: 20px; height: 20px; }
.chc__status { margin: 0; font-size: 12px; line-height: 1.4; color: var(--color-text-secondary); overflow-wrap: anywhere; }
.chc__status.ok { color: var(--color-success-ink); }
.chc__status.bad { color: var(--color-error-ink); }
.chc__foot { margin-top: auto; padding-top: 8px; display: flex; align-items: center; min-height: 44px; }
.chc__foot .btn { height: 36px; }

.tl { --divider-inset: 16px; }
.tl .list-row { min-height: 68px; padding: 12px 16px; gap: 16px; }
.sub-block { display: block; line-height: 1.4; }

.quiet { padding: 16px; }
.quiet__top { display: flex; align-items: center; gap: 14px; }
.tile { width: 48px; height: 48px; border-radius: 14px; display: grid; place-items: center; flex-shrink: 0; background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.quiet__text { flex: 1; min-width: 0; }
.quiet__text b { display: block; font-size: 17px; font-weight: 600; }
.quiet__text span { font-size: 14px; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.times { display: grid; grid-template-columns: 1fr auto 1fr; align-items: end; gap: 10px; margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--color-divider); }
.times .sep { height: 44px; display: grid; place-items: center; color: var(--color-text-secondary); font-size: 14px; }
.times .input { font-variant-numeric: tabular-nums; text-align: center; }

.note { display: flex; gap: 8px; margin: 10px 4px 0; font-size: 13px; color: var(--color-text-secondary); line-height: 1.5; }
.note svg { flex: none; margin-top: 2px; }

.help { margin-top: 18px; align-items: flex-start; }
.help__icon { flex: none; margin-top: 2px; }

.history-list { display: flex; flex-direction: column; gap: 12px; margin-top: 16px; }
.history-item { padding: 16px; display: flex; flex-direction: column; gap: 6px; }
.history-header, .history-footer { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.history-type { font-size: 13px; font-weight: 600; color: var(--color-accent); }
.history-date, .history-channel { font-size: 13px; color: var(--color-text-secondary); }
.history-title { font-weight: 600; color: var(--color-text-primary); }
.history-text { font-size: 14px; color: var(--color-text-secondary); line-height: 1.5; }
</style>
