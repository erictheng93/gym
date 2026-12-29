<script lang="ts">
import { PAGES } from '~/constants'
import { CLASS_CATEGORIES, CLASS_CATEGORY_LABELS } from '~/composables/useClasses'
import { categoryTone } from './categoryTone'

const difficultyOptions = [
  { value: 'BEGINNER', label: PAGES.CLASSES.DIFFICULTY_BEGINNER },
  { value: 'INTERMEDIATE', label: PAGES.CLASSES.DIFFICULTY_INTERMEDIATE },
  { value: 'ADVANCED', label: PAGES.CLASSES.DIFFICULTY_ADVANCED }
]

const categoryOptions = CLASS_CATEGORIES.map(code => ({ value: code, label: CLASS_CATEGORY_LABELS[code], tone: categoryTone(code) }))
</script>

<script setup lang="ts">
/**
 * 課程表單（新增 / 編輯共用）
 * Emits a body that matches the backend class zod schema (camelCase, ranges enforced there:
 * duration 15–240 min, capacity 1–100, one credit per attendance).
 */
import { MESSAGES } from '~/constants'
import type { ApiClass, ClassInput, ClassCategoryCode, DifficultyLevel } from '~/composables/useClasses'

const props = defineProps<{
  initial?: ApiClass | null
  submitting?: boolean
  submitLabel: string
  cancelTo: string
}>()

const emit = defineEmits<{ submit: [input: ClassInput] }>()

const { branches, fetchBranches } = useBranches()
const { fetchInstructors } = useClasses()
const instructors = ref<Array<{ id: string; fullName: string }>>([])

const form = ref({
  name: props.initial?.name ?? '',
  description: props.initial?.description ?? '',
  durationMinutes: props.initial?.durationMinutes ?? 60,
  maxCapacity: props.initial?.maxCapacity ?? 20,
  instructorId: props.initial?.instructorId ?? '',
  branchId: props.initial?.branchId ?? '',
  category: (props.initial?.category ?? '') as ClassCategoryCode | '',
  difficultyLevel: (props.initial?.difficultyLevel ?? 'BEGINNER') as DifficultyLevel,
  imageUrl: props.initial?.imageUrl ?? '',
  nonCancellable: props.initial?.nonCancellable ?? false
})

const errors = ref<Record<string, string>>({})

const validate = () => {
  const e: Record<string, string> = {}
  const f = form.value
  if (!f.name.trim()) e.name = PAGES.CLASSES.ERROR_NAME_REQUIRED
  if (!f.branchId) e.branchId = '請選擇分店'
  if (!Number.isInteger(f.durationMinutes) || f.durationMinutes < 15 || f.durationMinutes > 240) {
    e.durationMinutes = '課程時長需為 15–240 分鐘'
  }
  if (!Number.isInteger(f.maxCapacity) || f.maxCapacity < 1 || f.maxCapacity > 100) {
    e.maxCapacity = '最大人數需為 1–100 人'
  }
  if (f.imageUrl.trim() && !/^https?:\/\/\S+$/.test(f.imageUrl.trim())) e.imageUrl = '請輸入有效的網址'
  errors.value = e
  return Object.keys(e).length === 0
}

const handleSubmit = () => {
  if (!validate()) return
  const f = form.value
  emit('submit', {
    name: f.name.trim(),
    branchId: f.branchId,
    description: f.description.trim() || null,
    durationMinutes: f.durationMinutes,
    maxCapacity: f.maxCapacity,
    instructorId: f.instructorId || null,
    // 未分類: omitted on create, null on edit so PATCH clears a category the class had
    ...(f.category ? { category: f.category } : props.initial ? { category: null } : {}),
    difficultyLevel: f.difficultyLevel,
    imageUrl: f.imageUrl.trim() || null,
    nonCancellable: f.nonCancellable
  })
}

onMounted(() => fetchBranches())
watch(() => form.value.branchId, async (id, previous, onCleanup) => {
  if (previous !== undefined) form.value.instructorId = ''
  instructors.value = []
  if (!id) return
  let stale = false
  onCleanup(() => { stale = true })
  let failed = false
  const options = await fetchInstructors(id, () => { failed = true })
  if (stale) return
  const current = props.initial
  if (current?.branchId === id && current.instructorId && form.value.instructorId === current.instructorId &&
      !options.some(option => option.id === current.instructorId)) {
    const name = current.instructor?.fullName || '原教練'
    instructors.value = [...options, { id: current.instructorId, fullName: failed ? name : name + '（已不可在本店授課）' }]
  } else instructors.value = options
}, { immediate: true })
</script>

<template>
  <form class="card card--flush class-form" @submit.prevent="handleSubmit">
    <div class="form-section">
      <h2 class="form-section__title">基本資訊</h2>
      <p class="form-section__desc">課程名稱、所屬分店與授課教練。</p>

      <div class="form-grid">
        <FormField :label="PAGES.CLASSES.CLASS_NAME" :error="errors.name" required>
          <FormInput v-model="form.name" :placeholder="PAGES.CLASSES.CLASS_NAME_PLACEHOLDER" :error="errors.name" />
        </FormField>

        <FormField :label="PAGES.CLASSES.BRANCH" :error="errors.branchId" required>
          <FormSelect
            v-model="form.branchId"
            placeholder="選擇分店"
            :error="errors.branchId"
            :options="branches.map(branch => ({ value: branch.id, label: branch.name }))"
          />
        </FormField>

        <FormField :label="PAGES.CLASSES.INSTRUCTOR">
          <FormSelect
            v-model="form.instructorId"
            :placeholder="PAGES.CLASSES.SELECT_INSTRUCTOR"
            :options="[
              { value: '', label: '未指定' },
              ...instructors.map(instructor => ({ value: instructor.id, label: instructor.fullName }))
            ]"
          />
        </FormField>

        <div class="field full">
          <span id="class-category-label" class="field__label">{{ PAGES.CLASSES.CATEGORY }}（選填）</span>
          <div class="picker" role="group" aria-labelledby="class-category-label">
            <button
              v-for="opt in categoryOptions"
              :key="opt.value"
              type="button"
              :class="`cat--${opt.tone}`"
              :aria-pressed="form.category === opt.value"
              @click="form.category = form.category === opt.value ? '' : opt.value"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>

        <div class="full">
          <FormField label="課程說明">
            <FormTextarea v-model="form.description" placeholder="請輸入課程說明（選填）" :rows="3" />
          </FormField>
        </div>
      </div>
    </div>

    <div class="form-section">
      <h2 class="form-section__title">課程設定</h2>
      <p class="form-section__desc">時長 15–240 分鐘、人數 1–100 人。</p>

      <div class="form-grid">
        <FormField :label="PAGES.CLASSES.DURATION" :error="errors.durationMinutes" required>
          <div class="suffix">
            <FormInput v-model.number="form.durationMinutes" type="number" :min="15" :max="240" :error="errors.durationMinutes" />
            <span>{{ PAGES.CLASSES.DURATION_MINUTES }}</span>
          </div>
        </FormField>

        <FormField :label="PAGES.CLASSES.MAX_CAPACITY" :error="errors.maxCapacity" required>
          <div class="suffix">
            <FormInput v-model.number="form.maxCapacity" type="number" :min="1" :max="100" :error="errors.maxCapacity" />
            <span>人</span>
          </div>
        </FormField>

        <div class="field">
          <span id="class-difficulty-label" class="field__label">{{ PAGES.CLASSES.DIFFICULTY }}</span>
          <div class="segmented" role="group" aria-labelledby="class-difficulty-label">
            <button
              v-for="opt in difficultyOptions"
              :key="opt.value"
              type="button"
              :aria-pressed="form.difficultyLevel === opt.value"
              @click="form.difficultyLevel = opt.value as DifficultyLevel"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>

        <FormField :label="PAGES.CLASSES.IMAGE_URL" :error="errors.imageUrl">
          <FormInput v-model="form.imageUrl" placeholder="課程圖片網址（選填）" :error="errors.imageUrl" />
        </FormField>

        <div class="full no-cancel">
          <div>
            <span class="field__label">報名後不可取消</span>
            <p class="field__hint">會員報名前須先勾選同意。只影響之後的報名，已報名的會員仍依原規則。</p>
          </div>
          <button type="button" class="switch" role="switch" :aria-checked="form.nonCancellable" aria-label="報名後不可取消" @click="form.nonCancellable = !form.nonCancellable" />
        </div>
      </div>
    </div>

    <div class="form-actions">
      <NuxtLink :to="cancelTo" class="btn btn-tinted-gray">{{ MESSAGES.FORM.CANCEL }}</NuxtLink>
      <button type="submit" class="btn btn-primary" :disabled="submitting">
        {{ submitting ? '儲存中...' : submitLabel }}
      </button>
    </div>
  </form>
</template>

<style scoped>
.class-form { max-width: 860px; }
.picker { display: flex; flex-wrap: wrap; gap: 8px; }
.picker button {
  display: inline-flex; align-items: center; height: 36px; padding: 0 16px; border: 0; border-radius: var(--radius-full);
  font: 600 13px/1 var(--font-body); cursor: pointer; transition: box-shadow var(--duration-fast) var(--ease-out);
}
.cat--lavender { background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.cat--peach { background: var(--pastel-peach); color: var(--pastel-peach-ink); }
.cat--mint { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.cat--sky { background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.picker button[aria-pressed='true'] { box-shadow: 0 0 0 2px var(--color-bg-primary), 0 0 0 4px var(--color-accent); }
.picker button:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
.no-cancel { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.suffix { position: relative; }
.suffix :deep(input) { padding-right: 52px; }
.suffix span { position: absolute; right: 14px; top: 50%; transform: translateY(-50%); font-size: 14px; color: var(--color-text-secondary); pointer-events: none; }
@media (max-width: 768px) {
  .class-form :deep(.form-grid) { grid-template-columns: 1fr; }
}
</style>
