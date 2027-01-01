<script setup lang="ts">
import { useCoachPt, type CoachWeeklyHours, type TeachingBranch } from '~/composables/useCoachPt'

definePageMeta({ middleware: 'auth' })
const pt = useCoachPt()
const toast = useToast()
const days = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']
const times = Array.from({ length: 49 }, (_, i) => String(Math.floor(i / 2)).padStart(2, '0') + (i % 2 ? ':30' : ':00'))
const startTimes = times.slice(0, -1)
const endTimes = times.slice(1)
const weekly = ref<CoachWeeklyHours[]>([])
const branches = ref<TeachingBranch[]>([])
const canTeach = (id: string) => branches.value.some(branch => branch.id === id)
const showBranches = computed(() => branches.value.length > 1 || weekly.value.some(hour => !canTeach(hour.branchId)))

function addHours(dayOfWeek: number) {
  const main = branches.value[0]
  if (main) weekly.value.push({ dayOfWeek, startTime: '09:00', endTime: '10:00', branchId: main.id, branchName: main.name })
}

const weeklyByDay = computed(() => {
  const map = new Map<number, CoachWeeklyHours[]>()
  for (const hour of weekly.value) {
    const list = map.get(hour.dayOfWeek)
    if (list) list.push(hour)
    else map.set(hour.dayOfWeek, [hour])
  }
  return map
})
const timeOff = ref<string[]>([])
const offDate = ref('')
const ready = ref(false)
const busy = ref<'' | 'hours' | 'off'>('')
// Days whose removal is still in flight: adding one again now could be undone by it.
const removing = ref(new Set<string>())
const message = ref('')

async function load() {
  message.value = ''
  try {
    const data = await pt.availability()
    branches.value = data.branches
    weekly.value = data.weekly
    timeOff.value = data.timeOff
    ready.value = true
  } catch { message.value = '無法載入教練時段，請重試。' }
}
async function save(kind: 'hours' | 'off', action: () => Promise<unknown>, done: () => void) {
  if (busy.value) return
  busy.value = kind
  message.value = ''
  try {
    const affected = (await action() as { affectedSessions?: number } | undefined)?.affectedSessions
    done()
    if (affected) toast.warning(`仍有 ${affected} 堂已成立的教練課，已通知學員；如不上課請到行事曆取消。`)
  } catch (e) { message.value = (e as { data?: { error?: string } }).data?.error || '儲存失敗，請重試。' }
  finally { busy.value = '' }
}
function addOff() {
  const date = offDate.value
  if (removing.value.has(date)) return
  return save('off', () => pt.addDayOff(date), () => {
    timeOff.value = [...new Set([...timeOff.value, date])].sort()
    offDate.value = ''
  })
}
async function removeOff(date: string) {
  removing.value.add(date)
  timeOff.value = timeOff.value.filter(d => d !== date)
  try { await pt.removeDayOff(date) }
  catch (e) {
    timeOff.value = [...new Set([...timeOff.value, date])].sort()
    toast.error((e as { data?: { error?: string } }).data?.error || '恢復開放失敗，請重試。')
  } finally { removing.value.delete(date) }
}
onMounted(load)
</script>

<template>
  <main class="page--mobile pt-hours">
    <h1 class="pt-title">教練可預約時段</h1>
    <p v-if="message" role="alert">{{ message }}</p>
    <button v-if="!ready && message" class="btn btn-secondary" @click="load">重新載入</button>
    <div v-if="ready" class="pt-grid">
      <form class="card card-pad" @submit.prevent="save('hours', () => pt.saveHours(weekly), () => toast.success('已儲存每週時段'))">
        <h2>每週固定時段</h2>
        <fieldset v-for="(day, dayOfWeek) in days" :key="day" :disabled="!!busy">
          <legend>{{ day }}</legend>
          <div v-for="(hour, i) in weeklyByDay.get(dayOfWeek) || []" :key="i" class="hours-row">
            <select v-model="hour.startTime" :aria-label="day + '開始時間'"><option v-for="t in startTimes" :key="t">{{ t }}</option></select>
            至
            <select v-model="hour.endTime" :aria-label="day + '結束時間'"><option v-for="t in endTimes" :key="t">{{ t }}</option></select>
            <select v-if="showBranches" v-model="hour.branchId" class="branch" :aria-label="day + '分店'">
              <option v-if="!canTeach(hour.branchId)" :value="hour.branchId" disabled>{{ hour.branchName }}（已不可授課）</option>
              <option v-for="branch in branches" :key="branch.id" :value="branch.id">{{ branch.name }}</option>
            </select>
            <button type="button" class="btn btn-secondary btn-small" @click="weekly.splice(weekly.indexOf(hour), 1)">移除</button>
          </div>
          <button type="button" class="btn btn-secondary btn-small" @click="addHours(dayOfWeek)">新增時段</button>
        </fieldset>
        <button class="btn btn-primary" :disabled="!!busy">{{ busy === 'hours' ? '儲存中…' : '儲存每週時段' }}</button>
      </form>
      <section class="card card-pad">
        <h2>不開放日</h2>
        <form class="hours-row" @submit.prevent="addOff">
          <input v-model="offDate" type="date" aria-label="不開放日期" required>
          <button class="btn btn-secondary" :disabled="!!busy || !offDate || removing.has(offDate)">{{ busy === 'off' ? '新增中…' : '新增' }}</button>
        </form>
        <div v-for="date in timeOff" :key="date" class="hours-row">
          <time>{{ date }}</time><button class="btn btn-secondary btn-small" @click="removeOff(date)">恢復開放</button>
        </div>
      </section>
    </div>
  </main>
</template>

<style scoped>
/* coaches use this on a phone: full-size touch targets for the per-row actions */
.btn-small { min-height: 44px; }
.pt-hours { display: grid; gap: 16px; }
.pt-grid { display: grid; gap: 16px; }
.pt-title { font-size: var(--fs-large-title); line-height: 1.15; font-weight: 700; letter-spacing: -0.01em; padding-top: 12px; }
@media (min-width: 1024px) {
  .page--mobile.pt-hours { max-width: 1040px; }
  .pt-title { padding-top: 26px; }
  .pt-grid { grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); align-items: start; }
}
.pt-grid, .pt-grid > *, fieldset { min-width: 0; }
.branch { flex: 1 1 9rem; min-width: 0; max-width: 100%; }
fieldset { border: 0; margin: 16px 0; padding: 0; }
legend { font-weight: 600; margin-bottom: 6px; }
.hours-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 8px 0; }
select, input { min-height: 44px; padding: 6px; color: inherit; background: var(--color-bg-secondary); border-radius: var(--radius-md); }
</style>
