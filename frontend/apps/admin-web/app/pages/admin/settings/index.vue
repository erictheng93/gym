<script setup lang="ts">
/**
 * Admin System Settings Page
 * 系統設定頁面
 */

import { useAuthV2 } from '~/composables/useAuthV2'
import { useFetch } from '~/composables/core/useFetch'
import { taipeiDate } from '@shared/utils/date'

definePageMeta({
  middleware: 'auth'
})

const toast = useToast()
const isSaving = ref(false)
const { apiFetch } = useFetch()
const { fetchTenantInfo } = useTenant()
const { user } = useAuthV2()
const canSave = computed(() => ['admin', 'super_admin', 'manager', 'staff'].includes(user.value?.role ?? ''))
// 決策 106、114：行政／櫃檯只能修改佣金比例與客服資訊，各需職稱授權
const limited = computed(() => user.value?.role === 'staff')
const mayEdit = (key: 'settings' | 'support') => !limited.value || user.value?.permissions?.[key]?.update === true
const settingsLoaded = ref(false)

const securitySettings = reactive({ maxLoginAttempts: 5, lockoutMinutes: 5, sessionTimeout: 480, passwordMinLength: 8 })
const bookingSettings = reactive({ groupClassesEnabled: false, advanceBookingDays: 14, deductNoShow: false, cancelBeforeHours: 0, attendanceOpenMinutes: 30, attendanceCloseHours: 24 })
const businessSettings = reactive({ allowCrossBranchEntry: true, requireContractSignature: true })
const notificationSettings = reactive({ emailEnabled: true, pushEnabled: true, smsEnabled: false, contractExpiryDays: [30,14,7], classReminderHours: [24,2] })
// The backend refuses a commission start date after the first day of next month (Taipei)
const [thisYear, thisMonth] = taipeiDate.format(new Date()).split('-').map(Number) as [number, number]
const latestCommissionStart = thisMonth === 12 ? `${thisYear + 1}-01-01` : `${thisYear}-${String(thisMonth + 1).padStart(2, '0')}-01`
const payrollSettings = reactive({ coachBonus: 0, seniorCoachBonus: 0, groupBonus: 0, commissionPercent: 0, commissionStartDate: null as string | null, payrollStartPeriod: null as string | null })
// Next month (the latest the backend accepts) and the 12 before it; an older stored month stays listed
const startMonths = computed(() => {
  const options = Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(thisYear, thisMonth - i, 1)).toISOString().slice(0, 7))
  const stored = payrollSettings.payrollStartPeriod
  return stored && !options.includes(stored) ? [...options, stored] : options
})
const FAQ_LIMIT = 20
const supportSettings = reactive({ lineId: '', email: '', faq: [] as Array<{ question: string, answer: string }> })
const moveFaqUp = (index: number) => supportSettings.faq.splice(index - 1, 0, ...supportSettings.faq.splice(index, 1))
const system = { supportSettings, payrollSettings, securitySettings, bookingSettings, businessSettings, notificationSettings }
const reminders = reactive({ contractExpiryDays: '', classReminderHours: '' })

onMounted(async () => {
  try {
    if (limited.value) {
      const [commission, support] = await Promise.all([
        mayEdit('settings') ? apiFetch<{ commissionPercent: number }>('/tenant/commission') : null,
        mayEdit('support') ? apiFetch<typeof supportSettings>('/tenant/support') : null
      ])
      if ((commission && !commission.data) || (support && !support.data)) throw new Error('無法載入設定')
      if (commission?.data) payrollSettings.commissionPercent = commission.data.commissionPercent
      if (support?.data) Object.assign(supportSettings, support.data)
      settingsLoaded.value = true
      return
    }
    const { data } = await apiFetch<{ settings: { system: typeof system } }>('/tenant')
    if (!data?.settings?.system) throw new Error('無法載入租戶設定')
    for (const key of Object.keys(system) as Array<keyof typeof system>) {
      Object.assign(system[key], data.settings.system[key])
    }
    reminders.contractExpiryDays = notificationSettings.contractExpiryDays.join(', ')
    reminders.classReminderHours = notificationSettings.classReminderHours.join(', ')
    settingsLoaded.value = true
  } catch {
    toast.error('載入設定失敗，請重新整理')
  }
})

const parseOffsets = (input: string) => input.split(/[,，]/).map(value => Number(value.trim()))
const handleSave = async () => {
  if (!canSave.value || !settingsLoaded.value || isSaving.value) return
  isSaving.value = true
  let commissionSaved = false
  try {
    if (limited.value) {
      if (mayEdit('settings')) {
        await apiFetch('/tenant/commission', { method: 'PATCH', body: { commissionPercent: payrollSettings.commissionPercent } })
        commissionSaved = true
      }
      if (mayEdit('support')) await apiFetch('/tenant/support', { method: 'PATCH', body: { ...supportSettings } })
      toast.success('設定已儲存')
      return
    }
    const { data } = await apiFetch<{ settings: { system: typeof system } }>('/tenant/settings', {
      method: 'PATCH',
      body: { system: { ...system, notificationSettings: { ...notificationSettings,
        contractExpiryDays: parseOffsets(reminders.contractExpiryDays),
        classReminderHours: parseOffsets(reminders.classReminderHours)
      } } }
    })
    if (data?.settings?.system) Object.assign(payrollSettings, data.settings.system.payrollSettings)
    fetchTenantInfo(true)
    toast.success('設定已儲存')
  } catch (error) {
    const reason = error instanceof Error ? error.message : '儲存失敗，請檢查輸入值'
    toast.error(commissionSaved ? `佣金比例已儲存，但客服資訊儲存失敗：${reason}` : reason)
  } finally {
    isSaving.value = false
  }
}

type RowNumberModel = Record<string, number | boolean | string | null>
type Row =
  | { type: 'text' | 'email', label: string, model: Record<string, any>, key: string, pattern?: string, placeholder?: string }
  | { type: 'number', label: string, model: RowNumberModel, key: string, min: number, max: number, unit: string }
  | { type: 'switch', label: string, model: Record<string, any>, key: string }

const ICONS = {
  general: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  payroll: '<rect x="2" y="5" width="20" height="14" rx="2"/><circle cx="12" cy="12" r="3"/>',
  notify: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  security: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/>',
  support: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>',
  business: '<rect width="20" height="14" x="2" y="7" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>'
}

const n = (label: string, model: RowNumberModel, key: string, min: number, max: number, unit: string): Row =>
  ({ type: 'number', label, model, key, min, max, unit })
const sw = (label: string, model: Record<string, any>, key: string): Row => ({ type: 'switch', label, model, key })
const groups = [
  { id: 'security', tile: 'mint', title: '帳號安全', desc: '登入、工作階段與密碼', rows: [
    n('登入失敗鎖定次數', securitySettings, 'maxLoginAttempts', 3, 10, '次'),
    n('鎖定時間', securitySettings, 'lockoutMinutes', 1, 60, '分鐘'),
    n('員工工作階段時效', securitySettings, 'sessionTimeout', 30, 1440, '分鐘'),
    n('密碼最小長度', securitySettings, 'passwordMinLength', 8, 32, '字元')
  ] },
  { id: 'general', tile: 'sky', title: '預約與點名', desc: '預約期限、點名時段與未到場扣堂', rows: [
    sw('開放團課', bookingSettings, 'groupClassesEnabled'),
    n('最早可預約時間', bookingSettings, 'advanceBookingDays', 1, 90, '天前'),
    sw('未到場扣堂', bookingSettings, 'deductNoShow'),
    n('取消期限（0 為開課前皆可）', bookingSettings, 'cancelBeforeHours', 0, 72, '小時前'),
    n('點名開放時間', bookingSettings, 'attendanceOpenMinutes', 0, 120, '分鐘前'),
    n('點名截止時間', bookingSettings, 'attendanceCloseHours', 0, 48, '小時後')
  ] },
  { id: 'business', tile: 'lav', title: '入場與合約', desc: '櫃檯入場與合約啟用', rows: [
    sw('允許跨分店入場', businessSettings, 'allowCrossBranchEntry'),
    sw('合約啟用前必須完成簽名', businessSettings, 'requireContractSignature')
  ] },
  { id: 'payroll', tile: 'mint', title: '課時獎金與銷售佣金', desc: '設定為 0 時維持手動填寫。退款未扣完的佣金結轉下月。', rows: [
    n('教練課時獎金', payrollSettings, 'coachBonus', 0, 1000000, '元／堂'),
    n('資深教練課時獎金', payrollSettings, 'seniorCoachBonus', 0, 1000000, '元／堂'),
    n('團課獎金', payrollSettings, 'groupBonus', 0, 1000000, '元／場'),
    n('銷售佣金比例', payrollSettings, 'commissionPercent', 0, 100, '%')
  ] },
  { id: 'notify', tile: 'peach', title: '通知', desc: '提醒時段與發送管道', rows: [
    { type: 'text', label: '到期提醒（提前 1–90 天，以逗號分隔，最多 3 個）', model: reminders, key: 'contractExpiryDays' },
    { type: 'text', label: '課前提醒（提前 1–72 小時，以逗號分隔，最多 2 個）', model: reminders, key: 'classReminderHours' },
    sw('啟用 Email', notificationSettings, 'emailEnabled'), sw('啟用推播', notificationSettings, 'pushEnabled'),
    sw('啟用簡訊', notificationSettings, 'smsEnabled')
  ] as Row[] },
  { id: 'support', tile: 'sky', title: '客服資訊', desc: '顯示在會員端客服中心，留空不顯示。電話與營業時間在分店管理設定。', rows: [
    { type: 'text', label: 'LINE 官方帳號 ID（以 @ 開頭）', model: supportSettings, key: 'lineId', pattern: '@[A-Za-z0-9._\\-]{1,30}', placeholder: '@yourgym' },
    { type: 'email', label: '客服 Email', model: supportSettings, key: 'email', placeholder: 'service@example.com' }
  ] as Row[] }
]
const visibleGroups = computed(() => limited.value
  ? groups.filter(g => (g.id === 'payroll' && mayEdit('settings')) || (g.id === 'support' && mayEdit('support'))).map(g => g.id === 'support' ? g : ({ ...g, title: '銷售佣金', desc: '全場館共用。設定為 0 時不自動計算佣金。',
      rows: g.rows.filter(row => row.key === 'commissionPercent') }))
  : groups)
const activeGroup = ref('security')
</script>

<template>
  <form class="page" @submit.prevent="handleSave">
    <header class="page-header rise">
      <div>
        <p class="eyebrow">系統管理</p>
        <h1 class="page-header__title">系統設定</h1>
      </div>
      <div class="page-header__actions">
        <button type="submit" class="btn btn-primary" :disabled="!canSave || !settingsLoaded || isSaving">
          {{ isSaving ? '儲存中...' : '儲存變更' }}
        </button>
      </div>
    </header>

    <div v-if="settingsLoaded" class="set-layout" :class="{ 'set-layout--single': limited }">
      <nav v-if="!limited" class="rail rise" style="--i: 1" aria-label="設定分類">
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
              <span class="list-row__sub rail__sum">{{ g.desc }}</span>
            </span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="list-row__chevron" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
          </a>
        </div>
      </nav>

      <div>
        <section v-for="g in visibleGroups" :id="g.id" :key="g.id" class="group rise">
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
            <label v-for="row in g.rows" :key="row.label" class="list-row" :class="{ 'row--text': row.type === 'text' || row.type === 'email' }">
              <span class="list-row__main">
                <span class="list-row__title">{{ row.label }}</span>
                <span v-if="row.type === 'number'" class="list-row__sub rail__sum">可設定 {{ row.min }}–{{ row.max }} {{ row.unit.replace('前', '') }}</span>
              </span>
              <input v-if="row.type === 'text' || row.type === 'email'" v-model.trim="row.model[row.key]" :type="row.type" :pattern="row.pattern" :placeholder="row.placeholder" :aria-label="row.label" class="input ctl ctl--text">
              <span v-else-if="row.type === 'number'" class="numctl">
                <input v-model.number="row.model[row.key]" required type="number" class="input ctl ctl--num" :step="row.key === 'commissionPercent' ? 0.01 : 1" :min="row.min" :max="row.max" :aria-label="row.label">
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
            <label v-if="g.id === 'payroll' && !limited" class="list-row row--text">
              <span class="list-row__main">
                <span class="list-row__title">佣金起算日</span>
                <span class="list-row__sub rail__sum">預設為首次啟用佣金的當月 1 日。之前的收款與退款不計。</span>
              </span>
              <input
                type="date" class="input ctl" aria-label="佣金起算日" :value="payrollSettings.commissionStartDate" :min="payrollSettings.payrollStartPeriod ? `${payrollSettings.payrollStartPeriod}-01` : undefined" :max="latestCommissionStart"
                @input="payrollSettings.commissionStartDate = ($event.target as HTMLInputElement).value || null"
              >
            </label>
            <label v-if="g.id === 'payroll' && !limited" class="list-row row--text">
              <span class="list-row__main">
                <span class="list-row__title">薪資起算月</span>
                <span class="list-row__sub rail__sum">更早月份的薪資不在本系統計算。</span>
              </span>
              <select v-model="payrollSettings.payrollStartPeriod" class="select ctl" aria-label="薪資起算月">
                <option :value="null">不限</option>
                <option v-for="month in startMonths" :key="month" :value="month">{{ month }}</option>
              </select>
            </label>
          </div>
          <div v-if="g.id === 'support'" class="faq">
            <h3 class="faq__title">常見問題</h3>
            <p class="group__desc">依序顯示在會員端客服中心，儲存後會員才看得到。退費、轉讓等規定請與合約內容一致。</p>
            <fieldset v-for="(item, index) in supportSettings.faq" :key="index" class="card faq__item" :aria-label="`第 ${index + 1} 題`">
              <input v-model="item.question" required maxlength="100" type="text" class="input" placeholder="問題" :aria-label="`第 ${index + 1} 題問題`">
              <textarea v-model="item.answer" required maxlength="500" rows="3" class="textarea" placeholder="答案" :aria-label="`第 ${index + 1} 題答案`" />
              <div class="faq__actions">
                <button v-if="index" type="button" class="btn btn-secondary btn-small" :aria-label="`上移第 ${index + 1} 題`" @click="moveFaqUp(index)">上移</button>
                <button type="button" class="btn btn-secondary btn-small faq__delete" :aria-label="`刪除第 ${index + 1} 題`" @click="supportSettings.faq.splice(index, 1)">刪除</button>
              </div>
            </fieldset>
            <button type="button" class="btn btn-secondary" :disabled="supportSettings.faq.length >= FAQ_LIMIT" @click="supportSettings.faq.push({ question: '', answer: '' })">
              {{ supportSettings.faq.length >= FAQ_LIMIT ? `最多 ${FAQ_LIMIT} 題` : '新增問題' }}
            </button>
          </div>
        </section>
      </div>
    </div>
  </form>
</template>

<style scoped>
.set-layout { display: grid; grid-template-columns: 272px minmax(0, 1fr); gap: 32px; align-items: start; }
.set-layout--single { grid-template-columns: minmax(0, 720px); }
.rail { position: sticky; top: 16px; display: flex; flex-direction: column; gap: 16px; }
.rail .list-row { --divider-inset: 64px; min-height: 64px; text-decoration: none; color: inherit; }
.rail__sum { display: block; }
.rail__item.is-on { background: var(--color-accent-light); }
.rail__item.is-on .list-row__title { color: var(--color-accent-ink); }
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
select.ctl, .input.ctl--text, input[type='date'].ctl { width: 210px; }
.input.ctl--text { text-align: right; }
.numctl { display: flex; align-items: center; gap: 8px; }
.ctl--num { width: 88px; text-align: right; padding: 0 12px; }
.faq { margin-top: 20px; display: grid; gap: 12px; justify-items: start; }
.faq__title { margin: 0 4px -8px; font-size: 17px; font-weight: 600; }
.faq > .group__desc { margin: 0 4px; }
.faq__item { width: 100%; min-width: 0; margin: 0; border: 0; padding: 16px; display: grid; gap: 10px; }
.faq__actions { display: flex; justify-content: flex-end; gap: 8px; }
.faq__delete { color: var(--color-error-ink); }
.unit { font-size: 13px; color: var(--color-text-secondary); min-width: 28px; }

@media (max-width: 900px) {
  .set-layout, .set-layout--single { grid-template-columns: minmax(0, 1fr); gap: 16px; }
  .rail { position: static; }
}
/* Phone: a text field goes under its label instead of over it */
@media (max-width: 600px) {
  .row--text { flex-wrap: wrap; }
  .row--text .list-row__main { flex-basis: 100%; }
  .row--text .list-row__title { white-space: normal; }
  .row--text .ctl--text { width: 100%; text-align: left; }
}
</style>
