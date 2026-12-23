<script setup lang="ts">
import { toLocalDateString } from '@gym-nexus/shared/utils'
/**
 * New Workout Page
 * Record a new workout, or edit one with ?edit=<id>
 */
import type { Exercise } from '../../../schemas/workout.schema'

definePageMeta({
  middleware: 'auth',
})

const router = useRouter()
const route = useRoute()
const toast = useToast()
const { createWorkout, getWorkout, updateWorkout } = useWorkouts()

const editId = typeof route.query.edit === 'string' ? route.query.edit : ''
const isLoading = ref(!!editId)
const loadFailed = ref(false)

// Form state
const form = reactive({
  date: toLocalDateString(),
  duration: null as number | null,
  calories: null as number | null,
  notes: '',
})
const exercises = ref<Exercise[]>([])
const isSubmitting = ref(false)
// Stable keys: ExerciseForm copies its value on creation, so index keys show the wrong item after a removal
const exerciseKeys = ref<number[]>([])
let nextKey = 0

const loadWorkout = async () => {
  isLoading.value = true
  loadFailed.value = false
  try {
    const workout = await getWorkout(editId)
    if (!workout) {
      loadFailed.value = true
      return
    }
    Object.assign(form, {
      date: workout.date.slice(0, 10),
      duration: workout.duration,
      calories: workout.calories,
      notes: workout.notes ?? '',
    })
    exercises.value = (workout.exercises ?? []).map(e => ({ ...e }))
    exerciseKeys.value = exercises.value.map(() => nextKey++)
  } finally {
    isLoading.value = false
  }
}

onMounted(() => {
  if (editId) loadWorkout()
})

// Add new exercise
const addExercise = () => {
  exerciseKeys.value.push(nextKey++)
  exercises.value.push({
    name: '',
    sets: undefined,
    reps: undefined,
    weight: undefined,
    duration: undefined,
    distance: undefined,
    notes: undefined,
  })
}

// Remove exercise
const removeExercise = (index: number) => {
  exercises.value.splice(index, 1)
  exerciseKeys.value.splice(index, 1)
}

// Update exercise
const updateExercise = (index: number, value: Exercise) => {
  exercises.value[index] = { ...exercises.value[index], ...value }
}

// Submit handler
const handleSubmit = async () => {
  if (isSubmitting.value) return
  // Validation
  if (!form.duration && !exercises.value.some(e => e.name.trim())) {
    toast.error('請輸入運動時長或至少一項運動項目')
    return
  }

  // Filter out empty exercises; an emptied number input is '', which the API rejects
  const validExercises = exercises.value
    .filter(e => e.name.trim())
    .map(e => Object.fromEntries(Object.entries(e).filter(([, v]) => v !== '' && v != null)) as Exercise)

  isSubmitting.value = true

  try {
    const calories = typeof form.calories === 'number' ? form.calories : null
    // Edit sends empty values so that cleared fields are really cleared
    const result = editId
      ? await updateWorkout(editId, {
          date: form.date,
          duration: form.duration || null,
          calories,
          exercises: validExercises,
          notes: form.notes.trim(),
        })
      : await createWorkout({
          date: form.date,
          duration: form.duration || undefined,
          calories: calories ?? undefined,
          exercises: validExercises.length > 0 ? validExercises : undefined,
          notes: form.notes.trim() || undefined,
        })

    if (result.success) {
      toast.success(result.message || (editId ? '運動紀錄已更新' : '運動已記錄'))
      router.replace(editId ? `/fitness/workouts/${editId}` : '/fitness/workouts')
    } else {
      toast.error(result.message)
    }
  } finally {
    isSubmitting.value = false
  }
}
</script>

<template>
  <div class="page--mobile">
    <div class="nav-row">
      <NuxtLink :to="editId ? `/fitness/workouts/${editId}` : '/fitness/workouts'" class="nav-btn" aria-label="返回">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="15 18 9 12 15 6" />
        </svg>
      </NuxtLink>
    </div>
    <h1 class="large-title">{{ editId ? '編輯紀錄' : '記錄運動' }}</h1>
    <p class="lede">{{ editId ? '修改這次的訓練日誌' : '今天練了什麼？寫進訓練日誌' }}</p>

    <div v-if="isLoading" class="empty-state">
      <p>載入中...</p>
    </div>

    <div v-else-if="loadFailed" class="empty-state" role="alert">
      <h3 class="empty-state__title">無法載入運動紀錄</h3>
      <p class="empty-state__desc">請確認網路連線後再試</p>
      <button type="button" class="btn btn-secondary" @click="loadWorkout">重試</button>
    </div>

    <form v-else class="card card--flush rise" @submit.prevent="handleSubmit">
      <div class="form-section">
        <h2 class="form-section__title">基本資料</h2>
        <p class="form-section__desc">日期、時長與消耗熱量</p>
        <div class="form-grid">
          <label class="field full">
            <span class="field__label">日期</span>
            <input id="date" v-model="form.date" class="input" type="date" :max="toLocalDateString()">
          </label>
          <label class="field">
            <span class="field__label">時長（分鐘）</span>
            <input
              id="duration"
              v-model.number="form.duration"
              class="input"
              type="number"
              inputmode="numeric"
              min="1"
              max="480"
              placeholder="例如：60"
            >
          </label>
          <label class="field">
            <span class="field__label">消耗（大卡）</span>
            <input
              id="calories"
              v-model.number="form.calories"
              class="input"
              type="number"
              inputmode="numeric"
              min="0"
              max="5000"
              placeholder="例如：300"
            >
          </label>
        </div>
      </div>

      <div class="form-section">
        <div class="sec-add">
          <div>
            <h2 class="form-section__title">運動項目</h2>
            <p class="form-section__desc">深蹲、跑步等，可新增多項</p>
          </div>
          <button type="button" class="btn btn-secondary add-btn" @click="addExercise">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            新增
          </button>
        </div>
        <div v-if="exercises.length > 0" class="exercises-list">
          <ExerciseForm
            v-for="(exercise, index) in exercises"
            :key="exerciseKeys[index]"
            :model-value="exercise"
            :index="index"
            @update:model-value="updateExercise(index, $event)"
            @remove="removeExercise(index)"
          />
        </div>
        <p v-else class="exercises-hint">點擊「新增」按鈕添加運動項目，如深蹲、跑步等</p>
      </div>

      <div class="form-section">
        <h2 class="form-section__title">備註</h2>
        <p class="form-section__desc">今天的感覺、特別的事項（選填）</p>
        <label class="field">
          <span class="field__label">備註</span>
          <textarea
            id="notes"
            v-model="form.notes"
            class="textarea"
            placeholder="今天的感覺、特別的事項..."
            rows="3"
            maxlength="1000"
          />
          <span class="field__count">{{ form.notes.length }}/1000</span>
        </label>
      </div>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary btn-large" :disabled="isSubmitting">
          <span v-if="!isSubmitting">{{ editId ? '儲存變更' : '儲存紀錄' }}</span>
          <span v-else class="spin submit-spinner" />
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.nav-row { display: flex; align-items: center; height: 60px; }
.nav-btn {
  width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center;
  background: var(--color-bg-primary); color: var(--color-text-primary); box-shadow: var(--shadow-sm); text-decoration: none;
}
.large-title { margin: 0; }
.lede { margin: 4px 0 20px; color: var(--color-text-secondary); font-size: var(--fs-body); }
/* min-width:0 stops number/date inputs from stretching grid cells past 390px */
.field { min-width: 0; }
.input, .textarea { min-width: 0; width: 100%; font-size: 16px; }
.sec-add { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 18px; }
.sec-add .form-section__desc { margin: 0; }
.add-btn { height: 44px; flex-shrink: 0; }
.exercises-list { display: flex; flex-direction: column; gap: 12px; }
.exercises-hint { font-size: var(--fs-footnote); color: var(--color-text-secondary); text-align: center; padding: 8px 0; margin: 0; }
.field__count { align-self: flex-end; font-size: var(--fs-caption); color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.form-actions .btn { flex: 1; }
.submit-spinner { width: 20px; height: 20px; border: 2px solid rgba(255, 255, 255, 0.3); border-top-color: #fff; border-radius: 50%; }

/* Desktop: forms stay a narrow column */
@media (min-width: 1024px) {
  .page--mobile { max-width: 640px; }
}
</style>
