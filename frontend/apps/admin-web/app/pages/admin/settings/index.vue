<script setup lang="ts">
/**
 * Admin System Settings Page
 * 系統設定頁面
 */

definePageMeta({
  middleware: 'auth'
})

const toast = useToast()
const isSaving = ref(false)

// General settings
const generalSettings = ref({
  siteName: 'Gym Nexus',
  timezone: 'Asia/Taipei',
  dateFormat: 'YYYY-MM-DD',
  currency: 'TWD',
  language: 'zh-TW'
})

// Notification settings
const notificationSettings = ref({
  emailEnabled: true,
  pushEnabled: true,
  lineEnabled: false,
  smsEnabled: false,
  contractExpiryDays: 7,
  paymentReminderDays: 3
})

// Security settings
const securitySettings = ref({
  sessionTimeout: 480,
  maxLoginAttempts: 5,
  passwordMinLength: 8,
  requireUppercase: true,
  requireNumbers: true,
  requireSpecialChars: false
})

// Business settings
const businessSettings = ref({
  defaultContractDuration: 12,
  allowCrossBranchEntry: true,
  requireContractSignature: true,
  autoExtendPauseDays: true,
  maxPauseDaysPerYear: 30
})

const timezones = [
  { value: 'Asia/Taipei', label: '台北時間 (UTC+8)' },
  { value: 'Asia/Tokyo', label: '東京時間 (UTC+9)' },
  { value: 'Asia/Hong_Kong', label: '香港時間 (UTC+8)' },
  { value: 'Asia/Singapore', label: '新加坡時間 (UTC+8)' }
]

const dateFormats = [
  { value: 'YYYY-MM-DD', label: '2024-01-15' },
  { value: 'DD/MM/YYYY', label: '15/01/2024' },
  { value: 'MM/DD/YYYY', label: '01/15/2024' },
  { value: 'YYYY/MM/DD', label: '2024/01/15' }
]

const currencies = [
  { value: 'TWD', label: '新台幣 (TWD)' },
  { value: 'USD', label: '美元 (USD)' },
  { value: 'JPY', label: '日圓 (JPY)' },
  { value: 'HKD', label: '港幣 (HKD)' }
]

const languages = [
  { value: 'zh-TW', label: '繁體中文' },
  { value: 'zh-CN', label: '简体中文' },
  { value: 'en', label: 'English' },
  { value: 'ja', label: '日本語' }
]

const handleSave = async () => {
  isSaving.value = true
  try {
    // Simulate API call
    await new Promise(resolve => setTimeout(resolve, 1000))
    toast.success('設定已儲存')
  } catch {
    toast.error('儲存失敗，請稍後再試')
  } finally {
    isSaving.value = false
  }
}

// Declarative rows: each control writes straight into the settings refs above
type Row =
  | { type: 'text', label: string, model: Record<string, any>, key: string }
  | { type: 'select', label: string, model: Record<string, any>, key: string, options: { value: string, label: string }[] }
  | { type: 'number', label: string, model: Record<string, any>, key: string, min: number, max: number, unit: string, aria: string }
  | { type: 'switch', label: string, model: Record<string, any>, key: string }

const ICONS = {
  general: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  notify: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  security: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/>',
  business: '<rect width="20" height="14" x="2" y="7" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>'
}

const n = (label: string, model: Record<string, any>, key: string, min: number, max: number, unit: string, aria: string): Row =>
  ({ type: 'number', label, model, key, min, max, unit, aria })
const sw = (label: string, model: Record<string, any>, key: string): Row => ({ type: 'switch', label, model, key })

const groups = computed(() => [
  {
    id: 'general', tile: 'sky', title: '一般設定', desc: '基本系統配置',
    summary: `${timezones.find(t => t.value === generalSettings.value.timezone)?.label.split(' ')[0] ?? ''} · ${generalSettings.value.currency} · ${languages.find(l => l.value === generalSettings.value.language)?.label ?? ''}`,
    rows: [
      { type: 'text', label: '系統名稱', model: generalSettings.value, key: 'siteName' },
      { type: 'select', label: '時區', model: generalSettings.value, key: 'timezone', options: timezones },
      { type: 'select', label: '日期格式', model: generalSettings.value, key: 'dateFormat', options: dateFormats },
      { type: 'select', label: '貨幣', model: generalSettings.value, key: 'currency', options: currencies },
      { type: 'select', label: '系統語言', model: generalSettings.value, key: 'language', options: languages }
    ] as Row[]
  },
  {
    id: 'notify', tile: 'peach', title: '通知設定', desc: '配置通知管道和提醒',
    summary: `${[notificationSettings.value.emailEnabled, notificationSettings.value.pushEnabled, notificationSettings.value.lineEnabled, notificationSettings.value.smsEnabled].filter(Boolean).length} 個管道啟用`,
    rows: [
      sw('Email 通知', notificationSettings.value, 'emailEnabled'),
      sw('推播通知', notificationSettings.value, 'pushEnabled'),
      sw('LINE 通知', notificationSettings.value, 'lineEnabled'),
      sw('簡訊通知', notificationSettings.value, 'smsEnabled'),
      n('合約到期提醒', notificationSettings.value, 'contractExpiryDays', 1, 30, '天前', '合約到期提醒天數'),
      n('付款提醒', notificationSettings.value, 'paymentReminderDays', 1, 14, '天前', '付款提醒天數')
    ]
  },
  {
    id: 'security', tile: 'mint', title: '安全設定', desc: '帳號安全和密碼政策',
    summary: `Session ${securitySettings.value.sessionTimeout} 分鐘`,
    rows: [
      n('Session 逾時', securitySettings.value, 'sessionTimeout', 15, 1440, '分鐘', 'Session 逾時分鐘'),
      n('最大登入嘗試次數', securitySettings.value, 'maxLoginAttempts', 3, 10, '次', '最大登入嘗試次數'),
      n('密碼最小長度', securitySettings.value, 'passwordMinLength', 6, 20, '字元', '密碼最小長度'),
      sw('需包含大寫字母', securitySettings.value, 'requireUppercase'),
      sw('需包含數字', securitySettings.value, 'requireNumbers'),
      sw('需包含特殊字元', securitySettings.value, 'requireSpecialChars')
    ]
  },
  {
    id: 'business', tile: 'lav', title: '業務設定', desc: '合約和會籍相關設定',
    summary: `預設合約 ${businessSettings.value.defaultContractDuration} 個月`,
    rows: [
      n('預設合約期限', businessSettings.value, 'defaultContractDuration', 1, 36, '個月', '預設合約期限月數'),
      n('每年最大暫停天數', businessSettings.value, 'maxPauseDaysPerYear', 0, 90, '天', '每年最大暫停天數'),
      sw('允許跨店進場', businessSettings.value, 'allowCrossBranchEntry'),
      sw('合約需簽名', businessSettings.value, 'requireContractSignature'),
      sw('暫停自動延長到期日', businessSettings.value, 'autoExtendPauseDays')
    ]
  }
])

const activeGroup = ref('general')
</script>

<template>
  <main class="page">
    <header class="page-header rise">
      <div>
        <p class="eyebrow">系統管理</p>
        <h1 class="page-header__title">系統設定</h1>
        <p class="page-header__subtitle">管理系統全域設定和偏好</p>
      </div>
      <div class="page-header__actions">
        <button type="button" class="btn btn-primary" :disabled="isSaving" @click="handleSave">
          {{ isSaving ? '儲存中...' : '儲存變更' }}
        </button>
      </div>
    </header>

    <div class="set-layout">
      <nav class="rail rise" style="--i: 1" aria-label="設定分類">
        <div class="list">
          <a
            v-for="g in groups"
            :key="g.id"
            class="list-row list-row--interactive rail__item"
            :class="{ 'is-on': activeGroup === g.id }"
            :href="`#${g.id}`"
            @click="activeGroup = g.id"
          >
            <span class="tile" :class="`tile--${g.tile}`">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONS[g.id as keyof typeof ICONS]" />
            </span>
            <span class="list-row__main">
              <span class="list-row__title">{{ g.title }}</span>
              <span class="list-row__sub rail__sum">{{ g.summary }}</span>
            </span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="list-row__chevron" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
          </a>
        </div>
      </nav>

      <div>
        <section v-for="g in groups" :id="g.id" :key="g.id" class="group rise">
          <header class="group__head">
            <span class="tile" :class="`tile--${g.tile}`">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONS[g.id as keyof typeof ICONS]" />
            </span>
            <div>
              <h2 class="group__title">{{ g.title }}</h2>
              <p class="group__desc">{{ g.desc }}</p>
            </div>
          </header>
          <div class="list">
            <label v-for="row in g.rows" :key="row.label" class="list-row">
              <span class="list-row__main">
                <span class="list-row__title">{{ row.label }}</span>
                <span v-if="row.type === 'number'" class="list-row__sub rail__sum">可設定 {{ row.min }}–{{ row.max }} {{ row.unit.replace('前', '') }}</span>
              </span>
              <input v-if="row.type === 'text'" v-model="row.model[row.key]" type="text" class="input ctl ctl--text">
              <select v-else-if="row.type === 'select'" v-model="row.model[row.key]" class="select ctl" :aria-label="row.label">
                <option v-for="o in row.options" :key="o.value" :value="o.value">{{ o.label }}</option>
              </select>
              <span v-else-if="row.type === 'number'" class="numctl">
                <input v-model.number="row.model[row.key]" type="number" class="input ctl ctl--num" :min="row.min" :max="row.max" :aria-label="row.aria">
                <span class="unit">{{ row.unit }}</span>
              </span>
              <button
                v-else
                type="button"
                class="switch"
                role="switch"
                :aria-checked="row.model[row.key]"
                :aria-label="row.label"
                @click="row.model[row.key] = !row.model[row.key]"
              />
            </label>
          </div>
        </section>
      </div>
    </div>
  </main>
</template>

<style scoped>
.set-layout { display: grid; grid-template-columns: 272px minmax(0, 1fr); gap: 32px; align-items: start; }
.rail { position: sticky; top: 16px; display: flex; flex-direction: column; gap: 16px; }
.rail .list-row { --divider-inset: 64px; min-height: 64px; text-decoration: none; color: inherit; }
.rail__sum { display: block; }
.rail__item.is-on { background: var(--color-accent-light); }
.rail__item.is-on .list-row__title { color: var(--color-accent); }
.tile { width: 36px; height: 36px; border-radius: 11px; display: grid; place-items: center; flex-shrink: 0; }
.tile--sky { background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.tile--peach { background: var(--pastel-peach); color: var(--pastel-peach-ink); }
.tile--mint { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.tile--lav { background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.group { margin-bottom: 32px; scroll-margin-top: 16px; }
.group__head { display: flex; align-items: center; gap: 12px; margin: 0 4px 12px; }
.group__title { font-size: var(--fs-title-3); font-weight: 600; line-height: 1.3; }
.group__desc { font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.set-layout .group .list-row { min-height: 60px; cursor: pointer; }
.ctl { height: 36px; border-radius: 10px; font-size: 14px; }
select.ctl, .input.ctl--text { width: 210px; }
.input.ctl--text { text-align: right; }
.numctl { display: flex; align-items: center; gap: 8px; }
.ctl--num { width: 88px; text-align: right; padding: 0 12px; }
.unit { font-size: 13px; color: var(--color-text-secondary); min-width: 28px; }

@media (max-width: 900px) {
  .set-layout { grid-template-columns: minmax(0, 1fr); gap: 16px; }
  .rail { position: static; }
}
</style>
