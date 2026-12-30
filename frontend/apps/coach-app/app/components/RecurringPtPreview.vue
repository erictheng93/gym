<template>
  <div class="recurring-preview">
    <label class="recurring-weeks">
      連續幾週（2–{{ maxWeeks }}）
      <input
        v-model.number="weeks"
        type="number"
        class="input"
        :min="2"
        :max="maxWeeks"
        :disabled="disabled || submitting"
      >
    </label>

    <p v-if="previewLoading" role="status" class="recurring-status">預覽排課中…</p>
    <p v-else-if="previewError" role="alert" class="recurring-error">
      {{ previewError }}
      <button type="button" class="btn btn-secondary" @click="runPreview">重試</button>
    </p>

    <ul v-if="allDates.length" class="recurring-dates" aria-label="預覽日期清單">
      <li v-for="date in allDates" :key="date" class="recurring-date-row">
        <label class="recurring-date-label">
          <input
            type="checkbox"
            :checked="isChecked(date)"
            :disabled="isDisabledDate(date) || previewLoading || submitting || disabled"
            @change="toggleDate(date)"
          >
          <span>{{ formatDateLabel(date) }}</span>
        </label>
        <span v-if="skipOf(date)" class="recurring-skip-reason">{{ skipOf(date)!.error }}</span>
      </li>
    </ul>

    <p v-if="noCreditsCount > 0" class="recurring-hint">
      還有 {{ noCreditsCount }} 堂排不進去：剩餘堂數不足，續約生效後可再排
    </p>
    <p v-if="!previewLoading && !previewError && bookableDates.length < 2" class="recurring-hint">
      可排的日期不足 2 天，請改用「只排這堂」
    </p>

    <div v-if="conflictSkipped.length" role="alert" class="recurring-error">
      <p>以下日期無法預約：</p>
      <ul>
        <li v-for="s in conflictSkipped" :key="s.date">{{ formatDateLabel(s.date) }}：{{ s.error }}</li>
      </ul>
    </div>

    <button
      type="button"
      class="btn btn-primary"
      :disabled="disabled || previewLoading || submitting || !!previewError || bookableDates.length < 2"
      @click="submit"
    >
      {{ submitting ? '安排中…' : `安排 ${bookableDates.length} 堂` }}
    </button>
  </div>
</template>

<script setup lang="ts">
import { taipeiDate } from '@gym-nexus/shared/utils'
import { useCoachPt, type RecurringPt, type RecurringPtResult } from '~/composables/useCoachPt'

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'] as const
const HORIZON_DAYS = 182
const DAY_MS = 86_400_000

const props = defineProps<{
  request: Omit<RecurringPt, 'dates'>
  firstDate: string
  disabled?: boolean
}>()

const emit = defineEmits<{
  booked: [result: RecurringPtResult]
}>()

const pt = useCoachPt()
const toast = useToast()

const addDaysIso = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

const maxWeeks = computed(() => {
  const today = taipeiDate.format(new Date())
  const horizon = addDaysIso(today, HORIZON_DAYS)
  const diffDays = Math.floor((Date.parse(`${horizon}T00:00:00Z`) - Date.parse(`${props.firstDate}T00:00:00Z`)) / DAY_MS)
  return Math.max(2, Math.min(24, Math.floor(diffDays / 7) + 1))
})

const weeks = ref(10)
watch(maxWeeks, (max) => {
  if (weeks.value > max) weeks.value = max
}, { immediate: true })

const clampedWeeks = computed(() => Math.max(2, Math.min(maxWeeks.value, Number(weeks.value) || 2)))
const allDates = computed(() => {
  if (!props.firstDate) return []
  return Array.from({ length: clampedWeeks.value }, (_, i) => addDaysIso(props.firstDate, i * 7))
})

const unchecked = ref<Set<string>>(new Set())
watch([() => props.firstDate, clampedWeeks], () => {
  if (unchecked.value.size > 0) unchecked.value = new Set()
})

const previewResult = ref<RecurringPtResult | null>(null)
const previewLoading = ref(false)
const previewError = ref('')
const submitting = ref(false)
const conflictSkipped = ref<RecurringPtResult['skipped']>([])

const skipMap = computed(() => new Map((previewResult.value?.skipped ?? []).map(s => [s.date, s])))
const skipOf = (date: string) => skipMap.value.get(date)
const isDisabledDate = (date: string) => !unchecked.value.has(date) && skipMap.value.has(date)
const isChecked = (date: string) => !unchecked.value.has(date) && !skipMap.value.has(date)

const activeDates = computed(() => allDates.value.filter(d => !unchecked.value.has(d)))
const bookableDates = computed(() => (previewResult.value?.created ?? []).map(c => c.date))
const noCreditsCount = computed(() => (previewResult.value?.skipped ?? []).filter(s => s.code === 'NO_CREDITS').length)

function formatDateLabel(date: string) {
  const m = Number(date.slice(5, 7))
  const d = Number(date.slice(8, 10))
  const w = WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]
  return `${m}/${d} (${w})`
}

let previewSeq = 0
async function runPreview() {
  const dates = activeDates.value
  conflictSkipped.value = []
  if (!props.firstDate || !props.request.startTime || dates.length < 2) {
    previewSeq++
    previewResult.value = null
    previewError.value = ''
    previewLoading.value = false
    return
  }
  const seq = ++previewSeq
  previewLoading.value = true
  previewResult.value = null
  previewError.value = ''
  try {
    const res = await pt.bookRecurring({ ...props.request, dates }, true)
    if (seq === previewSeq) previewResult.value = res
  } catch (e) {
    if (seq === previewSeq) {
      previewResult.value = null
      previewError.value = (e as { data?: { error?: string } }).data?.error || '預覽失敗，請重試'
    }
  } finally {
    if (seq === previewSeq) previewLoading.value = false
  }
}

function toggleDate(date: string) {
  const next = new Set(unchecked.value)
  if (next.has(date)) next.delete(date)
  else next.add(date)
  unchecked.value = next
}

watch(
  [
    () => props.firstDate,
    () => props.request.memberId,
    () => props.request.startTime,
    () => props.request.branchId,
    () => props.request.contractId,
    () => props.request.groupSize,
    () => props.request.partnerIds?.join(','),
    activeDates,
  ],
  () => { runPreview() },
  { immediate: true },
)

async function submit() {
  if (submitting.value || previewLoading.value || bookableDates.value.length < 2) return
  submitting.value = true
  conflictSkipped.value = []
  try {
    const res = await pt.bookRecurring({ ...props.request, dates: bookableDates.value }, false)
    if (res.skipped.length) {
      const skippedText = res.skipped.map(s => `${formatDateLabel(s.date)}（${s.error}）`).join('、')
      toast.success(`已安排 ${res.created.length} 堂；以下未預約：${skippedText}`)
    } else {
      toast.success(`已安排 ${res.created.length} 堂教練課並通知學員`)
    }
    emit('booked', res)
  } catch (e) {
    const err = e as { data?: { error?: string; data?: { skipped?: RecurringPtResult['skipped'] } } }
    if (err.data?.data?.skipped?.length) {
      conflictSkipped.value = err.data.data.skipped
    }
    toast.error(err.data?.error || '排課失敗，請重試')
  } finally {
    submitting.value = false
  }
}
</script>

<style scoped>
.recurring-preview { display: grid; gap: 10px; margin-top: 8px; }
.recurring-dates { list-style: none; padding: 0; margin: 0; display: grid; gap: 6px; max-height: 240px; overflow-y: auto; }
.recurring-date-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 0.9rem; }
.recurring-date-label { display: flex; align-items: center; gap: 8px; cursor: pointer; }
.recurring-skip-reason { color: var(--color-text-secondary, #64748b); font-size: 0.85rem; }
.recurring-hint { font-size: 0.85rem; color: var(--color-text-secondary, #64748b); margin: 0; }
.recurring-error { color: var(--color-error, #dc2626); font-size: 0.85rem; margin: 0; }
</style>
