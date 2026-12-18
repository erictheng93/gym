<script lang="ts">
const LEAVE_TYPE_LABEL_MAP: Record<string, string> = {
  ANNUAL: '特休',
  SICK: '病假',
  PERSONAL: '事假',
  MATERNITY: '產假',
  BEREAVEMENT: '喪假',
  OTHER: '其他'
}

const hrDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  month: 'short',
  day: 'numeric'
})
</script>

<script setup lang="ts">
import { PAGES } from '~/constants'
import { useAttendance, useLeaveRequests } from '~/composables/hr'

definePageMeta({
  middleware: 'auth'
})

const { currentEmployee, checkAuth } = useAuth()
const { branches, fetchBranches } = useBranches()
const { todayAttendanceSummary, fetchTodayAttendanceSummary } = useAttendance()
const { pendingApprovals, fetchPendingApprovals } = useLeaveRequests()

const isLoading = ref(true)
const selectedBranch = ref('')

onMounted(async () => {
  await Promise.all([
    fetchBranches(),
    checkAuth().then(() => loadDashboardData())
  ])
})

const loadDashboardData = async () => {
  isLoading.value = true
  try {
    await Promise.all([
      fetchTodayAttendanceSummary(selectedBranch.value || undefined),
      currentEmployee.value?.id ? fetchPendingApprovals(currentEmployee.value.id) : Promise.resolve()
    ])
  } catch {
    useToast().error('無法載入出勤摘要，請稍後重試')
  } finally {
    isLoading.value = false
  }
}

watch(selectedBranch, () => {
  loadDashboardData()
})

const displayedPendingApprovals = computed(() => pendingApprovals.value.slice(0, 3))

const hrModules = [
  {
    title: PAGES.HR.ATTENDANCE.TITLE,
    description: PAGES.HR.ATTENDANCE.DESCRIPTION,
    to: '/hr/attendance',
    icon: 'clock',
    span: 4,
    tone: 'sky'
  },
  {
    title: PAGES.HR.LEAVES.TITLE,
    description: PAGES.HR.LEAVES.DESCRIPTION,
    to: '/hr/leaves',
    icon: 'calendar',
    span: 4,
    tone: 'mint'
  },
  {
    title: PAGES.HR.MAKEUP.TITLE,
    description: PAGES.HR.MAKEUP.DESCRIPTION,
    to: '/hr/makeup',
    icon: 'makeup',
    span: 4,
    tone: 'peach'
  },
  {
    title: '班表管理',
    description: '設定員工上下班時間與加班規則',
    to: '/hr/schedules',
    icon: 'schedule',
    span: 3,
    tone: 'lavender'
  },
  {
    title: '月度考勤報表',
    description: '查看員工每月出勤統計與分析',
    to: '/hr/reports',
    icon: 'chart',
    span: 3,
    tone: 'peach'
  },
  {
    title: '員工管理',
    description: '管理所有員工資料與檔案',
    to: '/hr/employees',
    icon: 'users',
    span: 3,
    tone: 'sky'
  },
  {
    title: '職位管理',
    description: '管理職位與權限設定',
    to: '/hr/job-titles',
    icon: 'shield',
    span: 3,
    tone: 'lavender'
  }
]

// 計算出勤率
const attendanceRate = computed(() => {
  if (!todayAttendanceSummary.value) return 0
  const { totalEmployees, checkedIn, onLeave } = todayAttendanceSummary.value
  if (totalEmployees === 0) return 0
  return Math.round(((checkedIn + onLeave) / totalEmployees) * 100)
})

const AVATAR_TONES = ['lavender', 'peach', 'mint']

// 格式化日期
const formatDate = (dateStr: string) => {
  if (!dateStr) return '—'
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return '—'
  return hrDateFormatter.format(d)
}

// 取得假別標籤
const getLeaveTypeLabel = (type: string) => {
  return LEAVE_TYPE_LABEL_MAP[type] || type
}
</script>

<template>
  <main class="page">
    <header class="page-header rise">
      <div>
        <div class="eyebrow">Human Resources</div>
        <h1 class="page-header__title">{{ PAGES.HR.TITLE }}</h1>
        <p class="page-header__subtitle">{{ PAGES.HR.DESCRIPTION }}</p>
      </div>
      <div class="page-header__actions">
        <label class="field-inline">
          分店
          <select v-model="selectedBranch" class="select">
            <option value="">全部分店</option>
            <option v-for="branch in branches" :key="branch.id" :value="branch.id">
              {{ branch.name }}
            </option>
          </select>
        </label>
      </div>
    </header>

    <div class="bento">
      <!-- Today Summary -->
      <section class="card card--ink hero rise" :class="pendingApprovals.length > 0 ? 'span-8' : 'span-12'" style="--i: 1">
        <div v-if="isLoading" class="hero__loading">載入中...</div>
        <template v-else-if="todayAttendanceSummary">
          <div>
            <div class="eyebrow">今日出勤概況</div>
            <div class="hero__rate">
              <div class="display-number">{{ attendanceRate }}<small>%</small></div>
              <div class="hero__sub">
                出勤率<br>
                <b>{{ todayAttendanceSummary.checkedIn + todayAttendanceSummary.onLeave }}</b> / {{ todayAttendanceSummary.totalEmployees }} 人（已打卡 {{ todayAttendanceSummary.checkedIn }} + 請假 {{ todayAttendanceSummary.onLeave }}）
              </div>
            </div>
            <div class="split">
              <span class="split__in" :style="{ flex: todayAttendanceSummary.checkedIn }"></span>
              <span class="split__leave" :style="{ flex: todayAttendanceSummary.onLeave }"></span>
              <span class="split__miss" :style="{ flex: todayAttendanceSummary.notCheckedIn }"></span>
            </div>
            <div class="legend">
              <span><i class="split__in"></i>已打卡 {{ todayAttendanceSummary.checkedIn }}</span>
              <span><i class="split__leave"></i>請假 {{ todayAttendanceSummary.onLeave }}</span>
              <span><i class="split__miss"></i>未打卡 {{ todayAttendanceSummary.notCheckedIn }}</span>
            </div>
          </div>
          <div class="hero__facts">
            <div class="fact"><b>{{ todayAttendanceSummary.totalEmployees }}</b><span>總員工數</span></div>
            <div class="fact"><b>{{ todayAttendanceSummary.checkedOut }}</b><span>已下班</span></div>
            <div class="fact" :class="{ 'fact--warn': todayAttendanceSummary.late > 0 }"><b>{{ todayAttendanceSummary.late }}</b><span>遲到</span></div>
            <div class="fact"><b>{{ todayAttendanceSummary.notCheckedIn }}</b><span>未打卡</span></div>
          </div>
        </template>
      </section>

      <!-- Pending Approvals -->
      <section v-if="pendingApprovals.length > 0" class="card card-pad pending span-4 rise" style="--i: 2">
        <div class="card__header">
          <h2 class="card__title">待審核項目<span class="count">{{ pendingApprovals.length }}</span></h2>
          <NuxtLink to="/hr/leaves" class="btn btn-ghost btn-small">
            查看全部
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="m9 18 6-6-6-6" />
            </svg>
          </NuxtLink>
        </div>
        <div class="list">
          <div v-for="(leave, index) in displayedPendingApprovals" :key="leave.id" class="list-row">
            <span class="avatar" :class="`avatar--${AVATAR_TONES[index % AVATAR_TONES.length]}`">
              {{ ((leave.employee as { full_name: string })?.full_name || '?')[0] }}
            </span>
            <span class="list-row__main">
              <span class="list-row__title">{{ (leave.employee as { full_name: string })?.full_name }}</span>
              <span class="list-row__sub num">{{ getLeaveTypeLabel(leave.leave_type) }} · {{ formatDate(leave.start_date) }} – {{ formatDate(leave.end_date) }}</span>
            </span>
            <span class="days">{{ leave.days_requested }} 天</span>
          </div>
        </div>
      </section>
    </div>

    <!-- Module Cards -->
    <div class="section-header"><h2>功能模組</h2></div>
    <div class="bento">
      <NuxtLink
        v-for="(module, index) in hrModules"
        :key="module.to"
        :to="module.to"
        class="card card-interactive mod rise"
        :class="`span-${module.span}`"
        :style="{ '--i': index + 3 }"
      >
        <span class="mod__icon" :style="{ background: `var(--pastel-${module.tone})`, color: `var(--pastel-${module.tone}-ink)` }">
          <svg v-if="module.icon === 'clock'" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </svg>
          <svg v-else-if="module.icon === 'calendar'" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
            <rect width="18" height="18" x="3" y="4" rx="2" ry="2" />
            <line x1="16" x2="16" y1="2" y2="6" />
            <line x1="8" x2="8" y1="2" y2="6" />
            <line x1="3" x2="21" y1="10" y2="10" />
            <path d="m9 16 2 2 4-4" />
          </svg>
          <svg v-else-if="module.icon === 'schedule'" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
            <rect width="18" height="18" x="3" y="4" rx="2" ry="2" />
            <line x1="16" x2="16" y1="2" y2="6" />
            <line x1="8" x2="8" y1="2" y2="6" />
            <line x1="3" x2="21" y1="10" y2="10" />
            <line x1="10" x2="10" y1="14" y2="18" />
            <line x1="14" x2="14" y1="14" y2="18" />
          </svg>
          <svg v-else-if="module.icon === 'makeup'" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
            <path d="M16 21.5c-1.5-2-4-3.5-7-3.5" />
          </svg>
          <svg v-else-if="module.icon === 'chart'" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 3v18h18" />
            <path d="m19 9-5 5-4-4-3 3" />
          </svg>
          <svg v-else-if="module.icon === 'users'" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
            <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
            <circle cx="9" cy="7" r="4" />
            <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
            <path d="M16 3.13a4 4 0 0 1 0 7.75" />
          </svg>
          <svg v-else-if="module.icon === 'shield'" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" />
            <path d="m9 12 2 2 4-4" />
          </svg>
        </span>
        <div>
          <h3>{{ module.title }}</h3>
          <p>{{ module.description }}</p>
        </div>
        <span class="mod__go">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="m9 18 6-6-6-6" />
          </svg>
        </span>
      </NuxtLink>
    </div>
  </main>
</template>

<style scoped>
.hero {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 32px;
  align-items: end;
  padding: 32px;
}

.hero__loading {
  grid-column: 1 / -1;
  color: rgba(245, 245, 247, 0.72);
}

.hero__rate {
  display: flex;
  align-items: flex-end;
  gap: 16px;
  margin: 10px 0 18px;
}

.hero__rate .display-number {
  font-size: clamp(72px, 8vw, 104px);
}

.hero__sub {
  font-size: 15px;
  color: rgba(245, 245, 247, 0.72);
  line-height: 1.5;
  padding-bottom: 10px;
}

.hero__sub b {
  color: #fff;
  font-weight: 600;
}

.split {
  display: flex;
  height: 10px;
  border-radius: 99px;
  overflow: hidden;
  gap: 3px;
  max-width: 520px;
}

.split span {
  display: block;
  height: 100%;
  border-radius: 99px;
  transform-origin: left;
  animation: grow 700ms var(--ease-out) both 200ms;
}

.split__in { background: #30d158; }
.split__leave { background: #bf5af2; }
.split__miss { background: #ff9f0a; }

.legend {
  display: flex;
  gap: 18px;
  margin-top: 12px;
  font-size: 13px;
  color: rgba(245, 245, 247, 0.7);
  flex-wrap: wrap;
}

.legend i {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 6px;
}

.hero__facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(110px, 1fr));
  gap: 10px;
}

.fact {
  padding: 14px 16px;
  border-radius: 16px;
  background: rgba(255, 255, 255, 0.08);
}

.fact b {
  display: block;
  font: 700 28px/1.1 var(--font-display);
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
}

.fact span {
  font-size: 12px;
  color: rgba(245, 245, 247, 0.66);
}

.fact--warn b {
  color: #ffb340;
}

.pending .card__header {
  margin-bottom: 8px;
}

.count {
  display: inline-grid;
  place-items: center;
  min-width: 22px;
  height: 22px;
  padding: 0 7px;
  border-radius: 99px;
  background: var(--color-error-fill);
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  margin-left: 8px;
  vertical-align: 2px;
}

.pending .list {
  box-shadow: none;
  border-radius: 0;
  background: transparent;
  overflow: visible;
}

.pending .list-row {
  padding-inline: 0;
  --divider-inset: 52px;
}

.list-row__sub {
  display: block;
}

.days {
  font: 600 13px/1 var(--font-body);
  color: var(--color-accent-ink);
  background: var(--color-accent-light);
  padding: 7px 12px;
  border-radius: 99px;
  font-variant-numeric: tabular-nums;
}

.mod {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 22px;
  text-decoration: none;
  color: inherit;
  min-height: 168px;
  position: relative;
}

.mod__icon {
  width: 48px;
  height: 48px;
  border-radius: 16px;
  display: grid;
  place-items: center;
}

.mod h3 {
  font-size: 17px;
  font-weight: 600;
}

.mod p {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--color-text-secondary);
  line-height: 1.5;
}

.mod__go {
  position: absolute;
  top: 22px;
  right: 22px;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--color-bg-tertiary);
  color: var(--color-text-secondary);
  transition: transform var(--duration-normal) var(--ease-out), background var(--duration-fast), color var(--duration-fast);
}

.mod:hover .mod__go {
  transform: translateX(2px);
  background: var(--color-accent-fill);
  color: #fff;
}

.field-inline {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text-secondary);
}

.field-inline .select {
  width: 160px;
}

@media (max-width: 900px) {
  .hero {
    grid-template-columns: 1fr;
  }

  .bento > * {
    grid-column: 1 / -1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .split span {
    animation: none;
  }
}
</style>
