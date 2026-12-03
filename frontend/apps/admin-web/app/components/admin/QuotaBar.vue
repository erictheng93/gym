<script lang="ts">
const quotaNumberFormatter = new Intl.NumberFormat('zh-TW')
</script>

<script setup lang="ts">
// compact: number + thin bar for table cells; default: bar + percent + status label for cards.
interface Props {
  current: number
  limit: number
  compact?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  compact: false
})

const percentage = computed(() => {
  if (props.limit === 0) return 0
  return Math.min(Math.round((props.current / props.limit) * 100), 100)
})

// Same 80/90 thresholds as before.
const level = computed(() => {
  if (props.limit > 0 && props.current >= props.limit) return { color: 'error', label: '已達上限' }
  if (percentage.value >= 90) return { color: 'error', label: '接近上限' }
  if (percentage.value >= 80) return { color: 'warning', label: '偏高' }
  return { color: 'success', label: '正常' }
})

const formatNumber = (num: number) => quotaNumberFormatter.format(num)
</script>

<template>
  <div class="quota-bar" :class="{ compact }">
    <span v-if="compact" class="quota-text">
      <b>{{ formatNumber(current) }}</b>/{{ formatNumber(limit) }}
    </span>
    <div
      class="progress quota-track"
      role="progressbar"
      :aria-valuenow="percentage"
      aria-valuemin="0"
      aria-valuemax="100"
    >
      <span :style="{ width: `${percentage}%`, background: `var(--color-${level.color})` }" />
    </div>
    <div v-if="!compact" class="quota-foot">
      <span class="quota-percent">{{ percentage }}%</span>
      <span class="badge" :class="`badge-${level.color}`">{{ level.label }}</span>
    </div>
  </div>
</template>

<style scoped>
.quota-bar {
  display: flex;
  flex-direction: column;
}

.quota-bar.compact {
  width: 104px;
  gap: 6px;
}

.quota-text {
  font-size: 13px;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.quota-text b {
  color: var(--color-text-primary);
  font-weight: 600;
}

.quota-track {
  height: 8px;
  margin: 14px 0 10px;
}

.compact .quota-track {
  height: 5px;
  margin: 0;
}

.quota-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 14px;
  font-weight: 600;
}

.quota-percent {
  font-variant-numeric: tabular-nums;
}
</style>
