<script lang="ts">
const shortName = (n: string) => n.replace(/^Gym Nexus\s*/, '')
const numberFormatter = new Intl.NumberFormat('zh-TW')
</script>

<script setup lang="ts">
import { formatCurrency } from '@gym-nexus/shared/utils'
import { MESSAGES } from '~/constants'
import { useReports } from '~/composables/useReports'
import type { BranchPerformanceReport } from '~/composables/useReports'
import { chartColors, withAlpha, roundedBar, softChartOptions, valueLabels, onThemeChange } from '~/utils/chartTheme'
import type { Chart as ChartInstance } from 'chart.js'

definePageMeta({
  middleware: 'auth'
})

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

const { branches, fetchBranches } = useBranches()
const { getBranchPerformanceReport } = useReports()

const selectedBranch = ref('')
const selectedPeriod = ref<'week' | 'month' | 'year'>('month')
const loading = ref(true)
const report = ref<BranchPerformanceReport | null>(null)

const chartCanvas = ref<HTMLCanvasElement | null>(null)
let chart: ChartInstance | null = null
let isUnmounted = false
let renderSeq = 0

const renderChart = async () => {
  const seq = ++renderSeq
  const rows = report.value?.data ?? []
  if (!chartCanvas.value || !rows.length) {
    chart?.destroy()
    chart = null
    return
  }
  const ChartCtor = await getChart()
  if (isUnmounted || seq !== renderSeq || !chartCanvas.value) return
  chart?.destroy()
  chart = null
  const c = chartColors()
  chart = new ChartCtor(chartCanvas.value, {
    type: 'bar',
    data: {
      // two-line category label: name + growth vs previous period
      labels: rows.map(b => [shortName(b.branch_name), formatPercent(b.growth.revenue_change)]),
      datasets: [{
        label: '營收',
        data: rows.map(b => b.current_period.revenue),
        backgroundColor: rows.map((_, i) => withAlpha(c.primary, Math.max(0.35, 1 - i * 0.2))),
        ...roundedBar(10)
      }]
    },
    options: softChartOptions({
      indexAxis: 'y',
      layout: { padding: { right: 96 } },
      plugins: { tooltip: { callbacks: { label: (ctx: any) => formatCurrency(ctx.parsed.x) } } },
      scales: {
        x: { beginAtZero: true, ticks: { display: false } },
        y: { grid: { display: false }, ticks: { autoSkip: false } }
      }
    }),
    plugins: [valueLabels(formatCurrency)]
  })
}

let reportSeq = 0
const loadReport = async () => {
  const seq = ++reportSeq
  try {
    loading.value = true
    const branchId = selectedBranch.value || undefined
    const result = await getBranchPerformanceReport(selectedPeriod.value, branchId)
    if (seq !== reportSeq) return
    report.value = result
  } catch (error) {
    if (seq !== reportSeq) return
    console.error('Failed to load branch performance report:', error)
  } finally {
    if (seq === reportSeq) loading.value = false
  }
  if (seq !== reportSeq) return
  await nextTick()
  if (seq !== reportSeq) return
  await renderChart()
}


const formatPercent = (value: number) => {
  const prefix = value > 0 ? '+' : ''
  return `${prefix}${value.toFixed(1)}%`
}

const formatNumber = (value: number) => numberFormatter.format(value)

// the table carries a rank column, so list rows in rank order
const rankedRows = computed(() => [...(report.value?.data ?? [])].sort((a, b) => a.rank - b.rank))
const topRevenueBranches = computed(() => report.value?.ranking?.by_revenue?.slice(0, 5) || [])
const topGrowthBranches = computed(() => report.value?.ranking?.by_growth?.slice(0, 5) || [])
const topCheckInBranches = computed(() => report.value?.ranking?.by_check_ins?.slice(0, 5) || [])

const rankingGroups = computed(() => [
  { title: '營收排名', items: topRevenueBranches.value, format: formatCurrency, signed: false },
  { title: '成長率排名', items: topGrowthBranches.value, format: formatPercent, signed: true },
  { title: '入場數排名', items: topCheckInBranches.value, format: formatNumber, signed: false }
])

const exportReport = async (format: 'csv' | 'excel') => {
  const config = useRuntimeConfig()
  const baseURL = config.public.apiBaseUrl || 'http://localhost:8056'
  const params = new URLSearchParams()
  params.append('period', selectedPeriod.value)
  params.append('format', format)
  if (selectedBranch.value) params.append('branch_id', selectedBranch.value)

  window.open(`${baseURL}/api/reports/branch-performance/export?${params}`, '_blank')
}

watch([selectedBranch, selectedPeriod], () => {
  loadReport()
})

onThemeChange(() => renderChart())
onBeforeUnmount(() => {
  isUnmounted = true
  chart?.destroy()
})

onMounted(async () => {
  await Promise.all([
    fetchBranches(),
    loadReport()
  ])
})
</script>

<template>
  <div class="page">
    <header class="page-header rise">
      <div>
        <NuxtLink to="/reports" class="crumb">
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6" /></svg>
          報表中心
        </NuxtLink>
        <h1 class="page-header__title">分店業績報表</h1>
        <p class="page-header__subtitle">
          比較各分店營運表現，追蹤業績成長趨勢<template v-if="report"> · 報表期間 {{ report.period.current.start }} ~ {{ report.period.current.end }}（比較 {{ report.period.previous.start }} ~ {{ report.period.previous.end }}）</template>
        </p>
      </div>
      <div class="page-header__actions header-actions">
        <select v-model="selectedBranch" class="select select--pill">
          <option value="">{{ MESSAGES.COMMON.ALL_BRANCHES }}</option>
          <option v-for="branch in branches" :key="branch.id" :value="branch.id">
            {{ branch.name }}
          </option>
        </select>
        <div class="segmented">
          <button
            v-for="period in [
              { value: 'week', label: '本週' },
              { value: 'month', label: '本月' },
              { value: 'year', label: '本年' }
            ]"
            :key="period.value"
            :aria-pressed="selectedPeriod === period.value"
            @click="selectedPeriod = period.value as 'week' | 'month' | 'year'"
          >
            {{ period.label }}
          </button>
        </div>
        <button class="btn btn-primary" @click="exportReport('excel')">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m7 10 5 5 5-5" /><path d="M12 15V3" />
          </svg>
          匯出 Excel
        </button>
      </div>
    </header>

    <div v-if="loading" class="bento">
      <div class="skeleton span-5" style="height: 260px; border-radius: var(--radius-xl)" />
      <div class="skeleton span-7" style="height: 260px; border-radius: var(--radius-xl)" />
    </div>

    <div v-else-if="report" class="bento">
      <section class="card--ink hero span-5 rise" style="--i: 1">
        <div>
          <span class="eyebrow">總營收</span>
          <div class="hero-number">
            <span class="display-number"><small class="cur">NT$</small>{{ formatNumber(report.summary.total_revenue) }}</span>
          </div>
          <div class="hero-sub">
            <span class="delta" :class="report.summary.total_revenue_growth >= 0 ? 'delta--up' : 'delta--down'">
              {{ report.summary.total_revenue_growth >= 0 ? '↑' : '↓' }} {{ Math.abs(report.summary.total_revenue_growth).toFixed(1) }}%
            </span>
            <span class="caption">vs 上期</span>
          </div>
        </div>
        <div class="ink-row">
          <div><span class="caption">新增會員</span><strong>{{ formatNumber(report.summary.total_new_members) }}</strong></div>
          <div><span class="caption">入場次數</span><strong>{{ formatNumber(report.summary.total_check_ins) }}</strong></div>
          <div><span class="caption">有效合約</span><strong>{{ formatNumber(report.summary.total_active_contracts) }}</strong></div>
        </div>
      </section>

      <section class="card card-pad span-7 rise" style="--i: 2">
        <div class="card__header">
          <h2 class="card__title">分店營收與成長</h2>
          <span class="caption">長條為本期營收，標籤為較上期成長</span>
        </div>
        <div v-if="report.data.length" class="chart-wrap" :style="{ height: `${report.data.length * 56 + 24}px` }">
          <canvas ref="chartCanvas" />
        </div>
        <p v-else class="caption">尚無分店資料</p>
      </section>

      <section class="table-card span-8 rise" style="--i: 3; align-self: start">
        <div class="table-toolbar"><h2 class="card__title">分店業績明細</h2></div>
        <div class="table-scroll">
          <table class="table">
            <thead>
              <tr>
                <th>排名</th>
                <th>分店</th>
                <th class="col-num">營收</th>
                <th class="col-num">成長率</th>
                <th class="col-num">新會員</th>
                <th class="col-num">入場數</th>
                <th class="col-num">有效合約</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="branch in rankedRows" :key="branch.branch_id">
                <td><span class="rank" :class="{ top: branch.rank <= 3 }">{{ branch.rank }}</span></td>
                <td class="strong">{{ shortName(branch.branch_name) }}</td>
                <td class="col-num strong">{{ formatCurrency(branch.current_period.revenue) }}</td>
                <td class="col-num">
                  <span class="delta" :class="branch.growth.revenue_change > 0 ? 'delta--up' : branch.growth.revenue_change < 0 ? 'delta--down' : ''">
                    {{ branch.growth.revenue_change > 0 ? '↑ ' : branch.growth.revenue_change < 0 ? '↓ ' : '' }}{{ Math.abs(branch.growth.revenue_change).toFixed(1) }}%
                  </span>
                </td>
                <td class="col-num">{{ formatNumber(branch.current_period.new_members) }}</td>
                <td class="col-num">{{ formatNumber(branch.current_period.check_ins) }}</td>
                <td class="col-num">{{ formatNumber(branch.current_period.active_contracts) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="card card-pad span-4 rise" style="--i: 4">
        <div class="card__header"><h2 class="card__title">排行榜</h2></div>
        <div v-for="group in rankingGroups" :key="group.title" class="rk">
          <p class="eyebrow">{{ group.title }}</p>
          <div v-for="item in group.items" :key="item.branch_id" class="rk__row">
            <span class="medal" :class="`medal--${Math.min(item.rank, 4)}`">{{ item.rank }}</span>
            <span class="rk__n">{{ shortName(item.branch_name) }}</span>
            <b class="num" :class="group.signed ? (item.value > 0 ? 'pos' : item.value < 0 ? 'neg' : '') : ''">{{ group.format(item.value) }}</b>
          </div>
        </div>
      </section>
    </div>

    <div v-else class="empty-state card">
      <div class="empty-state__art">
        <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18" /><path d="m19 9-5 5-4-4-3 3" /></svg>
      </div>
      <p class="empty-state__title">無法載入報表資料</p>
      <button class="btn btn-secondary" @click="loadReport">重新載入</button>
    </div>
  </div>
</template>

<style scoped>
.crumb { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; color: var(--color-text-secondary); text-decoration: none; }
.crumb:hover { color: var(--color-accent); }
.header-actions { align-items: center; flex-wrap: wrap; }
.select--pill { width: auto; min-width: 132px; height: 40px; border-radius: var(--radius-full); font-size: 14px; font-weight: 500; }
.hero { display: flex; flex-direction: column; justify-content: space-between; min-height: 260px; }
.hero-number { margin-top: 12px; }
.hero-sub { display: flex; align-items: center; gap: 8px; margin-top: 14px; }
.ink-row { display: flex; gap: 36px; padding-top: 16px; margin-top: 18px; border-top: 1px solid rgba(255, 255, 255, 0.12); }
.ink-row div { display: flex; flex-direction: column; gap: 2px; }
.ink-row strong { font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; }
.chart-wrap { position: relative; }
.table-scroll { overflow-x: auto; }
.table td { height: 56px; }
.strong { font-weight: 600; }
.rank { width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 700; background: var(--color-bg-tertiary); color: var(--color-text-secondary); }
.rank.top { background: var(--color-accent-light); color: var(--color-accent-ink); }
.medal { width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 700; background: var(--color-bg-tertiary); color: var(--color-text-secondary); flex-shrink: 0; }
.medal--1 { background: #fff1c2; color: #8a6500; }
.medal--2 { background: #e9ecf1; color: #55606e; }
.medal--3 { background: #fde3d0; color: #92500f; }
.rk { padding: 14px 0; }
.rk + .rk { border-top: 1px solid var(--color-divider); }
.rk__row { display: flex; align-items: center; gap: 10px; padding: 5px 0; }
.rk__n { flex: 1; font-size: 14px; }
.pos { color: var(--color-success-ink); }
.neg { color: var(--color-error-ink); }
</style>
