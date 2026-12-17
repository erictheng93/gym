<script setup lang="ts">
/**
 * Exercise Form Component
 * Form for adding/editing individual exercise items
 */
import type { Exercise } from '../schemas/workout.schema'
import { COMMON_EXERCISES } from '../schemas/workout.schema'

const props = withDefaults(defineProps<{
  modelValue?: Exercise
  index?: number
}>(), {
  index: 0,
})

const emit = defineEmits<{
  'update:modelValue': [value: Exercise]
  remove: []
}>()

const exercise = reactive<Exercise>({
  name: props.modelValue?.name || '',
  sets: props.modelValue?.sets,
  reps: props.modelValue?.reps,
  weight: props.modelValue?.weight,
  duration: props.modelValue?.duration,
  distance: props.modelValue?.distance,
  notes: props.modelValue?.notes,
})

// Watch for changes and emit
watch(exercise, (newVal) => {
  emit('update:modelValue', { ...newVal })
}, { deep: true })

// Exercise type detection
const isCardio = computed(() => {
  const cardioNames = ['跑步', '飛輪', '橢圓', '划船', '游泳', '走路']
  return cardioNames.some(name => exercise.name.includes(name))
})

const selectExercise = (name: string) => {
  exercise.name = name
}

const handleRemove = () => {
  emit('remove')
}
</script>

<template>
  <div class="ex">
    <div class="ex__head">
      <span class="ex__no">{{ index + 1 }}</span>
      <button type="button" class="ex__rm" :aria-label="`移除項目 ${index + 1}`" @click="handleRemove">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
    </div>

    <label class="field">
      <span class="field__label">運動名稱</span>
      <input v-model="exercise.name" class="input" type="text" placeholder="例如：深蹲、跑步機">
    </label>

    <div class="chips qs" role="group" aria-label="常用運動">
      <button
        v-for="ex in COMMON_EXERCISES"
        :key="ex.name"
        type="button"
        class="chip"
        :aria-pressed="exercise.name === ex.name"
        @click="selectExercise(ex.name)"
      >
        {{ ex.name }}
      </button>
    </div>

    <div v-if="!isCardio" class="f3">
      <label class="field">
        <span class="field__label">組數</span>
        <input v-model.number="exercise.sets" class="input" type="number" inputmode="numeric" placeholder="3" min="1" max="20">
      </label>
      <label class="field">
        <span class="field__label">次數</span>
        <input v-model.number="exercise.reps" class="input" type="number" inputmode="numeric" placeholder="12" min="1" max="100">
      </label>
      <label class="field">
        <span class="field__label">重量 (kg)</span>
        <input v-model.number="exercise.weight" class="input" type="number" inputmode="decimal" placeholder="20" min="0" step="0.5">
      </label>
    </div>

    <div v-else class="f2">
      <label class="field">
        <span class="field__label">時長 (分鐘)</span>
        <input v-model.number="exercise.duration" class="input" type="number" inputmode="numeric" placeholder="30" min="1" max="300">
      </label>
      <label class="field">
        <span class="field__label">距離 (km)</span>
        <input v-model.number="exercise.distance" class="input" type="number" inputmode="decimal" placeholder="5" min="0" step="0.1">
      </label>
    </div>

    <label class="field">
      <span class="field__label">備註</span>
      <input v-model="exercise.notes" class="input" type="text" placeholder="選填">
    </label>
  </div>
</template>

<style scoped>
.ex { background: var(--color-bg-quaternary); border-radius: var(--radius-lg); padding: 14px; display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.ex__head { display: flex; align-items: center; justify-content: space-between; }
.ex__no { width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; background: var(--color-accent-fill); color: #fff; font-size: 13px; font-weight: 700; }
.ex__rm { width: 44px; height: 44px; margin: -8px -8px -8px 0; border: 0; background: transparent; border-radius: 50%; display: grid; place-items: center; color: var(--color-text-secondary); cursor: pointer; }
.ex__rm:active { background: var(--color-bg-tertiary); color: var(--color-error-ink); }
.ex .input { background: var(--color-bg-primary); min-width: 0; width: 100%; font-size: 16px; }
.field { min-width: 0; }
.qs { margin: 0 -14px; padding: 0 14px 2px; }
.qs .chip { height: 34px; flex-shrink: 0; box-shadow: none; background: var(--color-bg-primary); color: var(--color-text-secondary); }
.qs .chip[aria-pressed='true'] { background: var(--color-accent-fill); color: #fff; }
.f3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
.f2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
</style>
