<script lang="ts">
const profileDateFormatter = new Intl.DateTimeFormat('zh-TW', { year: 'numeric', month: 'long', day: 'numeric' })

const GENDER_MAP: Record<string, string> = {
  MALE: '男',
  FEMALE: '女',
  OTHER: '其他',
}

const STATUS_INFO_MAP: Record<string, { label: string; class: string }> = {
  ACTIVE: { label: '有效會員', class: 'badge-success' },
  EXPIRED: { label: '已到期', class: 'badge-error' },
  SUSPENDED: { label: '已暫停', class: 'badge-warning' },
  INACTIVE: { label: '未啟用', class: '' },
}

const menuItems = [
  { icon: 'activity', label: '健身追蹤', description: '目標、體態、運動紀錄', path: '/fitness', tile: 'mint' },
  { icon: 'history', label: '入場紀錄', description: '查看進出場記錄', path: '/profile/checkins', tile: '' },
  { icon: 'payment', label: '付款紀錄', description: '交易與帳單明細', path: '/profile/payments', tile: 'peach' },
  { icon: 'bell', label: '通知設定', description: '管理推播與提醒', path: '/profile/notifications', tile: 'lav' },
  { icon: 'alert', label: '問題回報', description: '回報問題與查看狀態', path: '/profile/issues', tile: 'red' },
  { icon: 'help', label: '聯絡客服', description: '問題諮詢與回報', path: '/profile/support', tile: 'gray' },
]

type ThemeModeType = 'light' | 'dark' | 'system'
const themeOptions: { value: ThemeModeType; label: string; icon: string }[] = [
  { value: 'light', label: '淺色', icon: 'sun' },
  { value: 'dark', label: '深色', icon: 'moon' },
  { value: 'system', label: '系統', icon: 'auto' },
]
</script>

<script setup lang="ts">
/**
 * 個人資料頁面
 * 顯示會員資料、編輯功能、更多選項
 */
import { updateProfileSchema } from '../../schemas/profile.schema'
import { useFormValidation } from '../../composables/useFormValidation'
import type { MemberProfileUpdate } from '../../composables/useMemberProfile'

definePageMeta({
  middleware: 'auth'
})

const { member, logout } = useMemberAuth()
const toast = useToast()
const { handleError } = useApiError()
const profileForm = useFormValidation(updateProfileSchema)

// 編輯模式
const isEditing = ref(false)
const isSaving = ref(false)
// 變更手機（需簡訊驗證，與一般編輯分開）
const isChangingPhone = ref(false)
// 變更 Email（需信箱驗證碼，與一般編輯分開）
const isChangingEmail = ref(false)

// Pull-to-refresh
const isPulling = ref(false)
const pullDistance = ref(0)
const isRefreshing = ref(false)
const startTouchY = ref(0)
const PULL_THRESHOLD = 80

// 編輯表單
const editForm = reactive({
  full_name: '',
  emergency_contact: '',
  emergency_phone: '',
})

// 完整會員資料（GET /api/member/me）
const { profile: memberDetail, isLoading: isLoadingDetail, fetchProfile, updateProfile } = useMemberProfile()

// 載入完整會員資料
const loadMemberDetail = async () => {
  if (!member.value) return

  try {
    await fetchProfile()
  } catch (error) {
    handleError(error, { fallbackMessage: '無法載入會員資料' })
  }
}

// 開始編輯
const startEdit = () => {
  if (memberDetail.value) {
    editForm.full_name = memberDetail.value.full_name || ''
    editForm.emergency_contact = memberDetail.value.emergency_contact || ''
    editForm.emergency_phone = memberDetail.value.emergency_phone || ''
  }
  isEditing.value = true
}

// 取消編輯
const cancelEdit = () => {
  isEditing.value = false
  profileForm.clearErrors()
}

// 儲存編輯：只送出有變更的欄位（未變更的舊資料不需重新驗證）
const saveEdit = async () => {
  const current = memberDetail.value
  if (!member.value || !current) return

  const changed: MemberProfileUpdate = {}
  for (const key of ['full_name', 'emergency_contact', 'emergency_phone'] as const) {
    const value = editForm[key].trim()
    if (value && value !== (current[key] || '')) changed[key] = value
  }

  if (Object.keys(changed).length === 0) {
    isEditing.value = false
    profileForm.clearErrors()
    return
  }

  const result = profileForm.validate(changed)

  if (!result.success) {
    const firstError = Object.values(profileForm.errors.value)[0]
    toast.error(firstError || '請檢查輸入資料')
    return
  }

  // updateProfile shows the new values before the server answers
  isSaving.value = true
  isEditing.value = false
  profileForm.clearErrors()
  try {
    await updateProfile(changed)

    toast.success('資料已更新')
    // 重新載入資料（單次 GET /api/member/me 同時同步 profile 與 session member）
    void loadMemberDetail()
  } catch (error) {
    // The form opens again with the typed values
    isEditing.value = true
    handleError(error, { fallbackMessage: '更新資料失敗' })
  } finally {
    isSaving.value = false
  }
}

const startPhoneChange = () => {
  isEditing.value = false
  isChangingEmail.value = false
  isChangingPhone.value = true
}

const startEmailChange = () => {
  isEditing.value = false
  isChangingPhone.value = false
  isChangingEmail.value = true
}

const onEmailChanged = async () => {
  isChangingEmail.value = false
  await loadMemberDetail()
}

const onPhoneChanged = async () => {
  isChangingPhone.value = false
  await loadMemberDetail()
}

// 登出
const isLoggingOut = ref(false)
const handleLogout = async () => {
  if (isLoggingOut.value || !confirm(useOfflineSync().pendingLogoutWarning() ?? '確定要登出嗎？')) return
  isLoggingOut.value = true
  try {
    await logout()
  } finally {
    isLoggingOut.value = false
  }
}

// 格式化日期
const formatDate = (dateStr: string | null | undefined) => {
  if (!dateStr) return '-'
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return '-'
  return profileDateFormatter.format(d)
}

// 格式化性別
const formatGender = (gender: string | null | undefined) => {
  return gender ? GENDER_MAP[gender] || '-' : '-'
}

// 格式化會籍狀態
const getStatusInfo = (status: string) => {
  return STATUS_INFO_MAP[status] || { label: status, class: '' }
}

// 計算會員年資
const membershipDuration = computed(() => {
  if (!memberDetail.value?.join_date) return null

  const created = new Date(memberDetail.value.join_date)
  const now = new Date()
  const years = now.getFullYear() - created.getFullYear()
  const months = now.getMonth() - created.getMonth()

  if (years > 0) {
    return `${years} 年${months > 0 ? ` ${months} 個月` : ''}`
  }
  return months > 0 ? `${months} 個月` : '不到 1 個月'
})

// Theme settings
const { themeMode, setTheme } = useTheme()

const handleThemeChange = (mode: ThemeModeType) => {
  setTheme(mode)
}

// Pull-to-refresh handlers
const handleTouchStart = (e: TouchEvent) => {
  const touch = e.touches[0]
  if (!touch) return

  if (window.scrollY === 0 && !isRefreshing.value) {
    isPulling.value = true
    startTouchY.value = touch.clientY
  }
}

const handleTouchMove = (e: TouchEvent) => {
  if (!isPulling.value || isRefreshing.value) return

  const touch = e.touches[0]
  if (!touch) return

  const delta = touch.clientY - startTouchY.value
  pullDistance.value = Math.max(0, Math.min(delta, 120))
}

const handleTouchEnd = async () => {
  if (!isPulling.value) return

  try {
    if (pullDistance.value >= PULL_THRESHOLD) {
      isRefreshing.value = true
      await handleRefresh()
    }
  } finally {
    isPulling.value = false
    pullDistance.value = 0
    isRefreshing.value = false
  }
}

const handleRefresh = async () => {
  await loadMemberDetail()
  toast.success('資料已更新')
}

onMounted(() => {
  loadMemberDetail()
})
</script>

<template>
  <div
    class="page--mobile profile-page"
    @touchstart="handleTouchStart"
    @touchmove="handleTouchMove"
    @touchend="handleTouchEnd"
  >
    <!-- Pull-to-refresh indicator -->
    <div
      class="pull-indicator"
      :class="{ visible: isPulling || isRefreshing }"
      :style="{ transform: `translateY(${pullDistance - 40}px)` }"
    >
      <div class="spin" :class="{ 'is-idle': !isRefreshing }" />
    </div>

    <div class="profile-grid">
      <div class="side">
        <header class="who rise">
          <span class="avatar avatar--xl avatar--lavender">{{ member?.full_name?.charAt(0) || 'M' }}</span>
          <h1>{{ member?.full_name }}</h1>
          <p class="mono">{{ member?.member_code }}</p>
          <span class="badge badge--dot" :class="getStatusInfo(member?.member_status || '').class">
            {{ getStatusInfo(member?.member_status || '').label }}
          </span>
        </header>

        <section v-if="isLoadingDetail && !memberDetail" class="card stats rise" style="--i: 1" aria-label="會員概況">
          <div>
            <SkeletonLoader width="60px" height="20px" radius="4px" />
            <span>會員年資</span>
          </div>
          <div>
            <SkeletonLoader width="40px" height="20px" radius="4px" />
            <span>合約狀態</span>
          </div>
          <div>
            <SkeletonLoader width="60px" height="20px" radius="4px" />
            <span>所屬分店</span>
          </div>
        </section>
        <section v-else-if="memberDetail" class="card stats rise" style="--i: 1" aria-label="會員概況">
          <div>
            <b>{{ membershipDuration || '-' }}</b>
            <span>會員年資</span>
          </div>
          <div>
            <b>{{ member?.activeContract ? '有效' : '無' }}</b>
            <span>合約狀態</span>
          </div>
          <div>
            <b>{{ member?.branch_name?.replace(/^Gym Nexus\s*/, '') || '-' }}</b>
            <span>所屬分店</span>
          </div>
        </section>
      </div>
      <div class="main">
        <div class="sh rise" style="--i: 2">
          <h2>個人資料</h2>
          <button v-if="!isEditing && !isChangingPhone && !isChangingEmail" class="btn btn-secondary" type="button" :disabled="!memberDetail || isSaving" @click="startEdit">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>
            編輯
          </button>
        </div>

        <!-- Phone change (SMS verification) -->
        <PhoneChangeCard
          v-if="isChangingPhone"
          :current-phone="memberDetail?.phone ?? null"
          @changed="onPhoneChanged"
          @cancel="isChangingPhone = false"
        />

        <!-- Email change (mailbox verification) -->
        <EmailChangeCard
          v-else-if="isChangingEmail"
          :current-email="memberDetail?.email ?? null"
          @changed="onEmailChanged"
          @cancel="isChangingEmail = false"
        />

        <!-- View Mode -->
        <div v-else-if="!isEditing" class="list kv rise" style="--i: 3">
          <div class="list-row">
            <span class="k">姓名</span>
            <span class="v"><span class="t">{{ memberDetail?.full_name || '-' }}</span></span>
          </div>
          <div class="list-row">
            <span class="k">手機</span>
            <span class="v">
              <span class="t">{{ memberDetail?.phone || '-' }}</span>
              <button
                v-if="memberDetail"
                type="button"
                class="btn btn-secondary btn-small hit"
                aria-label="變更手機號碼"
                @click="startPhoneChange"
              >
                變更
              </button>
            </span>
          </div>
          <div class="list-row">
            <span class="k">Email</span>
            <span class="v">
              <span class="t">{{ memberDetail?.email || '-' }}</span>
              <button
                v-if="memberDetail"
                type="button"
                class="btn btn-secondary btn-small hit"
                aria-label="變更 Email"
                @click="startEmailChange"
              >
                變更
              </button>
            </span>
          </div>
          <div class="list-row">
            <span class="k">性別</span>
            <span class="v"><span class="t">{{ formatGender(memberDetail?.gender) }}</span></span>
          </div>
          <div class="list-row">
            <span class="k">生日</span>
            <span class="v"><span class="t">{{ formatDate(memberDetail?.birthday) }}</span></span>
          </div>
          <div class="list-row">
            <span class="k">緊急聯絡人</span>
            <span class="v"><span class="t">{{ memberDetail?.emergency_contact || '-' }}</span></span>
          </div>
          <div class="list-row">
            <span class="k">緊急電話</span>
            <span class="v"><span class="t">{{ memberDetail?.emergency_phone || '-' }}</span></span>
          </div>
          <div class="list-row">
            <span class="k">加入日期</span>
            <span class="v"><span class="t">{{ formatDate(memberDetail?.join_date) }}</span></span>
          </div>
        </div>

        <!-- Edit Mode -->
        <div v-else class="card form-section">
          <h3 class="form-section__title">基本資料</h3>
          <p class="form-section__desc">更新後會同步顯示在您的會員證與客服紀錄</p>
          <div class="form-stack">
            <div class="field">
              <label class="field__label" for="edit-name">姓名</label>
              <input id="edit-name" v-model="editForm.full_name" class="input" type="text" placeholder="請輸入姓名">
            </div>
            <div class="field">
              <label class="field__label" for="edit-emergency-contact">緊急聯絡人</label>
              <input id="edit-emergency-contact" v-model="editForm.emergency_contact" class="input" type="text" placeholder="聯絡人姓名">
            </div>
            <div class="field">
              <label class="field__label" for="edit-emergency-phone">緊急電話</label>
              <input
                id="edit-emergency-phone"
                v-model="editForm.emergency_phone"
                class="input"
                type="tel"
                placeholder="0912 345 678"
                inputmode="tel"
              >
            </div>
          </div>

          <div class="edit-actions">
            <button class="btn btn-tinted-gray btn-large" @click="cancelEdit">
              取消
            </button>
            <button class="btn btn-primary btn-large" @click="saveEdit">儲存</button>
          </div>

          <p class="edit-hint">
            手機號碼請於資料頁點「變更」以簡訊驗證；如需修改性別或生日，請至櫃台辦理
          </p>
        </div>

        <div class="sh rise" style="--i: 4"><h2>外觀設定</h2></div>
        <section class="card theme rise" style="--i: 5">
          <div class="theme__top">
            <span class="tile tile--lav"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5" /><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" /></svg></span>
            <b>外觀主題</b>
          </div>
          <div class="segmented sb" role="radiogroup" aria-label="外觀主題">
            <button
              v-for="option in themeOptions"
              :key="option.value"
              type="button"
              :aria-pressed="themeMode === option.value"
              @click="handleThemeChange(option.value)"
            >
              <svg v-if="option.icon === 'sun'" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5" /><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" /></svg>
              <svg v-else-if="option.icon === 'moon'" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" /></svg>
              <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8M12 17v4" /></svg>
              {{ option.label }}
            </button>
          </div>
        </section>

        <div class="sh rise" style="--i: 6"><h2>功能選單</h2></div>
        <nav class="list menu rise" style="--i: 7">
          <NuxtLink v-for="item in menuItems" :key="item.path" :to="item.path" class="list-row list-row--interactive">
            <span class="tile" :class="item.tile && `tile--${item.tile}`">
              <svg v-if="item.icon === 'activity'" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></svg>
              <svg v-else-if="item.icon === 'history'" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></svg>
              <svg v-else-if="item.icon === 'payment'" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1" y="4" width="22" height="16" rx="2" /><path d="M1 10h22" /></svg>
              <svg v-else-if="item.icon === 'bell'" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.73 21a2 2 0 0 1-3.46 0" /></svg>
              <svg v-else-if="item.icon === 'alert'" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M12 8v4M12 16h.01" /></svg>
              <svg v-else-if="item.icon === 'help'" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01" /></svg>
            </span>
            <span class="list-row__main">
              <span class="list-row__title">{{ item.label }}</span>
              <span class="list-row__sub">{{ item.description }}</span>
            </span>
            <span class="list-row__chevron"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg></span>
          </NuxtLink>
        </nav>

        <div class="list out rise" style="--i: 8">
          <button class="list-row list-row--interactive logout-row" type="button" :disabled="isLoggingOut" @click="handleLogout">
            <span class="tile tile--red"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" /></svg></span>
            <span class="list-row__main"><span class="list-row__title">{{ isLoggingOut ? '登出中…' : '登出' }}</span></span>
          </button>
        </div>
        <p class="ver">Gym Nexus v1.0.0</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.profile-page { position: relative; }

.pull-indicator {
  position: absolute;
  top: 0;
  left: 50%;
  margin-left: -10px;
  z-index: 10;
  opacity: 0;
  color: var(--color-accent);
  pointer-events: none;
  transition: opacity var(--duration-normal) var(--ease-out);
}

.pull-indicator.visible { opacity: 1; }
.is-idle { animation: none; }

.who {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 24px 0 20px;
}

.who .avatar {
  font-size: 36px;
  box-shadow: 0 8px 24px rgba(92, 79, 124, 0.18);
}

.who h1 {
  margin-top: 14px;
  font-size: 28px;
  font-weight: 700;
  line-height: 1.2;
}

.mono {
  margin: 6px 0 10px;
  font-family: var(--font-mono);
  font-size: 14px;
  letter-spacing: 0.06em;
  color: var(--color-text-secondary);
}

.stats {
  display: grid;
  grid-template-columns: 1fr 1fr 1.3fr;
  padding: 16px 4px;
}

.stats > div {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 0 8px;
  text-align: center;
}

.stats > div + div { border-left: 1px solid var(--color-divider); }

.stats b {
  font-size: 17px;
  font-weight: 700;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
}

.stats span {
  font-size: 12px;
  color: var(--color-text-secondary);
}

.sh {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 44px;
  margin: 26px 0 10px;
}

.sh h2 {
  font-size: 22px;
  font-weight: 600;
}

.sh .btn {
  min-height: 44px;
  gap: 6px;
}

.kv { --divider-inset: 16px; }

.kv .list-row {
  min-height: 52px;
  justify-content: space-between;
  gap: 16px;
}

.k {
  flex: none;
  font-size: 15px;
}

.v {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  min-width: 0;
  font-size: 15px;
  color: var(--color-text-secondary);
  text-align: right;
}

.t {
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}

/* Extend the small change button to a 44px touch target */
.hit { position: relative; }

.hit::after {
  content: '';
  position: absolute;
  inset: -6px -4px;
}

.form-stack {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.edit-actions {
  display: flex;
  gap: 12px;
  margin-top: 20px;
}

.edit-actions .btn { flex: 1; }

.edit-hint {
  margin-top: 14px;
  font-size: var(--fs-footnote);
  line-height: 1.5;
  color: var(--color-text-secondary);
}

.theme { padding: 16px; }

.theme__top {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 14px;
}

.theme__top b {
  font-size: 17px;
  font-weight: 600;
}

.sb {
  display: flex;
  width: 100%;
}

.sb button {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 44px;
}

.tile {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 36px;
  height: 36px;
  border-radius: 11px;
  background: var(--pastel-sky);
  color: var(--pastel-sky-ink);
}

.theme .tile {
  width: 40px;
  height: 40px;
  border-radius: 12px;
}

.tile--lav { background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.tile--peach { background: var(--pastel-peach); color: var(--pastel-peach-ink); }
.tile--mint { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.tile--red { background: var(--color-error-light); color: var(--color-error-ink); }
.tile--gray { background: var(--color-bg-tertiary); color: var(--color-text-secondary); }

.menu .list-row {
  min-height: 64px;
  padding: 12px 16px;
  --divider-inset: 68px;
  text-decoration: none;
  color: var(--color-text-primary);
}

.menu .list-row__sub { display: block; }

.out { margin-top: 24px; }

.out .list-row {
  width: 100%;
  min-height: 56px;
  border: 0;
  background: none;
  font: inherit;
  text-align: left;
  color: var(--color-error-ink);
}

.out .list-row__title { font-weight: 600; }

.ver {
  margin: 20px 0 0;
  text-align: center;
  font-size: 12px;
  color: var(--color-text-secondary);
}

@media (min-width: 1024px) {
  .page--mobile.profile-page { max-width: 1040px; }
  .profile-grid {
    display: grid;
    grid-template-columns: minmax(0, 4fr) minmax(0, 8fr);
    gap: 16px;
    align-items: start;
    padding-top: 24px;
  }
  .side { position: sticky; top: 24px; display: flex; flex-direction: column; gap: 16px; }
  .who {
    padding: 32px 20px 28px;
    border-radius: var(--radius-xl);
    background: var(--color-bg-primary);
    box-shadow: var(--shadow-sm);
  }
  .stats { grid-template-columns: 1fr; padding: 8px 20px; }
  .stats > div {
    flex-direction: row-reverse;
    justify-content: space-between;
    padding: 14px 0;
  }
  .stats > div + div { border-left: 0; border-top: 1px solid var(--color-divider); }
  .main > .sh:first-child { margin-top: 0; }
  .ver { display: none; }
}
</style>
