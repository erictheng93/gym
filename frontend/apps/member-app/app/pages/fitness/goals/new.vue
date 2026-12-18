<script lang="ts">
import { GOAL_TYPES } from '../../../schemas/goal.schema'
import type { GoalType } from '../../../schemas/goal.schema'

// Goal types for selection
const goalTypes = Object.entries(GOAL_TYPES).map(([value, label]) => ({
  value: value as GoalType,
  label,
}))

const UNIT_SUGGESTIONS: Record<string, string[]> = {
  WEIGHT_LOSS: ['kg', '公斤'],
  MUSCLE_GAIN: ['kg', '公斤'],
  BODY_SHAPE: ['%', 'cm'],
}
const EMPTY_UNITS: string[] = []
</script>

<script setup lang="ts">
import { toLocalDateString } from '@gym-nexus/shared/utils'
/**
 * New Goal Page
 * Create a new fitness goal
 */
definePageMeta({
  middleware: 'auth',
})

const router = useRouter()
const toast = useToast()
const { createGoal } = useGoals()

// Form state
const form = reactive({
  goal_type: '' as GoalType | '',
  description: '',
  target_value: '',
  target_unit: '',
  target_date: '',
  notes: '',
})
const isSubmitting = ref(false)
const errors = reactive<Record<string, string>>({})

// Unit suggestions based on goal type
const unitSuggestions = computed(() => {
  return form.goal_type ? (UNIT_SUGGESTIONS[form.goal_type] || EMPTY_UNITS) : EMPTY_UNITS
})

// Submit handler
const handleSubmit = async () => {
  if (isSubmitting.value) return
  // Clear errors
  Object.keys(errors).forEach(key => delete errors[key])

  if (!form.goal_type) {
    errors.goal_type = '請選擇目標類型'
    toast.error('請選擇目標類型')
    return
  }

  if (!form.description.trim()) {
    errors.description = '請輸入目標描述'
    toast.error('請輸入目標描述')
    return
  }

  isSubmitting.value = true

  try {
    const targetValue: Record<string, unknown> = {
      description: form.description.trim(),
    }

    if (form.target_value) {
      targetValue.value = parseFloat(form.target_value)
      if (form.target_unit) {
        targetValue.unit = form.target_unit
      }
    }

    const result = await createGoal({
      goal_type: form.goal_type as GoalType,
      target_value: targetValue,
      target_date: form.target_date || undefined,
      notes: form.notes.trim() || undefined,
    })

    if (result.success) {
      toast.success('目標已建立')
      router.replace('/fitness/goals')
    } else {
      toast.error(result.message)
    }
  } finally {
    isSubmitting.value = false
  }
}
</script>

<template>
  <main class="page--mobile">
    <div class="nav-row">
      <NuxtLink to="/fitness/goals" class="nav-btn" aria-label="返回">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="15 18 9 12 15 6" />
        </svg>
      </NuxtLink>
      <span class="nav-spacer" />
    </div>
    <h1 class="large-title">設定目標</h1>
    <p class="lede">寫下想達成的樣子，我們幫你追蹤進度</p>

    <form class="card card--flush rise" @submit.prevent="handleSubmit">
      <div class="form-section">
        <h2 class="form-section__title">目標類型</h2>
        <p class="form-section__desc">選擇最接近的方向</p>
        <div class="type-grid" role="group" aria-label="目標類型">
          <button
            v-for="(goalType, i) in goalTypes"
            :key="goalType.value"
            type="button"
            class="type-btn"
            :class="{ 'type-btn--wide': i === goalTypes.length - 1 && goalTypes.length % 2 === 1 }"
            :aria-pressed="form.goal_type === goalType.value"
            @click="form.goal_type = goalType.value"
          >
            {{ goalType.label }}
          </button>
        </div>
        <span v-if="errors.goal_type" class="field__error">{{ errors.goal_type }}</span>
      </div>

      <div class="form-section">
        <h2 class="form-section__title">目標內容</h2>
        <p class="form-section__desc">描述必填，數值與單位讓進度更精準</p>
        <div class="form-grid">
          <label class="field full">
            <span class="field__label">目標描述</span>
            <input
              id="description"
              v-model="form.description"
              type="text"
              class="input"
              :class="{ 'input--invalid': errors.description }"
              placeholder="例如：減重 5 公斤、體脂率降到 18%"
            >
            <span v-if="errors.description" class="field__error">{{ errors.description }}</span>
          </label>
          <label class="field">
            <span class="field__label">目標數值（選填）</span>
            <input
              v-model="form.target_value"
              type="number"
              class="input"
              placeholder="數值"
              inputmode="decimal"
              step="0.1"
            >
          </label>
          <label class="field">
            <span class="field__label">單位（選填）</span>
            <input
              v-model="form.target_unit"
              type="text"
              class="input"
              placeholder="單位"
              :list="unitSuggestions.length > 0 ? 'unit-list' : undefined"
            >
            <datalist v-if="unitSuggestions.length > 0" id="unit-list">
              <option v-for="unit in unitSuggestions" :key="unit" :value="unit" />
            </datalist>
          </label>
          <label class="field full">
            <span class="field__label">目標日期（選填）</span>
            <input
              id="target_date"
              v-model="form.target_date"
              type="date"
              class="input"
              :min="toLocalDateString()"
            >
          </label>
        </div>
      </div>

      <div class="form-section">
        <h2 class="form-section__title">備註</h2>
        <p class="form-section__desc">想提醒自己的事（選填）</p>
        <label class="field">
          <span class="field__label">備註</span>
          <textarea
            id="notes"
            v-model="form.notes"
            class="textarea"
            placeholder="任何想記錄的內容"
            rows="3"
            maxlength="500"
          />
          <span class="field__count">{{ form.notes.length }}/500</span>
        </label>
      </div>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary btn-large" :disabled="isSubmitting">
          <span v-if="!isSubmitting">建立目標</span>
          <span v-else>建立中...</span>
        </button>
      </div>
    </form>
  </main>
</template>

<style scoped>
.nav-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 60px;
}

.nav-btn {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  border: 0;
  display: grid;
  place-items: center;
  background: var(--color-bg-primary);
  color: var(--color-text-primary);
  box-shadow: var(--shadow-sm);
  text-decoration: none;
  cursor: pointer;
  transition: transform var(--duration-fast) var(--ease-out);
}

.nav-btn:active {
  transform: scale(0.92);
}

.nav-btn--accent {
  background: var(--color-accent-fill);
  color: #fff;
  box-shadow: var(--shadow-accent);
}

.nav-btn--danger {
  color: var(--color-error-ink);
}

.nav-spacer {
  width: 44px;
}

.page--mobile > .large-title {
  margin: 0;
}

.lede {
  margin: 4px 0 20px;
  color: var(--color-text-secondary);
  font-size: var(--fs-body);
}

.form-actions .btn {
  flex: 1;
}

.input,
.textarea,
.field {
  min-width: 0;
}

.type-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.type-btn {
  min-height: 52px;
  border: 0;
  border-radius: var(--radius-lg);
  background: var(--color-bg-tertiary);
  color: var(--color-text-primary);
  font: 500 var(--fs-callout) / 1.2 var(--font-body);
  padding: 0 14px;
  cursor: pointer;
  text-align: left;
}

.type-btn--wide {
  grid-column: 1 / -1;
}

.type-btn[aria-pressed='true'] {
  background: var(--color-accent-light);
  color: var(--color-accent-ink);
  box-shadow: inset 0 0 0 1.5px var(--color-accent);
  font-weight: 600;
}

.field__count {
  align-self: flex-end;
  font-size: var(--fs-caption);
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

/* Desktop: forms stay a narrow column */
@media (min-width: 1024px) {
  .page--mobile { max-width: 640px; }
}
</style>
