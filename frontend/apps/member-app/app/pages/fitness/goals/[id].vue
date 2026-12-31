<script setup lang="ts">
/**
 * Goal Detail Page
 * View and update a fitness goal
 */
import type { Goal } from '../../../composables/useGoals'
import { GOAL_TYPES, GOAL_STATUSES } from '../../../schemas/goal.schema'
import type { GoalStatus } from '../../../schemas/goal.schema'

definePageMeta({
  middleware: 'auth',
})

const route = useRoute()
const router = useRouter()
const toast = useToast()
const { getGoal, updateGoal, deleteGoal, calculateProgress } = useGoals()

const goalId = computed(() => route.params.id as string)
const goal = ref<Goal | null>(null)
const isLoading = ref(true)
const isUpdating = ref(false)
const isSavingProgress = ref(false)
const showDeleteConfirm = ref(false)

// Update form
const updateForm = reactive({
  current_value: '',
  notes: '',
})

// Load goal
const loadGoal = async () => {
  isLoading.value = true
  try {
    const next = await getGoal(goalId.value)
    if (next) {
      goal.value = next
      // Initialize form
      updateForm.current_value = (next.current_value?.value as number)?.toString() || ''
      updateForm.notes = next.notes || ''
    } else if (!goal.value) {
      // A failed reload keeps the goal on screen
      toast.error('找不到此目標')
      router.replace('/fitness/goals')
    }
  } finally {
    isLoading.value = false
  }
}

// Update progress
const handleUpdateProgress = async () => {
  if (!goal.value || isUpdating.value) return

  isUpdating.value = true
  isSavingProgress.value = true
  try {
    const currentValue: Record<string, unknown> = {
      ...goal.value.current_value,
    }

    if (updateForm.current_value) {
      currentValue.value = parseFloat(updateForm.current_value)
    }

    const result = await updateGoal(goal.value.id, {
      current_value: currentValue,
      notes: updateForm.notes.trim(),
    })

    if (result.success) {
      toast.success('已更新進度')
      if (result.data) {
        goal.value = result.data
        updateForm.current_value = (result.data.current_value?.value as number)?.toString() || ''
        updateForm.notes = result.data.notes || ''
      } else {
        void loadGoal()
      }
    } else {
      toast.error(result.message)
    }
  } finally {
    isUpdating.value = false
    isSavingProgress.value = false
  }
}

// Update status: shown at once, put back if the server refuses
const handleStatusChange = async (status: GoalStatus) => {
  const target = goal.value
  if (!target || isUpdating.value) return

  const previous = target.status
  isUpdating.value = true
  target.status = status
  try {
    const result = await updateGoal(target.id, { status })

    if (result.success) {
      const label = GOAL_STATUSES[status]
      toast.success(`目標已標記為「${label}」`)
      if (result.data) {
        goal.value = result.data
      } else {
        void loadGoal()
      }
    } else {
      target.status = previous
      toast.error(result.message)
    }
  } finally {
    isUpdating.value = false
  }
}

// Delete goal
const handleDelete = async () => {
  if (!goal.value || isUpdating.value) return

  isUpdating.value = true
  try {
    const result = await deleteGoal(goal.value.id)

    if (result.success) {
      toast.success('目標已刪除')
      router.replace('/fitness/goals')
    } else {
      toast.error(result.message)
    }
  } finally {
    isUpdating.value = false
    showDeleteConfirm.value = false
  }
}

const progress = computed(() => goal.value ? calculateProgress(goal.value) : 0)
const goalTypeLabel = computed(() => goal.value ? GOAL_TYPES[goal.value.goal_type] : '')
const targetDescription = computed(() => (goal.value?.target_value?.description as string) || goal.value?.notes || '-')
const targetValue = computed(() => {
  if (!goal.value?.target_value?.value) return null
  const val = goal.value.target_value.value as number
  const unit = (goal.value.target_value?.unit as string) || ''
  return `${val} ${unit}`.trim()
})
const currentValue = computed(() => {
  if (!goal.value?.current_value?.value) return null
  const val = goal.value.current_value.value as number
  const unit = (goal.value.target_value?.unit as string) || ''
  return `${val} ${unit}`.trim()
})

const CIRCUMFERENCE = 2 * Math.PI * 77
const ringOffset = computed(() => CIRCUMFERENCE * (1 - Math.min(100, Math.max(0, progress.value)) / 100))
const displayPercent = computed(() => Math.round(Math.min(100, Math.max(0, progress.value))))
const unitLabel = computed(() => (goal.value?.target_value?.unit as string) || '')

const daysLeft = computed(() => {
  const date = goal.value?.target_date
  if (!date) return null
  const diff = Math.ceil((new Date(`${date}T00:00:00`).getTime() - Date.now()) / 86400000)
  return diff
})
const lede = computed(() => {
  if (!goal.value) return ''
  if (goal.value.status === 'ACHIEVED') return '恭喜達成目標'
  if (goal.value.status === 'ABANDONED') return '此目標已放棄'
  if (daysLeft.value === null) return '持續前進，一步一步來'
  return daysLeft.value >= 0 ? `離目標還有 ${daysLeft.value} 天` : `已超過目標日期 ${-daysLeft.value} 天`
})
const shortDate = computed(() => goal.value?.target_date?.slice(5).replace('-', '/') ?? '')
const statusLabel = computed(() => goal.value ? GOAL_STATUSES[goal.value.status] : '')

onMounted(() => {
  loadGoal()
})
</script>

<template>
  <main class="page--mobile">
    <header class="hd">
      <div class="nav-row">
        <NuxtLink to="/fitness/goals" class="nav-btn" aria-label="返回">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </NuxtLink>
        <button
          v-if="goal"
          class="nav-btn nav-btn--danger"
          aria-label="刪除目標"
          @click="showDeleteConfirm = true"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          </svg>
        </button>
        <span v-else class="nav-spacer" />
      </div>
      <h1 class="large-title">目標詳情</h1>
      <p class="lede">{{ lede }}</p>
    </header>

    <div v-if="isLoading && !goal" class="stack" role="status" aria-label="載入中">
      <div class="skeleton" style="height: 360px; border-radius: var(--radius-2xl)" />
      <div class="skeleton" style="height: 200px; border-radius: var(--radius-2xl)" />
    </div>

    <div v-else-if="goal" class="gd-grid">
      <div class="gd-main">
        <section class="card card--ink rise">
          <div class="gd">
            <span class="badge badge--dot">{{ goalTypeLabel }} · {{ statusLabel }}</span>
            <div class="gd__ring">
              <svg class="ring" style="--size: 168px; --stroke: 14px" viewBox="0 0 168 168" aria-hidden="true">
                <circle class="ring-track" style="stroke: rgba(255, 255, 255, 0.12)" cx="84" cy="84" r="77" />
                <circle
                  class="ring-fill"
                  :style="{ stroke: '#0a84ff', '--len': CIRCUMFERENCE }"
                  cx="84"
                  cy="84"
                  r="77"
                  :stroke-dasharray="CIRCUMFERENCE"
                  :stroke-dashoffset="ringOffset"
                  transform="rotate(-90 84 84)"
                />
              </svg>
              <div class="display-number gd__num">{{ displayPercent }}<small>%</small></div>
            </div>
            <h2 class="gd__title">{{ targetDescription }}</h2>
            <div v-if="targetValue || goal.target_date" class="gd__vals">
              <div>
                <b>{{ currentValue || '—' }}</b>
                <span>目前</span>
              </div>
              <div>
                <b>{{ targetValue || '—' }}</b>
                <span>目標</span>
              </div>
              <div>
                <b>{{ shortDate || '—' }}</b>
                <span>目標日期</span>
              </div>
            </div>
          </div>
        </section>
      </div>
      <div class="gd-side">
        <!-- Update progress (only for IN_PROGRESS) -->
        <section v-if="goal.status === 'IN_PROGRESS'" class="card card-pad rise" style="--i: 1">
          <div class="card-title-row">
            <span class="tile tile--blue">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="23 4 23 10 17 10" />
                <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
              </svg>
            </span>
            <h2>更新進度</h2>
          </div>
          <div class="stack" style="gap: 14px">
            <label class="field">
              <span class="field__label">目前數值</span>
              <div class="input-unit">
                <input
                  id="current_value"
                  v-model="updateForm.current_value"
                  type="number"
                  class="input"
                  inputmode="decimal"
                  step="0.1"
                  :placeholder="`目前: ${currentValue || '未記錄'}`"
                >
                <span v-if="unitLabel">{{ unitLabel }}</span>
              </div>
            </label>
            <label class="field">
              <span class="field__label">備註</span>
              <textarea
                id="notes"
                v-model="updateForm.notes"
                class="textarea"
                style="min-height: 76px"
                rows="2"
                placeholder="記錄進展"
              />
            </label>
            <button
              class="btn btn-primary btn-large btn-block"
              :disabled="isUpdating"
              @click="handleUpdateProgress"
            >
              <span v-if="!isSavingProgress">更新進度</span>
              <span v-else>更新中...</span>
            </button>
          </div>
        </section>

        <section v-if="goal.notes" class="card card-pad rise" style="--i: 2">
          <div class="card-title-row">
            <span class="tile tile--peach">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
              </svg>
            </span>
            <h2>備註</h2>
          </div>
          <p class="quote">{{ goal.notes }}</p>
        </section>

        <div v-if="goal.status === 'IN_PROGRESS'" class="cta-row rise" style="--i: 3">
          <button class="btn btn-large btn-achieve" :disabled="isUpdating" @click="handleStatusChange('ACHIEVED')">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="20 6 9 17 4 12" />
            </svg>
            標記為達成
          </button>
          <button class="btn btn-tinted-gray btn-large" :disabled="isUpdating" @click="handleStatusChange('ABANDONED')">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
            放棄目標
          </button>
        </div>
        <div v-else class="cta-row rise" style="--i: 3">
          <button class="btn btn-secondary btn-large" :disabled="isUpdating" @click="handleStatusChange('IN_PROGRESS')">
            重新啟動目標
          </button>
        </div>
      </div>
    </div>

    <AccessibleModal
      :show="showDeleteConfirm"
      title="確認刪除"
      description="確定要刪除這個目標嗎？此操作無法復原。"
      size="sm"
      position="center"
      @close="showDeleteConfirm = false"
    >
      <p class="modal-text">確定要刪除這個目標嗎？此操作無法復原。</p>
      <template #footer>
        <div class="cta-row">
          <button class="btn btn-tinted-gray btn-large" @click="showDeleteConfirm = false">取消</button>
          <button class="btn btn-solid-danger btn-large" :disabled="isUpdating" @click="handleDelete">
            <span v-if="!isUpdating">刪除</span>
            <span v-else>刪除中...</span>
          </button>
        </div>
      </template>
    </AccessibleModal>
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

.stack {
  display: flex;
  flex-direction: column;
  gap: var(--card-gap);
}

.gd-side { margin-top: 16px; }

.card + .card,
.card + .cta-row {
  margin-top: 16px;
}

.cta-row {
  display: flex;
  gap: 10px;
}

.cta-row .btn {
  flex: 1;
  min-width: 0;
}

.btn-achieve {
  background: var(--color-success-light);
  color: var(--color-success-ink);
}

.gd {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 6px;
}

.gd__ring {
  position: relative;
  display: grid;
  place-items: center;
  margin: 8px 0 6px;
}

.gd__num {
  position: absolute;
}

.gd__title {
  font-size: 22px;
  font-weight: 700;
  margin-top: 6px;
  color: #fff;
}

.gd__vals {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  width: 100%;
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px solid rgba(255, 255, 255, 0.12);
}

.gd__vals div {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.gd__vals b {
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.gd__vals span {
  font-size: 12px;
  color: rgba(245, 245, 247, 0.72);
}

.card-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}

.card-title-row h2 {
  font-size: var(--fs-title-3);
}

.tile {
  width: 40px;
  height: 40px;
  border-radius: 13px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.tile--blue {
  background: var(--pastel-sky);
  color: var(--pastel-sky-ink);
}

.tile--peach {
  background: var(--pastel-peach);
  color: var(--pastel-peach-ink);
}

.input,
.textarea,
.field {
  min-width: 0;
}

.input-unit {
  position: relative;
}

.input-unit .input {
  padding-right: 48px;
}

.input-unit span {
  position: absolute;
  right: 14px;
  top: 50%;
  transform: translateY(-50%);
  font-size: var(--fs-footnote);
  color: var(--color-text-secondary);
  pointer-events: none;
}

.quote {
  font-size: var(--fs-body);
  line-height: 1.65;
  color: var(--color-text-primary);
  margin: 0;
  white-space: pre-wrap;
}

.modal-text {
  margin: 0;
  color: var(--color-text-secondary);
  font-size: var(--fs-callout);
}

/* Desktop: ring summary left, update form + actions right */
@media (min-width: 1024px) {
  .page--mobile { max-width: 1040px; }
  .hd { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 16px; padding-top: 26px; }
  .hd .nav-row { display: contents; }
  .hd .nav-btn:first-child { grid-row: 1; grid-column: 1; justify-self: start; margin-bottom: 12px; }
  .hd .nav-btn--danger { grid-row: 2 / 4; grid-column: 2; align-self: center; }
  .hd .large-title, .hd .lede { grid-column: 1; }
  .hd .lede { margin-bottom: 20px; }
  .gd-grid { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 6fr); gap: 16px; align-items: start; }
  .gd-main, .gd-side { min-width: 0; }
  .gd-side { display: flex; flex-direction: column; gap: 16px; margin-top: 0; }
  .gd-side > .card + .card, .gd-side > .card + .cta-row { margin-top: 0; }
  .gd-main .card { padding: 32px 28px; }
}
</style>
