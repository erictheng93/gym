<script lang="ts">
const STATUS_LABELS: Record<string, string> = {
  ACTIVE: '活躍',
  SUSPENDED: '停權',
  EXPIRED: '已過期',
  BANNED: '封鎖',
  INACTIVE: '未啟用',
}

const CONTRACT_TYPE_LABELS: Record<string, string> = {
  TIME_BASED: '期限制',
  COUNT_BASED: '次數制',
}

const GENDER_LABELS: Record<string, string> = {
  MALE: '男性',
  FEMALE: '女性',
  OTHER: '其他',
  UNKNOWN: '未填寫',
}

const analyticsDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  month: 'short',
  day: 'numeric',
})
</script>

<script setup lang="ts">
import { toLocalDateString } from '@gym-nexus/shared/utils'
/**
 * Member Analytics Page
 * 會員分析頁面 - 使用新的 /api/admin/analytics/* API
 */

import type { Chart as ChartInstance } from 'chart.js'
import { areaFill, chartColors, roundedBar, softChartOptions, valueLabels, withAlpha, onThemeChange } from '~/utils/chartTheme'

definePageMeta({
  middleware: 'auth'
})

let chartLoader: Promise<typeof ChartInstance> | null = null
const getChart = () => {
  if (!chartLoader) {
    chartLoader = import('chart.js').then(({
      Chart,
      LineController,
      LineElement,
      PointElement,
      BarController,
      BarElement,
      DoughnutController,
      ArcElement,
      CategoryScale,
      LinearScale,
      Tooltip,
      Legend,
      Filler
    }) => {
      Chart.register(
        LineController,
        LineElement,
        PointElement,
        BarController,
        BarElement,
        DoughnutController,
        ArcElement,
        CategoryScale,
        LinearScale,
        Tooltip,
        Legend,
        Filler
      )
      return Chart
    })
  }
  return chartLoader
}

const config = useRuntimeConfig()
const { formatNumber, formatCurrency } = useCharts()

const loading = ref(false)
const error = ref<string | null>(null)
const timeRange = ref<'7d' | '30d' | '90d' | '1y'>('30d')

// Summary data
const summary = ref({
  totalMembers: 0,
  activeMembers: 0,
  newMembers: 0,
  churnedMembers: 0,
  memberGrowth: 0,
  activeRate: 0,
  churnRate: 0
})

// Chart data
const memberGrowthData = ref<any[]>([])
const memberStatusData = ref<any[]>([])
const contractTypeData = ref<any[]>([])
const revenueTrendData = ref<any[]>([])
const ageDistributionData = ref<any[]>([])
const genderDistributionData = ref<any[]>([])
const topPlans = ref<any[]>([])

// Chart refs
const memberGrowthChartRef = ref<HTMLCanvasElement | null>(null)
const memberStatusChartRef = ref<HTMLCanvasElement | null>(null)
const revenueTrendChartRef = ref<HTMLCanvasElement | null>(null)
const ageDistributionChartRef = ref<HTMLCanvasElement | null>(null)

// Chart instances
const charts: Record<string, ChartInstance | null> = {}

const timeRanges = [
  { value: '7d', label: '7 天' },
  { value: '30d', label: '30 天' },
  { value: '90d', label: '90 天' },
  { value: '1y', label: '1 年' }
] as const
const timeRangeLabel = computed(() => ({ '7d': '最近 7 天', '30d': '最近 30 天', '90d': '最近 90 天', '1y': '最近 1 年' })[timeRange.value])
const RING_C = 2 * Math.PI * 36

const getDays = () => {
  const mapping: Record<string, number> = {
    '7d': 7,
    '30d': 30,
    '90d': 90,
    '1y': 365
  }
  return mapping[timeRange.value] || 30
}

const apiCall = async (endpoint: string) => {
  const baseURL = config.public.apiBaseUrl || 'http://localhost:8056'

  const response = await fetch(`${baseURL}${endpoint}`, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json'
    }
  })

  if (!response.ok) {
    throw new Error(`API error: ${response.status}`)
  }

  return response.json()
}

let analyticsSeq = 0
const loadAnalytics = async () => {
  const seq = ++analyticsSeq
  loading.value = true
  error.value = null
  const days = getDays()

  try {
    // Fetch all analytics and reports concurrently
    const [
      demographicsResponse,
      contractResponse,
      revenueResponse,
      growthResponse,
    ] = await Promise.all([
      apiCall(`/api/admin/analytics/member-demographics?days=${days}`),
      apiCall(`/api/admin/analytics/contract-analytics?days=${days}`),
      apiCall(`/api/admin/analytics/revenue-breakdown?days=${days}`),
      apiCall(`/api/admin/reports/member-growth?days=${days}`),
    ])

    if (seq !== analyticsSeq) return

    if (demographicsResponse.success) {
      const data = demographicsResponse.data

      // Status distribution
      memberStatusData.value = data.status_distribution || []

      // Gender distribution
      genderDistributionData.value = data.gender_distribution || []

      // Age distribution
      ageDistributionData.value = data.age_distribution || []

      // Summary stats (single pass)
      let total = 0
      let active = 0
      for (const s of memberStatusData.value) {
        const count = parseInt(s.count) || 0
        total += count
        if (s.status === 'ACTIVE') {
          active = count
        }
      }
      summary.value.totalMembers = total
      summary.value.activeMembers = active
      summary.value.activeRate = total > 0 ? parseFloat(((active / total) * 100).toFixed(1)) : 0
    }

    if (contractResponse.success) {
      const data = contractResponse.data

      // Contract type distribution
      contractTypeData.value = data.type_distribution || []

      // Top plans from contract analytics
      topPlans.value = (data.plan_stats || []).slice(0, 5).map((plan: any) => ({
        id: plan.plan_id,
        name: plan.plan_name,
        memberCount: parseInt(plan.contract_count) || 0,
        percentage: plan.percentage || 0,
        monthlyRevenue: parseFloat(plan.total_value) || 0
      }))

      // Renewal rate for churn calculation
    }

    if (revenueResponse.success) {
      const data = revenueResponse.data

      // Monthly trend for revenue
      revenueTrendData.value = (data.by_month || []).map((m: any) => ({
        date: `${m.year}-${String(m.month).padStart(2, '0')}`,
        amount: parseFloat(m.revenue) || 0
      }))
    }

    if (growthResponse.success) {
      memberGrowthData.value = growthResponse.data.growth || []
      summary.value.newMembers = growthResponse.data.newMembers || 0
      summary.value.memberGrowth = parseFloat(growthResponse.data.growthRate) || 0
      summary.value.churnedMembers = growthResponse.data.churnedMembers || 0
      // churn = members lost in the period / current members (renewal_rate is 0 without renewals, so 100 - renewal is misleading)
      const base = summary.value.totalMembers
      summary.value.churnRate = base > 0 ? parseFloat(((summary.value.churnedMembers / base) * 100).toFixed(1)) : 0
    }

  } catch (err: any) {
    if (seq !== analyticsSeq) return
    error.value = err.message || '載入失敗'
    console.error('Failed to load analytics:', err)
  } finally {
    if (seq === analyticsSeq) loading.value = false
  }
  if (seq !== analyticsSeq) return
  // canvases only exist once the loading state is gone (v-else), so draw after the DOM updates
  await nextTick()
  if (seq !== analyticsSeq) return
  await renderCharts()
}

const INK_TEXT = 'rgba(245, 245, 247, 0.62)'
const INK_GRID = 'rgba(255, 255, 255, 0.1)'

// y axis follows the data range so small growth stays visible (not forced to start at 0)
const paddedRange = (values: number[]) => {
  const min = Math.min(...values)
  const max = Math.max(...values)
  const pad = Math.max((max - min) * 0.4, max * 0.01, 1)
  return { min: Math.max(0, Math.floor(min - pad)), max: Math.ceil(max + pad * 0.5) }
}

const lineChart = (
  ChartCtor: typeof ChartInstance,
  canvas: HTMLCanvasElement,
  labels: string[],
  values: number[],
  label: string,
  color: string,
  format: (v: number) => string,
  ink = false
) => {
  const range = paddedRange(values)
  const c = chartColors()
  const tick = ink ? INK_TEXT : c.text
  return new ChartCtor(canvas, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label,
        data: values,
        borderColor: color,
        borderWidth: 2.5,
        backgroundColor: areaFill(color, ink ? 0.4 : 0.28),
        fill: true,
        tension: 0.35,
        pointRadius: 0,
        pointHoverRadius: 5,
        pointBackgroundColor: color
      }]
    },
    options: softChartOptions({
      scales: {
        x: { ticks: { color: tick, maxTicksLimit: 6 } },
        y: { min: range.min, max: range.max, grid: { color: ink ? INK_GRID : c.grid }, ticks: { color: tick, font: { size: 12 }, maxTicksLimit: 4, includeBounds: false, precision: 0, callback: (v: any) => format(Number(v)) } }
      },
      layout: { padding: { top: 18, right: 18 } }
    }),
    plugins: [valueLabels(format, true)]
  } as any)
}

let isUnmounted = false
let renderSeq = 0
const renderCharts = async () => {
  const seq = ++renderSeq
  const ChartCtor = await getChart()
  if (isUnmounted || seq !== renderSeq) return

  // Destroy existing charts
  Object.values(charts).forEach(chart => chart?.destroy())
  const c = chartColors()

  if (memberGrowthChartRef.value && memberGrowthData.value.length > 0) {
    charts.memberGrowth = lineChart(
      ChartCtor,
      memberGrowthChartRef.value,
      memberGrowthData.value.map(d => formatDate(d.date)),
      memberGrowthData.value.map(d => Number(d.total) || 0),
      '會員總數',
      '#5ac8fa',
      v => formatNumber(v),
      true
    )
  }

  if (memberStatusChartRef.value && memberStatusList.value.length > 0) {
    charts.memberStatus = new ChartCtor(memberStatusChartRef.value, {
      type: 'doughnut',
      data: {
        labels: memberStatusList.value.map(d => d.name),
        datasets: [{
          data: memberStatusList.value.map(d => d.count),
          backgroundColor: memberStatusList.value.map(d => statusColor(d.key, c)),
          borderWidth: 0,
          borderRadius: 8,
          spacing: 3
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '72%',
        plugins: { legend: { display: false } }
      }
    })
  }

  if (revenueTrendChartRef.value && revenueTrendData.value.length > 0) {
    charts.revenueTrend = lineChart(
      ChartCtor,
      revenueTrendChartRef.value,
      revenueTrendData.value.map(d => d.date),
      revenueTrendData.value.map(d => d.amount),
      '營收',
      c.success,
      v => formatCompactMoney(v)
    )
  }

  if (ageDistributionChartRef.value && ageDistributionData.value.length > 0) {
    const counts = ageDistributionData.value.map(d => parseInt(d.count) || 0)
    const maxIdx = counts.indexOf(Math.max(...counts))
    charts.ageDistribution = new ChartCtor(ageDistributionChartRef.value, {
      type: 'bar',
      data: {
        labels: ageDistributionData.value.map(d => (d.age_group === 'UNKNOWN' ? '未填寫' : d.age_group)),
        datasets: [{
          label: '會員數',
          data: counts,
          backgroundColor: counts.map((_, i) => i === maxIdx ? c.primary : withAlpha(c.primary, 0.28)),
          ...roundedBar(12)
        }]
      },
      options: softChartOptions({
        scales: { y: { display: false, grid: { display: false } } }
      }),
      plugins: [valueLabels(v => formatNumber(v))]
    } as any)
  }
}

const exportData = async (format: 'csv' | 'pdf' = 'csv') => {
  try {
    const baseURL = config.public.apiBaseUrl || 'http://localhost:8056'

    const response = await fetch(
      `${baseURL}/api/admin/dashboard/export?type=member-analytics&format=${format}&days=${getDays()}`,
      {
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json'
        }
      }
    )

    if (response.ok) {
      const blob = await response.blob()
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `member-analytics-${toLocalDateString()}.${format}`
      document.body.appendChild(a)
      a.click()
      window.URL.revokeObjectURL(url)
      document.body.removeChild(a)
    } else {
      throw new Error('匯出失敗')
    }
  } catch (err: any) {
    useToast().error(err.message || '匯出失敗')
  }
}

const getStatusLabel = (status: string) => {
  return STATUS_LABELS[status] || status
}

const getContractTypeLabel = (type: string) => {
  return CONTRACT_TYPE_LABELS[type] || type
}

const getGenderLabel = (gender: string) => {
  return GENDER_LABELS[gender] || gender
}

const formatDate = (dateStr: string) => {
  if (!dateStr) return ''
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return ''
  return analyticsDateFormatter.format(d)
}

const statusColor = (key: string, c: ReturnType<typeof chartColors>) =>
  ({ ACTIVE: c.success, SUSPENDED: c.warning, EXPIRED: c.error }[key] || c.muted)

const formatCompactMoney = (v: number) => (v >= 10000 ? `${+(v / 10000).toFixed(2)} 萬` : formatNumber(v))

const toList = (rows: any[], key: string, labelOf: (k: string) => string, colorOf: (k: string, i: number) => string) => {
  const items = rows.map(r => ({ key: r[key], name: labelOf(r[key]), count: parseInt(r.count) || 0 }))
  const total = items.reduce((s, i) => s + i.count, 0)
  return items.map((i, idx) => ({ ...i, color: colorOf(i.key, idx), pct: total ? ((i.count / total) * 100).toFixed(1) : '0.0' }))
}

const memberStatusList = computed(() => toList(memberStatusData.value, 'status', getStatusLabel,
  k => ({ ACTIVE: 'var(--color-success)', SUSPENDED: 'var(--color-warning)', EXPIRED: 'var(--color-error)' }[k] || 'var(--color-text-tertiary)')))
const contractTypeList = computed(() => toList(contractTypeData.value, 'contract_type', getContractTypeLabel,
  (_, i) => (i === 0 ? 'var(--color-purple)' : 'var(--color-teal-ink)')))
const genderList = computed(() => toList(genderDistributionData.value, 'gender', getGenderLabel,
  k => ({ MALE: 'var(--color-accent)', FEMALE: 'var(--color-purple)' }[k] || 'var(--color-text-tertiary)')))

const maxPlanCount = computed(() => Math.max(1, ...topPlans.value.map(p => p.memberCount)))

// charts are drawn imperatively: redraw when the theme flips
onThemeChange(() => renderCharts())

watch(timeRange, () => {
  loadAnalytics()
})

onMounted(() => {
  loadAnalytics()
})

onUnmounted(() => {
  isUnmounted = true
  // Cleanup charts
  Object.values(charts).forEach(chart => chart?.destroy())
})
</script>

<template>
  <div class="page">
    <header class="page-header rise">
      <div>
        <p class="eyebrow">會員分析</p>
        <h1 class="page-header__title">會員分析</h1>
        <p class="page-header__subtitle">深度了解會員結構與行為</p>
      </div>
      <div class="page-header__actions header-actions">
        <div class="segmented" role="group" aria-label="時間範圍">
          <button
            v-for="r in timeRanges"
            :key="r.value"
            type="button"
            :aria-pressed="timeRange === r.value"
            @click="timeRange = r.value"
          >
            {{ r.label }}
          </button>
        </div>
        <button class="btn btn-primary" @click="exportData('csv')">匯出 CSV</button>
      </div>
    </header>

    <div v-if="loading" class="loading-state">
      <div class="loading-spinner" />
      <span>載入中...</span>
    </div>

    <div v-else-if="error" class="error-state">
      <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="10" />
        <line x1="12" x2="12" y1="8" y2="12" />
        <line x1="12" x2="12.01" y1="16" y2="16" />
      </svg>
      <span>{{ error }}</span>
      <button class="btn btn-primary" @click="loadAnalytics">重試</button>
    </div>

    <div v-else class="bento">
      <!-- 總會員數 + 成長趨勢 -->
      <section class="card--ink hero span-7 rise" style="--i: 1">
        <div class="cap-row">
          <span class="eyebrow">總會員數 · {{ timeRangeLabel }}</span>
          <span class="delta" :class="summary.memberGrowth >= 0 ? 'delta--up' : 'delta--down'">
            {{ summary.memberGrowth >= 0 ? '↑' : '↓' }} {{ Math.abs(summary.memberGrowth) }}% 成長
          </span>
        </div>
        <div class="hero__num">
          <span class="display-number">{{ formatNumber(summary.totalMembers) }}</span>
        </div>
        <div class="hero__chart">
          <p class="eyebrow">會員成長趨勢</p>
          <div class="chart-body chart-body--ink">
            <canvas ref="memberGrowthChartRef" role="img" aria-label="會員成長趨勢圖" />
          </div>
        </div>
      </section>

      <div class="span-5 stack rise" style="--i: 2">
        <section class="card card-pad grow">
          <span class="stat__label">
            <span class="stat__icon stat__icon--success">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><path d="m9 11 3 3L22 4" /></svg>
            </span>
            活躍會員
          </span>
          <div class="active-body">
            <div class="ring-center">
              <svg class="ring" viewBox="0 0 84 84" style="--size: 84px; --stroke: 9px" aria-hidden="true">
                <circle class="ring-track" cx="42" cy="42" r="36" />
                <circle
                  class="ring-fill"
                  cx="42"
                  cy="42"
                  r="36"
                  transform="rotate(-90 42 42)"
                  stroke="var(--color-success)"
                  :stroke-dasharray="RING_C"
                  :stroke-dashoffset="RING_C * (1 - Math.min(summary.activeRate, 100) / 100)"
                  style="animation: none"
                />
              </svg>
              <span>{{ Math.round(summary.activeRate) }}%</span>
            </div>
            <div>
              <div class="big">{{ formatNumber(summary.activeMembers) }}</div>
              <span class="caption">{{ summary.activeRate }}% 活躍率</span>
            </div>
          </div>
        </section>
        <div class="duo grow">
          <section class="card card-pad">
            <span class="stat__label">
              <span class="stat__icon">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><line x1="19" x2="19" y1="8" y2="14" /><line x1="22" x2="16" y1="11" y2="11" /></svg>
              </span>
              新增會員
            </span>
            <div>
              <div class="big">{{ formatNumber(summary.newMembers) }}</div>
              <span class="caption">本期新增</span>
            </div>
          </section>
          <section class="card card-pad">
            <span class="stat__label">
              <span class="stat__icon stat__icon--error">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><line x1="17" x2="22" y1="11" y2="11" /></svg>
              </span>
              流失率
            </span>
            <div>
              <div class="big big--error">{{ summary.churnRate }}%</div>
              <span class="caption">{{ formatNumber(summary.churnedMembers) }} 流失</span>
            </div>
          </section>
        </div>
      </div>

      <!-- 營收趨勢 -->
      <section class="card card-pad span-7 rise" style="--i: 3">
        <div class="card__header">
          <h2 class="card__title">營收趨勢</h2>
          <span class="caption">單位：NT$</span>
        </div>
        <div class="chart-body">
          <canvas ref="revenueTrendChartRef" role="img" aria-label="營收趨勢圖" />
        </div>
      </section>

      <!-- 會員狀態分佈 -->
      <section class="card card-pad span-5 rise" style="--i: 4">
        <div class="card__header">
          <h2 class="card__title">會員狀態分佈</h2>
        </div>
        <div v-if="memberStatusList.length" class="donut-row">
          <div class="donut">
            <canvas ref="memberStatusChartRef" role="img" aria-label="會員狀態分佈圖" />
          </div>
          <div class="donut-list">
            <div v-for="s in memberStatusList" :key="s.key" class="lg">
              <span class="dot" :style="{ background: s.color }" />
              <span class="lg__n">{{ s.name }}</span>
              <b>{{ formatNumber(s.count) }}</b>
              <span class="lg__p">{{ s.pct }}%</span>
            </div>
          </div>
        </div>
        <div v-else class="no-data">暫無數據</div>
      </section>

      <!-- 合約類型分佈 -->
      <section class="card card-pad span-4 rise" style="--i: 5">
        <div class="card__header">
          <h2 class="card__title">合約類型分佈</h2>
        </div>
        <template v-if="contractTypeList.length">
          <div class="split" role="img" aria-label="合約類型分佈">
            <span v-for="s in contractTypeList" :key="s.key" :style="{ flex: s.count || 0.001, background: s.color }" />
          </div>
          <div v-for="s in contractTypeList" :key="s.key" class="lg">
            <span class="dot" :style="{ background: s.color }" />
            <span class="lg__n">{{ s.name }}</span>
            <b>{{ formatNumber(s.count) }}</b>
            <span class="lg__p">{{ s.pct }}%</span>
          </div>
        </template>
        <div v-else class="no-data">暫無數據</div>
      </section>

      <!-- 年齡分佈 -->
      <section class="card card-pad span-4 rise" style="--i: 6">
        <div class="card__header">
          <h2 class="card__title">年齡分佈</h2>
        </div>
        <div class="chart-body chart-body--sm">
          <canvas ref="ageDistributionChartRef" role="img" aria-label="年齡分佈圖" />
        </div>
      </section>

      <!-- 性別分佈 -->
      <section class="card card-pad span-4 rise" style="--i: 7">
        <div class="card__header">
          <h2 class="card__title">性別分佈</h2>
        </div>
        <template v-if="genderList.length">
          <div class="split" role="img" aria-label="性別分佈">
            <span v-for="s in genderList" :key="s.key" :style="{ flex: s.count || 0.001, background: s.color }" />
          </div>
          <div v-for="s in genderList" :key="s.key" class="lg">
            <span class="dot" :style="{ background: s.color }" />
            <span class="lg__n">{{ s.name }}</span>
            <b>{{ formatNumber(s.count) }}</b>
            <span class="lg__p">{{ s.pct }}%</span>
          </div>
        </template>
        <div v-else class="no-data">暫無數據</div>
      </section>

      <!-- 熱門會籍方案 -->
      <section class="table-card span-12 rise" style="--i: 8">
        <div class="table-toolbar">
          <h2 class="card__title">熱門會籍方案</h2>
        </div>
        <table v-if="topPlans.length > 0" class="table">
          <thead>
            <tr>
              <th>排名</th>
              <th>方案名稱</th>
              <th class="col-num">會員數</th>
              <th>佔比</th>
              <th class="col-num">總價值</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(plan, index) in topPlans" :key="plan.id">
              <td><span class="rank" :class="{ top: index < 3 }">{{ index + 1 }}</span></td>
              <td class="strong">{{ plan.name }}</td>
              <td class="col-num">{{ formatNumber(plan.memberCount) }}</td>
              <td>
                <div class="share">
                  <div class="progress"><span :style="{ width: `${(plan.memberCount / maxPlanCount) * 100}%` }" /></div>
                  <b>{{ plan.percentage }}%</b>
                </div>
              </td>
              <td class="col-num strong">{{ formatCurrency(plan.monthlyRevenue) }}</td>
            </tr>
          </tbody>
        </table>
        <div v-else class="no-data">暫無方案數據</div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.header-actions {
  align-items: center;
  flex-wrap: wrap;
}

.loading-state,
.error-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-md);
  padding: var(--space-4xl);
  color: var(--color-text-secondary);
}

.loading-spinner {
  width: 32px;
  height: 32px;
  border: 3px solid var(--color-bg-tertiary);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

.error-state {
  color: var(--color-error-ink);
}

.cap-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.hero {
  display: flex;
  flex-direction: column;
  min-height: 330px;
  padding: 24px;
}

.hero__num {
  margin: 10px 0 8px;
}

.hero__chart {
  margin-top: auto;
}

.chart-body {
  position: relative;
  height: 220px;
}

.chart-body--ink {
  height: 150px;
}

.chart-body--sm {
  height: 190px;
}

.stack {
  display: flex;
  flex-direction: column;
  gap: var(--card-gap);
}

.grow {
  flex: 1;
}

.duo {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--card-gap);
}

.duo .card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 14px;
}

.stat__icon--success {
  background: var(--color-success-light);
  color: var(--color-success-ink);
}

.stat__icon--error {
  background: var(--color-error-light);
  color: var(--color-error-ink);
}

.big {
  font: 700 40px/1 var(--font-display);
  letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
}

.big--error {
  color: var(--color-error-ink);
}

.active-body {
  display: flex;
  align-items: center;
  gap: 18px;
  margin-top: 10px;
}

.ring-center {
  position: relative;
  flex-shrink: 0;
  width: 84px;
  height: 84px;
}

.ring-center span {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-size: 20px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.ring-fill {
  transition: stroke-dashoffset 600ms var(--ease-out);
}

.donut-row {
  display: flex;
  align-items: center;
  gap: 20px;
}

.donut {
  position: relative;
  width: 150px;
  height: 150px;
  flex-shrink: 0;
}

.donut-list {
  flex: 1;
  min-width: 0;
}

.lg {
  display: flex;
  align-items: center;
  padding: 9px 0;
  font-size: 14px;
}

.lg + .lg {
  border-top: 1px solid var(--color-divider);
}

.lg__n {
  flex: 1;
}

.lg b {
  font-variant-numeric: tabular-nums;
}

.lg__p {
  width: 56px;
  text-align: right;
  color: var(--color-text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 8px;
  flex-shrink: 0;
}

.split {
  display: flex;
  height: 14px;
  gap: 3px;
  margin: 4px 0 10px;
}

.split span {
  display: block;
  border-radius: 9px;
}

.rank {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 12px;
  font-weight: 700;
  background: var(--color-bg-tertiary);
  color: var(--color-text-secondary);
}

.rank.top {
  background: var(--color-accent-light);
  color: var(--color-accent-ink);
}

.share {
  display: flex;
  align-items: center;
  gap: 10px;
}

.share .progress {
  width: 120px;
  height: 8px;
}

.share .progress span {
  background: var(--color-accent-fill);
}

.share b,
.strong {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

.table td {
  height: 58px;
}

.no-data {
  padding: var(--space-xl);
  text-align: center;
  color: var(--color-text-secondary);
  font-size: 14px;
}

@media (max-width: 1024px) {
  .hero,
  .stack {
    grid-column: 1 / -1;
  }
}
</style>
