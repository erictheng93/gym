<template>
  <div class="el">
    <div v-for="(exercise, idx) in modelValue" :key="idx" class="el__item">
      <div class="el__head">
        <span class="el__title">動作 {{ idx + 1 }}</span>
        <button type="button" class="el__del" :aria-label="`刪除動作 ${idx + 1}`" @click="removeExercise(idx)">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18L18 6M6 6l12 12" /></svg>
        </button>
      </div>

      <div class="el__fields">
        <input v-model="exercise.name" type="text" class="input" placeholder="動作名稱" aria-label="動作名稱" />
        <div class="el__row">
          <input v-model.number="exercise.sets" type="number" min="1" class="input" placeholder="組數" aria-label="組數" />
          <input v-model="exercise.reps" type="text" class="input" placeholder="次數 (如: 10-12)" aria-label="次數" />
        </div>
        <div class="el__row">
          <input v-model="exercise.weight" type="text" class="input" placeholder="重量 (如: 20kg)" aria-label="重量" />
          <input v-model="exercise.rest_seconds" type="text" class="input" placeholder="休息秒數" aria-label="休息秒數" />
        </div>
        <input v-model="exercise.notes" type="text" class="input" placeholder="備註 (選填)" aria-label="備註" />
      </div>
    </div>

    <button type="button" class="el__add" @click="addExercise">+ 新增動作</button>
  </div>
</template>

<script setup lang="ts">
import type { Exercise } from '~/types/coach'

const props = defineProps<{
  modelValue: Exercise[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: Exercise[]]
}>()

const addExercise = () => {
  const newExercise: Exercise = {
    name: '',
    sets: undefined,
    reps: '',
    weight: '',
    rest_seconds: undefined,
    notes: '',
  }
  emit('update:modelValue', [...props.modelValue, newExercise])
}

const removeExercise = (idx: number) => {
  const updated = [...props.modelValue]
  updated.splice(idx, 1)
  emit('update:modelValue', updated)
}
</script>

<style scoped>
.el { display: flex; flex-direction: column; gap: 12px; }
.el__item { padding: 12px; border-radius: var(--radius-lg); background: var(--color-bg-quaternary); }
.el__head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.el__title { font-size: 14px; font-weight: 600; color: var(--color-text-secondary); }
.el__del { width: 44px; height: 44px; margin: -8px -8px -8px 0; border: 0; border-radius: 50%; display: grid; place-items: center; background: transparent; color: var(--color-error-ink); }
.el__fields { display: flex; flex-direction: column; gap: 8px; }
.el__row { display: flex; gap: 8px; }
.el__row .input { flex: 1; min-width: 0; }
.el .input { font-size: 16px; }
.el__add { height: 48px; border: 1.5px dashed var(--color-border-strong); border-radius: var(--radius-full); background: transparent; font: 600 14px/1 var(--font-body); color: var(--color-accent); }
</style>
