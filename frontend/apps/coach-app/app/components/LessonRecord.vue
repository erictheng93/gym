<template>
  <AppModal
    :model-value="!!session"
    :title="session ? `執課紀錄 · ${session.memberName}` : ''"
    max-width="md"
    @update:model-value="v => { if (!v) requestClose() }"
  >
    <p v-if="loading" role="status">載入紀錄中…</p>
    <p v-else-if="loadError" role="alert">{{ loadError }} <button type="button" class="btn btn-secondary" @click="load">重試</button></p>
    <form v-else-if="session" class="record" @submit.prevent="save">
      <p class="record__when">{{ session.sessionDate }} {{ session.startTime.slice(0, 5) }} · 不影響點名與堂數</p>
      <label v-for="(label, key) in LABELS" :key="key" class="field">
        <span class="field__label">{{ label }}</span>
        <textarea v-model="form[key]" class="textarea" :rows="key === 'main' ? 4 : 2" :disabled="saving" />
      </label>
      <p v-if="saveError" role="alert" class="record__error">{{ saveError }}</p>
      <div v-if="confirming" class="record__confirm" role="alert">
        <p>內容尚未儲存，要放棄這次的變更嗎？</p>
        <button type="button" class="btn btn-secondary" @vue:mounted="focusButton" @click="confirming = false">繼續編輯</button>
        <button type="button" class="btn btn-danger" @click="close">放棄變更</button>
      </div>
      <div v-else class="record__actions">
        <button type="button" class="btn btn-secondary" :disabled="saving" @click="requestClose">返回</button>
        <button type="submit" class="btn btn-primary" :disabled="saving || !dirty">{{ saving ? '儲存中…' : '儲存紀錄' }}</button>
      </div>
    </form>
  </AppModal>
</template>

<script setup lang="ts">
import AppModal from '@ui/components/feedback/AppModal.vue'
import { useCoachPt, type CoachPtSession, type LessonRecord } from '~/composables/useCoachPt'
import { actionErrorMessage } from '~/utils/loadError'

const LABELS = { member_condition: '當日狀況', warmup: '暖身', main: '主要內容', cooldown: '緩和', coach_notes: '教練筆記', next_plan: '下次計畫' }
type Field = keyof typeof LABELS
const FIELDS = Object.keys(LABELS) as Field[]
const empty = () => Object.fromEntries(FIELDS.map(key => [key, ''])) as Record<Field, string>

const props = defineProps<{ session: CoachPtSession | null }>()
const emit = defineEmits<{ close: [] }>()
const pt = useCoachPt()
const toast = useToast()

const form = ref(empty())
const saved = ref(empty())
// The exercises are stored as JSON; keep whatever else another screen put next to the text.
let main: LessonRecord['main'] = null
const loading = ref(false)
const loadError = ref('')
const saving = ref(false)
const saveError = ref('')
const confirming = ref(false)
const dirty = computed(() => FIELDS.some(key => form.value[key] !== saved.value[key]))

function reset(record: LessonRecord | null) {
  main = record?.main ?? null
  const text = empty()
  for (const key of FIELDS) text[key] = String((key === 'main' ? main?.text : record?.[key]) ?? '')
  saved.value = text
  form.value = { ...text }
  saveError.value = ''
  confirming.value = false
}

let latest = 0
async function load() {
  const request = ++latest
  const id = props.session?.id
  reset(null)
  loadError.value = ''
  if (!id) return
  loading.value = true
  try {
    const record = await pt.record(id)
    if (request === latest) reset(record)
  } catch (error) {
    if (request === latest) loadError.value = actionErrorMessage(error, '無法載入執課紀錄')
  } finally {
    if (request === latest) loading.value = false
  }
}
watch(() => props.session?.id, load, { immediate: true })

async function save() {
  if (!props.session || saving.value || !dirty.value) return
  saving.value = true
  saveError.value = ''
  try {
    const { main: text, ...rest } = Object.fromEntries(FIELDS.filter(key => form.value[key] !== saved.value[key])
      .map(key => [key, form.value[key].trim()]))
    await pt.saveRecord(props.session.id, { ...rest, ...text !== undefined && { main: { ...main, text } } })
    toast.success('已儲存執課紀錄')
    close()
  } catch (error) {
    saveError.value = actionErrorMessage(error, '儲存失敗，內容已保留，請再試一次')
  } finally {
    saving.value = false
  }
}

function requestClose() {
  if (saving.value) return
  if (dirty.value) confirming.value = true
  else close()
}

const focusButton = (vnode: { el: unknown }) => (vnode.el as HTMLElement).focus()

function close() {
  reset(null)
  emit('close')
}

// The phone's back gesture would drop the text as surely as closing does.
onBeforeRouteLeave(() => {
  if (!dirty.value) return true
  confirming.value = true
  return false
})
</script>

<style scoped>
.record { display: grid; gap: 16px; }
.record__when { font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.record .textarea { min-height: 0; }
.record__error { color: var(--color-error-ink); }
.record__actions, .record__confirm { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 12px; }
.record__confirm p { flex: 1 1 100%; font-weight: 600; }
.record .btn { min-height: 44px; }
</style>
