<template>
  <!-- Not dismissible: a stroke that ends outside the sheet, or a tap beside it, must not throw the ink away. -->
  <AppModal :model-value="!!session" title="學員簽名" max-width="lg" :dismissible="false">
    <template #header>
      <div v-if="session">
        <h2 class="sign__name">{{ session.memberName }}</h2>
        <p class="sign__when">{{ session.sessionDate }} {{ session.startTime.slice(0, 5) }} · {{ displayName }} · {{ session.branchName }}</p>
      </div>
    </template>
    <div v-if="session" class="sign">
      <p class="sign__terms">簽名即確認出席本堂課，並扣 1 堂</p>
      <div
        class="pad"
        role="img"
        :aria-label="strokes.length ? '簽名區，已有筆跡' : '簽名區，尚未簽名'"
        @pointerdown="start"
        @pointermove="move"
        @pointerup="end"
        @pointercancel="end"
      >
        <svg :viewBox="`0 0 ${WIDTH} ${HEIGHT}`" fill="none" stroke="#1c1c1e" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path v-for="(stroke, i) in strokes" :key="i" :d="line(stroke)" />
        </svg>
        <span v-if="!strokes.length" class="pad__hint">請在此簽名</span>
      </div>
      <p v-if="error" role="alert" class="sign__error">{{ error }}</p>
      <div class="sign__actions">
        <button type="button" class="btn btn-secondary sign__clear" :disabled="saving || !strokes.length" @click="strokes = []">清除</button>
        <button type="button" class="btn btn-secondary" :disabled="saving" @click="leave(failed)">返回</button>
        <button type="button" class="btn btn-primary" :disabled="saving || !signed" @click="confirm">{{ saving ? '送出中…' : '確認簽到' }}</button>
      </div>
    </div>
  </AppModal>
</template>

<script setup lang="ts">
import AppModal from '@ui/components/feedback/AppModal.vue'
import { useCoachPt, type CoachPtSession, type Stroke } from '~/composables/useCoachPt'
import { actionErrorMessage } from '~/utils/loadError'

// The ink is kept on this grid, so turning the tablet or another screen size only scales it.
const WIDTH = 600, HEIGHT = 300
// What the server accepts.
const MAX_STROKES = 200, MAX_POINTS = 5000

const props = defineProps<{ session: CoachPtSession | null }>()
/** `changed`: the lesson may no longer be as listed. */
const emit = defineEmits<{ close: [changed: boolean] }>()
const pt = useCoachPt()
const toast = useToast()
const { displayName } = useCoachAuth()

const strokes = ref<Stroke[]>([])
const saving = ref(false)
const error = ref('')
const failed = ref(false)
const signed = computed(() => {
  const first = strokes.value[0]?.[0]
  return strokes.value.some(stroke => stroke.some(p => p.x !== first?.x || p.y !== first?.y))
})
// h0: a stroke of one point still shows as a dot.
const line = (stroke: Stroke) => `M${stroke.map(p => `${p.x} ${p.y}`).join('L')}h0`

let pointer: number | null = null

function reset() {
  strokes.value = []
  error.value = ''
  failed.value = false
  pointer = null
}
watch(() => props.session?.id, reset)

function point(event: PointerEvent) {
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const scale = (offset: number, shown: number, size: number) => Math.round(Math.min(1, Math.max(0, offset / shown)) * size * 10) / 10
  return { x: scale(event.clientX - box.left, box.width, WIDTH), y: scale(event.clientY - box.top, box.height, HEIGHT) }
}

const full = () => strokes.value.reduce((total, stroke) => total + stroke.length, 0) >= MAX_POINTS

function start(event: PointerEvent) {
  if (saving.value || pointer !== null || event.button !== 0 || strokes.value.length >= MAX_STROKES || full()) return
  pointer = event.pointerId
  ;(event.currentTarget as HTMLElement).setPointerCapture(pointer)
  strokes.value.push([point(event)])
}

function move(event: PointerEvent) {
  if (event.pointerId === pointer && !saving.value && !full()) strokes.value.at(-1)?.push(point(event))
}

function end(event: PointerEvent) {
  if (event.pointerId === pointer) pointer = null
}

async function confirm() {
  if (!props.session || saving.value || !signed.value) return
  saving.value = true
  error.value = ''
  try {
    const result = await pt.sign(props.session.id, strokes.value)
    if (result.attendanceMethod === 'SIGNATURE') toast.success(`${props.session.memberName} 已簽名，完成簽到`)
    else toast.warning('學員已用其他方式簽到，這次簽名未保存')
    leave(true)
  } catch (e) {
    failed.value = true
    error.value = actionErrorMessage(e, '簽到失敗，筆跡還在，請再試一次')
  } finally {
    saving.value = false
  }
}

function leave(changed: boolean) {
  reset()
  emit('close', changed)
}
</script>

<style scoped>
.sign { display: grid; gap: 14px; }
.sign p, .sign__name, .sign__when { margin: 0; }
.sign__name { font-size: 28px; font-weight: 700; overflow-wrap: anywhere; }
.sign__when { font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.sign__terms { font-weight: 600; }
/* White in dark mode too, and never taller than the buttons can stay on screen. */
.pad {
  position: relative;
  width: min(100%, 80dvh);
  aspect-ratio: 2;
  margin-inline: auto;
  border-radius: var(--radius-lg);
  background: #fff;
  box-shadow: inset 0 0 0 1px rgba(60, 60, 67, 0.14);
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  cursor: crosshair;
}
.pad svg { display: block; width: 100%; height: 100%; pointer-events: none; }
.pad__hint { position: absolute; inset: 0; display: grid; place-items: center; color: #64646a; pointer-events: none; }
.sign__error { color: var(--color-error-ink); }
.sign__actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 12px; }
.sign__actions .btn { min-height: 44px; }
.sign__clear { margin-right: auto; }
</style>
