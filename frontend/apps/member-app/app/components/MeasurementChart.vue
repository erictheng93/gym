<script setup lang="ts">
/**
 * Measurement Chart Component
 * Simple line chart for body measurement trends
 */
import type { Measurement } from '../composables/useMeasurements'

const props = defineProps<{
  measurements: Measurement[]
  metric: 'weight' | 'body_fat' | 'muscle_mass' | 'bmi'
  label: string
  unit: string
  /** Large hero card with axis; otherwise compact tile with sparkline */
  featured?: boolean
  color?: string
}>()

// Get the last N measurements for the chart
const chartData = computed(() => {
  const sorted = [...props.measurements]
    .filter(m => m[props.metric] != null)
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
    .slice(-10) // Last 10 measurements

  return sorted.map(m => ({
    date: m.date,
    value: m[props.metric] as number,
  }))
})

const minValue = computed(() => {
  if (chartData.value.length === 0) return 0
  return Math.min(...chartData.value.map(d => d.value)) * 0.95
})

const maxValue = computed(() => {
  if (chartData.value.length === 0) return 100
  return Math.max(...chartData.value.map(d => d.value)) * 1.05
})

const range = computed(() => maxValue.value - minValue.value || 1)

const latestValue = computed(() => {
  if (chartData.value.length === 0) return null
  const lastItem = chartData.value[chartData.value.length - 1]
  return lastItem?.value ?? null
})

const change = computed(() => {
  if (chartData.value.length < 2) return null
  const firstItem = chartData.value[0]
  const lastItem = chartData.value[chartData.value.length - 1]
  if (!firstItem || !lastItem) return null
  return lastItem.value - firstItem.value
})

const trendColor = computed(() => {
  if (change.value === null) return ''
  // For body_fat and weight, down is usually good
  const isGoodTrend = (
    (props.metric === 'body_fat' && change.value < 0) ||
    (props.metric === 'weight' && change.value < 0) ||
    (props.metric === 'muscle_mass' && change.value > 0)
  )
  return isGoodTrend ? 'delta--up' : change.value === 0 ? 'delta--flat' : 'delta--down'
})

const W = computed(() => (props.featured ? 310 : 140))
const H = computed(() => (props.featured ? 168 : 50))
const padL = computed(() => (props.featured ? 34 : 4))
const top = computed(() => (props.featured ? 16 : 8))
const bottom = computed(() => (props.featured ? 146 : 42))
const stroke = computed(() => props.color || 'var(--color-accent)')
const gradId = computed(() => `g-${props.metric}-${props.featured ? 'f' : 'm'}`)

const points = computed(() => chartData.value.map((d, i) => ({
  x: padL.value + (i / (chartData.value.length - 1)) * (W.value - 10 - padL.value),
  y: bottom.value - ((d.value - minValue.value) / range.value) * (bottom.value - top.value),
})))
// No chart lib in member-app: Catmull-Rom (tension 1/6) as cubic beziers, same curve as the approved preview
const pathD = computed(() => {
  const p = points.value
  if (p.length < 2) return ''
  const f = (n: number) => n.toFixed(1)
  let d = `M${f(p[0]!.x)},${f(p[0]!.y)}`
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[Math.max(i - 1, 0)]!, b = p[i]!, c = p[i + 1]!, e = p[Math.min(i + 2, p.length - 1)]!
    d += `C${f(b.x + (c.x - a.x) / 6)},${f(b.y + (c.y - a.y) / 6)} ${f(c.x - (e.x - b.x) / 6)},${f(c.y - (e.y - b.y) / 6)} ${f(c.x)},${f(c.y)}`
  }
  return d
})
const areaD = computed(() => pathD.value ? `${pathD.value}L${points.value.at(-1)!.x.toFixed(1)},${bottom.value} L ${padL.value},${bottom.value} Z` : '')
const lastPt = computed(() => points.value.at(-1))
const ticks = computed(() => [0, 1, 2].map((i) => {
  const y = top.value + ((bottom.value - top.value) * i) / 2
  return { y, label: (maxValue.value - (range.value * i) / 2).toFixed(1) }
}))


const formatDate = (dateStr: string) => {
  const date = new Date(dateStr)
  return `${date.getMonth() + 1}/${date.getDate()}`
}
</script>

<template>
  <section class="card measurement-chart" :class="featured ? 'mc' : 'mini'">
    <div class="chart-header">
      <div class="chart-info">
        <span :class="featured ? 'eyebrow' : 'stat__label'">{{ label }}</span>
        <span v-if="featured && latestValue !== null" class="display-number">{{ latestValue.toFixed(1) }}<small>{{ unit }}</small></span>
      </div>
      <span v-if="change !== null" class="delta" :class="trendColor">
        <svg v-if="change > 0" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line x1="12" y1="19" x2="12" y2="5" /><polyline points="5 12 12 5 19 12" />
        </svg>
        <svg v-else-if="change < 0" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line x1="12" y1="5" x2="12" y2="19" /><polyline points="19 12 12 19 5 12" />
        </svg>
        {{ change > 0 ? '+' : '' }}{{ change.toFixed(1) }}{{ featured ? ` ${unit}` : '' }}
      </span>
    </div>
    <div v-if="!featured && latestValue !== null" class="stat__value">{{ latestValue.toFixed(1) }}<small>{{ unit }}</small></div>

    <svg v-if="chartData.length >= 2" class="chart" :viewBox="`0 0 ${W} ${H}`" width="100%" role="img" :aria-label="`${label}趨勢圖`">
      <defs>
        <linearGradient :id="gradId" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" :stop-color="stroke" stop-opacity=".22" />
          <stop offset="1" :stop-color="stroke" stop-opacity="0" />
        </linearGradient>
      </defs>
      <template v-if="featured">
        <g v-for="t in ticks" :key="t.y">
          <line :x1="padL" :x2="W - 10" :y1="t.y" :y2="t.y" class="grid" />
          <text :x="padL - 8" :y="t.y + 4" text-anchor="end" class="tick">{{ t.label }}</text>
        </g>
        <text :x="padL" y="164" text-anchor="start" class="tick">{{ formatDate(chartData[0]!.date) }}</text>
        <text :x="W - 10" y="164" text-anchor="end" class="tick">{{ formatDate(chartData.at(-1)!.date) }}</text>
      </template>
      <path class="chart-area" :d="areaD" :fill="`url(#${gradId})`" />
      <path class="chart-line" :d="pathD" pathLength="1" style="--len: 1" fill="none" :stroke="stroke" :stroke-width="featured ? 2.5 : 2" stroke-linecap="round" stroke-linejoin="round" />
      <template v-if="lastPt">
        <circle class="chart-dot" :cx="lastPt.x" :cy="lastPt.y" r="9" :fill="stroke" fill-opacity=".16" />
        <circle class="chart-dot" :cx="lastPt.x" :cy="lastPt.y" r="4.5" fill="var(--color-bg-primary)" :stroke="stroke" stroke-width="2.5" />
      </template>
    </svg>
    <p v-else class="chart-empty">需要至少 2 筆數據才能顯示趨勢圖</p>
  </section>
</template>

<style scoped>
.mc { padding: 20px; }
.mini { padding: 16px 16px 12px; min-width: 0; }
.chart-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
.chart-info { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.mc .display-number { font-size: 56px; margin-top: 2px; }
.mc .display-number small { font-size: 0.3em; }
.mini .stat__value { font-size: 28px; }
.chart { display: block; margin: 6px -2px 0; }
.grid { stroke: var(--color-divider); stroke-dasharray: 2 5; }
.tick { font-size: 11px; fill: var(--color-text-secondary); }
.chart-line { animation: draw 1100ms var(--ease-out) both 150ms; }
.chart-area { animation: fade 700ms ease-out both 500ms; }
.chart-dot { animation: fade 400ms ease-out both 1000ms; }
@keyframes fade { from { opacity: 0; } }
.delta--flat { color: var(--color-text-secondary); background: var(--color-bg-tertiary); }
.chart-empty { margin: 8px 0 0; font-size: var(--fs-footnote); color: var(--color-text-secondary); }
</style>
