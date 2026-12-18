<script setup lang="ts">
/**
 * Workout Detail Page
 * View and edit a workout log
 */
import type { Workout } from '../../../composables/useWorkouts'

definePageMeta({
  middleware: 'auth',
})

const route = useRoute()
const router = useRouter()
const toast = useToast()
const { getWorkout, deleteWorkout } = useWorkouts()

const workoutId = computed(() => route.params.id as string)
const workout = ref<Workout | null>(null)
const isLoading = ref(true)
const isDeleting = ref(false)
const showDeleteConfirm = ref(false)

const WEEKDAYS = ['週日', '週一', '週二', '週三', '週四', '週五', '週六']
const dateLabel = computed(() => {
  if (!workout.value) return ''
  const d = new Date(`${workout.value.date.slice(0, 10)}T00:00:00`)
  return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAYS[d.getDay()]}`
})

// Load workout
const loadWorkout = async () => {
  isLoading.value = true
  try {
    workout.value = await getWorkout(workoutId.value)
    if (!workout.value) {
      toast.error('找不到此運動紀錄')
      router.replace('/fitness/workouts')
    }
  } finally {
    isLoading.value = false
  }
}

// Delete workout
const handleDelete = async () => {
  if (!workout.value) return

  isDeleting.value = true
  try {
    const result = await deleteWorkout(workout.value.id)

    if (result.success) {
      toast.success('紀錄已刪除')
      router.replace('/fitness/workouts')
    } else {
      toast.error(result.message)
    }
  } finally {
    isDeleting.value = false
    showDeleteConfirm.value = false
  }
}

onMounted(() => {
  loadWorkout()
})
</script>

<template>
  <div class="page--mobile">
    <header class="hd">
      <div class="nav-row">
        <NuxtLink to="/fitness/workouts" class="nav-btn" aria-label="返回">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </NuxtLink>
        <button v-if="workout" class="nav-btn nav-btn--danger" aria-label="刪除紀錄" @click="showDeleteConfirm = true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          </svg>
        </button>
      </div>
      <h1 class="large-title">運動詳情</h1>
      <p v-if="workout" class="lede">訓練日誌 · {{ dateLabel }}</p>
    </header>

    <div v-if="isLoading" class="loading-state">
      <div class="spin loading-spinner" />
      <p>載入中...</p>
    </div>

    <div v-else-if="workout" class="wd-grid">
      <section class="card card--hero rise">
        <div class="wh">
          <div class="wh__date">
            <span class="tile">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                <line x1="16" y1="2" x2="16" y2="6" />
                <line x1="8" y1="2" x2="8" y2="6" />
                <line x1="3" y1="10" x2="21" y2="10" />
              </svg>
            </span>
            <div>
              <h2 class="title-3">{{ dateLabel }}</h2>
              <div v-if="workout.exercises?.length" class="footnote">共 {{ workout.exercises.length }} 項運動</div>
            </div>
          </div>
          <div class="wh__nums">
            <div v-if="workout.duration" class="wh__num">
              <span class="eyebrow">運動時長</span>
              <div class="display-number">{{ workout.duration }}<small>分鐘</small></div>
            </div>
            <div v-if="workout.calories" class="wh__num">
              <span class="eyebrow">消耗熱量</span>
              <div class="display-number cal">{{ workout.calories }}<small>大卡</small></div>
            </div>
          </div>
        </div>
      </section>

      <div class="wd-side">
        <section v-if="workout.exercises && workout.exercises.length > 0" class="sec">
          <div class="sec-head"><h2>運動項目</h2></div>
          <div class="card card-pad rise" style="--i: 1">
            <div class="jr">
              <div v-for="(exercise, index) in workout.exercises" :key="index" class="jr__item">
                <span class="jr__no">{{ index + 1 }}</span>
                <div class="jr__body">
                  <div class="jr__name">{{ exercise.name }}</div>
                  <div class="jr__stats">
                    <div v-if="exercise.sets"><b>{{ exercise.sets }}</b><span>組</span></div>
                    <div v-if="exercise.reps"><b>{{ exercise.reps }}</b><span>次</span></div>
                    <div v-if="exercise.weight"><b>{{ exercise.weight }}</b><span>kg</span></div>
                    <div v-if="exercise.duration"><b>{{ exercise.duration }}</b><span>分鐘</span></div>
                    <div v-if="exercise.distance"><b>{{ exercise.distance }}</b><span>km</span></div>
                  </div>
                  <p v-if="exercise.notes" class="jr__note">{{ exercise.notes }}</p>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section v-if="workout.notes" class="sec">
          <div class="sec-head"><h2>備註</h2></div>
          <div class="card card-pad rise" style="--i: 2">
            <p class="quote">{{ workout.notes }}</p>
          </div>
        </section>
      </div>

      <NuxtLink :to="`/fitness/workouts/new?edit=${workout.id}`" class="btn btn-secondary btn-large btn-block edit-btn">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
          <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
        </svg>
        編輯紀錄
      </NuxtLink>
    </div>

    <AccessibleModal
      :show="showDeleteConfirm"
      title="確認刪除"
      position="center"
      size="sm"
      @close="showDeleteConfirm = false"
    >
      <h3 class="confirm-title">確認刪除</h3>
      <p class="confirm-text">確定要刪除這筆運動紀錄嗎？此操作無法復原。</p>
      <div class="confirm-actions">
        <button class="btn btn-secondary" @click="showDeleteConfirm = false">取消</button>
        <button class="btn btn-solid-danger" :disabled="isDeleting" @click="handleDelete">
          <span v-if="!isDeleting">刪除</span>
          <span v-else class="spin sm-spinner" />
        </button>
      </div>
    </AccessibleModal>
  </div>
</template>

<style scoped>
.nav-row { display: flex; align-items: center; justify-content: space-between; height: 60px; }
.nav-btn {
  width: 44px; height: 44px; border-radius: 50%; border: 0; display: grid; place-items: center;
  background: var(--color-bg-primary); color: var(--color-text-primary); box-shadow: var(--shadow-sm);
  text-decoration: none; cursor: pointer; transition: transform var(--duration-fast) var(--ease-out);
}
.nav-btn:active { transform: scale(0.92); }
.nav-btn--danger { color: var(--color-error-ink); }
.large-title { margin: 0; }
.lede { margin: 4px 0 20px; color: var(--color-text-secondary); font-size: var(--fs-body); }
.loading-state { display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 48px 16px; color: var(--color-text-secondary); }
.loading-spinner { width: 32px; height: 32px; border: 3px solid var(--color-divider); border-top-color: var(--color-accent); border-radius: 50%; }
.sec { margin-top: 28px; }
.sec-head { display: flex; align-items: center; justify-content: space-between; margin: 0 4px 12px; }
.sec-head h2 { font-size: var(--fs-title-2); font-weight: 600; }
.tile { width: 40px; height: 40px; border-radius: 13px; display: grid; place-items: center; flex-shrink: 0; background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.wh { display: flex; flex-direction: column; gap: 18px; }
.wh__date { display: flex; align-items: center; gap: 10px; }
.wh__nums { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.wh__num { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.wh__num .display-number { font-size: 52px; }
.wh__num .display-number small { font-size: 0.3em; }
.cal { color: var(--color-warning-ink); }
.jr { position: relative; }
.jr__item { display: flex; gap: 14px; position: relative; padding-bottom: 18px; }
.jr__item:last-child { padding-bottom: 0; }
.jr__item::before { content: ''; position: absolute; left: 15px; top: 34px; bottom: 2px; width: 2px; border-radius: 1px; background: var(--color-bg-tertiary); }
.jr__item:last-child::before { display: none; }
.jr__no { width: 32px; height: 32px; border-radius: 50%; display: grid; place-items: center; flex-shrink: 0; background: var(--pastel-sky); color: var(--pastel-sky-ink); font-weight: 700; font-size: 14px; }
.jr__body { flex: 1; min-width: 0; }
.jr__name { font-size: 17px; font-weight: 600; line-height: 32px; overflow-wrap: anywhere; }
.jr__stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-top: 6px; }
.jr__stats div { background: var(--color-bg-quaternary); border-radius: var(--radius-md); padding: 8px 10px; display: flex; flex-direction: column; }
.jr__stats b { font-family: var(--font-display); font-size: 19px; font-variant-numeric: tabular-nums; letter-spacing: -0.01em; }
.jr__stats span { font-size: 12px; color: var(--color-text-secondary); }
.jr__note { margin: 8px 0 0; font-size: var(--fs-footnote); color: var(--color-text-secondary); padding-left: 10px; position: relative; }
.jr__note::before { content: ''; position: absolute; left: 0; top: 3px; bottom: 3px; width: 3px; border-radius: 2px; background: rgba(255, 149, 0, 0.55); }
.quote { font-size: 15px; line-height: 1.65; margin: 0; overflow-wrap: anywhere; }
.edit-btn { margin-top: 20px; }
.confirm-title { font-size: var(--fs-title-3); font-weight: 600; margin: 0 0 8px; }
.confirm-text { margin: 0 0 20px; color: var(--color-text-secondary); font-size: var(--fs-callout); }
.confirm-actions { display: flex; gap: 12px; }
.confirm-actions .btn { flex: 1; min-height: 44px; }
.sm-spinner { width: 16px; height: 16px; border: 2px solid rgba(255, 255, 255, 0.3); border-top-color: #fff; border-radius: 50%; }

/* Desktop: summary + edit left, exercises + notes right */
@media (min-width: 1024px) {
  .page--mobile { max-width: 1040px; }
  .hd { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 16px; padding-top: 26px; }
  .hd .nav-row { display: contents; }
  .hd .nav-btn:first-child { grid-row: 1; grid-column: 1; justify-self: start; margin-bottom: 12px; }
  .hd .nav-btn--danger { grid-row: 2 / 4; grid-column: 2; align-self: center; }
  .hd .large-title, .hd .lede { grid-column: 1; }
  .hd .lede { margin-bottom: 20px; }
  .wd-grid { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); grid-template-rows: auto 1fr; gap: 16px 24px; align-items: start; }
  .wd-grid > .card--hero { grid-column: 1; grid-row: 1; }
  .wd-grid > .edit-btn { grid-column: 1; grid-row: 2; margin-top: 0; }
  .wd-side { grid-column: 2; grid-row: 1 / 3; min-width: 0; }
  .wd-side > .sec:first-child { margin-top: 0; }
  .wh__nums { grid-template-columns: 1fr; }
}
</style>
