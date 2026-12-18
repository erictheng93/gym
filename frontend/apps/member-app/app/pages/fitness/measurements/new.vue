<script setup lang="ts">
import { toLocalDateString } from '@gym-nexus/shared/utils'
/**
 * New Measurement Page
 * Record a new body measurement
 */

definePageMeta({
  middleware: 'auth',
})

const router = useRouter()
const toast = useToast()
const { createMeasurement } = useMeasurements()

// Form state
const form = reactive({
  date: toLocalDateString(),
  weight: null as number | null,
  body_fat: null as number | null,
  muscle_mass: null as number | null,
  bmi: null as number | null,
})
const isSubmitting = ref(false)

// Submit handler
const handleSubmit = async () => {
  if (isSubmitting.value) return
  // Validation
  if (!form.weight && !form.body_fat && !form.muscle_mass && !form.bmi) {
    toast.error('請至少輸入一項數據')
    return
  }

  isSubmitting.value = true

  try {
    const result = await createMeasurement({
      date: form.date,
      weight: form.weight,
      body_fat: form.body_fat,
      muscle_mass: form.muscle_mass,
      bmi: form.bmi,
      source: 'MANUAL',
    })

    if (result.success) {
      toast.success(result.message || '數據已記錄')
      router.replace('/fitness/measurements')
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
      <NuxtLink to="/fitness/measurements" class="nav-btn" aria-label="返回">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="15 18 9 12 15 6" />
        </svg>
      </NuxtLink>
    </div>
    <h1 class="large-title">記錄體態</h1>
    <p class="lede">每週固定時間量測，趨勢更準確</p>

    <form class="card card--flush" @submit.prevent="handleSubmit">
      <div class="form-section">
        <h2 class="form-section__title">量測日期</h2>
        <p class="form-section__desc">不能晚於今天</p>
        <label class="field" for="date">
          <span class="field__label">日期</span>
          <input id="date" v-model="form.date" type="date" class="input" :max="toLocalDateString()">
        </label>
      </div>

      <div class="form-section">
        <h2 class="form-section__title">身體數據</h2>
        <p class="form-section__desc">有量到的項目填寫即可</p>
        <div class="form-grid">
          <label class="field" for="weight">
            <span class="field__label">體重</span>
            <div class="input-unit">
              <input id="weight" v-model.number="form.weight" type="number" class="input" inputmode="decimal" step="0.1" min="20" max="300" placeholder="65.5">
              <span>kg</span>
            </div>
          </label>
          <label class="field" for="body_fat">
            <span class="field__label">體脂率</span>
            <div class="input-unit">
              <input id="body_fat" v-model.number="form.body_fat" type="number" class="input" inputmode="decimal" step="0.1" min="1" max="60" placeholder="18.5">
              <span>%</span>
            </div>
          </label>
          <label class="field" for="muscle_mass">
            <span class="field__label">肌肉量</span>
            <div class="input-unit">
              <input id="muscle_mass" v-model.number="form.muscle_mass" type="number" class="input" inputmode="decimal" step="0.1" min="10" max="150" placeholder="28.0">
              <span>kg</span>
            </div>
          </label>
          <label class="field" for="bmi">
            <span class="field__label">BMI（選填）</span>
            <input id="bmi" v-model.number="form.bmi" type="number" class="input" inputmode="decimal" step="0.1" min="10" max="50" placeholder="22.5">
            <span class="field__hint">留白會自動計算</span>
          </label>
        </div>
      </div>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary btn-large" :disabled="isSubmitting">
          {{ isSubmitting ? '儲存中...' : '儲存記錄' }}
        </button>
      </div>
    </form>

    <div class="alert alert--info tip">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <path d="M12 16v-4M12 8h.01" />
      </svg>
      <span>建議每週固定時間測量，以獲得更準確的趨勢數據</span>
    </div>
  </main>
</template>

<style scoped>
.nav-row { display: flex; align-items: center; height: 60px; }
.nav-btn { width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; background: var(--color-bg-primary); color: var(--color-text-primary); box-shadow: var(--shadow-sm); text-decoration: none; }
.lede { margin: 4px 0 20px; color: var(--color-text-secondary); font-size: var(--fs-body); }
.form-grid { min-width: 0; }
.field, .input { min-width: 0; }
.input-unit { position: relative; }
.input-unit .input { padding-right: 48px; width: 100%; }
.input-unit span { position: absolute; right: 14px; top: 50%; transform: translateY(-50%); font-size: var(--fs-footnote); color: var(--color-text-secondary); pointer-events: none; }
.form-actions .btn { flex: 1; }
.tip { margin-top: 16px; }

/* Desktop: forms stay a narrow column */
@media (min-width: 1024px) {
  .page--mobile { max-width: 640px; }
}
</style>
