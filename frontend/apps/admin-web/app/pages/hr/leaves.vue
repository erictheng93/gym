<script lang="ts">
import { PAGES } from '~/constants'

const leaveShortDateFormatter = new Intl.DateTimeFormat('zh-TW', { month: 'numeric', day: 'numeric' })
const leaveWeekdayFormatter = new Intl.DateTimeFormat('zh-TW', { weekday: 'short' })

const AVATAR_TONES = ['avatar--lavender', 'avatar--peach', 'avatar--mint', '']

const LEAVE_TYPE_BADGE_MAP: Record<string, string> = {
  ANNUAL: 'badge-accent',
  SICK: 'badge-error',
  PERSONAL: 'badge-warning',
  MATERNITY: 'badge-purple',
  BEREAVEMENT: '',
  OTHER: 'badge-teal',
}

const leaveDateTimeFormatter = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

const LEAVE_STATUS_BADGE_MAP: Record<string, { label: string; variant: 'success' | 'warning' | 'error' | 'default' }> = {
  PENDING: { label: PAGES.HR.LEAVES.PENDING_APPROVAL, variant: 'warning' },
  APPROVED: { label: PAGES.HR.LEAVES.APPROVED, variant: 'success' },
  REJECTED: { label: PAGES.HR.LEAVES.REJECTED, variant: 'error' },
  CANCELLED: { label: PAGES.HR.LEAVES.CANCELLED, variant: 'default' },
}

const leaveTypeOptions = [
  { value: 'ANNUAL', label: PAGES.HR.LEAVES.ANNUAL, color: '#007aff' },
  { value: 'SICK', label: PAGES.HR.LEAVES.SICK, color: '#ff3b30' },
  { value: 'PERSONAL', label: PAGES.HR.LEAVES.PERSONAL, color: '#ff9500' },
  { value: 'MATERNITY', label: PAGES.HR.LEAVES.MATERNITY, color: '#af52de' },
  { value: 'BEREAVEMENT', label: PAGES.HR.LEAVES.BEREAVEMENT, color: '#8e8e93' },
  { value: 'OTHER', label: PAGES.HR.LEAVES.OTHER, color: '#5856d6' }
]

const statusOptions = [
  { value: '', label: '全部狀態' },
  { value: 'PENDING', label: PAGES.HR.LEAVES.PENDING_APPROVAL },
  { value: 'APPROVED', label: PAGES.HR.LEAVES.APPROVED },
  { value: 'REJECTED', label: PAGES.HR.LEAVES.REJECTED },
  { value: 'CANCELLED', label: PAGES.HR.LEAVES.CANCELLED }
]
</script>

<script setup lang="ts">
import { taipeiDate, toLocalDateString } from '@gym-nexus/shared/utils'
import { todayTaipei } from '~/utils/resign-date'
/**
 * 休假管理頁面
 *
 * 使用 @gym-nexus/ui 組件庫重構
 */
import { MESSAGES } from '~/constants'
import { apiErrorMessage } from '~/utils/api-error'
import { ApiError } from '~/composables/core/useFetch'
import { useLeaveRequests } from '~/composables/hr'
import AnnualLeaveQuota from '~/components/hr/AnnualLeaveQuota.vue'
import type { LeaveRequest, LeaveApprovalLog } from '~/types/schema'

definePageMeta({
  middleware: 'auth'
})

const { currentEmployee, checkAuth } = useAuth()
const {
  leaveRequests,
  leaveBalances,
  pendingApprovals,
  isPendingApprovalsFailed,
  earlyReturnLeaves,
  isLeavesLoading,
  leavesTotalCount,
  fetchLeaveBalances,
  fetchLeaveRequests,
  fetchPendingApprovals,
  fetchEarlyReturnLeaves,
  applyLeave,
  reviewLeave,
  cancelLeave,
  endLeaveEarly,
  fetchApprovalHistory
} = useLeaveRequests()

const activeTab = ref<'my-leaves' | 'apply' | 'approve' | 'early' | 'balance' | 'quota'>('my-leaves')
const selectedStatus = ref('')
const currentPage = ref(1)
const pageSize = 10

// 申請表單
type LeaveType = 'SICK' | 'ANNUAL' | 'PERSONAL' | 'MATERNITY' | 'BEREAVEMENT' | 'OTHER'
const applyForm = ref({
  leaveType: 'ANNUAL' as LeaveType,
  startDate: '',
  endDate: '',
  reason: '',
  isHalfDay: false,
  halfDayType: 'AM' as 'AM' | 'PM'
})

const isSubmitting = ref(false)
const showApplyModal = ref(false)
const showHistoryModal = ref(false)
const showReviewModal = ref(false)
const selectedLeaveHistory = ref<LeaveApprovalLog[]>([])
const selectedLeaveId = ref('')
const reviewData = ref<{ leaveId: string; action: 'APPROVE' | 'REJECT'; employeeName: string } | null>(null)
const reviewNotes = ref('')
// Rows with a write in flight, and notes kept from a refused review
const reviewingIds = ref(new Set<string>())
const cancellingIds = ref(new Set<string>())
const draftNotes: Record<string, string> = {}

onMounted(async () => {
  await checkAuth()
  if (currentEmployee.value?.id) {
    await loadData()
  }
})

const loadData = async () => {
  if (!currentEmployee.value?.id) return

  await Promise.all([
    fetchLeaveBalances(currentEmployee.value.id),
    fetchLeaveRequests({
      employeeId: currentEmployee.value.id,
      status: selectedStatus.value || undefined,
      page: currentPage.value,
      limit: pageSize
    }),
    fetchPendingApprovals(currentEmployee.value.id),
    fetchEarlyReturnLeaves()
  ])
}

// 監聽篩選條件變化
const loadRequests = () => {
  if (currentEmployee.value?.id) {
    fetchLeaveRequests({
      employeeId: currentEmployee.value.id,
      status: selectedStatus.value || undefined,
      page: currentPage.value,
      limit: pageSize
    })
  }
}
// A new filter starts at page 1; changing the page then does the single fetch
watch(selectedStatus, () => {
  if (currentPage.value === 1) loadRequests()
  else currentPage.value = 1
})
watch(currentPage, loadRequests)

// 計算申請天數
const calculateDays = computed(() => {
  if (!applyForm.value.startDate || !applyForm.value.endDate) return 0
  if (applyForm.value.isHalfDay) return 0.5

  const start = new Date(applyForm.value.startDate)
  const end = new Date(applyForm.value.endDate)
  const diffTime = Math.abs(end.getTime() - start.getTime())
  return Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1
})

// 取得假別餘額
const leaveBalancesMap = computed(() => {
  const map = new Map<string, typeof leaveBalances.value[0]>()
  for (const b of leaveBalances.value) {
    map.set(b.leave_type, b)
  }
  return map
})

const getBalance = (type: string) => {
  const balance = leaveBalancesMap.value.get(type)
  if (!balance) return { total: 0, used: 0, remaining: 0 }
  return {
    total: balance.total_days + balance.carried_over_days,
    used: balance.used_days,
    remaining: balance.total_days + balance.carried_over_days - balance.used_days - balance.pending_days
  }
}

const LEAVE_TYPE_LABEL_MAP: Record<string, string> = {
  ANNUAL: PAGES.HR.LEAVES.ANNUAL,
  SICK: PAGES.HR.LEAVES.SICK,
  PERSONAL: PAGES.HR.LEAVES.PERSONAL,
  MATERNITY: PAGES.HR.LEAVES.MATERNITY,
  BEREAVEMENT: PAGES.HR.LEAVES.BEREAVEMENT,
  OTHER: PAGES.HR.LEAVES.OTHER,
}

const getLeaveTypeLabel = (type: string) => LEAVE_TYPE_LABEL_MAP[type] || type
const getLeaveTypeBadge = (type: string) => LEAVE_TYPE_BADGE_MAP[type] ?? ''

const getUsagePercent = (type: string) => {
  const { total, used } = getBalance(type)
  return total > 0 ? (used / total) * 100 : 0
}

// 取得狀態 Badge
const getStatusBadgeConfig = (status: string): { label: string; variant: 'success' | 'warning' | 'error' | 'default' } => {
  return LEAVE_STATUS_BADGE_MAP[status] || { label: status, variant: 'default' }
}

// 格式化日期
const formatShortDate = (dateStr: string) => {
  const d = new Date(dateStr)
  return !dateStr || isNaN(d.getTime()) ? '—' : leaveShortDateFormatter.format(d)
}

const formatWeekday = (dateStr: string) => {
  const d = new Date(dateStr)
  return !dateStr || isNaN(d.getTime()) ? '' : leaveWeekdayFormatter.format(d)
}

const formatDateTime = (dateStr: string) => {
  if (!dateStr) return '—'
  const d = new Date(dateStr)
  return isNaN(d.getTime()) ? '—' : leaveDateTimeFormatter.format(d)
}

// 提交申請
const handleApply = async () => {
  if (!currentEmployee.value?.id || isSubmitting.value) return
  if (!applyForm.value.startDate || !applyForm.value.endDate) {
    alert('請選擇日期區間')
    return
  }

  isSubmitting.value = true
  try {
    await applyLeave({
      employeeId: currentEmployee.value.id,
      leaveType: applyForm.value.leaveType,
      startDate: applyForm.value.startDate,
      endDate: applyForm.value.endDate,
      reason: applyForm.value.reason,
      daysRequested: calculateDays.value,
      isHalfDay: applyForm.value.isHalfDay,
      halfDayType: applyForm.value.isHalfDay ? applyForm.value.halfDayType : undefined
    })

    // 重置表單
    applyForm.value = {
      leaveType: 'ANNUAL' as LeaveType,
      startDate: '',
      endDate: '',
      reason: '',
      isHalfDay: false,
      halfDayType: 'AM' as 'AM' | 'PM'
    }

    useToast().success(MESSAGES.SUCCESS.LEAVE_CREATED)
    showApplyModal.value = false
    activeTab.value = 'my-leaves'
    void loadData()
  } catch (error) {
    console.error('Apply leave failed:', error)
    useToast().error(apiErrorMessage(error, MESSAGES.ERRORS.LEAVE_CREATE_FAILED))
  } finally {
    isSubmitting.value = false
  }
}

// 取消申請
const leaveStarted = (startDate: string) => taipeiDate.format(new Date(startDate)) <= todayTaipei()

const handleCancel = async (leaveId: string) => {
  if (!currentEmployee.value?.id) return

  const { confirm } = useConfirm()
  const confirmed = await confirm({
    title: '取消休假申請',
    message: '確定要取消此休假申請嗎？此操作將通知相關人員。',
    type: 'warning'
  })

  if (!confirmed || cancellingIds.value.has(leaveId)) return

  cancellingIds.value.add(leaveId)
  try {
    const updated = await cancelLeave(leaveId, currentEmployee.value.id)
    const row = leaveRequests.value.find(r => r.id === leaveId)
    if (row) row.leave_status = updated?.leave_status ?? 'CANCELLED'
    useToast().success(MESSAGES.SUCCESS.LEAVE_CANCELLED)
    void loadData()
  } catch (error: unknown) {
    console.error('Cancel leave failed:', error)
    const errorMessage = error instanceof Error ? error.message : MESSAGES.ERRORS.LEAVE_CANCEL_FAILED
    useToast().error(errorMessage)
  } finally {
    cancellingIds.value.delete(leaveId)
  }
}

// 開啟審核 Modal
const openReviewModal = (leave: LeaveRequest, action: 'APPROVE' | 'REJECT') => {
  reviewData.value = {
    leaveId: leave.id,
    action,
    employeeName: (leave.employee as { full_name: string })?.full_name || '員工'
  }
  reviewNotes.value = draftNotes[leave.id] ?? ''
  showReviewModal.value = true
}

// 提交審核
const submitReview = async () => {
  if (!currentEmployee.value?.id || !reviewData.value) return
  const { leaveId: id, action } = reviewData.value
  if (reviewingIds.value.has(id)) return
  const notes = reviewNotes.value

  // The manager can go on to the next row while the server answers
  reviewingIds.value.add(id)
  draftNotes[id] = notes
  showReviewModal.value = false
  reviewData.value = null
  reviewNotes.value = ''

  try {
    await reviewLeave(id, currentEmployee.value.id, action, notes || undefined)
    delete draftNotes[id]
    pendingApprovals.value = pendingApprovals.value.filter(row => row.id !== id)
    useToast().success(action === 'APPROVE' ? MESSAGES.SUCCESS.LEAVE_APPROVED : MESSAGES.SUCCESS.LEAVE_REJECTED)
    void loadData()
  } catch (error) {
    console.error('Review failed:', error)
    useToast().error(apiErrorMessage(error, MESSAGES.ERRORS.LEAVE_REVIEW_FAILED))
    // Refused: someone else may have reviewed it already, so show the current list
    if (error instanceof ApiError) void loadData()
  } finally {
    reviewingIds.value.delete(id)
  }
}

// 提早銷假：員工提早回來上班，只退還沒休的天數
const earlyLeave = ref<LeaveRequest | null>(null)
const returnDate = ref('')
const earlyNotes = ref('')
const isEndingEarly = ref(false)
// Ending your own leave is another reviewer's to do
const teamLeaves = computed(() => earlyReturnLeaves.value.filter(leave => leave.employee_id !== currentEmployee.value?.id))

const openEarlyReturn = (leave: LeaveRequest) => {
  const today = todayTaipei()
  earlyLeave.value = leave
  returnDate.value = today < leave.end_date ? today : leave.end_date
  earlyNotes.value = ''
}

const earlyReturnError = computed(() => {
  const leave = earlyLeave.value
  if (!leave || (returnDate.value >= leave.start_date && returnDate.value <= leave.end_date)) return ''
  return `恢復上班日須介於 ${leave.start_date} 與 ${leave.end_date} 之間`
})
const earlyReturnDays = computed(() => {
  const leave = earlyLeave.value
  if (!leave || earlyReturnError.value) return null
  const taken = (Date.parse(returnDate.value) - Date.parse(leave.start_date)) / 86400000
  return { taken, returned: Number(leave.days_requested) - taken }
})

const submitEarlyReturn = async () => {
  if (!earlyLeave.value || !earlyReturnDays.value || isEndingEarly.value) return
  isEndingEarly.value = true
  try {
    await endLeaveEarly(earlyLeave.value.id, returnDate.value, earlyNotes.value.trim() || undefined)
    useToast().success(MESSAGES.SUCCESS.LEAVE_ENDED_EARLY)
    earlyLeave.value = null
    void loadData()
  } catch (error) {
    console.error('End leave early failed:', error)
    useToast().error(apiErrorMessage(error, MESSAGES.ERRORS.LEAVE_END_EARLY_FAILED))
  } finally {
    isEndingEarly.value = false
  }
}

// 特休額度分頁：後端只回傳有權設定的員工，沒有的人看不到分頁
const canSetQuota = ref(false)

// 查看審核歷程
const viewHistory = async (leaveId: string) => {
  selectedLeaveId.value = leaveId
  selectedLeaveHistory.value = await fetchApprovalHistory(leaveId)
  showHistoryModal.value = true
}

// 總頁數
const totalPages = computed(() => Math.ceil(leavesTotalCount.value / pageSize))

// 取得動作標籤
const getActionLabel = (action: string) => {
  const map: Record<string, string> = {
    SUBMIT: '提交申請',
    APPROVE: '核准',
    REJECT: '駁回',
    CANCEL: '取消',
    REVOKE: '撤回',
    END_EARLY: PAGES.HR.LEAVES.END_EARLY
  }
  return map[action] || action
}
</script>

<template>
  <PageContainer max-width="full" class="page leaves-page">
    <!-- Header -->
    <header class="page-header rise">
      <div>
        <NuxtLink to="/hr" class="eyebrow back-link">
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="m15 18-6-6 6-6" />
          </svg>
          {{ PAGES.HR.TITLE }}
        </NuxtLink>
        <h1 class="page-header__title">{{ PAGES.HR.LEAVES.TITLE }}</h1>
        <p class="page-header__subtitle">{{ PAGES.HR.LEAVES.DESCRIPTION }}</p>
      </div>
      <div class="page-header__actions">
        <button class="btn btn-primary" @click="showApplyModal = true">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <line x1="12" x2="12" y1="5" y2="19" />
            <line x1="5" x2="19" y1="12" y2="12" />
          </svg>
          {{ PAGES.HR.LEAVES.APPLY_LEAVE }}
        </button>
      </div>
    </header>

    <!-- Leave Balance Cards -->
    <div class="section-header section-header--first">
      <h2>{{ PAGES.HR.LEAVES.LEAVE_BALANCE }}</h2>
      <span class="caption">{{ new Date().getFullYear() }} 年度</span>
    </div>
    <div class="bento">
      <div
        v-for="(option, index) in leaveTypeOptions"
        :key="option.value"
        :class="['card', 'bal', 'span-2', 'rise', { 'bal--hero': option.value === 'ANNUAL' }]"
        :style="{ '--i': index }"
      >
        <div class="bal__top">
          <span>{{ option.label }}</span>
          <i class="bal__dot" :style="{ background: option.color }"></i>
        </div>
        <div class="bal__n">{{ getBalance(option.value).remaining }}<small>天</small></div>
        <div class="progress">
          <span :style="{ width: `${getUsagePercent(option.value)}%`, background: option.color }"></span>
        </div>
        <div class="bal__sub">
          <span>{{ PAGES.HR.LEAVES.TOTAL_DAYS }} {{ getBalance(option.value).total }}</span>
          <span>{{ PAGES.HR.LEAVES.USED_DAYS }} {{ getBalance(option.value).used }}</span>
        </div>
      </div>
    </div>

    <!-- Queue -->
    <div class="table-card rise queue-card" style="--i: 7">
      <div class="queue-bar">
        <div class="segmented" role="tablist">
          <button :aria-pressed="activeTab === 'my-leaves'" @click="activeTab = 'my-leaves'">
            {{ PAGES.HR.LEAVES.MY_LEAVES }}
          </button>
          <button :aria-pressed="activeTab === 'approve'" @click="activeTab = 'approve'">
            {{ PAGES.HR.LEAVES.PENDING_APPROVAL }}
            <span v-if="pendingApprovals.length > 0" class="tab-badge">{{ pendingApprovals.length }}</span>
          </button>
          <button v-if="teamLeaves.length || activeTab === 'early'" :aria-pressed="activeTab === 'early'" @click="activeTab = 'early'">
            {{ PAGES.HR.LEAVES.END_EARLY }}
          </button>
          <button :aria-pressed="activeTab === 'balance'" @click="activeTab = 'balance'">
            休假餘額明細
          </button>
          <button v-if="canSetQuota" :aria-pressed="activeTab === 'quota'" @click="activeTab = 'quota'">
            特休額度
          </button>
        </div>
        <div v-if="activeTab === 'my-leaves'" class="queue-bar__side">
          <select v-model="selectedStatus" class="select filter-select" aria-label="狀態篩選">
            <option v-for="opt in statusOptions" :key="opt.value" :value="opt.value">
              {{ opt.label }}
            </option>
          </select>
          <span class="q-count">共 <b>{{ leavesTotalCount }}</b> 筆</span>
        </div>
        <span v-else-if="activeTab === 'approve'" class="q-count">共 <b>{{ pendingApprovals.length }}</b> 筆待您審核</span>
      </div>

      <!-- My Leaves Tab -->
      <div v-if="activeTab === 'my-leaves'">
        <LoadingState v-if="isLeavesLoading && leaveRequests.length === 0" />

        <EmptyState
          v-else-if="leaveRequests.length === 0"
          :title="PAGES.HR.LEAVES.NO_LEAVES"
          icon="calendar"
          :action-label="PAGES.HR.LEAVES.APPLY_LEAVE"
          @action="showApplyModal = true"
        />

        <div v-else class="queue" :class="{ 'is-refreshing': isLeavesLoading }" :aria-busy="isLeavesLoading">
          <div
            v-for="(leave, index) in leaveRequests"
            :key="leave.id"
            class="q-row q-row--mine"
            :style="{ '--i': index }"
          >
            <div class="q-type">
              <span :class="['badge', getLeaveTypeBadge(leave.leave_type)]">{{ getLeaveTypeLabel(leave.leave_type) }}</span>
              <AppBadge
                :label="getStatusBadgeConfig(leave.leave_status).label"
                :variant="getStatusBadgeConfig(leave.leave_status).variant"
              />
            </div>

            <div class="q-when">
              <div class="range">
                {{ formatShortDate(leave.start_date) }} <i>→</i> {{ formatShortDate(leave.end_date) }}
              </div>
              <div class="meta">
                <span class="d">{{ leave.days_requested || calculateDays }} 天</span>
                <span v-if="leave.is_half_day">({{ leave.half_day_type === 'AM' ? '上午' : '下午' }})</span>
                <span v-if="formatWeekday(leave.start_date)">{{ formatWeekday(leave.start_date) }}起</span>
              </div>
            </div>

            <div class="q-reason-wrap">
              <p v-if="leave.reason" class="q-reason">{{ leave.reason }}</p>
              <div class="leave-meta">
                <span class="meta-item">
                  <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="12" cy="12" r="10" />
                    <polyline points="12 6 12 12 16 14" />
                  </svg>
                  {{ formatDateTime(leave.submitted_at || leave.date_created) }}
                </span>
                <span v-if="leave.approver" class="meta-item">
                  <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
                    <circle cx="12" cy="7" r="4" />
                  </svg>
                  {{ (leave.approver as { full_name: string }).full_name }}
                </span>
              </div>
            </div>

            <div class="q-act">
              <button class="icon-btn" title="查看歷程" aria-label="查看歷程" @click="viewHistory(leave.id)">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <polyline points="12 6 12 12 16 14" />
                </svg>
              </button>
              <button
                v-if="leave.leave_status === 'PENDING' || (leave.leave_status === 'APPROVED' && !leaveStarted(leave.start_date))"
                class="icon-btn icon-btn--danger"
                :title="cancellingIds.has(leave.id) ? '處理中…' : '取消申請'"
                :aria-label="cancellingIds.has(leave.id) ? '處理中…' : '取消申請'"
                :disabled="cancellingIds.has(leave.id)"
                @click="handleCancel(leave.id)"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <line x1="15" x2="9" y1="9" y2="15" />
                  <line x1="9" x2="15" y1="9" y2="15" />
                </svg>
              </button>
            </div>
          </div>
        </div>

        <DataPagination
          v-if="totalPages > 1"
          v-model="currentPage"
          :total-pages="totalPages"
          class="queue-pagination"
        />
      </div>

      <!-- Approve Tab -->
      <div v-if="activeTab === 'approve'">
        <EmptyState
          v-if="isPendingApprovalsFailed && pendingApprovals.length === 0"
          title="無法載入待審核申請"
          icon="alert-circle"
          action-label="重試"
          @action="loadData"
        />

        <EmptyState
          v-else-if="pendingApprovals.length === 0"
          title="目前沒有待審核的申請"
          icon="check"
        />

        <template v-else>
          <div class="queue">
            <div
              v-for="(leave, index) in pendingApprovals"
              :key="leave.id"
              class="q-row"
              :style="{ '--i': index }"
            >
              <div class="q-who">
                <span :class="['avatar', AVATAR_TONES[index % AVATAR_TONES.length]]">
                  {{ ((leave.employee as { full_name: string })?.full_name || '?')[0] }}
                </span>
                <div>
                  <b>{{ (leave.employee as { full_name: string })?.full_name }}</b>
                  <span class="sub">{{ (leave.employee as { employee_code: string })?.employee_code }}</span>
                </div>
              </div>

              <div class="q-when">
                <div class="range">
                  {{ formatShortDate(leave.start_date) }} <i>→</i> {{ formatShortDate(leave.end_date) }}
                </div>
                <div class="meta">
                  <span :class="['badge', getLeaveTypeBadge(leave.leave_type)]">{{ getLeaveTypeLabel(leave.leave_type) }}</span>
                  <span class="d">{{ leave.days_requested }} 天</span>
                  <span v-if="formatWeekday(leave.start_date)">{{ formatWeekday(leave.start_date) }}起</span>
                </div>
              </div>

              <p class="q-reason">{{ leave.reason }}</p>

              <div class="q-act">
                <button v-if="reviewingIds.has(leave.id)" class="btn btn-secondary" disabled>處理中…</button>
                <template v-else>
                  <button v-if="leave.employee_id !== currentEmployee?.id" class="btn btn-reject" @click="openReviewModal(leave, 'REJECT')">
                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                      <line x1="18" x2="6" y1="6" y2="18" />
                      <line x1="6" x2="18" y1="6" y2="18" />
                    </svg>
                    {{ PAGES.HR.LEAVES.REJECT }}
                  </button>
                  <button class="btn btn-approve" @click="openReviewModal(leave, 'APPROVE')">
                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                    {{ PAGES.HR.LEAVES.APPROVE }}
                  </button>
                </template>
              </div>
            </div>
          </div>
          <div class="table-footer">
            <span>核准或駁回前會開啟確認視窗，可附審核備註（選填）</span>
            <span>已審核的申請可在「我的休假」查看歷程</span>
          </div>
        </template>
      </div>

      <!-- Early Return Tab -->
      <div v-if="activeTab === 'early'">
        <EmptyState v-if="teamLeaves.length === 0" title="目前沒有可提早銷假的休假" icon="calendar" />
        <template v-else>
          <div class="queue">
            <div v-for="(leave, index) in teamLeaves" :key="leave.id" class="q-row" :style="{ '--i': index }">
              <div class="q-who">
                <span :class="['avatar', AVATAR_TONES[index % AVATAR_TONES.length]]">{{ (leave.employee?.full_name || '?')[0] }}</span>
                <b>{{ leave.employee?.full_name }}</b>
              </div>
              <div class="q-when">
                <div class="range">
                  {{ formatShortDate(leave.start_date) }} <i>→</i> {{ formatShortDate(leave.end_date) }}
                </div>
                <div class="meta">
                  <span :class="['badge', getLeaveTypeBadge(leave.leave_type)]">{{ getLeaveTypeLabel(leave.leave_type) }}</span>
                  <span class="d">{{ leave.days_requested }} 天</span>
                </div>
              </div>
              <p class="q-reason">{{ leave.reason }}</p>
              <div class="q-act">
                <button class="btn btn-secondary" @click="openEarlyReturn(leave)">{{ PAGES.HR.LEAVES.END_EARLY }}</button>
              </div>
            </div>
          </div>
          <div class="table-footer">
            <span>員工提早回來上班時使用，只退還沒休的天數</span>
            <span>列出已開始，且結束未滿 31 天的休假</span>
          </div>
        </template>
      </div>

      <!-- Annual Leave Quota Tab -->
      <AnnualLeaveQuota v-show="activeTab === 'quota'" @loaded="count => { canSetQuota ||= count > 0 }" />

      <!-- Balance Detail Tab -->
      <div v-if="activeTab === 'balance'" class="balance-table">
        <div class="table-header">
          <div class="table-cell">假別</div>
          <div class="table-cell">年度總額</div>
          <div class="table-cell">已使用</div>
          <div class="table-cell">待審核</div>
          <div class="table-cell">剩餘</div>
          <div class="table-cell">使用率</div>
        </div>
        <div
          v-for="option in leaveTypeOptions"
          :key="option.value"
          class="table-row"
        >
          <div class="table-cell" data-label="假別">
            <span :class="['badge', getLeaveTypeBadge(option.value)]">{{ option.label }}</span>
          </div>
          <div class="table-cell" data-label="年度總額">{{ getBalance(option.value).total }} 天</div>
          <div class="table-cell" data-label="已使用">{{ getBalance(option.value).used }} 天</div>
          <div class="table-cell" data-label="待審核">
            {{ leaveBalancesMap.get(option.value)?.pending_days || 0 }} 天
          </div>
          <div class="table-cell" data-label="剩餘">
            <strong :class="{ 'is-empty': getBalance(option.value).remaining < 1 }">
              {{ getBalance(option.value).remaining }} 天
            </strong>
          </div>
          <div class="table-cell" data-label="使用率">
            <div class="usage-bar">
              <div class="progress">
                <span :style="{ width: `${getUsagePercent(option.value)}%`, background: option.color }"></span>
              </div>
              <span class="usage-text">{{ Math.round(getUsagePercent(option.value)) }}%</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div v-if="activeTab === 'balance'" class="bento balance-summary">
      <div class="card card-pad summary-card rise" style="--i: 0">
        <div class="summary-icon summary-icon--accent">
          <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="4" rx="2" ry="2" /><line x1="16" x2="16" y1="2" y2="6" /><line x1="8" x2="8" y1="2" y2="6" /><line x1="3" x2="21" y1="10" y2="10" /></svg>
        </div>
        <div class="summary-content">
          <span class="summary-label">年度總額</span>
          <span class="summary-value">{{ leaveBalances.reduce((sum, b) => sum + b.total_days + b.carried_over_days, 0) }} 天</span>
        </div>
      </div>
      <div class="card card-pad summary-card rise" style="--i: 1">
        <div class="summary-icon summary-icon--success">
          <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
        </div>
        <div class="summary-content">
          <span class="summary-label">已使用</span>
          <span class="summary-value">{{ leaveBalances.reduce((sum, b) => sum + b.used_days, 0) }} 天</span>
        </div>
      </div>
      <div class="card card-pad summary-card rise" style="--i: 2">
        <div class="summary-icon summary-icon--warning">
          <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></svg>
        </div>
        <div class="summary-content">
          <span class="summary-label">待審核</span>
          <span class="summary-value">{{ leaveBalances.reduce((sum, b) => sum + b.pending_days, 0) }} 天</span>
        </div>
      </div>
      <div class="card card-pad summary-card rise" style="--i: 3">
        <div class="summary-icon summary-icon--purple">
          <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></svg>
        </div>
        <div class="summary-content">
          <span class="summary-label">剩餘可用</span>
          <span class="summary-value">{{ leaveBalances.reduce((sum, b) => sum + (b.total_days + b.carried_over_days - b.used_days - b.pending_days), 0) }} 天</span>
        </div>
      </div>
    </div>


    <!-- Apply Modal -->
    <Teleport to="body">
      <Transition name="modal">
        <div v-if="showApplyModal" class="modal-overlay" @click.self="showApplyModal = false">
          <div class="modal-content">
            <div class="modal-header">
              <h3>{{ PAGES.HR.LEAVES.APPLY_LEAVE }}</h3>
              <button class="modal-close" @click="showApplyModal = false">
                <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="18" x2="6" y1="6" y2="18" />
                  <line x1="6" x2="18" y1="6" y2="18" />
                </svg>
              </button>
            </div>

            <div class="modal-body">
              <!-- Leave Type -->
              <div class="form-group">
                <label class="form-label">{{ PAGES.HR.LEAVES.SELECT_LEAVE_TYPE }}</label>
                <div class="type-selector">
                  <button
                    v-for="option in leaveTypeOptions"
                    :key="option.value"
                    :class="['type-option', { active: applyForm.leaveType === option.value }]"
                    :style="{ '--type-color': option.color }"
                    @click="applyForm.leaveType = option.value as LeaveType"
                  >
                    {{ option.label }}
                  </button>
                </div>
                <div class="type-balance">
                  剩餘 {{ getBalance(applyForm.leaveType).remaining }} 天
                </div>
              </div>

              <!-- Date Range -->
              <div class="form-group">
                <label class="form-label">{{ PAGES.HR.LEAVES.SELECT_DATE_RANGE }}</label>
                <div class="date-inputs">
                  <input
                    v-model="applyForm.startDate"
                    type="date"
                    class="input"
                    :min="toLocalDateString()"
                  />
                  <span class="date-to">至</span>
                  <input
                    v-model="applyForm.endDate"
                    type="date"
                    class="input"
                    :min="applyForm.startDate || toLocalDateString()"
                  />
                </div>
              </div>

              <!-- Half Day -->
              <div class="form-group">
                <label class="checkbox-label">
                  <input v-model="applyForm.isHalfDay" type="checkbox" class="checkbox" />
                  <span>半天假</span>
                </label>
                <div v-if="applyForm.isHalfDay" class="half-day-options">
                  <label :class="['radio-label', { active: applyForm.halfDayType === 'AM' }]">
                    <input v-model="applyForm.halfDayType" type="radio" value="AM" />
                    上午
                  </label>
                  <label :class="['radio-label', { active: applyForm.halfDayType === 'PM' }]">
                    <input v-model="applyForm.halfDayType" type="radio" value="PM" />
                    下午
                  </label>
                </div>
              </div>

              <!-- Days Summary -->
              <div v-if="calculateDays > 0" class="days-summary">
                <span>申請天數：</span>
                <strong>{{ calculateDays }} 天</strong>
              </div>

              <!-- Reason -->
              <div class="form-group">
                <label class="form-label">{{ PAGES.HR.LEAVES.REASON }}</label>
                <textarea
                  v-model="applyForm.reason"
                  class="input textarea"
                  rows="3"
                  placeholder="請輸入請假原因..."
                ></textarea>
              </div>
            </div>

            <div class="modal-footer">
              <button class="btn btn-ghost" @click="showApplyModal = false">取消</button>
              <button
                class="btn btn-primary"
                :disabled="isSubmitting || !applyForm.startDate || !applyForm.endDate"
                @click="handleApply"
              >
                <span v-if="isSubmitting" class="btn-spinner"></span>
                <template v-else>{{ PAGES.HR.LEAVES.SUBMIT }}</template>
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- History Modal -->
    <Teleport to="body">
      <Transition name="modal">
        <div v-if="showHistoryModal" class="modal-overlay" @click.self="showHistoryModal = false">
          <div class="modal-content modal-sm">
            <div class="modal-header">
              <h3>{{ PAGES.HR.LEAVES.APPROVAL_HISTORY }}</h3>
              <button class="modal-close" @click="showHistoryModal = false">
                <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="18" x2="6" y1="6" y2="18" />
                  <line x1="6" x2="18" y1="6" y2="18" />
                </svg>
              </button>
            </div>

            <div class="modal-body">
              <div class="timeline">
                <div
                  v-for="log in selectedLeaveHistory"
                  :key="log.id"
                  class="timeline-item"
                >
                  <div class="timeline-dot" :class="log.action.toLowerCase()"></div>
                  <div class="timeline-content">
                    <div class="timeline-header">
                      <span class="timeline-action">{{ getActionLabel(log.action) }}</span>
                      <span class="timeline-time">{{ formatDateTime(log.date_created) }}</span>
                    </div>
                    <div v-if="log.action_by" class="timeline-actor">
                      {{ typeof log.action_by === 'object' ? (log.action_by as { full_name: string }).full_name : '系統' }}
                    </div>
                    <p v-if="log.notes" class="timeline-notes">{{ log.notes }}</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- Review Modal -->
    <Teleport to="body">
      <Transition name="modal">
        <div v-if="showReviewModal && reviewData" class="modal-overlay" @click.self="showReviewModal = false">
          <div class="modal-content modal-sm">
            <div class="modal-header">
              <h3>{{ reviewData.action === 'APPROVE' ? '核准' : '駁回' }}休假申請</h3>
              <button class="modal-close" @click="showReviewModal = false">
                <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="18" x2="6" y1="6" y2="18" />
                  <line x1="6" x2="18" y1="6" y2="18" />
                </svg>
              </button>
            </div>

            <div class="modal-body">
              <div class="review-confirmation">
                <div
                  class="review-icon"
                  :class="reviewData.action === 'APPROVE' ? 'approve' : 'reject'"
                >
                  <svg v-if="reviewData.action === 'APPROVE'" xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                  <svg v-else xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <line x1="18" x2="6" y1="6" y2="18" />
                    <line x1="6" x2="18" y1="6" y2="18" />
                  </svg>
                </div>
                <p class="review-message">
                  確定要{{ reviewData.action === 'APPROVE' ? '核准' : '駁回' }}
                  <strong>{{ reviewData.employeeName }}</strong> 的休假申請嗎？
                </p>
              </div>

              <div class="form-group">
                <label class="form-label">審核備註（選填）</label>
                <textarea
                  v-model="reviewNotes"
                  class="input textarea"
                  rows="3"
                  :placeholder="reviewData.action === 'APPROVE' ? '例：請注意工作交接' : '例：請重新選擇日期'"
                ></textarea>
              </div>
            </div>

            <div class="modal-footer">
              <button class="btn btn-ghost" @click="showReviewModal = false">取消</button>
              <button
                :class="['btn', reviewData.action === 'APPROVE' ? 'btn-approve' : 'btn-error']"
                @click="submitReview"
              >
                確認{{ reviewData.action === 'APPROVE' ? '核准' : '駁回' }}
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- Early Return Modal -->
    <Teleport to="body">
      <Transition name="modal">
        <div v-if="earlyLeave" class="modal-overlay" @click.self="earlyLeave = null">
          <div class="modal-content modal-sm" role="dialog" aria-modal="true" aria-labelledby="early-return-title">
            <div class="modal-header">
              <h3 id="early-return-title">{{ PAGES.HR.LEAVES.END_EARLY }}</h3>
              <button class="modal-close" aria-label="關閉" @click="earlyLeave = null">
                <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="18" x2="6" y1="6" y2="18" />
                  <line x1="6" x2="18" y1="6" y2="18" />
                </svg>
              </button>
            </div>
            <div class="modal-body">
              <p class="early-who">
                <strong>{{ earlyLeave.employee?.full_name }}</strong>
                {{ getLeaveTypeLabel(earlyLeave.leave_type) }}
                {{ formatShortDate(earlyLeave.start_date) }} → {{ formatShortDate(earlyLeave.end_date) }}
              </p>
              <div class="form-group">
                <label class="form-label" for="early-return-date">恢復上班日</label>
                <input id="early-return-date" v-model="returnDate" type="date" class="input" :min="earlyLeave.start_date" :max="earlyLeave.end_date" />
              </div>
              <div class="days-summary" role="status">
                <span v-if="earlyReturnError">{{ earlyReturnError }}</span>
                <span v-else-if="earlyReturnDays?.taken === 0">尚未休假，取消整張假單並退回 <strong>{{ earlyReturnDays.returned }} 天</strong></span>
                <span v-else-if="earlyReturnDays">已休 {{ earlyReturnDays.taken }} 天，退回 <strong>{{ earlyReturnDays.returned }} 天</strong></span>
              </div>
              <div class="form-group">
                <label class="form-label" for="early-return-notes">備註（選填）</label>
                <textarea id="early-return-notes" v-model="earlyNotes" class="input textarea" rows="2" maxlength="1000"></textarea>
              </div>
            </div>
            <div class="modal-footer">
              <button class="btn btn-ghost" @click="earlyLeave = null">取消</button>
              <button class="btn btn-primary" :disabled="isEndingEarly || !earlyReturnDays" @click="submitEarlyReturn">
                <span v-if="isEndingEarly" class="btn-spinner"></span>
                <template v-else>確認銷假</template>
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </PageContainer>
</template>

<style scoped>
.back-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  color: var(--color-accent);
  text-decoration: none;
  text-transform: none;
  letter-spacing: 0;
  transition: opacity var(--duration-fast);
}

.back-link:hover {
  opacity: 0.7;
}

.section-header--first {
  margin-top: 0;
}

/* Balance bento */
.span-2 {
  grid-column: span 2;
}

.bal {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  position: relative;
}

.bal__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text-secondary);
}

.bal__dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.bal__n {
  font: 700 40px / 1 var(--font-display);
  letter-spacing: -0.04em;
  font-variant-numeric: tabular-nums;
}

.bal__n small {
  font-size: 14px;
  letter-spacing: 0;
  font-weight: 600;
  color: var(--color-text-secondary);
  margin-left: 3px;
}

.bal__sub {
  font-size: 12px;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
  display: flex;
  justify-content: space-between;
}

.bal .progress {
  height: 5px;
}

.bal--hero {
  background: linear-gradient(180deg, var(--color-accent-light) 0%, var(--color-bg-primary) 70%);
}

/* Queue */
.queue-card {
  margin-top: 24px;
}

.queue-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px;
  padding: 16px 20px;
}

/* The tabs do not fit a phone: scroll instead of wrapping the labels */
.queue-bar .segmented {
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
}

.queue-bar .segmented button {
  flex: none;
  white-space: nowrap;
}

.queue-bar__side {
  display: flex;
  align-items: center;
  gap: 16px;
}

.filter-select {
  width: auto;
  min-width: 160px;
}

.result-count {
  white-space: nowrap;
}

.q-count {
  white-space: nowrap;
  font-size: 13px;
  color: var(--color-text-secondary);
}

.q-count b {
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
}

.tab-badge {
  display: inline-grid;
  place-items: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  margin-left: 4px;
  border-radius: var(--radius-full);
  background: var(--color-error-fill);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
}

.queue {
  display: flex;
  flex-direction: column;
}

.q-row {
  display: grid;
  grid-template-columns: 200px 240px minmax(0, 1fr) auto;
  gap: 20px;
  align-items: center;
  padding: 18px 20px;
  border-top: 1px solid var(--color-divider);
  transition: background var(--duration-fast);
}

.q-row:hover {
  background: var(--color-accent-light);
}

.q-who {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.q-who b {
  display: block;
  font-weight: 600;
  font-size: 15px;
}

.q-who .sub {
  font-size: 12px;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.q-type {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.q-when .range {
  font: 700 20px / 1.2 var(--font-display);
  letter-spacing: -0.01em;
  font-variant-numeric: tabular-nums;
  display: flex;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
}

.q-when .range i {
  font-style: normal;
  color: var(--color-text-quaternary);
  font-weight: 400;
}

.q-when .meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
  font-size: 13px;
  color: var(--color-text-secondary);
}

.q-when .meta .d {
  font-weight: 600;
  color: var(--color-text-primary);
}

.q-reason {
  margin: 0;
  font-size: 14px;
  line-height: 1.5;
  color: var(--color-text-secondary);
  padding-left: 14px;
  border-left: 3px solid var(--color-bg-tertiary);
}

.q-reason-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.leave-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-lg);
  padding-left: 17px;
}

.meta-item {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  font-size: 12px;
  color: var(--color-text-secondary);
}

.q-act {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}

.q-act .btn {
  height: 44px;
  padding: 0 20px;
}

.btn-approve {
  color: #fff;
  background: linear-gradient(180deg, #3dd164 0%, #2fb855 100%);
  box-shadow: 0 1px 2px rgba(36, 138, 61, 0.25), 0 6px 14px rgba(52, 199, 89, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.22);
}

.btn-approve:hover {
  background: linear-gradient(180deg, #34c75a 0%, #29a84d 100%);
}

.btn-reject {
  color: var(--color-error-ink);
  background: var(--color-error-light);
}

.btn-reject:hover {
  background: rgba(255, 59, 48, 0.16);
}

.icon-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.icon-btn--danger:hover {
  background: var(--color-error-light);
  color: var(--color-error-ink);
}

.early-who {
  margin-bottom: var(--space-lg);
  color: var(--color-text-secondary);
}

.early-who strong {
  color: var(--color-text-primary);
}

.queue-pagination {
  padding: 16px 20px;
  border-top: 1px solid var(--color-divider);
}

/* Modal */
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
  padding: var(--space-lg);
}

.modal-content {
  background: var(--color-bg-primary);
  border-radius: var(--radius-2xl);
  width: 100%;
  max-width: 500px;
  max-height: 90vh;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.modal-sm {
  max-width: 400px;
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-lg) var(--space-xl);
  border-bottom: 1px solid var(--color-divider);
}

.modal-header h3 {
  font-size: 18px;
  font-weight: 600;
}

.modal-close {
  width: 32px;
  height: 32px;
  border-radius: var(--radius-full);
  border: none;
  background: var(--color-bg-secondary);
  color: var(--color-text-secondary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all var(--duration-fast);
}

.modal-close:hover {
  background: var(--color-bg-tertiary);
  color: var(--color-text-primary);
}

.modal-body {
  padding: var(--space-xl);
  overflow-y: auto;
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-md);
  padding: var(--space-lg) var(--space-xl);
  border-top: 1px solid var(--color-divider);
}

/* Form */
.form-group {
  margin-bottom: var(--space-xl);
}

.form-label {
  display: block;
  font-size: 14px;
  font-weight: 500;
  color: var(--color-text-secondary);
  margin-bottom: var(--space-sm);
}

.type-selector {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm);
}

.type-option {
  padding: var(--space-sm) var(--space-md);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 13px;
  cursor: pointer;
  transition: all var(--duration-fast);
}

.type-option:hover {
  border-color: var(--type-color);
  color: var(--type-color);
}

.type-option.active {
  background: var(--type-color);
  border-color: var(--type-color);
  color: white;
}

.type-balance {
  margin-top: var(--space-sm);
  font-size: 13px;
  color: var(--color-text-tertiary);
}

.date-inputs {
  display: flex;
  align-items: center;
  gap: var(--space-md);
}

.date-inputs .input {
  flex: 1;
}

.date-to {
  color: var(--color-text-tertiary);
}

.checkbox-label {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  cursor: pointer;
}

.checkbox {
  width: 18px;
  height: 18px;
  accent-color: var(--color-accent);
}

.half-day-options {
  display: flex;
  gap: var(--space-md);
  margin-top: var(--space-md);
}

.radio-label {
  padding: var(--space-sm) var(--space-lg);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  cursor: pointer;
  transition: all var(--duration-fast);
}

.radio-label input {
  display: none;
}

.radio-label.active {
  background: var(--color-accent-fill);
  border-color: var(--color-accent);
  color: white;
}

.days-summary {
  padding: var(--space-md);
  background: var(--color-bg-secondary);
  border-radius: var(--radius-md);
  text-align: center;
  margin-bottom: var(--space-xl);
}

.days-summary strong {
  color: var(--color-accent);
  font-size: 18px;
}

.textarea {
  resize: vertical;
  min-height: 80px;
}

.btn-spinner {
  width: 18px;
  height: 18px;
  border: 2px solid rgba(255, 255, 255, 0.3);
  border-top-color: white;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

/* Timeline */
.timeline {
  position: relative;
  padding-left: var(--space-xl);
}

.timeline::before {
  content: '';
  position: absolute;
  left: 6px;
  top: 8px;
  bottom: 8px;
  width: 2px;
  background: var(--color-border);
}

.timeline-item {
  position: relative;
  padding-bottom: var(--space-lg);
}

.timeline-item:last-child {
  padding-bottom: 0;
}

.timeline-dot {
  position: absolute;
  left: -22px;
  top: 4px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--color-bg-tertiary);
  border: 2px solid var(--color-border);
}

.timeline-dot.submit {
  background: var(--color-accent-fill);
  border-color: var(--color-accent);
}

.timeline-dot.approve {
  background: var(--color-success);
  border-color: var(--color-success);
}

.timeline-dot.reject {
  background: var(--color-error-fill);
  border-color: var(--color-error);
}

.timeline-dot.cancel {
  background: var(--color-text-tertiary);
  border-color: var(--color-text-tertiary);
}

.timeline-content {
  background: var(--color-bg-secondary);
  border-radius: var(--radius-md);
  padding: var(--space-md);
}

.timeline-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--space-xs);
}

.timeline-action {
  font-weight: 600;
  color: var(--color-text-primary);
}

.timeline-time {
  font-size: 12px;
  color: var(--color-text-tertiary);
}

.timeline-actor {
  font-size: 13px;
  color: var(--color-text-secondary);
  margin-bottom: var(--space-xs);
}

.timeline-notes {
  font-size: 13px;
  color: var(--color-text-tertiary);
  font-style: italic;
}

/* Review Modal */
.review-confirmation {
  text-align: center;
  margin-bottom: var(--space-xl);
}

.review-icon {
  width: 64px;
  height: 64px;
  border-radius: var(--radius-full);
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0 auto var(--space-lg);
}

.review-icon.approve {
  background: rgba(52, 199, 89, 0.15);
  color: var(--color-success);
}

.review-icon.reject {
  background: rgba(255, 59, 48, 0.15);
  color: var(--color-error);
}

.review-message {
  font-size: 15px;
  color: var(--color-text-secondary);
  line-height: 1.5;
}

.review-message strong {
  color: var(--color-text-primary);
}

.btn-error {
  background: var(--color-error-fill);
  color: white;
}

.btn-error:hover {
  background: color-mix(in srgb, var(--color-error) 88%, #000);
}

/* Modal Transitions */
.modal-enter-active,
.modal-leave-active {
  transition: opacity 0.3s var(--ease-out);
}

.modal-enter-active .modal-content,
.modal-leave-active .modal-content {
  transition: transform 0.3s var(--ease-out);
}

.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}

.modal-enter-from .modal-content,
.modal-leave-to .modal-content {
  transform: scale(0.95) translateY(20px);
}

/* Balance Detail Tab */
.table-header,
.table-row {
  display: grid;
  grid-template-columns: 1.2fr 1fr 1fr 1fr 1fr 1.5fr;
  gap: var(--space-md);
  padding: 14px 20px;
  border-top: 1px solid var(--color-divider);
}

.table-header {
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text-secondary);
}

.table-row {
  align-items: center;
  transition: background var(--duration-fast);
}

.table-row:hover {
  background: var(--color-accent-light);
}

.table-cell {
  display: flex;
  align-items: center;
  font-size: 14px;
  color: var(--color-text-primary);
}

.is-empty {
  color: var(--color-error-ink);
}

.usage-bar {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 10px;
}

.usage-bar .progress {
  flex: 1;
}

.usage-text {
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-secondary);
  min-width: 34px;
  text-align: right;
}

.balance-summary {
  margin-top: var(--card-gap);
}

.summary-card {
  grid-column: span 3;
  display: flex;
  align-items: center;
  gap: var(--space-md);
}

.summary-icon {
  width: 48px;
  height: 48px;
  border-radius: var(--radius-lg);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.summary-icon--accent {
  background: var(--color-accent-light);
  color: var(--color-accent-ink);
}

.summary-icon--success {
  background: var(--color-success-light);
  color: var(--color-success-ink);
}

.summary-icon--warning {
  background: var(--color-warning-light);
  color: var(--color-warning-ink);
}

.summary-icon--purple {
  background: rgba(175, 82, 222, 0.12);
  color: #8944ab;
}

.summary-content {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}

.summary-label {
  font-size: 13px;
  color: var(--color-text-secondary);
}

.summary-value {
  font-size: 20px;
  font-weight: 600;
  color: var(--color-text-primary);
}

/* Responsive */
@media (max-width: 900px) {
  .span-2 {
    grid-column: span 6;
  }

  .summary-card {
    grid-column: span 6;
  }

  .q-row {
    grid-template-columns: 1fr;
    gap: 12px;
  }

  .q-act {
    justify-content: flex-start;
  }
}

@media (max-width: 640px) {
  .page-header {
    flex-direction: column;
    align-items: stretch;
  }

  .page-header .btn {
    width: 100%;
  }

  .span-2 {
    grid-column: span 12;
  }

  .summary-card {
    grid-column: span 12;
  }

  .q-act .btn {
    flex: 1;
  }

  .date-inputs {
    flex-direction: column;
  }

  .date-to {
    display: none;
  }

  .table-header {
    display: none;
  }

  .table-row {
    grid-template-columns: 1fr;
    gap: var(--space-sm);
  }

  .table-cell {
    justify-content: space-between;
  }

  .table-cell::before {
    content: attr(data-label);
    font-weight: 600;
    color: var(--color-text-secondary);
    font-size: 12px;
  }
}
</style>
