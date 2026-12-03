<script lang="ts">
const HOUR_LABELS = Array.from({ length: 24 }, (_, i) => `${i}`)
</script>

<script setup lang="ts">
/**
 * Checkin Heatmap Component
 * 24x7 打卡熱力圖
 */
import { DAY_OF_WEEK_NAMES } from '@gym-nexus/shared'

interface Props {
  data?: number[][] // 7x24 matrix
  loading?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  loading: false
})

const dayLabels = DAY_OF_WEEK_NAMES
const hourLabels = HOUR_LABELS

// 計算最大值 (避免 flat() 與 spread 陣列配置)
const maxValue = computed(() => {
  if (!props.data) return 0
  let max = 0
  for (let i = 0; i < props.data.length; i++) {
    const row = props.data[i]
    if (row) {
      for (let j = 0; j < row.length; j++) {
        const v = row[j] ?? 0
        if (v > max) max = v
      }
    }
  }
  return max
})

// 獲取單元格顏色
// single blue scale: opacity follows value
const getCellColor = (value: number) => {
  if (!maxValue.value || value <= 0) return 'var(--color-bg-tertiary)'
  return `rgba(0, 122, 255, ${(0.12 + 0.88 * (value / maxValue.value)).toFixed(2)})`
}

const isPeak = (value: number) => value > 0 && value === maxValue.value

// 獲取單元格提示
const getCellTooltip = (day: number, hour: number) => {
  const value = props.data?.[day]?.[hour] || 0
  return `${dayLabels[day]} ${hour}:00 - ${value} 次打卡`
}

// 找出尖峰時段 (避免巢狀 forEach 閉包配置)
const peakInfo = computed(() => {
  if (!props.data) return null

  let maxVal = 0
  let peakDay = 0
  let peakHour = 0

  const data = props.data
  for (let day = 0; day < data.length; day++) {
    const row = data[day]
    if (row) {
      for (let hour = 0; hour < row.length; hour++) {
        const count = row[hour]!
        if (count > maxVal) {
          maxVal = count
          peakDay = day
          peakHour = hour
        }
      }
    }
  }

  return {
    day: dayLabels[peakDay],
    hour: peakHour,
    count: maxVal
  }
})
</script>

<template>
  <div class="heatmap-container card">
    <div class="heatmap-header">
      <div>
        <h3 class="card__title">打卡熱力圖</h3>
        <p v-if="peakInfo && peakInfo.count > 0" class="footnote peak-info">
          尖峰 <b class="peak-value">{{ peakInfo.day }} {{ peakInfo.hour }}:00 · {{ peakInfo.count }} 次</b>
        </p>
      </div>
      <span class="heat-scale">少<i />多</span>
    </div>

    <div v-if="loading" class="heatmap-loading">
      <div class="loading-spinner" />
      <span>載入中...</span>
    </div>

    <div v-else-if="!data" class="heatmap-empty">
      <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">
        <rect width="18" height="18" x="3" y="4" rx="2" ry="2" />
        <line x1="16" x2="16" y1="2" y2="6" />
        <line x1="8" x2="8" y1="2" y2="6" />
        <line x1="3" x2="21" y1="10" y2="10" />
      </svg>
      <span>暫無打卡數據</span>
    </div>

    <!-- fluid grid: columns share the card width, so the card hugs its content with no scrollbar -->
    <div v-else class="heatmap-wrapper">
      <div class="heatmap-row hour-labels">
        <div class="day-label" />
        <div v-for="hour in hourLabels" :key="`hour-${hour}`" class="hour-label">
          {{ Number(hour) % 3 === 0 ? hour : '' }}
        </div>
      </div>

      <div v-for="(dayData, dayIndex) in data" :key="`day-${dayIndex}`" class="heatmap-row">
        <div class="day-label">{{ dayLabels[dayIndex] }}</div>
        <div
          v-for="(value, hourIndex) in dayData"
          :key="`cell-${dayIndex}-${hourIndex}`"
          :class="['heatmap-cell', { 'is-peak': isPeak(value) }]"
          :style="{ backgroundColor: getCellColor(value) }"
          :title="getCellTooltip(dayIndex, hourIndex)"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
/* height follows content (no height: 100%) */
.heatmap-container { padding: 20px; }
.heatmap-header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: var(--space-md); gap: var(--space-sm); }
.peak-info { margin: 2px 0 0; }
.peak-value { color: var(--color-text-primary); }
.heat-scale { display: flex; align-items: center; gap: 8px; font-size: var(--fs-caption); color: var(--color-text-secondary); }
.heat-scale i { display: block; width: 96px; height: 8px; border-radius: 9px; background: linear-gradient(90deg, rgba(0, 122, 255, 0.12), rgba(0, 122, 255, 1)); }
.heatmap-wrapper { display: flex; flex-direction: column; gap: 3px; }
.heatmap-row { display: grid; grid-template-columns: 40px repeat(24, minmax(0, 1fr)); gap: 3px; align-items: center; }
.day-label { font-size: var(--fs-caption); color: var(--color-text-secondary); }
.hour-label { font-size: 10px; color: var(--color-text-secondary); text-align: center; overflow: visible; white-space: nowrap; font-variant-numeric: tabular-nums; }
.heatmap-cell { aspect-ratio: 1; min-height: 14px; border-radius: 7px; cursor: default; transition: transform var(--duration-fast) var(--ease-out); }
.heatmap-cell:hover { transform: scale(1.15); }
.heatmap-cell.is-peak { box-shadow: 0 0 0 2px var(--color-text-primary); }
.heatmap-loading, .heatmap-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--space-md); color: var(--color-text-secondary); min-height: 200px; }
.loading-spinner { width: 32px; height: 32px; border: 3px solid var(--color-border); border-top-color: var(--color-accent); border-radius: 50%; animation: spin 0.8s linear infinite; }
.heatmap-empty svg { opacity: 0.5; }
@media (max-width: 768px) {
  .heatmap-row { grid-template-columns: 28px repeat(24, minmax(0, 1fr)); gap: 2px; }
  .heatmap-cell { border-radius: 4px; }
}
</style>
