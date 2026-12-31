<script lang="ts">
const reportDateFormatter = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'short', day: 'numeric', weekday: 'short' })
const reportTimeFormatter = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit' })
</script>

<script setup lang="ts">
import { taipeiDate } from '@gym-nexus/shared/utils'
import { useFetch } from '~/composables/core/useFetch'
import { apiErrorMessage } from '~/utils/api-error'
import { MESSAGES } from '~/constants'
import { useAttendance } from '~/composables/hr'

definePageMeta({
  middleware: 'auth'
})

const { fetchMonthlyAttendanceStats, fetchEmployeeMonthlyAttendance } = useAttendance()
const { branches, fetchBranches } = useBranches()

const { user } = useAuth()
const { apiFetch } = useFetch()
const toast = useToast()
const editingPunch = ref('')
const correctedEnd = ref('')
const savingPunch = ref(false)
const canCorrect = computed(() => ['admin', 'manager'].includes(user.value?.role ?? '') && user.value?.employeeId !== selectedEmployee.value?.id)

async function editPunch(id: string, end: string) {
  editingPunch.value = id
  correctedEnd.value = new Date(Date.parse(end) + 8 * 3600000).toISOString().slice(0, 16)
  await nextTick()
  const input = document.getElementById('corrected-end')
  input?.focus()
  input?.closest('form')?.scrollIntoView?.({ block: 'nearest' }) // the form opens below the row, maybe out of view
}
// The focused form is gone by now; without this the dialog no longer hears Escape
async function focusEdit(id: string) {
  await nextTick()
  document.getElementById('edit-' + id)?.focus()
}
function cancelEdit() {
  const id = editingPunch.value
  editingPunch.value = ''
  focusEdit(id)
}
async function savePunch() {
  const employee = selectedEmployee.value
  if (!employee || !correctedEnd.value || savingPunch.value) return
  savingPunch.value = true
  const id = editingPunch.value
  try {
    const { data } = await apiFetch<Record<string, unknown>>(`/attendances/${id}`, { method: 'PATCH', body: { corrected_check_out: correctedEnd.value + ':00+08:00' } })
    const row = employeeAttendances.value.find(att => att.id === id)
    if (row && data) {
      for (const key of ['check_out', 'work_hours', 'overtime_hours', 'early_leave_minutes', 'attendance_status'] as const) {
        if (data[key] !== undefined) Object.assign(row, { [key]: data[key] })
      }
    }
    editingPunch.value = ''
    toast.success('下班時間已更正，可重新產生待核准薪資')
    focusEdit(id)
    // reload behind the rows; the detail only if it is still open on the corrected employee
    if (showDetailModal.value && selectedEmployee.value?.id === employee.id) {
      void viewDetail({ employeeId: employee.id, employeeName: employee.name }, true)
    }
    void loadStats(true)
  } catch (error) {
    toast.error(apiErrorMessage(error, '更正下班時間失敗'))
  } finally {
    savingPunch.value = false
  }
}

const selectedBranch = ref('')
const today = taipeiDate.format(new Date())
const selectedYear = ref(Number(today.slice(0, 4)))
const selectedMonth = ref(Number(today.slice(5, 7)))
const isLoading = ref(false)
const stats = ref<Awaited<ReturnType<typeof fetchMonthlyAttendanceStats>>>([])
const showDetailModal = ref(false)
const selectedEmployee = ref<{ id: string; name: string } | null>(null)
const employeeAttendances = ref<Awaited<ReturnType<typeof fetchEmployeeMonthlyAttendance>>>([])
const isLoadingDetail = ref(false)
const detailFailed = ref(false)

const years = computed(() => {
  const currentYear = Number(today.slice(0, 4))
  return [currentYear, currentYear - 1, currentYear - 2]
})

const months = [
  { value: 1, label: '一月' },
  { value: 2, label: '二月' },
  { value: 3, label: '三月' },
  { value: 4, label: '四月' },
  { value: 5, label: '五月' },
  { value: 6, label: '六月' },
  { value: 7, label: '七月' },
  { value: 8, label: '八月' },
  { value: 9, label: '九月' },
  { value: 10, label: '十月' },
  { value: 11, label: '十一月' },
  { value: 12, label: '十二月' }
]

let statsRequest = 0
// which filter / whose month the rows on screen answer: a failed reload of the same one keeps them
let statsKey = ''
let detailKey = ''
const loadStats = async (force = false) => {
  const request = ++statsRequest
  const query = {
    branchId: selectedBranch.value || undefined,
    year: selectedYear.value,
    month: selectedMonth.value
  }
  const key = JSON.stringify(query)
  isLoading.value = true
  try {
    const result = await fetchMonthlyAttendanceStats(query, force)
    if (request !== statsRequest) return
    stats.value = result
    statsKey = key
  } catch (error) {
    if (request !== statsRequest) return
    if (statsKey !== key) stats.value = []
    toast.error(apiErrorMessage(error, '無法載入月度考勤統計'))
  } finally {
    if (request === statsRequest) isLoading.value = false
  }
}

onMounted(async () => {
  await Promise.all([
    fetchBranches(),
    loadStats()
  ])
})

watch([selectedBranch, selectedYear, selectedMonth], () => {
  loadStats()
})

let detailRequest = 0
const viewDetail = async (employee: { employeeId: string; employeeName: string }, force = false) => {
  const request = ++detailRequest
  // another employee's rows and half-typed correction must not carry over
  if (selectedEmployee.value?.id !== employee.employeeId) editingPunch.value = ''
  const key = `${employee.employeeId}-${selectedYear.value}-${selectedMonth.value}`
  if (detailKey !== key) {
    employeeAttendances.value = []
    detailKey = ''
  }
  selectedEmployee.value = { id: employee.employeeId, name: employee.employeeName }
  showDetailModal.value = true
  isLoadingDetail.value = true
  detailFailed.value = false

  try {
    const rows = await fetchEmployeeMonthlyAttendance(
      employee.employeeId,
      selectedYear.value,
      selectedMonth.value,
      force
    )
    if (request !== detailRequest) return
    employeeAttendances.value = rows
    detailKey = key
  } catch (error) {
    if (request !== detailRequest) return
    detailFailed.value = true
    toast.error(apiErrorMessage(error, '無法載入考勤明細'))
  } finally {
    if (request === detailRequest) isLoadingDetail.value = false
  }
}

const formatDate = (dateStr: string) => {
  const date = new Date(dateStr)
  if (Number.isNaN(date.getTime())) return dateStr || '—'
  return reportDateFormatter.format(date)
}

const formatTime = (timeStr: string | null) => {
  if (!timeStr) return '—'
  const date = new Date(timeStr)
  if (Number.isNaN(date.getTime())) return timeStr
  return reportTimeFormatter.format(date)
}

const formatHours = (hours: number) => {
  return hours.toFixed(1)
}

const AVATAR_TONES = ['', 'avatar--lavender', 'avatar--peach', 'avatar--mint']

// 2736.5 -> ['2,736', '.5']
const splitHours = (hours: number) => {
  const [int = '0', dec = '0'] = hours.toFixed(1).split('.')
  return { int: Number(int).toLocaleString('en-US'), dec: `.${dec}` }
}

const overtimeShare = computed(() => {
  const s = summaryStats.value
  return s && s.totalWorkHours > 0 ? ((s.totalOvertimeHours / s.totalWorkHours) * 100).toFixed(1) : '0.0'
})

const selectedBranchName = computed(
  () => branches.value.find(b => b.id === selectedBranch.value)?.name || MESSAGES.COMMON.ALL_BRANCHES
)

const formatMinutes = (minutes: number) => {
  if (minutes < 60) return `${minutes} 分鐘`
  const hours = Math.floor(minutes / 60)
  const mins = minutes % 60
  return `${hours} 小時 ${mins} 分鐘`
}

const getStatusLabel = (status: string) => {
  const map: Record<string, { label: string; class: string }> = {
    PRESENT: { label: '正常', class: 'badge-success' },
    ABSENT: { label: '缺勤', class: 'badge-error' },
    LATE: { label: '遲到', class: 'badge-warning' },
    EARLY_LEAVE: { label: '早退', class: 'badge-warning' },
    LEAVE: { label: '休假', class: 'badge-accent' }
  }
  return map[status] || { label: status, class: '' }
}

// Summary statistics
const summaryStats = computed(() => {
  if (stats.value.length === 0) return null

  const total = stats.value.reduce((acc, s) => ({
    presentDays: acc.presentDays + s.presentDays,
    absentDays: acc.absentDays + s.absentDays,
    lateDays: acc.lateDays + s.lateDays,
    leaveDays: acc.leaveDays + s.leaveDays,
    totalWorkHours: acc.totalWorkHours + s.totalWorkHours,
    totalOvertimeHours: acc.totalOvertimeHours + s.totalOvertimeHours
  }), {
    presentDays: 0,
    absentDays: 0,
    lateDays: 0,
    leaveDays: 0,
    totalWorkHours: 0,
    totalOvertimeHours: 0
  })

  return {
    ...total,
    employeeCount: stats.value.length,
    avgWorkHours: total.totalWorkHours / stats.value.length
  }
})
</script>

<template>
  <main class="page">
    <!-- Header -->
    <header class="page-header rise">
      <div>
        <NuxtLink to="/hr" class="eyebrow back-link">
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="m15 18-6-6 6-6" />
          </svg>
          人資管理
        </NuxtLink>
        <h1 class="page-header__title">月度考勤報表</h1>
        <p class="page-header__subtitle">查看員工每月出勤統計</p>
      </div>
      <div class="page-header__actions filters">
        <label class="field-inline">分店
          <select v-model="selectedBranch" class="select">
            <option value="">{{ MESSAGES.COMMON.ALL_BRANCHES }}</option>
            <option v-for="branch in branches" :key="branch.id" :value="branch.id">
              {{ branch.name }}
            </option>
          </select>
        </label>
        <label class="field-inline">年
          <select v-model="selectedYear" class="select select--sm">
            <option v-for="year in years" :key="year" :value="year">{{ year }} 年</option>
          </select>
        </label>
        <label class="field-inline">月
          <select v-model="selectedMonth" class="select select--sm">
            <option v-for="month in months" :key="month.value" :value="month.value">
              {{ month.label }}
            </option>
          </select>
        </label>
      </div>
    </header>

    <!-- Summary -->
    <div v-if="summaryStats" class="bento" :class="{ 'is-refreshing': isLoading }" :aria-busy="isLoading">
      <section class="card card--ink hero span-6 rise" style="--i: 1">
        <div>
          <div class="eyebrow">{{ selectedYear }} 年 {{ selectedMonth }} 月 · {{ selectedBranchName }}</div>
          <div class="display-number">{{ splitHours(summaryStats.totalWorkHours).int }}<small>{{ splitHours(summaryStats.totalWorkHours).dec }} 小時</small></div>
          <div class="caption hero__caption">全體員工總工時</div>
        </div>
        <div class="hero__row">
          <div><b>{{ formatHours(summaryStats.totalOvertimeHours) }}</b><span>總加班（小時）</span></div>
          <div><b>{{ overtimeShare }}%</b><span>加班占工時</span></div>
        </div>
      </section>

      <section class="card tile span-3 rise" style="--i: 2">
        <span class="tile__ic tile__ic--sky">
          <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
            <circle cx="9" cy="7" r="4" />
            <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
            <path d="M16 3.13a4 4 0 0 1 0 7.75" />
          </svg>
        </span>
        <div>
          <div class="metric">{{ summaryStats.employeeCount }}<small>人</small></div>
          <div class="footnote">員工人數</div>
        </div>
      </section>

      <section class="card tile span-3 rise" style="--i: 3">
        <span class="tile__ic tile__ic--mint">
          <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
            <polyline points="22 4 12 14.01 9 11.01" />
          </svg>
        </span>
        <div>
          <div class="metric">{{ summaryStats.presentDays }}<small>天</small></div>
          <div class="footnote">總出勤天數</div>
        </div>
      </section>
    </div>

    <!-- Loading State -->
    <div v-if="isLoading && stats.length === 0" class="loading-state">
      <div class="loading-spinner-large" />
      <p class="text-secondary mt-md">{{ MESSAGES.ACTIONS.LOADING }}</p>
    </div>

    <!-- Empty State -->
    <div v-else-if="stats.length === 0" class="empty-state card">
      <div class="empty-state__art">
        <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 3v18h18" />
          <path d="m19 9-5 5-4-4-3 3" />
        </svg>
      </div>
      <h3 class="empty-state__title">無考勤資料</h3>
      <p class="empty-state__desc">選定的期間內沒有考勤紀錄</p>
    </div>

    <!-- Data Table -->
    <div v-else class="table-card rise" :class="{ 'is-refreshing': isLoading }" :aria-busy="isLoading" style="--i: 4; margin-top: 16px">
      <div class="table-toolbar">
        <h2 class="card__title toolbar-title">員工月度統計</h2>
        <span class="caption legend">欄位顏色：<span class="pill pill--err pill--xs">缺勤</span> <span class="pill pill--warn pill--xs">遲到</span></span>
      </div>
      <div class="table-scroll">
        <table class="table">
          <thead>
            <tr>
              <th>員工</th>
              <th class="col-num">出勤天數</th>
              <th class="col-num">缺勤</th>
              <th class="col-num">遲到</th>
              <th class="col-num">休假</th>
              <th class="col-num">工時 <span class="th-unit">(小時)</span></th>
              <th class="col-num">加班 <span class="th-unit">(小時)</span></th>
              <th class="col-num">遲到時數</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, index) in stats" :key="row.employeeId">
              <td>
                <div class="who">
                  <span class="avatar" :class="AVATAR_TONES[index % AVATAR_TONES.length]">{{ row.employeeName[0] }}</span>
                  <div>
                    <b>{{ row.employeeName }}</b>
                    <span>{{ row.employeeCode }}</span>
                  </div>
                </div>
              </td>
              <td class="col-num"><span class="pill pill--ok">{{ row.presentDays }}</span></td>
              <td class="col-num">
                <span v-if="row.absentDays > 0" class="pill pill--err">{{ row.absentDays }}</span>
                <span v-else class="zero">0</span>
              </td>
              <td class="col-num">
                <span v-if="row.lateDays > 0" class="pill pill--warn">{{ row.lateDays }}</span>
                <span v-else class="zero">0</span>
              </td>
              <td class="col-num mono"><span :class="{ zero: !row.leaveDays }">{{ row.leaveDays }}</span></td>
              <td class="col-num mono"><b class="hours">{{ formatHours(row.totalWorkHours) }}</b></td>
              <td class="col-num mono">
                <span v-if="row.totalOvertimeHours > 0" class="pill pill--acc">{{ formatHours(row.totalOvertimeHours) }}</span>
                <span v-else class="zero">{{ formatHours(row.totalOvertimeHours) }}</span>
              </td>
              <td class="col-num mono" :class="{ late: row.totalLateMinutes > 30 }">
                <span v-if="row.totalLateMinutes > 0">{{ formatMinutes(row.totalLateMinutes) }}</span>
                <span v-else class="zero">—</span>
              </td>
              <td class="col-num">
                <button class="detail" title="查看詳情" @click="viewDetail(row)">
                  明細
                  <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                    <path d="m9 18 6-6-6-6" />
                  </svg>
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="table-footer">
        <span>共 {{ stats.length }} 位員工 · 點擊「明細」查看當月每日考勤</span>
        <span>遲到超過 30 分鐘以橘色標示</span>
      </div>
    </div>

    <!-- Detail Modal -->
    <AppModal v-model="showDetailModal" max-width="xl" :title="`${selectedEmployee?.name} - ${selectedYear}年${selectedMonth}月 考勤明細`">
      <div v-if="isLoadingDetail && employeeAttendances.length === 0" class="loading-state">
        <div class="loading-spinner" />
      </div>

      <div v-else-if="employeeAttendances.length === 0" class="empty-state-small">
        <p class="text-secondary">{{ detailFailed ? '無法載入考勤明細' : '此月份無考勤紀錄' }}</p>
      </div>

      <div v-else class="detail-table-wrapper" :class="{ 'is-refreshing': isLoadingDetail }" :aria-busy="isLoadingDetail">
        <table class="detail-table">
          <thead>
            <tr>
              <th>日期</th>
              <th>狀態</th>
              <th>上班</th>
              <th>下班</th>
              <th>工時</th>
              <th>加班</th>
              <th>遲到</th>
              <th v-if="canCorrect" aria-label="操作" />
            </tr>
          </thead>
          <tbody v-for="att in employeeAttendances" :key="att.id">
            <tr>
              <td class="day">{{ att.attendance_date ? formatDate(att.attendance_date) : '—' }}</td>
              <td class="state">
                <span class="badge badge--dot" :class="getStatusLabel(att.attendance_status).class">
                  {{ getStatusLabel(att.attendance_status).label }}
                </span>
              </td>
              <td class="mono" data-label="上班">{{ formatTime(att.check_in) }}</td>
              <td class="mono" data-label="下班">{{ formatTime(att.check_out) }}</td>
              <td class="mono" data-label="工時">{{ att.work_hours ? formatHours(att.work_hours) : '—' }}</td>
              <td class="mono" data-label="加班">{{ att.overtime_hours ? formatHours(att.overtime_hours) : '—' }}</td>
              <td class="mono" data-label="遲到">{{ att.late_minutes ? `${att.late_minutes} 分` : '—' }}</td>
              <td v-if="canCorrect" class="act">
                <button
                  v-if="att.check_in && att.check_out && editingPunch !== att.id"
                  :id="'edit-' + att.id" type="button" class="btn btn-secondary btn-small" @click="editPunch(att.id, att.check_out)"
                >
                  更正
                </button>
              </td>
            </tr>
            <tr v-if="editingPunch === att.id && canCorrect" class="edit-row">
              <td colspan="8">
                <form class="edit-form" @submit.prevent="savePunch">
                  <label class="field">
                    <span class="field__label">更正下班時間（台灣時間）</span>
                    <input id="corrected-end" v-model="correctedEnd" class="input" type="datetime-local" required>
                  </label>
                  <button type="button" class="btn btn-tinted-gray" @click="cancelEdit">取消</button>
                  <button class="btn btn-primary" :disabled="savingPunch">{{ savingPunch ? '儲存中…' : '儲存' }}</button>
                </form>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </AppModal>
  </main>
</template>

<style scoped>
.back-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  color: var(--color-accent);
  text-decoration: none;
}

.back-link:hover {
  text-decoration: underline;
}

.filters {
  align-items: center;
}

.field-inline {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text-secondary);
}

.field-inline .select {
  width: 128px;
}

.field-inline .select--sm {
  width: 104px;
}

/* Hero + tiles */
.hero {
  padding: 28px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  min-height: 188px;
}

.hero .display-number {
  margin: 12px 0 4px;
}

.hero__caption {
  margin-top: 6px;
}

.hero__row {
  display: flex;
  gap: 10px;
  margin-top: 14px;
}

.hero__row div {
  flex: 1;
  padding: 12px 14px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.08);
}

.hero__row b {
  display: block;
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}

.hero__row span {
  font-size: 12px;
  color: rgba(245, 245, 247, 0.66);
}

.tile {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  min-height: 188px;
  padding: 24px;
}

.tile .metric {
  font-size: 44px;
  letter-spacing: -0.035em;
}

.tile .metric small {
  font-size: 15px;
  color: var(--color-text-secondary);
  font-weight: 600;
  margin-left: 3px;
  letter-spacing: 0;
}

.tile__ic {
  width: 36px;
  height: 36px;
  border-radius: 12px;
  display: grid;
  place-items: center;
}

.tile__ic--sky {
  background: var(--pastel-sky);
  color: var(--pastel-sky-ink);
}

.tile__ic--mint {
  background: var(--pastel-mint);
  color: var(--pastel-mint-ink);
}

/* Loading & empty */
.loading-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: var(--space-3xl);
  text-align: center;
}

.loading-spinner-large {
  width: 40px;
  height: 40px;
  border: 3px solid var(--color-border);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

.loading-spinner {
  width: 24px;
  height: 24px;
  border: 2px solid var(--color-border);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.empty-state-small {
  padding: var(--space-xl);
  text-align: center;
}

/* Table */
.table-scroll {
  overflow-x: auto;
}

.toolbar-title {
  flex: 1;
}

.legend {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.mono {
  font-variant-numeric: tabular-nums;
}

.pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 26px;
  height: 24px;
  padding: 0 9px;
  border-radius: 99px;
  font-size: 13px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.pill--xs {
  height: 20px;
  font-size: 11px;
}

.pill--ok {
  background: var(--color-success-light);
  color: var(--color-success-ink);
}

.pill--err {
  background: var(--color-error-light);
  color: var(--color-error-ink);
}

.pill--warn {
  background: var(--color-warning-light);
  color: var(--color-warning-ink);
}

.pill--acc {
  background: var(--color-accent-light);
  color: var(--color-accent-ink);
}

.zero {
  color: var(--color-text-secondary);
  font-weight: 500;
}

.hours {
  font-weight: 600;
}

.late {
  color: var(--color-warning-ink);
  font-weight: 600;
}

.who {
  display: flex;
  align-items: center;
  gap: 12px;
}

.who b {
  display: block;
  font-weight: 600;
}

.who span:not(.avatar) {
  font: 12px var(--font-mono);
  color: var(--color-text-secondary);
}

.th-unit {
  font-weight: 500;
}

.detail {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 44px;
  padding: 0 12px 0 14px;
  border: 0;
  border-radius: 99px;
  background: transparent;
  color: var(--color-accent);
  font: 600 13px var(--font-body);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out);
}

.detail:hover {
  background: var(--color-accent-light);
}

/* Modal */
/* Detail Table */
.detail-table-wrapper {
  overflow-x: auto;
}

.detail-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
}

.detail-table th {
  text-align: left;
  padding: var(--space-sm) 12px;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-secondary);
  background: var(--color-bg-quaternary);
  white-space: nowrap;
}

.detail-table td {
  height: 48px;
  padding: var(--space-sm) 12px;
  border-top: 1px solid var(--color-divider);
  white-space: nowrap;
}

.detail-table .mono {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.detail-table .act {
  text-align: right;
}

.detail-table .edit-row td {
  padding-top: 0;
  border-top: 0;
}

.edit-form {
  display: flex;
  align-items: flex-end;
  gap: var(--space-sm);
  padding: var(--space-md);
  border-radius: var(--radius-lg);
  background: var(--color-bg-quaternary);
}

.edit-form .field {
  flex: 1;
  min-width: 0;
}

.edit-form .input {
  min-width: 0; /* iOS gives date inputs an intrinsic width */
  background-color: var(--color-bg-primary);
}

.edit-form .btn {
  min-height: 44px;
}

/* Responsive */
@media (max-width: 1024px) {
  .bento > * {
    grid-column: 1 / -1;
  }
}

@media (max-width: 768px) {
  .page-header {
    flex-direction: column;
    align-items: stretch;
    gap: var(--space-md);
  }

  .filters {
    flex-wrap: wrap;
  }

  /* Each punch becomes a card: date and status, then its values, then the correction */
  .detail-table,
  .detail-table tbody,
  .detail-table .edit-row,
  .detail-table .edit-row td {
    display: block;
  }

  .detail-table thead {
    display: none;
  }

  .detail-table tbody {
    padding: 12px 0;
    border-top: 1px solid var(--color-divider);
  }

  .detail-table tbody:first-of-type {
    border-top: 0;
  }

  .detail-table tr {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 12px var(--space-sm);
    align-items: center;
  }

  .detail-table td {
    grid-column: span 2;
    height: auto;
    padding: 0;
    border: 0;
  }

  .detail-table .day,
  .detail-table .state {
    grid-column: span 3;
  }

  .detail-table .day {
    font-size: var(--fs-body);
    font-weight: 600;
  }

  .detail-table .state {
    text-align: right;
  }

  .detail-table td[data-label]::before {
    content: attr(data-label);
    display: block;
    margin-bottom: 2px;
    font: 500 12px / 1.4 var(--font-body);
    color: var(--color-text-secondary);
  }

  .detail-table .act .btn {
    min-height: 44px;
  }

  .detail-table .edit-row {
    margin-top: 12px;
  }

  .edit-form {
    flex-wrap: wrap;
  }

  .edit-form .field {
    flex-basis: 100%;
  }

  .edit-form .input {
    font-size: 16px; /* below 16px iOS zooms the page on focus */
  }

  .edit-form .btn {
    flex: 1;
  }
}
</style>
