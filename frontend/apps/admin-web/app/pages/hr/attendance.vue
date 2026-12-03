<script lang="ts">
// 格式化器快取
const attendanceTimeFormatter = new Intl.DateTimeFormat('zh-TW', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false
})

const attendanceDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  weekday: 'long'
})

const attendanceTimeOnlyFormatter = new Intl.DateTimeFormat('zh-TW', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
})

const attendanceDateShortFormatter = new Intl.DateTimeFormat('zh-TW', {
  month: 'short',
  day: 'numeric',
  weekday: 'short'
})
</script>

<script setup lang="ts">
/**
 * 考勤打卡頁面
 *
 * 使用 @gym-nexus/ui 組件庫重構
 */
import { PAGES } from '~/constants'
import { useAttendance } from '~/composables/hr'

definePageMeta({
  middleware: 'auth'
})

const { currentEmployee, checkAuth } = useAuth()
const { fetchBranches } = useBranches()
const {
  recentAttendances,
  isLoading: isAttendanceLoading,
  getTodayAttendance,
  fetchRecentAttendances,
  performCheckIn: checkIn,
  performCheckOut: checkOut
} = useAttendance()

// 當前員工今日考勤記錄
const todayAttendance = ref<Awaited<ReturnType<typeof getTodayAttendance>> | null>(null)

// 使用 null 作為初始值避免 SSR hydration mismatch
const currentTime = ref<Date | null>(null)
const isProcessing = ref(false)
const locationInfo = ref<{ ip?: string; gps?: string }>({})
const showSuccessAnimation = ref(false)
const successMessage = ref('')
const isClient = ref(false)

// 更新當前時間
let timeInterval: ReturnType<typeof setInterval>
let successAnimationTimer: ReturnType<typeof setTimeout> | null = null

onMounted(async () => {
  // 標記已在客戶端
  isClient.value = true
  currentTime.value = new Date()

  timeInterval = setInterval(() => {
    currentTime.value = new Date()
  }, 1000)

  await Promise.all([
    checkAuth(),
    fetchBranches()
  ])
  await loadAttendanceData()

  // 取得位置資訊
  fetchLocationInfo()
})

onUnmounted(() => {
  clearInterval(timeInterval)
  if (successAnimationTimer) {
    clearTimeout(successAnimationTimer)
    successAnimationTimer = null
  }
})

// 載入考勤資料
const loadAttendanceData = async () => {
  if (!currentEmployee.value?.id) return

  const [attendance] = await Promise.all([
    getTodayAttendance(currentEmployee.value.id),
    fetchRecentAttendances(currentEmployee.value.id, 7)
  ])
  todayAttendance.value = attendance
}

// 取得位置資訊
const fetchLocationInfo = async () => {
  // 取得 IP - 透過後端 API 獲取，避免 CSP 問題
  // 注意：若需要 IP 功能，應在後端實作 /api/ip endpoint
  // 目前暫時跳過 IP 取得，因為外部 API 被 CSP 阻擋

  // 取得 GPS - 先檢查權限狀態
  // 目前 Permissions-Policy 設定為 geolocation=()，表示禁用
  // 若需要此功能，需修改 nuxt.config.ts 中的 Permissions-Policy 為 geolocation=(self)
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return
  }

  // 使用 Permissions API 檢查是否被 Permissions-Policy 阻擋
  if (navigator.permissions) {
    try {
      const permissionStatus = await navigator.permissions.query({ name: 'geolocation' })
      // 如果權限被拒絕或不可用，不嘗試呼叫 geolocation API
      if (permissionStatus.state === 'denied') {
        return
      }
    } catch {
      // Permissions API 查詢失敗，可能被 Permissions-Policy 阻擋
      return
    }
  }

  // 嘗試取得位置
  navigator.geolocation.getCurrentPosition(
    (position) => {
      locationInfo.value.gps = `${position.coords.latitude},${position.coords.longitude}`
    },
    () => {
      // 位置取得失敗，靜默處理
    },
    { timeout: 5000, enableHighAccuracy: false }
  )
}

// 格式化時間
const formatTime = (date: Date) => attendanceTimeFormatter.format(date)
const formatDate = (date: Date) => attendanceDateFormatter.format(date)
const formatTimeOnly = (dateStr: string) => attendanceTimeOnlyFormatter.format(new Date(dateStr))
const formatDateShort = (dateStr: string) => attendanceDateShortFormatter.format(new Date(dateStr))

// 計算工時
const calculateWorkHours = computed(() => {
  if (!todayAttendance.value?.check_in || !currentTime.value) return null

  const checkInTime = new Date(todayAttendance.value.check_in)
  const checkOutTime = todayAttendance.value.check_out
    ? new Date(todayAttendance.value.check_out)
    : currentTime.value

  const diffMs = checkOutTime.getTime() - checkInTime.getTime()
  const hours = Math.floor(diffMs / (1000 * 60 * 60))
  const minutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60))

  return { hours, minutes }
})

// 打卡狀態
const attendanceStatus = computed(() => {
  if (!todayAttendance.value?.check_in) {
    return { status: 'not_checked', label: PAGES.HR.ATTENDANCE.NOT_CHECKED, class: 'status-idle' }
  }
  if (!todayAttendance.value.check_out) {
    return { status: 'checked_in', label: PAGES.HR.ATTENDANCE.CHECKED_IN, class: 'status-working' }
  }
  return { status: 'checked_out', label: PAGES.HR.ATTENDANCE.CHECKED_OUT, class: 'status-done' }
})

// 執行打卡
const handleCheckIn = async () => {
  if (!currentEmployee.value?.id || !currentEmployee.value?.branch_id || isProcessing.value) return

  isProcessing.value = true
  try {
    const result = await checkIn({
      employeeId: currentEmployee.value.id,
      branchId: currentEmployee.value.branch_id
    })
    todayAttendance.value = result
    successMessage.value = PAGES.HR.ATTENDANCE.CHECK_IN + '成功'
    showSuccessAnimation.value = true
    if (successAnimationTimer) clearTimeout(successAnimationTimer)
    successAnimationTimer = setTimeout(() => {
      showSuccessAnimation.value = false
      successAnimationTimer = null
    }, 2000)
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : '打卡失敗'
    alert(errorMessage)
  } finally {
    isProcessing.value = false
  }
}

const handleCheckOut = async () => {
  if (!todayAttendance.value?.id || isProcessing.value) return

  isProcessing.value = true
  try {
    const result = await checkOut(todayAttendance.value.id)
    todayAttendance.value = result
    successMessage.value = PAGES.HR.ATTENDANCE.CHECK_OUT + '成功'
    showSuccessAnimation.value = true
    if (successAnimationTimer) clearTimeout(successAnimationTimer)
    successAnimationTimer = setTimeout(() => {
      showSuccessAnimation.value = false
      successAnimationTimer = null
    }, 2000)
    // 重新取得紀錄
    if (currentEmployee.value?.id) {
      await fetchRecentAttendances(currentEmployee.value.id, 7)
    }
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : '打卡失敗'
    alert(errorMessage)
  } finally {
    isProcessing.value = false
  }
}
// 狀態 Badge 靜態對照表
const STATUS_BADGE_MAP: Record<string, { label: string; variant: 'success' | 'warning' | 'error' | 'accent' | 'default' }> = {
  PRESENT: { label: PAGES.HR.ATTENDANCE.PRESENT, variant: 'success' },
  LATE: { label: PAGES.HR.ATTENDANCE.LATE, variant: 'warning' },
  EARLY_LEAVE: { label: PAGES.HR.ATTENDANCE.EARLY_LEAVE, variant: 'warning' },
  ABSENT: { label: PAGES.HR.ATTENDANCE.ABSENT, variant: 'error' },
  LEAVE: { label: PAGES.HR.ATTENDANCE.ON_LEAVE, variant: 'accent' }
}

// 取得狀態 Badge
const getStatusBadgeConfig = (status: string): { label: string; variant: 'success' | 'warning' | 'error' | 'accent' | 'default' } => {
  return STATUS_BADGE_MAP[status] || { label: status, variant: 'default' }
}

// 當前分店名稱
const currentBranchName = computed(() => {
  return currentEmployee.value?.branch_name || ''
})

// 時鐘：HH:MM 大字，秒數降為小字
const clockParts = computed(() => {
  if (!currentTime.value) return null
  const [h = '--', m = '--', sec = '--'] = formatTime(currentTime.value).split(':')
  return { h, m, sec }
})

// 今日工時環（目標 8 小時）
const WORK_TARGET_HOURS = 8
const RING_LENGTH = 264
const workedHours = computed(() =>
  calculateWorkHours.value ? calculateWorkHours.value.hours + calculateWorkHours.value.minutes / 60 : 0
)
const ringOffset = computed(() =>
  RING_LENGTH * (1 - Math.min(workedHours.value / WORK_TARGET_HOURS, 1))
)
const remainingLabel = computed(() => {
  const left = Math.max(WORK_TARGET_HOURS * 60 - Math.floor(workedHours.value * 60), 0)
  return `${Math.floor(left / 60)}h ${left % 60}m`
})
const showRemaining = computed(() => !!todayAttendance.value?.check_in && !todayAttendance.value.check_out && workedHours.value < WORK_TARGET_HOURS)
</script>

<template>
  <main class="page attendance-page">
    <!-- Success Animation Overlay -->
    <Transition name="success">
      <div v-if="showSuccessAnimation" class="success-overlay">
        <div class="success-content">
          <div class="success-icon">
            <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
              <polyline points="22 4 12 14.01 9 11.01" />
            </svg>
          </div>
          <p class="success-text">{{ successMessage }}</p>
        </div>
      </div>
    </Transition>

    <!-- Header -->
    <header class="page-header rise">
      <div>
        <NuxtLink to="/hr" class="eyebrow back-link">
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="m15 18-6-6 6-6" />
          </svg>
          {{ PAGES.HR.TITLE }}
        </NuxtLink>
        <h1 class="page-header__title">{{ PAGES.HR.ATTENDANCE.TITLE }}</h1>
        <p class="page-header__subtitle">{{ PAGES.HR.ATTENDANCE.DESCRIPTION }}</p>
      </div>
    </header>

    <div class="bento">
      <!-- Punch Hero -->
      <section class="card card--ink punch-hero span-8 rise" style="--i: 1">
        <div class="punch-hero__top">
          <span class="eyebrow">打卡時間</span>
          <span class="live" :class="`live--${attendanceStatus.status}`">{{ attendanceStatus.label }}</span>
        </div>
        <div>
          <div v-if="clockParts" class="clock">
            {{ clockParts.h }}<span class="colon">:</span>{{ clockParts.m }}<em>{{ clockParts.sec }}</em>
          </div>
          <div v-else class="clock">--<span class="colon">:</span>--</div>
          <div class="punch-hero__date">{{ currentTime ? formatDate(currentTime) : '載入中...' }}</div>
        </div>
        <div class="punch-hero__bottom">
          <div class="action-buttons">
            <button
              v-if="!todayAttendance?.check_in"
              class="punch punch--in"
              :disabled="isProcessing || isAttendanceLoading"
              @click="handleCheckIn"
            >
              <span class="punch__ic">
                <span v-if="isProcessing" class="btn-spinner"></span>
                <svg v-else xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
                  <polyline points="10 17 15 12 10 7" />
                  <line x1="15" x2="3" y1="12" y2="12" />
                </svg>
              </span>
              {{ PAGES.HR.ATTENDANCE.CHECK_IN }}
            </button>

            <button
              v-else-if="!todayAttendance?.check_out"
              class="punch punch--out"
              :disabled="isProcessing"
              @click="handleCheckOut"
            >
              <span class="punch__ic">
                <span v-if="isProcessing" class="btn-spinner"></span>
                <svg v-else xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                  <polyline points="16 17 21 12 16 7" />
                  <line x1="21" x2="9" y1="12" y2="12" />
                </svg>
              </span>
              {{ PAGES.HR.ATTENDANCE.CHECK_OUT }}
            </button>

            <div v-else class="completed-message">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                <polyline points="22 4 12 14.01 9 11.01" />
              </svg>
              <span>今日打卡已完成</span>
            </div>
          </div>

          <div v-if="locationInfo.ip || locationInfo.gps" class="punch-hero__loc">
            <div v-if="locationInfo.ip">{{ PAGES.HR.ATTENDANCE.IP_ADDRESS }}<b>{{ locationInfo.ip }}</b></div>
            <div v-if="currentBranchName">分店<b>{{ currentBranchName }}</b></div>
          </div>
        </div>
      </section>

      <!-- Today Hours -->
      <section class="card card-pad span-4 rise" style="--i: 2">
        <div class="card__header">
          <h2 class="card__title">今日工時</h2>
          <span v-if="todayAttendance?.check_in" class="badge badge--dot" :class="todayAttendance.check_out ? 'badge-accent' : 'badge-success'">
            {{ todayAttendance.check_out ? '已完成' : '進行中' }}
          </span>
        </div>
        <div class="ringwrap">
          <svg class="ring" viewBox="0 0 100 100">
            <g transform="rotate(-90 50 50)">
              <circle class="ring-track" cx="50" cy="50" r="42" />
              <circle
                class="ring-fill"
                cx="50"
                cy="50"
                r="42"
                :style="{ strokeDasharray: RING_LENGTH, strokeDashoffset: ringOffset, '--len': RING_LENGTH }"
              />
            </g>
          </svg>
          <div>
            <div class="ringnum">{{ calculateWorkHours ? `${calculateWorkHours.hours}h ${calculateWorkHours.minutes}m` : '--' }}</div>
            <div class="caption ring-caption">{{ PAGES.HR.ATTENDANCE.WORK_HOURS }} · 目標 {{ WORK_TARGET_HOURS }} 小時</div>
          </div>
        </div>
        <div class="times">
          <div class="t t--in">
            <span class="t__ic">
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
                <polyline points="10 17 15 12 10 7" />
                <line x1="15" x2="3" y1="12" y2="12" />
              </svg>
            </span>
            <div>
              <span>{{ PAGES.HR.ATTENDANCE.CHECK_IN }}</span>
              <b>{{ todayAttendance?.check_in ? formatTimeOnly(todayAttendance.check_in) : '--:--' }}</b>
            </div>
          </div>
          <div class="t t--out">
            <span class="t__ic">
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <polyline points="16 17 21 12 16 7" />
                <line x1="21" x2="9" y1="12" y2="12" />
              </svg>
            </span>
            <div>
              <span>{{ PAGES.HR.ATTENDANCE.CHECK_OUT }}</span>
              <b>{{ todayAttendance?.check_out ? formatTimeOnly(todayAttendance.check_out) : '--:--' }}</b>
            </div>
          </div>
        </div>
        <div v-if="showRemaining" class="remain">
          <span>距離滿 {{ WORK_TARGET_HOURS }} 小時還差</span>
          <b>{{ remainingLabel }}</b>
        </div>
      </section>
    </div>

    <!-- Recent Records -->
    <div class="section-header"><h2>{{ PAGES.HR.ATTENDANCE.RECENT_RECORDS }}</h2></div>

    <LoadingState v-if="isAttendanceLoading" />

    <EmptyState
      v-else-if="recentAttendances.length === 0"
      :title="PAGES.HR.ATTENDANCE.NO_RECORDS"
      icon="calendar"
    />

    <div v-else class="table-card rise" style="--i: 3">
      <table class="table timesheet">
        <thead>
          <tr>
            <th>日期</th>
            <th>狀態</th>
            <th class="col-num">上班</th>
            <th class="col-num">下班</th>
            <th class="col-num">工時</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="record in recentAttendances" :key="record.id">
            <td><b class="date-text">{{ formatDateShort(record.attendance_date || record.date_created) }}</b></td>
            <td>
              <span class="badge badge--dot" :class="`badge-${getStatusBadgeConfig(record.attendance_status).variant}`">
                {{ getStatusBadgeConfig(record.attendance_status).label }}
              </span>
            </td>
            <td class="col-num mono" :class="{ dash: !record.check_in }">{{ record.check_in ? formatTimeOnly(record.check_in) : '--:--' }}</td>
            <td class="col-num mono" :class="{ dash: !record.check_out }">{{ record.check_out ? formatTimeOnly(record.check_out) : '--:--' }}</td>
            <td class="col-num mono" :class="{ dash: !record.work_hours }">{{ record.work_hours ? `${record.work_hours.toFixed(1)}h` : '--' }}</td>
          </tr>
        </tbody>
      </table>
      <div class="table-footer">
        <span>顯示最近 {{ recentAttendances.length }} 筆</span>
        <span>工時以實際上下班時間計算</span>
      </div>
    </div>
  </main>
</template>

<style scoped>
/* Success Overlay */
.success-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.4);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
}

.success-content {
  text-align: center;
  animation: pop var(--duration-slow) var(--ease-out);
}

.success-icon {
  width: 100px;
  height: 100px;
  border-radius: 50%;
  background: var(--color-success);
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  margin: 0 auto var(--space-lg);
}

.success-text {
  font-size: 20px;
  font-weight: 600;
  color: #fff;
}

.success-enter-active,
.success-leave-active {
  transition: opacity var(--duration-normal) var(--ease-out);
}

.success-enter-from,
.success-leave-to {
  opacity: 0;
}

.back-link {
  text-decoration: none;
  color: var(--color-accent);
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

/* Punch hero */
.punch-hero {
  padding: 40px 40px 32px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  min-height: 440px;
  position: relative;
  overflow: hidden;
}

.punch-hero__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.live {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0 14px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.1);
  color: rgba(245, 245, 247, 0.8);
  font-size: 13px;
  font-weight: 600;
}

.live::before {
  content: '';
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: currentColor;
}

.live--checked_in {
  background: rgba(48, 209, 88, 0.16);
  color: #30d158;
}

.live--checked_in::before {
  animation: beat 2s ease-in-out infinite;
}

.live--checked_out {
  background: rgba(10, 132, 255, 0.18);
  color: #64d2ff;
}

@keyframes beat {
  50% {
    opacity: 0.35;
    transform: scale(0.8);
  }
}

.clock {
  font: 700 clamp(84px, 9.6vw, 132px) / 0.95 var(--font-display);
  letter-spacing: -0.05em;
  font-variant-numeric: tabular-nums;
  margin: 28px 0 10px;
}

.clock em {
  font-style: normal;
  font-size: 0.42em;
  letter-spacing: -0.02em;
  color: rgba(245, 245, 247, 0.5);
  margin-left: 6px;
  font-weight: 600;
}

.clock .colon {
  color: rgba(245, 245, 247, 0.4);
}

.punch-hero__date {
  font-size: 16px;
  color: rgba(245, 245, 247, 0.72);
}

.punch-hero__bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  margin-top: 36px;
  flex-wrap: wrap;
}

.punch {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 14px;
  height: 68px;
  padding: 0 34px 0 24px;
  border: 0;
  border-radius: 99px;
  background: #fff;
  color: #1c1c1e;
  font: 700 19px / 1 var(--font-body);
  cursor: pointer;
  box-shadow: var(--shadow-lg);
  transition: transform var(--duration-fast) var(--ease-out);
}

.punch:active:not(:disabled) {
  transform: scale(0.97);
}

.punch:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.punch__ic {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  color: #fff;
}

.punch--in .punch__ic {
  background: var(--color-accent);
}

.punch--out .punch__ic {
  background: var(--color-warning);
}

.punch::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow: 0 0 0 0 rgba(255, 159, 10, 0.5);
  animation: ping 2.4s ease-out infinite;
  pointer-events: none;
}

.punch--in::after {
  box-shadow: 0 0 0 0 rgba(0, 122, 255, 0.5);
  animation-name: ping-blue;
}

.punch:disabled::after {
  animation: none;
}

@keyframes ping {
  70%,
  100% {
    box-shadow: 0 0 0 18px rgba(255, 159, 10, 0);
  }
}

@keyframes ping-blue {
  70%,
  100% {
    box-shadow: 0 0 0 18px rgba(0, 122, 255, 0);
  }
}

.btn-spinner {
  width: 20px;
  height: 20px;
  border: 3px solid rgba(255, 255, 255, 0.4);
  border-top-color: #fff;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.completed-message {
  display: inline-flex;
  align-items: center;
  gap: var(--space-md);
  color: #64d2ff;
  font-size: 16px;
  font-weight: 600;
}

.punch-hero__loc {
  display: flex;
  gap: 20px;
  font-size: 13px;
  color: rgba(245, 245, 247, 0.66);
}

.punch-hero__loc b {
  display: block;
  color: #f5f5f7;
  font: 600 14px / 1.3 var(--font-mono);
  margin-top: 2px;
}

/* Today hours */
.ringwrap {
  display: flex;
  align-items: center;
  gap: 20px;
}

.ringwrap .ring {
  --size: 132px;
  --stroke: 12px;
  flex-shrink: 0;
}

.ringwrap .ring-fill {
  stroke: var(--color-success);
}

.ringnum {
  font: 700 36px / 1 var(--font-display);
  letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
}

.ring-caption {
  margin-top: 6px;
}

.times {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-top: 20px;
}

.t {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px;
  border-radius: 16px;
  background: var(--color-bg-quaternary);
}

.t__ic {
  width: 36px;
  height: 36px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.t span:not(.t__ic) {
  display: block;
  font-size: 12px;
  color: var(--color-text-secondary);
}

.t b {
  font: 700 20px / 1.2 var(--font-display);
  font-variant-numeric: tabular-nums;
}

.t--in .t__ic {
  background: var(--color-success-light);
  color: var(--color-success-ink);
}

.t--out .t__ic {
  background: var(--color-bg-tertiary);
  color: var(--color-text-secondary);
}

.t--out b {
  color: var(--color-text-secondary);
}

.remain {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 12px;
  padding: 14px 16px;
  border-radius: 16px;
  background: var(--color-success-light);
  color: var(--color-success-ink);
  font-size: 13px;
  font-weight: 600;
}

.remain b {
  font: 700 18px var(--font-display);
  font-variant-numeric: tabular-nums;
}

/* Timesheet */
.date-text {
  font-weight: 600;
}

.timesheet td.mono {
  font-variant-numeric: tabular-nums;
}

.dash {
  color: var(--color-text-secondary);
}

@media (max-width: 900px) {
  .bento > * {
    grid-column: 1 / -1;
  }

  .punch-hero {
    padding: 28px 24px;
    min-height: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .punch::after,
  .live::before {
    animation: none;
  }
}
</style>
