<script lang="ts">
const WEEKDAYS = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'] as const
const SESSION_STATUS_LABELS: Record<string, string> = { SCHEDULED: '已排定', CANCELLED: '已取消', COMPLETED: '已完成' }
</script>

<script setup lang="ts">
/**
 * 課程詳情、週排程、場次與預約
 */
import { useStoreManager } from '~/composables/useStoreManager'
import { taipeiDate } from '@gym-nexus/shared/utils'
import { PAGES } from '~/constants'
import { getDifficultyBadge } from '@gym-nexus/shared'
import { getCategoryLabel, type ApiClassDetail, type ApiClassSession, type ClassScheduleSlot, type ScheduleChanges } from '~/composables/useClasses'
import BookSessionPanel from '~/components/classes/BookSessionPanel.vue'
import { categoryTone } from '~/components/classes/categoryTone'

definePageMeta({
  middleware: 'auth'
})

const route = useRoute()
const toast = useToast()
const { getClass, fetchInstructors, fetchSessions, saveSchedule, saveSessions } = useClasses()
const { isStoreManager } = useStoreManager()
const coaches = ref<Array<{ id: string; fullName: string }>>([])
const weeks = ref(4)
const skipped = ref<import('~/composables/useClasses').SkippedSession[]>([])
const single = ref({ sessionDate: '', startTime: '09:00', endTime: '10:00', room: '', instructorId: '' })
const editing = ref('')
const replacement = ref('')
const cancelReason = ref('')
// Writes in flight: a session id, 'generate' or 'add'
const busy = ref(new Set<string>())
const today = taipeiDate.format(new Date())
const endDate = ref(taipeiDate.format(new Date(Date.now() + 83 * 86400000)))

const classId = computed(() => String(route.params.classId))
const classItem = ref<ApiClassDetail | null>(null)
const sessions = ref<ApiClassSession[]>([])
const isLoading = ref(true)
const bookingSessionId = ref<string | null>(null)

const sessionsLoading = ref(false)
let sessionsSeq = 0
let loadedEndDate = ''
const loadSessions = async () => {
  const seq = ++sessionsSeq
  const until = endDate.value
  sessionsLoading.value = true
  const list = await fetchSessions(classId.value, today, until)
  if (seq !== sessionsSeq) return
  sessionsLoading.value = false
  if (list) {
    sessions.value = list
    loadedEndDate = until
  } else if (loadedEndDate !== until) sessions.value = []
}

let detailSeq = 0
// A failed reload keeps what is on screen
const loadClass = async () => {
  const seq = ++detailSeq
  const detail = await getClass(classId.value)
  if (detail && seq === detailSeq) classItem.value = detail
}
const load = () => Promise.all([loadClass(), loadSessions()])

onMounted(async () => {
  await load()
  isLoading.value = false
  if (isStoreManager.value && classItem.value) coaches.value = await fetchInstructors(classItem.value.branchId)
})

// --- Add weekly schedule -----------------------------------------------------
const showScheduleForm = ref(false)
// Slot ids with a write in flight; '' is the new slot
const busySlots = ref(new Set<string>())
const editingSlot = ref('')
// Sessions an edit, deactivation or reactivation left alone, for the manager to handle one by one (decision 87)
const scheduleChanges = ref<ScheduleChanges | null>(null)
const afterScheduleSave = (changes: ScheduleChanges, before: ScheduleChanges | null) => {
  // A notice that appeared while this write was in flight belongs to another slot: keep both
  const other = scheduleChanges.value === before ? null : scheduleChanges.value
  const merged = {
    kept: [...(other?.kept ?? []), ...changes.kept],
    skipped: [...(other?.skipped ?? []), ...changes.skipped],
    cancelled: [...(other?.cancelled ?? []), ...changes.cancelled]
  }
  scheduleChanges.value = merged.kept.length || merged.skipped.length || merged.cancelled.length ? merged : null
  load()
}
const emptySlot = () => ({ dayOfWeek: 1, startTime: '09:00', endTime: '10:00', room: '', instructorId: '',
  maxCapacity: null as number | null, validFrom: '', validUntil: '' })
const scheduleForm = ref(emptySlot())
const openSlot = (slot?: ClassScheduleSlot) => {
  editingSlot.value = slot?.id ?? ''
  scheduleForm.value = slot ? {
    dayOfWeek: slot.dayOfWeek, startTime: slot.startTime.slice(0, 5), endTime: slot.endTime.slice(0, 5),
    room: slot.room ?? '', instructorId: slot.instructorId ?? '', maxCapacity: slot.maxCapacity,
    validFrom: slot.validFrom ?? '', validUntil: slot.validUntil ?? ''
  } : emptySlot()
  scheduleError.value = ''
  showScheduleForm.value = true
}
const toggleSlot = async (slot: ClassScheduleSlot) => {
  if (busySlots.value.has(slot.id)) return
  busySlots.value.add(slot.id)
  const before = scheduleChanges.value
  try {
    const status = slot.status === 'active' ? 'inactive' : 'active'
    const result = await saveSchedule({ status }, slot.id)
    if (!result.ok) return toast.error(result.error)
    const current = classItem.value?.schedules.find(item => item.id === slot.id)
    if (current) current.status = status
    afterScheduleSave(result.data, before)
  } finally {
    busySlots.value.delete(slot.id)
  }
}
const scheduleError = ref('')

const submitSchedule = async () => {
  if (!classItem.value) return
  const f = scheduleForm.value
  if (!f.startTime || !f.endTime || f.endTime <= f.startTime) {
    scheduleError.value = '結束時間需晚於開始時間'
    return
  }
  scheduleError.value = ''
  const slotId = editingSlot.value
  if (busySlots.value.has(slotId)) return
  busySlots.value.add(slotId)
  const before = scheduleChanges.value
  try {
    const result = await saveSchedule({
      ...(!slotId && { classId: classItem.value.id, branchId: classItem.value.branchId }),
      instructorId: f.instructorId || null, validFrom: f.validFrom || null, validUntil: f.validUntil || null,
      maxCapacity: f.maxCapacity || null,
      dayOfWeek: f.dayOfWeek,
      startTime: f.startTime,
      endTime: f.endTime,
      room: f.room.trim() || null
    }, slotId)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    toast.success(slotId ? '已更新排程' : '已新增排程')
    // Another slot's form may be open by now
    if (scheduleForm.value === f) showScheduleForm.value = false
    afterScheduleSave(result.data, before)
  } finally {
    busySlots.value.delete(slotId)
  }
}

// Week view runs Monday → Sunday; each cell lists that day's slots
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]
const weekColumns = computed(() =>
  WEEK_ORDER.map(day => ({
    day,
    label: WEEKDAYS[day],
    slots: (classItem.value?.schedules ?? []).filter(slot => slot.dayOfWeek === day)
  }))
)
const tone = computed(() => categoryTone(classItem.value?.category))

// 12/14（一）07:00
const shortDay = (date: string, time?: string) => {
  const [, m, d] = date.split('-').map(Number)
  return `${m}/${d}（${WEEKDAYS[new Date(date).getUTCDay()]!.slice(1)}）` + (time ? time.slice(0, 5) : '')
}
// Conflict reasons may start with the date (and time) already shown in the line
const bareReason = (reason: string) => reason.replace(/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})? /, '')

const sessionDay = (date: string) => {
  const [y, m, d] = date.split('-').map(Number)
  return { month: `${m} 月`, day: d, weekday: WEEKDAYS[new Date(y!, (m ?? 1) - 1, d).getDay()] }
}
const fillPercent = (session: ApiClassSession) =>
  session.maxCapacity ? Math.min(100, Math.round(((session.currentCount ?? 0) / session.maxCapacity) * 100)) : 0

const onBooked = () => {
  bookingSessionId.value = null
  loadSessions()
}

function toggleManagement(id: string) {
  editing.value = editing.value === id ? '' : id
  replacement.value = ''
  cancelReason.value = ''
}

async function save(body: object, sessionId?: string) {
  const key = sessionId ?? ('weeks' in body ? 'generate' : 'add')
  if (busy.value.has(key)) return
  busy.value.add(key)
  try {
    const result = await saveSessions(classId.value, body, sessionId)
    if (!result.ok) return toast.error(result.error)
    if ('sessionDate' in body && single.value.sessionDate > endDate.value) endDate.value = single.value.sessionDate
    if ('weeks' in body) skipped.value = result.data.skipped
    toast.success(sessionId ? '已更新場次' : result.data.count ? `已新增 ${result.data.count} 場` : '沒有新增場次')
    if (editing.value === sessionId) editing.value = ''
    const row = sessions.value.find(session => session.id === sessionId)
    if (row && 'reason' in body) row.sessionStatus = 'CANCELLED'
    loadSessions()
  } finally {
    busy.value.delete(key)
  }
}
</script>

<template>
  <div class="page">
    <div v-if="isLoading" class="card card-pad loading" role="status" aria-label="載入中">
      <div class="skeleton" style="height: 28px; width: 40%" />
      <div class="skeleton" style="height: 120px" />
    </div>
    <div v-else-if="!classItem" class="card empty-state">
      <h2 class="empty-state__title">找不到此課程</h2>
      <NuxtLink to="/classes" class="btn btn-secondary">返回課程管理</NuxtLink>
    </div>
    <template v-else>
      <div class="crumb">
        <NuxtLink to="/classes" class="pill-link">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
          {{ PAGES.CLASSES.TITLE }}
        </NuxtLink>
      </div>

      <header class="page-header rise">
        <div>
          <p class="eyebrow">
            課程
            <template v-if="classItem.category">
              · <span class="cat" :class="`cat--${tone}`">{{ getCategoryLabel(classItem.category) }}</span>
            </template>
          </p>
          <h1 class="page-header__title">{{ classItem.name }}</h1>
          <p class="page-header__subtitle">{{ classItem.description || PAGES.CLASSES.DESCRIPTION }}</p>
        </div>
        <div class="page-header__actions">
          <NuxtLink to="/classes/bookings" class="btn btn-tinted-gray">{{ PAGES.CLASS_BOOKINGS.TITLE }}</NuxtLink>
          <NuxtLink v-if="isStoreManager" :to="`/classes/${classItem.id}/edit`" class="btn btn-primary">編輯課程</NuxtLink>
        </div>
      </header>

      <div class="bento hero-grid">
        <!-- Info -->
        <section class="card span-5 rise" style="--i: 1">
          <div class="banner" :class="`banner--${tone}`">
            <div class="banner__pair">
              <div>
                <span class="lbl">課程時長</span>
                <span class="display-number">{{ classItem.durationMinutes }}<small>分鐘</small></span>
              </div>
              <div>
                <span class="lbl">人數上限</span>
                <span class="display-number">{{ classItem.maxCapacity }}<small>人</small></span>
              </div>
            </div>
          </div>
          <dl class="dl">
            <dt>類別</dt>
            <dd>
              <span v-if="classItem.category" class="cat" :class="`cat--${tone}`">{{ getCategoryLabel(classItem.category) }}</span>
              <template v-else>—</template>
            </dd>
            <dt>難度</dt>
            <dd>
              <AppBadge
                :label="getDifficultyBadge(classItem.difficultyLevel).label"
                :variant="getDifficultyBadge(classItem.difficultyLevel).variant"
              />
            </dd>
            <dt>分店</dt><dd>{{ classItem.branch?.name || '—' }}</dd>
            <dt>教練</dt><dd>{{ classItem.instructor?.fullName || '未指定' }}</dd>
            <dt>扣堂</dt><dd>依會員方案，包含團課者免扣堂</dd>
          </dl>
        </section>

        <!-- Weekly schedule -->
        <section class="card card-pad span-7 rise" style="--i: 2">
          <div class="card__header">
            <h2 class="card__title">{{ PAGES.CLASS_SCHEDULE.TITLE }}</h2>
            <button v-if="isStoreManager" type="button" class="btn btn-secondary btn-small" :aria-expanded="showScheduleForm" @click="openSlot()">
              {{ PAGES.CLASS_SCHEDULE.ADD_SCHEDULE }}
            </button>
          </div>

          <p v-if="isStoreManager" class="hint">修改排程會同步更新沒有預約的未來場次，停用則取消這些場次；已有預約或候補的場次維持原狀並列出，請逐堂處理。</p>
          <form v-if="showScheduleForm" class="schedule-form" @submit.prevent="submitSchedule">
            <label class="field">
              <span class="field__label">{{ PAGES.CLASS_SCHEDULE.DAY_OF_WEEK }}</span>
              <select v-model.number="scheduleForm.dayOfWeek" class="select">
                <option v-for="(label, i) in WEEKDAYS" :key="i" :value="i">{{ label }}</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">{{ PAGES.CLASS_SCHEDULE.START_TIME }}</span>
              <input v-model="scheduleForm.startTime" type="time" class="input" required />
            </label>
            <label class="field">
              <span class="field__label">{{ PAGES.CLASS_SCHEDULE.END_TIME }}</span>
              <input v-model="scheduleForm.endTime" type="time" class="input" required />
            </label>
            <label class="field">
              <span class="field__label">{{ PAGES.CLASS_SCHEDULE.ROOM }}</span>
              <input v-model="scheduleForm.room" type="text" class="input" placeholder="選填" />
            </label>
            <label class="field">教練<select v-model="scheduleForm.instructorId" class="select">
              <option value="">沿用課程教練</option>
              <option v-for="coach in coaches" :key="coach.id" :value="coach.id">{{ coach.fullName }}</option>
            </select></label>
            <label class="field">人數上限<input v-model.number="scheduleForm.maxCapacity" type="number" min="1" max="100" class="input" placeholder="沿用課程上限"></label>
            <label class="field">生效日<input v-model="scheduleForm.validFrom" type="date" class="input"></label>
            <label class="field">截止日<input v-model="scheduleForm.validUntil" type="date" :min="scheduleForm.validFrom" class="input"></label>
            <p v-if="scheduleError" class="field__error full" role="alert">{{ scheduleError }}</p>
            <div class="schedule-actions">
              <button type="button" class="btn btn-secondary btn-small" @click="showScheduleForm = false">取消</button>
              <button type="submit" class="btn btn-primary btn-small" :disabled="busySlots.has(editingSlot)">{{ busySlots.has(editingSlot) ? '儲存中…' : '儲存排程' }}</button>
            </div>
          </form>

          <!-- Always in the DOM so screen readers announce the content when it appears -->
          <div role="status" aria-live="polite">
            <div v-if="scheduleChanges" class="alert alert--warning changes">
              <div class="changes__body">
                <p v-if="scheduleChanges.cancelled.length" class="changes__title">
                  已取消 {{ scheduleChanges.cancelled.length }} 堂沒有預約的場次：{{ scheduleChanges.cancelled.map(row => shortDay(row.sessionDate, row.startTime)).join('、') }}
                </p>
                <template v-if="scheduleChanges.kept.length">
                  <p class="changes__title">{{ scheduleChanges.kept.length }} 堂已有預約或候補，維持原狀，請逐堂處理</p>
                  <ul>
                    <li v-for="kept in scheduleChanges.kept" :key="kept.id">
                      {{ shortDay(kept.sessionDate, kept.startTime) }} · 預約 {{ kept.bookedCount }} 人<template v-if="kept.waitlistCount"> · 候補 {{ kept.waitlistCount }} 人</template>
                    </li>
                  </ul>
                </template>
                <template v-if="scheduleChanges.skipped.length">
                  <p class="changes__title">{{ scheduleChanges.skipped.length }} 堂因衝突維持原狀</p>
                  <ul>
                    <li v-for="slot in scheduleChanges.skipped" :key="slot.sessionId">
                      {{ shortDay(slot.fromDate, slot.fromStartTime) }} 的場次未能移到 {{ shortDay(slot.sessionDate, slot.startTime) }}：{{ bareReason(slot.reason) }}
                    </li>
                  </ul>
                </template>
              </div>
              <button type="button" class="btn btn-tinted-gray btn-small" @click="scheduleChanges = null">知道了</button>
            </div>
          </div>

          <div v-if="classItem.schedules.length" class="week">
            <div v-for="col in weekColumns" :key="col.day" class="week__col">
              <span class="week__day">{{ col.label }}</span>
              <div v-if="!col.slots.length" class="week__cell" />
              <div v-for="slot in col.slots" :key="slot.id" class="block" :class="`cat--${tone}`">
                <div>
                  <strong>{{ slot.startTime.slice(0, 5) }}</strong>
                  <span class="block__to">至 {{ slot.endTime.slice(0, 5) }}</span>
                </div>
                <span>{{ slot.room }}</span>
                <span v-if="slot.status !== 'active'">已停用</span>
                <template v-if="isStoreManager">
                  <button type="button" class="btn btn-secondary btn-small" :disabled="busySlots.has(slot.id)" @click="openSlot(slot)">修改</button>
                  <button type="button" class="btn btn-secondary btn-small" :disabled="busySlots.has(slot.id)" @click="toggleSlot(slot)">
                    {{ busySlots.has(slot.id) ? '處理中…' : slot.status === 'active' ? '停用' : '啟用' }}
                  </button>
                </template>
              </div>
            </div>
          </div>
          <p v-else class="empty-text">{{ PAGES.CLASS_SCHEDULE.NO_SCHEDULES }}</p>
          <form v-if="isStoreManager && classItem.schedules.length" class="session-tools" @submit.prevent="save({ weeks })">
            <label>未來週數 <input v-model.number="weeks" type="number" min="1" max="12" required class="input"></label>
            <button class="btn btn-secondary btn-small" :disabled="busy.has('generate')">{{ busy.has('generate') ? '產生中…' : '依每週排程產生場次' }}</button>
          </form>
          <div v-if="skipped.length" role="status">
            <p>略過 {{ skipped.length }} 場</p>
            <ul>
              <li v-for="(slot, index) in skipped" :key="index">
                {{ slot.sessionDate }} {{ slot.startTime.slice(0, 5) }} {{ slot.reason }}
              </li>
            </ul>
          </div>
        </section>
      </div>

      <details v-if="isStoreManager" class="card card-pad">
        <summary>新增單筆場次</summary>
        <form class="session-tools" @submit.prevent="save({ ...single, instructorId: single.instructorId || null })">
          <label>日期<input v-model="single.sessionDate" type="date" :min="today" class="input" required></label>
          <label>開始<input v-model="single.startTime" type="time" class="input" required></label>
          <label>結束<input v-model="single.endTime" type="time" class="input" required></label>
          <label>教室<input v-model="single.room" maxlength="50" class="input"></label>
          <label>教練<select v-model="single.instructorId" class="select">
            <option value="">沿用課程教練</option>
            <option v-for="coach in coaches" :key="coach.id" :value="coach.id">{{ coach.fullName }}</option>
          </select></label>
          <button class="btn btn-primary" :disabled="busy.has('add')">{{ busy.has('add') ? '新增中…' : '新增場次' }}</button>
        </form>
      </details>
      <div class="section-header">
        <h2>場次與預約</h2>
        <label>顯示至 <input v-model="endDate" type="date" :min="today" @change="loadSessions"></label>
        <NuxtLink to="/classes/bookings">{{ PAGES.CLASS_BOOKINGS.TITLE }}</NuxtLink>
      </div>
      <section v-if="sessions.length" class="list sess rise" :class="{ 'is-refreshing': sessionsLoading }" :aria-busy="sessionsLoading" style="--i: 3">
        <template v-for="session in sessions" :key="session.id">
          <div class="list-row" :class="{ 'is-cancel': session.sessionStatus === 'CANCELLED' }">
            <span class="date-tile">
              <small>{{ sessionDay(session.sessionDate).month }}</small>
              <b>{{ sessionDay(session.sessionDate).day }}</b>
            </span>
            <span class="list-row__main cell__main">
              <span class="cell__title">{{ sessionDay(session.sessionDate).weekday }} {{ session.startTime.slice(0, 5) }}–{{ session.endTime.slice(0, 5) }}</span>
              <span class="cell__sub">{{ session.sessionDate }} · {{ session.instructor?.fullName || '未指定教練' }}<template v-if="session.room"> · {{ session.room }}</template></span>
            </span>
            <span class="cap">
              <span class="cap__top">
                <span><strong>{{ session.currentCount ?? 0 }}</strong> / {{ session.maxCapacity }} 人</span>
                <span v-if="session.waitlistCount">候補 {{ session.waitlistCount }}</span>
              </span>
              <span class="progress" role="progressbar" :aria-valuenow="fillPercent(session)" aria-valuemin="0" aria-valuemax="100" aria-label="預約人數">
                <span :style="{ width: `${fillPercent(session)}%`, background: fillPercent(session) >= 100 ? 'var(--color-warning)' : 'var(--color-accent)' }" />
              </span>
            </span>
            <AppBadge
              :label="SESSION_STATUS_LABELS[session.sessionStatus ?? 'SCHEDULED'] ?? session.sessionStatus ?? ''"
              :variant="session.sessionStatus === 'CANCELLED' ? 'default' : 'success'"
            />
            <button
              v-if="session.sessionStatus === 'SCHEDULED'"
              type="button"
              class="btn btn-secondary btn-small book-btn"
              :aria-expanded="bookingSessionId === session.id"
              @click="bookingSessionId = bookingSessionId === session.id ? null : session.id"
            >
              {{ PAGES.CLASS_BOOKINGS.BOOK_CLASS }}
            </button>
            <span v-else class="book-btn" />
          </div>
          <div v-if="isStoreManager && session.sessionStatus === 'SCHEDULED'" class="panel-wrap">
            <button type="button" class="btn btn-tinted-gray btn-small" :aria-expanded="editing === session.id" @click="toggleManagement(session.id)">換教練或取消場次</button>
          </div>
          <div v-if="editing === session.id" class="panel-wrap">
            <form class="session-tools" @submit.prevent="save({ instructorId: replacement }, session.id)">
              <select v-model="replacement" required class="select" aria-label="代課教練">
                <option value="">選擇代課教練</option>
                <option v-for="coach in coaches" :key="coach.id" :value="coach.id" :disabled="coach.id === session.instructorId">{{ coach.fullName }}</option>
              </select>
              <button class="btn btn-secondary btn-small" :disabled="busy.has(session.id) || !replacement">{{ busy.has(session.id) ? '處理中…' : '更換教練' }}</button>
            </form>
            <form class="session-tools" @submit.prevent="save({ reason: cancelReason }, session.id)">
              <input v-model.trim="cancelReason" class="input" required maxlength="500" aria-label="取消原因" placeholder="填寫取消原因">
              <button class="btn btn-danger btn-small" :disabled="busy.has(session.id) || !cancelReason">{{ busy.has(session.id) ? '處理中…' : '取消場次並通知學員' }}</button>
            </form>
          </div>
          <div v-if="bookingSessionId === session.id" class="panel-wrap">
            <BookSessionPanel
              :session="session"
              :class-name="classItem.name"
              :non-cancellable="classItem.nonCancellable"
              @booked="onBooked"
              @close="bookingSessionId = null"
            />
          </div>
        </template>
      </section>
      <section v-else class="card card-pad">
        <p class="empty-text">此期間沒有場次</p>
      </section>
    </template>
  </div>
</template>

<style scoped>
.loading { display: flex; flex-direction: column; gap: var(--space-md); }

.crumb { margin-bottom: 8px; }
.pill-link {
  display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 14px 0 10px; margin-left: -10px;
  border-radius: 99px; font-size: 14px; font-weight: 600; color: var(--color-accent); text-decoration: none;
  transition: background-color var(--duration-fast);
}
.pill-link:hover { background: var(--color-accent-light); }

.cat { display: inline-flex; align-items: center; height: 24px; padding: 0 10px; border-radius: 99px; font-size: 12px; font-weight: 600; white-space: nowrap; text-transform: none; letter-spacing: 0; }
.cat--lavender { background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.cat--peach { background: var(--pastel-peach); color: var(--pastel-peach-ink); }
.cat--mint { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.cat--sky { background: var(--pastel-sky); color: var(--pastel-sky-ink); }

.cell__main { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.cell__title { font-weight: 600; line-height: 1.3; }
.cell__sub { font-size: var(--fs-footnote); color: var(--color-text-secondary); }

.hero-grid { align-items: stretch; margin-bottom: var(--space-md); }
.banner {
  padding: 22px 24px 24px; border-radius: var(--radius-xl) var(--radius-xl) 0 0; margin-bottom: 4px;
  display: flex; justify-content: space-between; gap: 16px; align-items: flex-end;
}
.banner--lavender { background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.banner--peach { background: var(--pastel-peach); color: var(--pastel-peach-ink); }
.banner--mint { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.banner--sky { background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.banner .display-number { font-size: 56px; color: inherit; }
.banner .display-number small { color: inherit; opacity: 0.8; }
.banner .lbl { display: block; font-size: 12px; font-weight: 600; margin-bottom: 8px; }
.banner__pair { display: flex; gap: 36px; }

.dl { display: grid; grid-template-columns: auto 1fr; gap: 0; margin: 0; padding: 0 20px 8px; }
.dl dt, .dl dd { margin: 0; padding: 12px 0; min-height: 46px; display: flex; align-items: center; }
.dl dt { padding-right: 24px; font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.dl dd { justify-content: flex-end; font-weight: 500; text-align: right; }
.dl dt:not(:first-of-type), .dl dd:not(:first-of-type) { border-top: 1px solid var(--color-divider); }

summary { cursor: pointer; font-weight: 600; }
.session-tools { display: flex; flex-wrap: wrap; align-items: end; gap: 12px; margin-top: 14px; }
.session-tools label { display: grid; gap: 5px; font-size: 14px; }
.session-tools .input, .session-tools .select { width: auto; max-width: 100%; }
.schedule-form {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-sm) var(--space-md);
  margin-bottom: var(--space-md); padding: var(--space-md); background: var(--color-bg-quaternary); border-radius: var(--radius-lg);
}
.schedule-form .full { grid-column: 1 / -1; margin: 0; }
.schedule-actions { grid-column: 1 / -1; display: flex; justify-content: flex-end; }

.week { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 8px; }
.week__col { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.week__day { text-align: center; font-size: 12px; font-weight: 600; color: var(--color-text-secondary); }
.week__cell { height: 132px; border-radius: 14px; background: var(--color-bg-quaternary); }
.block { min-height: 132px; gap: 6px; border-radius: 14px; padding: 10px 10px 12px; display: flex; flex-direction: column; justify-content: space-between; }
.block strong { display: block; font-size: 17px; line-height: 1.25; font-variant-numeric: tabular-nums; }
.block span { font-size: 12px; font-weight: 500; }
.block__to { opacity: 0.85; }
.hint { display: flex; align-items: center; gap: 8px; margin-top: 14px; font-size: 12px; color: var(--color-text-secondary); }
.empty-text { margin: 0; font-size: 14px; color: var(--color-text-secondary); }
.changes { justify-content: space-between; align-items: flex-start; margin-bottom: var(--space-md); }
.changes__body { display: grid; gap: 4px; min-width: 0; }
.changes__title { margin: 0; font-weight: 600; }
.changes ul { margin: 0 0 var(--space-xs); padding-left: 18px; font-variant-numeric: tabular-nums; }

.sess { --divider-inset: 0px; }
.sess .list-row { padding: 12px 20px; min-height: 72px; gap: 16px; }
.date-tile {
  width: 48px; height: 52px; border-radius: 14px; background: var(--color-bg-tertiary); flex-shrink: 0;
  display: flex; flex-direction: column; align-items: center; justify-content: center; line-height: 1.1;
}
.date-tile b { font-size: 18px; font-variant-numeric: tabular-nums; }
.date-tile small { font-size: 11px; font-weight: 600; color: var(--color-text-secondary); }
.cap { width: 160px; display: flex; flex-direction: column; gap: 6px; font-size: 13px; font-variant-numeric: tabular-nums; }
.cap__top { display: flex; justify-content: space-between; color: var(--color-text-secondary); }
.cap__top strong { color: var(--color-text-primary); }
.book-btn { width: 92px; flex-shrink: 0; }
.sess .list-row.is-cancel .cell__title { color: var(--color-text-secondary); text-decoration: line-through; }
.panel-wrap { padding: 0 20px 16px; }

@media (max-width: 900px) {
  .hero-grid > .span-5, .hero-grid > .span-7 { grid-column: 1 / -1; }
  .week { grid-template-columns: repeat(7, minmax(56px, 1fr)); overflow-x: auto; }
  .sess .list-row { flex-wrap: wrap; }
}
</style>
