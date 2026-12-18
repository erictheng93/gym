<script lang="ts">
let chartJsRegistered = false
</script>

<script setup lang="ts">
/**
 * Revenue Chart Component
 * 營收分佈（分店）長條圖，Chart.js 軟式樣式
 */

import { formatCurrency } from '@gym-nexus/shared/utils'
import type { Chart, ChartConfiguration } from 'chart.js'
import { chartColors, roundedBar, softChartOptions, valueLabels, withAlpha, onThemeChange } from '~/utils/chartTheme'
import type { DashboardKPIs } from '~/composables/useDashboard'

interface Props {
  kpis: DashboardKPIs | null
  chartType?: 'line' | 'bar'
  loading?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  chartType: 'bar',
  loading: false
})

// compact label above each bar, e.g. 51.2萬
const compact = (v: number) => (v <= 0 ? '' : v >= 10000 ? `${(v / 10000).toFixed(1)}萬` : v.toLocaleString('zh-TW'))

const chartCanvas = ref<HTMLCanvasElement | null>(null)
let chart: Chart | null = null
let isUnmounted = false
let renderToken = 0

// 生成營收分佈數據 (基於分店數據)
const chartData = computed(() => {
  const labels: string[] = []
  const data: number[] = []
  for (const b of props.kpis?.revenue.by_branch ?? []) {
    labels.push(b.branch_name.replace(/^Gym Nexus\s*/, ''))
    data.push(parseFloat(b.revenue as any) || 0)
  }
  return { labels, data }
})

const destroy = () => {
  chart?.destroy()
  chart = null
}

const renderChart = async () => {
  const token = ++renderToken
  destroy()
  const canvas = chartCanvas.value
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx || props.loading) return
  const { labels, data } = chartData.value
  if (labels.length === 0) return

  const [{ Chart, BarController, LineController }] = await Promise.all([
    import('chart.js'),
    import('~/composables/useCharts')
  ])

  if (isUnmounted || token !== renderToken) return

  if (!chartJsRegistered) {
    Chart.register(BarController, LineController)
    chartJsRegistered = true
  }

  const currentCanvas = chartCanvas.value
  const currentCtx = currentCanvas?.getContext('2d')
  if (!currentCanvas || !currentCtx || props.loading) return

  const c = chartColors()
  const max = Math.max(...data)
  const isLine = props.chartType === 'line'
  const dataset = isLine
    ? {
        data,
        borderColor: c.primary,
        borderWidth: 2.5,
        tension: 0.4,
        pointRadius: 0,
        fill: true,
        backgroundColor: (cx: any) => {
          const area = cx.chart.chartArea
          if (!area) return withAlpha(c.primary, 0.2)
          const g = cx.chart.ctx.createLinearGradient(0, area.top, 0, area.bottom)
          g.addColorStop(0, withAlpha(c.primary, 0.28))
          g.addColorStop(1, withAlpha(c.primary, 0))
          return g
        }
      }
    : {
        data,
        ...roundedBar(10),
        // highest branch emphasised, the rest faded
        backgroundColor: data.map(v => (v === max ? c.primary : withAlpha(c.primary, 0.28)))
      }

  chart = new Chart(currentCtx, {
    type: isLine ? 'line' : 'bar',
    data: { labels, datasets: [{ label: '營收', ...dataset }] },
    options: softChartOptions({
      plugins: { tooltip: { callbacks: { label: (i: any) => formatCurrency(i.parsed.y) } } },
      scales: { x: { ticks: { maxRotation: 0, autoSkip: false } }, y: { display: false, grid: { display: false }, beginAtZero: true } }
    }),
    plugins: [valueLabels(compact)]
  } as ChartConfiguration)
}

watch([chartData, () => props.chartType, () => props.loading], () => nextTick(renderChart))

onThemeChange(() => renderChart())

onMounted(() => {
  nextTick(renderChart)
})

onUnmounted(() => {
  isUnmounted = true
  destroy()
})
</script>

<template>
  <div class="revenue-chart-container card">
    <div class="chart-header">
      <h3 class="chart-title">營收分佈</h3>
      <div class="chart-legend">
        <span v-if="kpis" class="total-revenue">
          總營收：{{ formatCurrency(kpis.revenue.period) }}
        </span>
      </div>
    </div>

    <div v-if="loading" class="chart-loading">
      <div class="loading-spinner" />
      <span>載入中...</span>
    </div>

    <div v-else-if="!kpis || chartData.labels.length === 0" class="chart-empty">
      <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">
        <path d="M3 3v16a2 2 0 0 0 2 2h16" />
        <path d="m19 9-5 5-4-4-3 3" />
      </svg>
      <span>暫無營收數據</span>
    </div>

    <div v-else class="chart-wrapper">
      <canvas ref="chartCanvas" />
    </div>
  </div>
</template>

<style scoped>
.revenue-chart-container {
  padding: 20px;
  height: 100%;
  display: flex;
  flex-direction: column;
}

.chart-header {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: var(--space-sm);
  margin-bottom: var(--space-sm);
}

.chart-title {
  font-size: var(--fs-title-3);
  font-weight: 600;
  color: var(--color-text-primary);
  margin: 0;
}

.total-revenue {
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-secondary);
}

.chart-wrapper {
  flex: 1;
  min-height: 240px;
  position: relative;
}

.chart-wrapper canvas {
  width: 100% !important;
  height: 100% !important;
}

.chart-loading,
.chart-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-md);
  color: var(--color-text-tertiary);
  min-height: 250px;
}

.loading-spinner {
  width: 32px;
  height: 32px;
  border: 3px solid var(--color-border);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.chart-empty svg {
  opacity: 0.5;
}
</style>
