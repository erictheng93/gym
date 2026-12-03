<script setup lang="ts">
/**
 * Goal Card Component
 * Displays a fitness goal with a progress ring
 */
import type { Goal } from '../composables/useGoals'
import { GOAL_TYPES, GOAL_STATUSES } from '../schemas/goal.schema'

const props = defineProps<{
  goal: Goal
}>()

const emit = defineEmits<{
  click: [goal: Goal]
}>()

const { calculateProgress } = useGoals()

const progress = computed(() => Math.round(Math.min(100, Math.max(0, calculateProgress(props.goal)))))

const goalTypeLabel = computed(() => GOAL_TYPES[props.goal.goal_type] || props.goal.goal_type)
const statusLabel = computed(() => GOAL_STATUSES[props.goal.status] || props.goal.status)

const TYPE_STYLE: Record<string, { badge: string; color: string }> = {
  WEIGHT_LOSS: { badge: 'badge-accent', color: 'var(--color-accent)' },
  MUSCLE_GAIN: { badge: 'badge-purple', color: 'var(--color-purple)' },
  BODY_SHAPE: { badge: 'badge-teal', color: 'var(--color-teal)' },
  HEALTH: { badge: 'badge-success', color: 'var(--color-success)' },
}
const typeStyle = computed(() => TYPE_STYLE[props.goal.goal_type] ?? { badge: '', color: 'var(--color-text-secondary)' })

const CIRCUMFERENCE = 2 * Math.PI * 25
const dashOffset = computed(() => CIRCUMFERENCE * (1 - progress.value / 100))

const targetDescription = computed(() => {
  const target = props.goal.target_value
  return (target?.description as string) || props.goal.notes || '-'
})

const handleClick = () => {
  emit('click', props.goal)
}
</script>

<template>
  <div
    class="card card-interactive goal-card"
    role="button"
    tabindex="0"
    @click="handleClick"
    @keydown.enter.prevent="handleClick"
    @keydown.space.prevent="handleClick"
  >
    <div class="ring-wrap">
      <svg class="ring" style="--size: 56px; --stroke: 6px" viewBox="0 0 56 56" aria-hidden="true">
        <circle class="ring-track" cx="28" cy="28" r="25" />
        <circle
          class="ring-fill"
          :style="{ stroke: typeStyle.color, '--len': CIRCUMFERENCE }"
          cx="28"
          cy="28"
          r="25"
          :stroke-dasharray="CIRCUMFERENCE"
          :stroke-dashoffset="dashOffset"
          transform="rotate(-90 28 28)"
        />
      </svg>
      <span class="ring-num">{{ progress }}<small>%</small></span>
    </div>
    <div class="goal-main">
      <div class="goal-meta">
        <span class="badge" :class="typeStyle.badge">{{ goalTypeLabel }}</span>
        <span class="badge badge--dot">{{ statusLabel }}</span>
      </div>
      <h3 class="goal-target">{{ targetDescription }}</h3>
      <p v-if="goal.target_date" class="goal-date">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
          <line x1="16" y1="2" x2="16" y2="6" />
          <line x1="8" y1="2" x2="8" y2="6" />
          <line x1="3" y1="10" x2="21" y2="10" />
        </svg>
        <span>目標日期 {{ goal.target_date }}</span>
      </p>
    </div>
    <svg class="chev" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <polyline points="9 18 15 12 9 6" />
    </svg>
  </div>
</template>

<style scoped>
.goal-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 16px;
  min-height: 44px;
  cursor: pointer;
}

.ring-wrap {
  position: relative;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.ring-num {
  position: absolute;
  font-family: var(--font-display);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  font-size: 13px;
  letter-spacing: -0.01em;
}

.ring-num small {
  font-size: 9px;
  font-weight: 600;
  color: var(--color-text-secondary);
  margin-left: 1px;
}

.goal-main {
  flex: 1;
  min-width: 0;
}

.goal-meta {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.goal-target {
  font-size: var(--fs-body);
  font-weight: 600;
  margin: 8px 0 2px;
  line-height: 1.35;
  color: var(--color-text-primary);
}

.goal-date {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: var(--fs-footnote);
  color: var(--color-text-secondary);
  margin: 0;
}

.chev {
  color: var(--color-text-quaternary);
  flex-shrink: 0;
}
</style>
