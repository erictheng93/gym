<script lang="ts">
const numberFormatter = new Intl.NumberFormat('zh-TW')
</script>

<script setup lang="ts">
import { formatCurrency } from '@gym-nexus/shared/utils'
import { MESSAGES, PAGES } from '~/constants'
import { useReports } from '~/composables/useReports'
import type { RevenueReport, MemberGrowthReport, ExpiringContract, MemberActivityReport, RevenueTrendPoint, ExportableReport, ExportFormat } from '~/composables/useReports'
import { toLocalDateString } from '~/utils/date'
import type { Chart as ChartInstance } from 'chart.js'
import { withAlpha, chartColors, softChartOptions, roundedBar, valueLabels, onThemeChange } from '~/utils/chartTheme'

definePageMeta({
  middleware: 'auth'
})

const { user } = useAuth()
const canReadRevenueTrend = computed(() => user.value?.role === 'admin' || user.value?.role === 'manager')
const { branches, fetchBranches } = useBranches()
const {
  getRevenueReport,
  getMemberGrowthReport,
  getContractExpiryReport,
  getMemberActivityReport,
  getRevenueTrend,
  downloadReport
} = useReports()

const route = useRoute()
const EXPIRY_DAYS = 30

const selectedBranch = ref('')
const selectedPeriod = ref<'week' | 'month' | 'year'>('month')
const loading = ref(true)
const downloading = ref('')

// Current period
const revenueReport = ref<RevenueReport | null>(null)
const memberGrowthReport = ref<MemberGrowthReport | null>(null)
const expiringContracts = ref<ExpiringContract[] | null>(null)
const memberActivityReport = ref<MemberActivityReport | null>(null)
const revenueTrend = ref<RevenueTrendPoint[]>([])

// Previous period of the same length, for the change percentages
const prevRevenueReport = ref<RevenueReport | null>(null)
const prevMemberGrowthReport = ref<MemberGrowthReport | null>(null)
const prevMemberActivityReport = ref<MemberActivityReport | null>(null)

/** The selected window and the one right before it, as YYYY-MM-DD (end day inclusive) */
const currentWindow = ref({ startDate: '', endDate: '' })

const calculateChange = (current: number, previous: number): number => {
  if (previous === 0) return current > 0 ? 100 : 0
  return ((current - previous) / previous) * 100
}

const stats = computed(() => {
  const revenue = revenueReport.value?.total ?? 0
  const newMembers = memberGrowthReport.value?.newMembers ?? 0
  const checkins = memberActivityReport.value?.totalCheckIns ?? 0

  return {
    revenue,
    revenueChange: calculateChange(revenue, prevRevenueReport.value?.total ?? 0),
    newMembers,
    newMembersChange: calculateChange(newMembers, prevMemberGrowthReport.value?.newMembers ?? 0),
    expiringContracts: expiringContracts.value?.length ?? 0,
    checkins,
    checkinsChange: calculateChange(checkins, prevMemberActivityReport.value?.totalCheckIns ?? 0)
  }
})

const MONTH_NAMES = ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'] as const

// Last 6 months of COMPLETED income (GET /dashboard/revenue-trend?period=monthly)
const revenueByMonth = computed(() =>
  revenueTrend.value.slice(-6).map(point => {
    const month = Number(point.period.split('-')[1])
    return { month: MONTH_NAMES[month - 1] ?? point.period, revenue: point.amount }
  })
)

const shiftDays = (date: Date, days: number) => {
  const d = new Date(date)
  d.setDate(d.getDate() + days)
  return d
}

/** [start, end] of the selected period ending today, and the previous one of equal length */
const periodWindows = (period: 'week' | 'month' | 'year') => {
  const end = new Date()
  const start = new Date(end)
  if (period === 'week') start.setDate(start.getDate() - 6)
  else if (period === 'year') start.setFullYear(start.getFullYear() - 1)
  else start.setMonth(start.getMonth() - 1)

  const lengthDays = Math.round((end.getTime() - start.getTime()) / 86_400_000)
  const prevEnd = shiftDays(start, -1)
  const prevStart = shiftDays(prevEnd, -lengthDays)

  return {
    current: { startDate: toLocalDateString(start), endDate: toLocalDateString(end) },
    previous: { startDate: toLocalDateString(prevStart), endDate: toLocalDateString(prevEnd) }
  }
}

let latestRequest = 0
const loadReports = async () => {
  const request = ++latestRequest
  loading.value = true
  try {
    const { current, previous } = periodWindows(selectedPeriod.value)
    const branchId = selectedBranch.value || undefined
    currentWindow.value = current

    const [revenue, growth, expiry, activity, trend, prevRevenue, prevGrowth, prevActivity] = await Promise.all([
      getRevenueReport({ ...current, branchId }),
      getMemberGrowthReport({ ...current, branchId }),
      getContractExpiryReport(EXPIRY_DAYS, branchId),
      getMemberActivityReport({ ...current, branchId }),
      canReadRevenueTrend.value ? getRevenueTrend('monthly', branchId) : [],
      getRevenueReport({ ...previous, branchId }),
      getMemberGrowthReport({ ...previous, branchId }),
      getMemberActivityReport({ ...previous, branchId })
    ])

    if (request !== latestRequest) return
    revenueReport.value = revenue
    memberGrowthReport.value = growth
    expiringContracts.value = expiry
    memberActivityReport.value = activity
    revenueTrend.value = trend ?? []
    prevRevenueReport.value = prevRevenue
    prevMemberGrowthReport.value = prevGrowth
    prevMemberActivityReport.value = prevActivity
  } finally {
    if (request === latestRequest) loading.value = false
  }
}

const EXPORTS: Array<{ type: ExportableReport; label: string }> = [
  { type: 'revenue', label: '營收報表' },
  { type: 'member-growth', label: '會員成長' },
  { type: 'contract-expiry', label: `${EXPIRY_DAYS} 天內到期或退費期限屆滿` },
  { type: 'member-activity', label: '入場統計' }
]

const exportParams = (type: ExportableReport) => {
  const branchId = selectedBranch.value || undefined
  if (type === 'contract-expiry') return { days: EXPIRY_DAYS, branchId }
  // The member-growth export is per month; revenue and activity export the on-screen window
  if (type === 'member-growth') return { months: selectedPeriod.value === 'year' ? 12 : 6, branchId }
  const { startDate, endDate } = currentWindow.value
  return { startDate, endDate, branchId }
}

const handleDownload = async (type: ExportableReport, format: ExportFormat) => {
  downloading.value = `${type}:${format}`
  try {
    await downloadReport(type, exportParams(type), format)
  } finally {
    downloading.value = ''
  }
}


const formatNumber = (value: number) => numberFormatter.format(value)

const PERIOD_TABS = [
  { value: 'week', label: MESSAGES.TIME.THIS_WEEK },
  { value: 'month', label: MESSAGES.TIME.THIS_MONTH },
  { value: 'year', label: MESSAGES.TIME.THIS_YEAR },
] as const

const deltaClass = (v: number) => (v >= 0 ? 'delta--up' : 'delta--down')
const deltaText = (v: number) => `${v >= 0 ? '↑' : '↓'} ${Math.abs(v).toFixed(1)}%`

// 營收趨勢 chart sits on the ink card: light labels, last month in accent gradient, others faded
const trendCanvas = ref<HTMLCanvasElement | null>(null)
let chartLoader: Promise<typeof ChartInstance> | null = null
const getChart = () => {
  if (!chartLoader) {
    chartLoader = import('chart.js').then(({ Chart, BarController, BarElement, CategoryScale, LinearScale, Tooltip }) => {
      Chart.register(BarController, BarElement, CategoryScale, LinearScale, Tooltip)
      return Chart
    })
  }
  return chartLoader
}
let trendChart: ChartInstance | null = null
let isUnmounted = false
let renderSeq = 0
const INK_TEXT = 'rgba(245, 245, 247, 0.62)'
const wan = (v: number) => (v >= 10000 ? `${(v / 10000).toFixed(1)}萬` : formatNumber(v))

const renderTrend = async () => {
  const seq = ++renderSeq
  if (!trendCanvas.value || revenueByMonth.value.length === 0) {
    trendChart?.destroy()
    trendChart = null
    return
  }
  const ChartCtor = await getChart()
  if (isUnmounted || seq !== renderSeq) return
  trendChart?.destroy()
  trendChart = null
  const ctx = trendCanvas.value?.getContext('2d')
  if (!ctx || revenueByMonth.value.length === 0) return
  const c = chartColors()
  const last = revenueByMonth.value.length - 1
  trendChart = new ChartCtor(ctx, {
    type: 'bar',
    data: {
      labels: revenueByMonth.value.map(m => m.month),
      datasets: [{
        label: PAGES.REPORTS.REVENUE,
        data: revenueByMonth.value.map(m => m.revenue),
        ...roundedBar(10),
        backgroundColor: revenueByMonth.value.map((_, i) => i === last ? c.primary : withAlpha('#ffffff', 0.22))
      }]
    },
    options: softChartOptions({
      plugins: { tooltip: { callbacks: { label: (i: any) => formatCurrency(i.parsed.y) } } },
      scales: {
        x: { ticks: { color: INK_TEXT } },
        y: { display: false, grid: { display: false }, beginAtZero: true }
      }
    }),
    // direct value labels above bars (萬), always visible
    plugins: [valueLabels(wan, false, i => i === last ? '#fff' : INK_TEXT)]
  } as any)
}
watch(revenueByMonth, () => nextTick(renderTrend))
onThemeChange(() => renderTrend())
onUnmounted(() => {
  isUnmounted = true
  trendChart?.destroy()
})

watch([selectedBranch, selectedPeriod], () => {
  loadReports()
})

onMounted(async () => {
  await Promise.all([
    fetchBranches(),
    loadReports()
  ])
  await nextTick()
  renderTrend()
})
</script>

<template>
  <div class="page reports-page">
    <header class="page-header rise">
      <div>
        <p class="eyebrow">{{ currentWindow.startDate }} – {{ currentWindow.endDate }}</p>
        <h1 class="page-header__title">{{ PAGES.REPORTS.TITLE }}</h1>
        <p class="page-header__subtitle">{{ PAGES.REPORTS.DESCRIPTION }}</p>
      </div>
      <div class="page-header__actions header-actions">
        <NuxtLink to="/reports/lesson-revenue" class="btn btn-secondary">課程認列收入</NuxtLink>
        <select v-model="selectedBranch" class="select select--pill" aria-label="分店">
          <option value="">{{ MESSAGES.COMMON.ALL_BRANCHES }}</option>
          <option v-for="branch in branches" :key="branch.id" :value="branch.id">
            {{ branch.name }}
          </option>
        </select>
        <div class="segmented" role="group" aria-label="期間">
          <button
            v-for="period in PERIOD_TABS"
            :key="period.value"
            type="button"
            :aria-pressed="selectedPeriod === period.value"
            @click="selectedPeriod = period.value"
          >
            {{ period.label }}
          </button>
        </div>
      </div>
    </header>

    <section v-if="route.query.tab === 'contract-expiry'" class="card card-pad expiry-card" aria-label="即將到期合約">
      <h2 class="card__title">{{ EXPIRY_DAYS }} 天內到期或退費期限屆滿</h2>
      <p v-if="loading">載入中…</p>
      <p v-else-if="expiringContracts === null">無法載入到期合約</p>
      <p v-else-if="!expiringContracts.length">目前沒有即將到期或退費期限將屆的合約</p>
      <ul v-else>
        <li v-for="contract in expiringContracts" :key="contract.id">
          <NuxtLink :to="'/contracts/' + contract.id">{{ contract.member.fullName }} · {{ contract.contractNo }}</NuxtLink>
          <span><template v-if="contract.planType === 'COUNT_BASED'">{{ PAGES.CONTRACTS.REFUNDABLE_UNTIL + ' ' }}</template><time :datetime="contract.endDate">{{ contract.endDate }}</time></span>
        </li>
      </ul>
    </section>

    <div class="bento">
      <section class="card--ink hero span-7 rise" style="--i: 1">
        <div>
          <div class="cap-row">
            <span class="eyebrow ink-eyebrow">{{ PAGES.REPORTS.REVENUE }} · {{ PERIOD_TABS.find(p => p.value === selectedPeriod)?.label }}</span>
            <span class="caption ink-caption">對比上期</span>
          </div>
          <div class="hero-number">
            <span class="display-number"><small class="cur">NT$</small>{{ formatNumber(stats.revenue) }}</span>
            <span :class="['delta', deltaClass(stats.revenueChange)]">{{ deltaText(stats.revenueChange) }}</span>
          </div>
        </div>
        <div v-if="canReadRevenueTrend" class="hero-chart">
          <p class="eyebrow ink-eyebrow" role="heading" aria-level="2">{{ PAGES.REPORTS.REVENUE_TREND }} · {{ MESSAGES.TIME.RECENT_6_MONTHS }}</p>
          <div class="chart-box">
            <canvas ref="trendCanvas" />
          </div>
        </div>
      </section>

      <div class="span-5 side rise" style="--i: 2">
        <section class="card mini">
          <span class="stat__icon mini-icon" style="background: var(--color-success-light); color: var(--color-success-ink)">
            <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
          </span>
          <div class="grow">
            <span class="stat__label">{{ PAGES.REPORTS.NEW_MEMBERS }}</span>
            <div class="stat__value">{{ stats.newMembers }}</div>
          </div>
          <span :class="['delta', deltaClass(stats.newMembersChange)]">{{ deltaText(stats.newMembersChange) }}</span>
        </section>

        <section class="card mini warn-card">
          <span class="stat__icon mini-icon" style="background: var(--color-warning-light); color: var(--color-warning-ink)">
            <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" /><path d="M14 2v4a2 2 0 0 0 2 2h4" />
            </svg>
          </span>
          <div class="grow">
            <span class="stat__label">{{ EXPIRY_DAYS }} 天內到期或退費期限屆滿</span>
            <div class="stat__value" style="color: var(--color-warning-ink)">{{ stats.expiringContracts }}</div>
          </div>
          <NuxtLink class="btn btn-small btn-secondary" to="/reports?tab=contract-expiry">檢視</NuxtLink>
        </section>

        <section class="card mini">
          <span class="stat__icon mini-icon">
            <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><polyline points="22 4 12 14.01 9 11.01" />
            </svg>
          </span>
          <div class="grow">
            <span class="stat__label">{{ PAGES.REPORTS.CHECKINS }}</span>
            <div class="stat__value">{{ formatNumber(stats.checkins) }}</div>
          </div>
          <span :class="['delta', deltaClass(stats.checkinsChange)]">{{ deltaText(stats.checkinsChange) }}</span>
        </section>
      </div>

      <!-- Exports (files generated by GET /api/reports/<type>/export) -->
      <section class="card exp span-7 rise" style="--i: 3">
        <div class="card__header export-head">
          <h2 class="card__title">{{ PAGES.REPORTS.EXPORT_REPORTS }}</h2>
          <span class="caption">下載 Excel 或 CSV</span>
        </div>
        <div v-for="item in EXPORTS" :key="item.type" class="list-row export-row">
          <span class="list-row__main"><span class="list-row__title">{{ item.label }}</span></span>
          <div class="btns">
            <button type="button" class="btn btn-small btn-secondary" :disabled="!!downloading" @click="handleDownload(item.type, 'xlsx')">Excel</button>
            <button type="button" class="btn btn-small btn-tinted-gray" :disabled="!!downloading" @click="handleDownload(item.type, 'csv')">CSV</button>
          </div>
        </div>
      </section>

      <!-- Top Plans: no backend aggregate for plan sales yet -->
      <section class="card card-pad span-5 rise" style="--i: 4">
        <div class="card__header">
          <h2 class="card__title">{{ PAGES.REPORTS.POPULAR_PLANS }}</h2>
          <span class="caption">{{ PAGES.REPORTS.SORT_BY_SALES }}</span>
        </div>
        <div class="empty-state compact-empty">
          <span class="badge">尚未開放</span>
          <p class="empty-state__desc">方案銷售統計尚未提供</p>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.header-actions { align-items: center; flex-wrap: wrap; }
.select--pill { width: auto; min-width: 132px; height: 40px; border-radius: var(--radius-full); font-size: var(--fs-callout); font-weight: 500; }
.expiry-card { margin-bottom: var(--card-gap); }
.expiry-card ul { list-style: none; margin: var(--space-sm) 0 0; padding: 0; }
.expiry-card li { display: flex; justify-content: space-between; gap: var(--space-md); padding: 8px 0; }

.hero { display: flex; flex-direction: column; justify-content: space-between; min-height: 360px; }
.cap-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.ink-eyebrow, .ink-caption { color: rgba(245, 245, 247, 0.62); }
.hero .display-number { font-size: clamp(48px, 5.4vw, 76px); }
.hero-number { display: flex; align-items: flex-end; gap: 16px; margin-top: 10px; flex-wrap: wrap; }
.hero-number .delta { margin-bottom: 8px; }
.hero-chart { margin-top: 22px; }
.chart-box { position: relative; height: 170px; }
.hero .delta--up { background: rgba(48, 209, 88, 0.16); color: #30d158; }
.hero .delta--down { background: rgba(255, 105, 97, 0.16); color: #ff6961; }

.side { display: grid; grid-template-rows: repeat(3, 1fr); gap: var(--card-gap); }
.mini { display: flex; align-items: center; gap: 16px; padding: 20px; }
.mini .grow { flex: 1; min-width: 0; }
.mini .stat__value { font-size: 36px; }
.mini-icon { width: 44px; height: 44px; border-radius: 14px; flex-shrink: 0; }
.warn-card { background: linear-gradient(180deg, var(--color-bg-primary), var(--color-warning-light)); }

.exp { padding: 20px 0 8px; }
.export-head { padding: 0 20px; }
.export-row { min-height: 64px; padding-inline: 20px; --divider-inset: 20px; }
.btns { display: flex; gap: 8px; }
.compact-empty { padding: 20px 8px; }

@media (max-width: 1100px) {
  .bento > * { grid-column: 1 / -1; }
}
</style>
