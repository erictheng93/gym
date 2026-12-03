<script setup lang="ts">
import { formatNumber } from '@gym-nexus/shared/utils'
/**
 * Workout Card Component
 * Displays a workout log summary
 */
import type { Workout } from '../composables/useWorkouts'

const props = defineProps<{
  workout: Workout
}>()

const emit = defineEmits<{
  click: [workout: Workout]
}>()

const exerciseCount = computed(() => {
  return props.workout.exercises?.length || 0
})

const WEEKDAYS = ['週日', '週一', '週二', '週三', '週四', '週五', '週六']
const dateObj = computed(() => new Date(`${props.workout.date.slice(0, 10)}T00:00:00`))
const weekday = computed(() => WEEKDAYS[dateObj.value.getDay()])
const day = computed(() => dateObj.value.getDate())
const exerciseNames = computed(() => (props.workout.exercises ?? []).map(e => e.name).filter(Boolean).join(' · '))

const handleClick = () => {
  emit('click', props.workout)
}
</script>

<template>
  <div class="entry" role="link" tabindex="0" @click="handleClick" @keydown.enter="handleClick">
    <div class="entry__date">
      <span class="entry__wd">{{ weekday }}</span>
      <span class="entry__day">{{ day }}</span>
    </div>
    <div class="card entry__card card-interactive">
      <div class="entry__top">
        <span v-if="workout.duration" class="entry__time">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </svg>{{ workout.duration }}<small>分鐘</small>
        </span>
        <span v-if="workout.calories" class="entry__time">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M12 2c.5 7-1 12-4 14 1-2 1.5-4 1-7-1 3-5 6-5 10 0 3 3 5 8 5s8-2 8-5c0-3-2-5-3-7-.5 1-1 2-2 2.5 1-3 0-8-3-12.5z" />
          </svg>{{ formatNumber(workout.calories) }}<small>大卡</small>
        </span>
        <span v-if="exerciseCount > 0" class="badge entry__count">{{ exerciseCount }} 項</span>
      </div>
      <p v-if="exerciseNames" class="entry__ex">{{ exerciseNames }}</p>
      <p v-if="workout.notes" class="entry__note">{{ workout.notes }}</p>
    </div>
  </div>
</template>

<style scoped>
.entry { display: flex; gap: 12px; cursor: pointer; color: inherit; }
.entry__date { width: 42px; display: flex; flex-direction: column; align-items: center; padding-top: 14px; flex-shrink: 0; }
.entry__wd { font-size: 12px; font-weight: 600; color: var(--color-text-secondary); }
.entry__day { font-family: var(--font-display); font-size: 26px; font-weight: 700; line-height: 1.1; letter-spacing: -0.02em; }
.entry__card { flex: 1; min-width: 0; padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; }
.entry__top { display: flex; align-items: center; gap: 14px; }
.entry__time { display: inline-flex; align-items: center; gap: 5px; font-weight: 700; font-size: 17px; font-variant-numeric: tabular-nums; }
.entry__time svg { color: var(--color-accent); }
.entry__time small { font-size: 12px; font-weight: 500; color: var(--color-text-secondary); margin-left: 1px; }
.entry__count { margin-left: auto; }
.entry__ex { margin: 0; font-size: var(--fs-callout); font-weight: 500; overflow-wrap: anywhere; }
.entry__note {
  margin: 0; font-size: var(--fs-footnote); color: var(--color-text-secondary); padding-left: 10px; position: relative;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.entry__note::before { content: ''; position: absolute; left: 0; top: 3px; bottom: 3px; width: 3px; border-radius: 2px; background: rgba(255, 149, 0, 0.55); }
</style>
