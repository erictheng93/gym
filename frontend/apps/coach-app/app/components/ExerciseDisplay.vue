<template>
  <div class="ex-list">
    <div v-for="(exercise, idx) in exercises" :key="idx" class="ex">
      <span class="ex__n">{{ idx + 1 }}</span>
      <div class="ex__body">
        <p class="ex__name">{{ exercise.name }}</p>
        <div class="ex__meta">
          <span v-if="exercise.sets">{{ exercise.sets }}組</span>
          <span v-if="exercise.reps">{{ exercise.reps }}次</span>
          <span v-if="exercise.weight">{{ exercise.weight }}</span>
          <span v-if="exercise.rest_seconds">休息{{ exercise.rest_seconds }}秒</span>
        </div>
        <p v-if="exercise.notes" class="ex__notes">{{ exercise.notes }}</p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { Exercise } from '~/types/coach'

defineProps<{
  exercises: Exercise[]
}>()
</script>

<style scoped>
.ex { display: flex; align-items: flex-start; gap: 12px; padding: 12px 0; }
.ex + .ex { border-top: 1px solid var(--color-divider); }
.ex__n { width: 28px; height: 28px; flex-shrink: 0; border-radius: 50%; display: grid; place-items: center; font-size: 14px; font-weight: 700; background: var(--color-accent-light); color: var(--color-accent-pressed); }
.ex__body { flex: 1; min-width: 0; }
.ex__name { margin: 0; font-size: 16px; font-weight: 600; color: var(--color-text-primary); }
.ex__meta { display: flex; flex-wrap: wrap; gap: 4px 12px; margin-top: 4px; font-size: 14px; color: var(--color-text-secondary); }
.ex__notes { margin: 4px 0 0; font-size: 14px; font-style: italic; color: var(--color-text-secondary); }
</style>
