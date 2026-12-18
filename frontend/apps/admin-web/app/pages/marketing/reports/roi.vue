<script setup lang="ts">
/**
 * ROI 報表頁面
 *
 * 資料來源：GET /api/campaigns/roi-report（BACKEND-CONTRACT §1）。
 * 呼叫失敗（尚未提供）或沒有活動時顯示「尚未開放」空狀態。
 */
import type { Chart as ChartInstance } from 'chart.js'
import { useFetch } from '~/composables/core/useFetch'
import { MESSAGES } from '~/constants'
import { chartColors, withAlpha, roundedBar, softChartOptions, onThemeChange } from '~/utils/chartTheme'
import { toLocalDateString, formatCurrency } from '@gym-nexus/shared/utils'

let chartLoader: Promise<typeof ChartInstance> | null = null
const getChart = () => {
  if (!chartLoader) {
    chartLoader = import('chart.js').then(({
      Chart, BarController, BarElement, CategoryScale, LinearScale, Tooltip, Legend
    }) => {
      Chart.register(BarController, BarElement, CategoryScale, LinearScale, Tooltip, Legend)
      return Chart
    })
  }
  return chartLoader
}

definePageMeta({
  middleware: 'auth'
})

interface CampaignRoi {
  campaignId: string
  name: string
  campaignType?: string | null
  cost?: number | null
  leads?: number | null
  conversions?: number | null
  revenue?: number | null
  roi?: number | null
  costPerLead?: number | null
  costPerConversion?: number | null
  conversionRate?: number | null
}
interface RoiReport {
  summary?: { totalCost?: number, totalRevenue?: number, totalLeads?: number, totalConversions?: number, roi?: number | null }
  campaigns?: CampaignRoi[]
}

const { apiFetch } = useFetch()
const { branches, fetchBranches } = useBranches()

const report = ref<RoiReport | null>(null)
const isLoading = ref(true)
const failed = ref(false)
const range = ref<'90' | '365' | 'all'>('365')
const branchId = ref('')

const campaigns = computed(() => report.value?.campaigns ?? [])
const summary = computed(() => report.value?.summary ?? {})

let loadSeq = 0
const load = async () => {
  const seq = ++loadSeq
  isLoading.value = true
  failed.value = false
  const from = range.value === 'all' ? undefined : toLocalDateString(new Date(Date.now() - Number(range.value) * 86400000))
  try {
    const res = await apiFetch<RoiReport>('/campaigns/roi-report', {
      params: { from, to: range.value === 'all' ? undefined : toLocalDateString(), branchId: branchId.value || undefined }
    })
    if (seq !== loadSeq) return
    report.value = res.data ?? null
  } catch {
    if (seq !== loadSeq) return
    report.value = null
    failed.value = true
  } finally {
    if (seq === loadSeq) isLoading.value = false
  }
}

onMounted(() => Promise.all([load(), fetchBranches()]))
watch([range, branchId], load)

const money = (n?: number | null) => formatCurrency(n)
const pct = (r?: number | null, digits = 0) => r == null ? '—' : `${(r * 100).toFixed(digits)}%`

// Chart: cost vs revenue for the top campaigns
const canvas = ref<HTMLCanvasElement | null>(null)
let chart: ChartInstance | null = null
let isUnmounted = false
let renderSeq = 0

const renderChart = async () => {
  const seq = ++renderSeq
  if (!canvas.value || !campaigns.value.length) {
    chart?.destroy()
    chart = null
    return
  }
  const ChartCtor = await getChart()
  if (isUnmounted || seq !== renderSeq || !canvas.value) return
  chart?.destroy()
  chart = null
  const c = chartColors()
  const top = campaigns.value.slice(0, 8)
  chart = new ChartCtor(canvas.value, {
    type: 'bar',
    data: {
      labels: top.map(x => x.name),
      datasets: [
        { label: '成本', data: top.map(x => x.cost ?? 0), backgroundColor: withAlpha(c.muted, 0.45), ...roundedBar() },
        { label: '營收', data: top.map(x => x.revenue ?? 0), backgroundColor: c.primary, ...roundedBar() }
      ]
    },
    options: softChartOptions({
      plugins: { legend: { display: true, position: 'top', align: 'end', labels: { usePointStyle: true, color: c.text, boxWidth: 8 } } },
      scales: { y: { ticks: { callback: (v: number | string) => Number(v) === 0 ? '0' : `${+(Number(v) / 10000).toFixed(1)}萬` } } }
    })
  })
}

watch(report, () => nextTick(renderChart))
onThemeChange(() => renderChart())
onBeforeUnmount(() => {
  isUnmounted = true
  chart?.destroy()
})
</script>

<template>
  <div class="page">
    <header class="page-header rise">
      <div>
        <NuxtLink to="/marketing/campaigns" class="crumb">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6" /></svg>
          行銷活動
        </NuxtLink>
        <h1 class="page-header__title">ROI 報表</h1>
        <p class="page-header__subtitle">行銷活動投資報酬率分析</p>
      </div>
      <div v-if="!failed" class="page-header__actions">
        <select v-model="branchId" class="select select--pill" aria-label="分店">
          <option value="">{{ MESSAGES.COMMON.ALL_BRANCHES }}</option>
          <option v-for="b in branches" :key="b.id" :value="b.id">{{ b.name }}</option>
        </select>
        <div class="segmented" role="group" aria-label="期間">
          <button type="button" :aria-pressed="range === '90'" @click="range = '90'">90 天</button>
          <button type="button" :aria-pressed="range === '365'" @click="range = '365'">1 年</button>
          <button type="button" :aria-pressed="range === 'all'" @click="range = 'all'">全部</button>
        </div>
      </div>
    </header>

    <LoadingState v-if="isLoading" />

    <div v-else-if="failed || !campaigns.length" class="wrap">
      <section class="card card--hero box rise" style="--i: 1">
        <span class="art">
          <svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v16a2 2 0 0 0 2 2h16" /><path d="m19 9-5 5-4-4-3 3" /></svg>
        </span>
        <span class="badge badge-warning badge--dot">{{ failed ? '尚未開放' : '尚無資料' }}</span>
        <h2 class="title-2">{{ failed ? 'ROI 報表尚未開放' : '此期間沒有行銷活動' }}</h2>
        <p class="empty-state__desc" style="max-width: 420px">
          {{ failed ? '目前系統尚未記錄各活動的實際成本與營收，待後端提供資料後才能計算投資報酬率。' : '調整期間或分店後再試一次；活動需填寫成本並產生名單或優惠券使用，才會計算 ROI。' }}
        </p>
        <div v-if="failed" class="need">
          <span class="chip-note">活動實際成本</span>
          <span class="chip-note">活動帶來營收</span>
          <span class="chip-note">成效歸因</span>
        </div>
        <NuxtLink to="/marketing/campaigns" class="btn btn-primary btn-large" style="margin-top: 18px">返回活動列表</NuxtLink>
      </section>
    </div>

    <div v-else class="bento">
      <section class="card--ink hero span-5 rise" style="--i: 1">
        <div class="cap-row">
          <span class="eyebrow">整體投資報酬率</span>
          <span class="caption">{{ campaigns.length }} 項活動</span>
        </div>
        <div><span class="display-number">{{ summary.roi == null ? '—' : (summary.roi * 100).toFixed(0) }}<small v-if="summary.roi != null">%</small></span></div>
        <div class="ink-row">
          <div><span class="caption">總成本</span><strong>{{ money(summary.totalCost) }}</strong></div>
          <div><span class="caption">總營收</span><strong>{{ money(summary.totalRevenue) }}</strong></div>
          <div><span class="caption">名單／轉換</span><strong>{{ summary.totalLeads ?? 0 }} / {{ summary.totalConversions ?? 0 }}</strong></div>
        </div>
      </section>

      <section class="card card-pad span-7 rise" style="--i: 2">
        <div class="card__header">
          <h2 class="card__title">成本與營收</h2>
          <span class="caption">依營收排序，前 8 項活動</span>
        </div>
        <div class="chart-box"><canvas ref="canvas" /></div>
      </section>

      <section class="table-card span-12 rise" style="--i: 3">
        <div class="table-toolbar"><h2 class="card__title">活動明細</h2></div>
        <table class="table">
          <thead>
            <tr>
              <th>活動</th>
              <th class="col-num">成本</th>
              <th class="col-num">營收</th>
              <th class="col-num">名單</th>
              <th class="col-num">轉換</th>
              <th class="col-num">轉換率</th>
              <th class="col-num">單筆轉換成本</th>
              <th class="col-num">ROI</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in campaigns" :key="row.campaignId">
              <td class="name">{{ row.name }}</td>
              <td class="col-num">{{ money(row.cost) }}</td>
              <td class="col-num">{{ money(row.revenue) }}</td>
              <td class="col-num">{{ row.leads ?? 0 }}</td>
              <td class="col-num">{{ row.conversions ?? 0 }}</td>
              <td class="col-num">{{ pct(row.conversionRate, 1) }}</td>
              <td class="col-num">{{ money(row.costPerConversion) }}</td>
              <td class="col-num">
                <span v-if="row.roi != null" class="delta" :class="row.roi >= 0 ? 'delta--up' : 'delta--down'">{{ row.roi >= 0 ? '↑' : '↓' }} {{ Math.abs(row.roi * 100).toFixed(0) }}%</span>
                <span v-else>—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </section>
    </div>
  </div>
</template>

<style scoped>
.crumb { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; color: var(--color-text-secondary); text-decoration: none; }
.crumb:hover { color: var(--color-text-primary); }
.select--pill { width: auto; min-width: 132px; height: 40px; border-radius: var(--radius-full); font-size: 14px; font-weight: 500; }
.cap-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.hero { display: flex; flex-direction: column; justify-content: space-between; gap: 20px; min-height: 300px; }
.ink-row { display: flex; flex-wrap: wrap; gap: 28px; padding-top: 16px; border-top: 1px solid rgba(255, 255, 255, 0.12); }
.ink-row div { display: flex; flex-direction: column; gap: 2px; }
.ink-row strong { font-size: 18px; font-weight: 600; font-variant-numeric: tabular-nums; }
.chart-box { position: relative; height: 260px; }
.name { font-weight: 600; }
.wrap { display: grid; place-items: center; min-height: 460px; }
.box { max-width: 560px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 48px 40px; }
.art { width: 88px; height: 88px; border-radius: 28px; display: grid; place-items: center; background: var(--pastel-sky); color: var(--pastel-sky-ink); margin-bottom: 10px; }
.need { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; margin-top: 10px; }
.chip-note { display: inline-flex; align-items: center; height: 26px; padding: 0 12px; border-radius: var(--radius-full); background: var(--color-bg-tertiary); font-size: 12px; font-weight: 600; color: var(--color-text-secondary); }
</style>
