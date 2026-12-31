<template>
  <main class="page--mobile sched">
    <div class="top">
      <header class="lt rise">
        <div>
          <h1>週行事曆</h1>
          <p>{{ formatWeekRange(currentWeekStart) }}</p>
        </div>
      </header>

      <div class="wk rise" style="--i: 1">
        <button class="icon-btn icon-btn--lg" aria-label="上一週" @click="previousWeek">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 19l-7-7 7-7" /></svg>
        </button>
        <div class="wk__c"><b>{{ formatWeekLabel(currentWeekStart) }}</b></div>
        <button class="btn btn-secondary btn-small" @click="goToToday">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>今天
        </button>
        <button class="icon-btn icon-btn--lg" aria-label="下一週" @click="nextWeek">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6" /></svg>
        </button>
      </div>
    </div>

    <section v-if="schedule && !blank && !ptLoading && (!ptError || ptSessions.length)" class="card sum rise" style="--i: 2" aria-label="本週統計">
      <div class="stat">
        <span class="stat__label">本週課程</span>
        <span class="metric">{{ weekStats.total }}</span>
      </div>
      <div class="sum__r">
        <div class="seg">
          <i :style="{ flex: weekStats.completed, background: 'var(--color-success)' }"></i>
          <i :style="{ flex: weekStats.upcoming, background: 'var(--color-accent)' }"></i>
          <i :style="{ flex: weekStats.other, background: 'var(--color-error)' }"></i>
        </div>
        <div class="legend">
          <span>已完成<b>{{ weekStats.completed }}</b></span>
          <span>待上課<b>{{ weekStats.upcoming }}</b></span>
          <span>未到／取消<b>{{ weekStats.other }}</b></span>
        </div>
      </div>
    </section>

    <div v-if="blank" class="empty-state">
      <div class="spin" aria-hidden="true"></div>
      <p class="text-secondary">載入行事曆中...</p>
    </div>

    <template v-else>
      <p v-if="!schedule" role="alert">團課載入失敗。<button class="btn btn-secondary" @click="loadSchedule">重試</button></p>
      <p v-if="ptError" role="alert">{{ ptError }} <button class="btn btn-secondary" @click="loadSchedule">重試</button></p>
      <p v-else-if="ptLoading" role="status">載入教練課中…</p>
      <div class="week">
        <div
          v-for="day in weekDays"
          :key="day.date"
          class="day rise"
          :class="{ 'day--today': isToday(day.date) }"
          role="group"
          :aria-label="`${formatWeekday(day.date)}${isToday(day.date) ? ' · 今天' : ''}`"
          :aria-current="isToday(day.date) ? 'date' : undefined"
        >
          <div class="day__h">
            <span class="day__d">{{ Number(day.date.slice(8)) }}</span>
            <div><b>{{ formatWeekday(day.date) }}{{ isToday(day.date) ? ' · 今天' : '' }}</b></div>
            <span class="day__n">{{ getClassesForDay(day.date).length }} 堂課</span>
          </div>

          <template v-for="(session, i) in getClassesForDay(day.date)" :key="'scheduled_at' in session ? session.id : session.groupId ?? session.id">
            <p v-if="gapsByDay.get(day.date)?.[i]" class="gap">{{ formatGap(gapsByDay.get(day.date)![i]!) }}</p>
            <a
              v-if="'scheduled_at' in session"
              class="blk"
              :class="[getTone(session.status), { 'blk--x': isCancelled(session.status) }]"
              :style="{ '--d': session.duration_minutes }"
              role="button"
              tabindex="0"
              @click="goToClass(session.id)"
              @keydown.enter="goToClass(session.id)"
            >
              <span class="blk__t">{{ formatTime(session.scheduled_at) }}<small>{{ session.duration_minutes }} 分</small></span>
              <span class="blk__m">
                <b>{{ session.class_name }}</b>
                <span v-if="session.branch_name">{{ session.branch_name }}</span>
                <span>{{ session.bookings.map(b => b.member_name).join('、') || '尚無學員' }}</span>
              </span>
              <span class="badge badge--dot">{{ getStatusText(session.status) }}</span>
            </a>
            <details v-else :open="session.seats.some(seat => seat.id === route.query.pt)" class="card pt-detail">
              <summary class="blk" :class="getTone(session.status)">
                <span class="blk__t">{{ session.startTime.slice(0, 5) }}<small>60 分</small></span>
                <span class="blk__m"><b>{{ session.title || '教練課' }}</b><span>{{ session.branchName }}</span><span>{{ session.names }}</span></span>
                <span v-if="!session.groupId && METHOD_TEXTS[session.attendanceMethod!]" class="badge">{{ METHOD_TEXTS[session.attendanceMethod!] }}</span>
                <span class="badge badge--dot">{{ getStatusText(session.status) }}</span>
              </summary>
              <div v-if="session.status === 'BOOKED'" class="pt-actions">
                <button class="btn btn-primary" :disabled="!isOnline || ptBusy" @click="openQr(session)">顯示簽到 QR</button>
                <button
                  v-if="session.groupId && session.groupCount < session.groupSize && !started(session)"
                  class="btn btn-secondary" :disabled="ptBusy" @click="addTarget = session"
                >
                  補加夥伴
                </button>
              </div>
              <div v-for="seat in session.seats" :key="seat.id" class="pt-seat" role="group" :aria-label="seat.memberName">
                <div v-if="session.groupId" class="seat-status">
                  <b>{{ seat.memberName }}</b>
                  <span>{{ getStatusText(seat.status) }}{{ METHOD_TEXTS[seat.attendanceMethod!] ? ` · ${METHOD_TEXTS[seat.attendanceMethod!]}` : '' }}</span>
                </div>
                <div v-if="seat.status !== 'CANCELLED'" class="pt-actions">
                  <button v-if="seat.status === 'BOOKED'" class="btn btn-secondary" :disabled="!isOnline || seatSaving.has(seat.id)" @click="signSeat = seat">學員簽名</button>
                  <template v-if="!seat.attendanceCorrectedAt">
                    <button v-if="seat.status !== 'COMPLETED'" class="btn btn-secondary" :disabled="seatSaving.has(seat.id)" @click="rollCall(seat, true)">{{ seatSaving.get(seat.id) === true ? '儲存中…' : seat.status === 'NO_SHOW' ? '更正為已到' : '已到' }}</button>
                    <button v-if="seat.status !== 'NO_SHOW'" class="btn btn-secondary" :disabled="seatSaving.has(seat.id)" @click="rollCall(seat, false)">{{ seatSaving.get(seat.id) === false ? '儲存中…' : seat.status === 'COMPLETED' ? '更正為未到' : '未到' }}</button>
                  </template>
                  <button v-if="seat.status !== 'NO_SHOW' && started(seat)" class="btn btn-secondary" @click="recordSeat = seat">執課紀錄</button>
                  <button v-if="seat.status === 'BOOKED'" class="btn btn-danger" :disabled="seatSaving.has(seat.id)" @click="openCancelModal(seat)">取消預約</button>
                </div>
              </div>
            </details>
          </template>
          <div v-if="schedule && !getClassesForDay(day.date).length && !ptLoading && !ptError" class="none">沒有排課</div>
        </div>
      </div>
    </template>

    <LessonRecord :session="recordSeat" @close="recordSeat = null" />
    <PtSignature :session="signSeat" @close="closeSignature" />

    <AppModal
      :model-value="!!addTarget"
      title="補加夥伴"
      max-width="md"
      @update:model-value="v => { if (!v && !ptBusy) closeAddModal() }"
    >
      <div v-if="addTarget" class="cancel-modal-body">
        <p>{{ addTarget.sessionDate }} {{ addTarget.startTime.slice(0, 5) }} · {{ addTarget.names }}</p>
        <PtPartners v-model="addIds" :size="addTarget.groupSize" :exclude="addTarget.active.map(s => s.memberId)" :disabled="ptBusy" />
        <div class="cancel-actions">
          <button class="btn btn-secondary" :disabled="ptBusy" @click="closeAddModal">返回</button>
          <button class="btn btn-primary" :disabled="ptBusy || !addIds.length" @click="addPartners">{{ ptBusy ? '處理中…' : '確認補加' }}</button>
        </div>
      </div>
    </AppModal>

    <AppModal
      :model-value="!!correction"
      title="更正點名"
      max-width="md"
      @update:model-value="v => { if (!v && !correcting) correction = null }"
    >
      <form v-if="correction" class="cancel-modal-body correction" @submit.prevent="submitCorrection">
        <p>{{ correction.seat.memberName }} 將更正為{{ correction.attended ? '已到' : '未到' }}。教練課點名只能更正一次。</p>
        <label class="cancel-reason">
          更正原因
          <input v-model="correctionReason" type="text" class="input" maxlength="500" required :disabled="correcting" placeholder="例如：點錯學員">
        </label>
        <div class="cancel-actions">
          <button type="button" class="btn btn-secondary" :disabled="correcting" @click="correction = null">返回</button>
          <button type="submit" class="btn btn-primary" :disabled="correcting || !correctionReason.trim()">{{ correcting ? '處理中…' : '確認更正' }}</button>
        </div>
      </form>
    </AppModal>

    <AppModal
      :model-value="!!cancelTarget"
      title="取消教練課預約"
      max-width="md"
      @update:model-value="v => { if (!v && !ptBusy) closeCancelModal() }"
    >
      <div v-if="cancelTarget" class="cancel-modal-body">
        <p>{{ cancelTarget.memberName }} · {{ cancelTarget.sessionDate }} {{ cancelTarget.startTime.slice(0, 5) }}</p>
        <div v-if="cancelTarget.groupId" class="cancel-radios cancel-scope" role="group" aria-label="取消對象">
          <label><input v-model="wholeGroup" type="radio" name="cancel-scope" :value="false" :disabled="ptBusy"> 只取消這位</label>
          <label><input v-model="wholeGroup" type="radio" name="cancel-scope" :value="true" :disabled="ptBusy"> 取消整堂</label>
        </div>
        <div class="cancel-radios cancel-following" role="group" aria-label="取消日期">
          <label>
            <input v-model="cancelFollowing" type="radio" name="cancel-following" :value="false" :disabled="ptBusy">
            只取消這堂
          </label>
          <label v-if="!started(cancelTarget)">
            <input v-model="cancelFollowing" type="radio" name="cancel-following" :value="true" :disabled="ptBusy">
            這堂與之後的同一時段
          </label>
        </div>

        <div v-if="needsPreview" class="cancel-preview">
          <p v-if="cancelPreviewLoading" role="status">查詢可取消的日期中…</p>
          <p v-else-if="cancelPreviewError" role="alert" class="cancel-error">{{ cancelPreviewError }}</p>
          <div v-else-if="cancelPreviewDates.length">
            <p v-if="wholeGroup">將取消以下 {{ cancelPreviewDates.length }} 堂，共 {{ cancelAffected }} {{ cancelPreviewDates.length > 1 ? '人次' : '人' }}：</p>
            <p v-else>將取消以下 {{ cancelPreviewDates.length }} 堂：</p>
            <ul>
              <li v-for="d in cancelPreviewDates" :key="d">{{ d }}</li>
            </ul>
          </div>
        </div>

        <label class="cancel-reason">
          取消原因（選填）
          <input v-model="cancelReason" type="text" class="input" maxlength="500" :disabled="ptBusy" placeholder="例如：學員改期">
        </label>

        <div class="cancel-actions">
          <button type="button" class="btn btn-secondary" :disabled="ptBusy" @click="closeCancelModal">返回</button>
          <button
            type="button"
            class="btn btn-danger"
            :disabled="!canCancel"
            @click="confirmCancelPt"
          >
            {{ ptBusy ? '處理中…' : (needsPreview && cancelPreviewDates.length ? `確認取消 ${cancelPreviewDates.length} 堂` : '確認取消') }}
          </button>
        </div>
      </div>
    </AppModal>

    <Teleport to="body">
      <div v-if="qrSession" class="qr-overlay" role="dialog" aria-modal="true" aria-label="教練課簽到 QR" @keydown.esc="closeQr">
        <div class="qr-card">
          <h2>{{ qrSession.names }}</h2>
          <p v-if="qrSigned.length" role="status">{{ qrSigned.join('、') }} 已簽到</p>
          <p>{{ qrSession.sessionDate }} {{ qrSession.startTime.slice(0, 5) }} · 請學員用會員 App「掃碼簽到」掃描</p>
          <img v-if="qrImage" :src="qrImage" alt="教練課簽到 QR" width="280" height="280">
          <div v-else class="qr-wait"><div class="spin" aria-hidden="true"></div></div>
          <p class="qr-count" aria-live="polite">{{ qrImage ? `QR 有效 ${qrSecondsLeft} 秒，會自動更新` : '產生 QR 中…' }}</p>
          <button class="btn btn-secondary" @click="closeQr">關閉</button>
        </div>
      </div>
    </Teleport>
  </main>
</template>

<script lang="ts">
const weekMonthFormatter = new Intl.DateTimeFormat('zh-TW', { month: 'short' })
const weekdayFormatter = new Intl.DateTimeFormat('zh-TW', { weekday: 'short' })
const timeFormatter = new Intl.DateTimeFormat('zh-TW', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function getMonday(date: Date): Date {
  const d = new Date(date)
  const day = d.getDay()
  const diff = d.getDate() - day + (day === 0 ? -6 : 1)
  d.setDate(diff)
  d.setHours(0, 0, 0, 0)
  return d
}

const STATUS_TONES: Record<string, string> = {
  BOOKED: 'tone-sky',
  SCHEDULED: 'tone-sky',
  COMPLETED: 'tone-mint',
  CANCELLED: 'tone-gray',
  COACH_CANCELLED: 'tone-gray',
  NO_SHOW: 'tone-rose',
}

/** A QR check-in is the normal way and gets no label. */
const METHOD_TEXTS: Record<string, string> = { MANUAL: '手動', SIGNATURE: '簽名' }

const STATUS_TEXTS: Record<string, string> = {
  BOOKED: '待上課',
  SCHEDULED: '待上課',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
  COACH_CANCELLED: '教練取消',
  NO_SHOW: '未到',
}
</script>

<script setup lang="ts">
import LessonRecord from '~/components/LessonRecord.vue'
import PtPartners from '~/components/PtPartners.vue'
import PtSignature from '~/components/PtSignature.vue'
import { ptLessons, type PtLesson } from '~/utils/ptLessons'
import AppModal from '@ui/components/feedback/AppModal.vue'
import { useCoachPt, type CoachPtSession } from '~/composables/useCoachPt'
import { toLocalDateString, taipeiDate } from '@gym-nexus/shared/utils'
import type { CoachSession } from '~/types/coach'
import { formatGap, freeGaps } from '~/utils/scheduleGaps'

definePageMeta({
  middleware: 'auth',
})

const router = useRouter()
const { schedule, loading, getSchedule, isOnline } = useCoachClasses()

const pt = useCoachPt()
const toast = useToast()
const ptSessions = ref<CoachPtSession[]>([])
const ptError = ref('')
const ptLoading = ref(false)
const ptBusy = ref(false)
let latestWeek = 0
const taipeiToday = () => new Date(taipeiDate.format(new Date()) + 'T12:00:00')
const route = useRoute()
const initialDay = typeof route.query.date === 'string' ? new Date(route.query.date + 'T12:00:00') : taipeiToday()
const currentWeekStart = ref(getMonday(Number.isNaN(initialDay.getTime()) ? taipeiToday() : initialDay))

const weekDays = computed(() => {
  const days = []
  const start = new Date(currentWeekStart.value)
  for (let i = 0; i < 7; i++) {
    const date = new Date(start)
    date.setDate(start.getDate() + i)
    days.push({
      date: toLocalDateString(date),
      dayOfWeek: date.getDay(),
    })
  }
  return days
})

const weeklyLessons = computed(() => [...(schedule.value?.classes ?? []), ...ptLessons(ptSessions.value)])

const weekStats = computed(() => {
  let completed = 0
  let upcoming = 0
  const classes = weeklyLessons.value
  for (let i = 0; i < classes.length; i++) {
    const status = classes[i]!.status
    if (status === 'COMPLETED') completed++
    else if (status === 'SCHEDULED' || status === 'BOOKED') upcoming++
  }

  return {
    total: classes.length,
    completed,
    upcoming,
    other: classes.length - completed - upcoming,
  }
})

const classesByDay = computed(() => {
  const map = new Map<string, (CoachSession | PtLesson)[]>()
  const start = (s: CoachSession | PtLesson) => 'scheduled_at' in s ? s.scheduled_at.slice(11, 16) : s.startTime.slice(0, 5)
  for (const session of weeklyLessons.value) {
    const date = 'scheduled_at' in session ? session.scheduled_at.slice(0, 10) : session.sessionDate
    const list = map.get(date)
    if (list) list.push(session)
    else map.set(date, [session])
  }
  for (const list of map.values()) list.sort((a, b) => start(a).localeCompare(start(b)))
  return map
})

const gapsByDay = computed(() => new Map([...classesByDay.value].map(([date, list]) => [date, freeGaps(list.map(s => 'scheduled_at' in s
  ? { start: s.scheduled_at.slice(11, 16), end: s.end_time, minutes: s.duration_minutes, cancelled: isCancelled(s.status) }
  : { start: s.startTime, minutes: 60, cancelled: isCancelled(s.status) }))])))

function previousWeek() {
  const newDate = new Date(currentWeekStart.value)
  newDate.setDate(newDate.getDate() - 7)
  currentWeekStart.value = newDate
  loadSchedule()
}

function nextWeek() {
  const newDate = new Date(currentWeekStart.value)
  newDate.setDate(newDate.getDate() + 7)
  currentWeekStart.value = newDate
  loadSchedule()
}

function goToToday() {
  currentWeekStart.value = getMonday(taipeiToday())
  loadSchedule()
}

function formatWeekRange(start: Date) {
  const end = new Date(start)
  end.setDate(start.getDate() + 6)

  const startMonth = weekMonthFormatter.format(start)
  const endMonth = weekMonthFormatter.format(end)

  if (startMonth === endMonth) {
    return `${startMonth} ${start.getDate()} - ${end.getDate()}日`
  }
  return `${startMonth} ${start.getDate()}日 - ${endMonth} ${end.getDate()}日`
}

function formatWeekLabel(start: Date) {
  const end = new Date(start)
  end.setDate(start.getDate() + 6)
  return `${start.getMonth() + 1}/${start.getDate()} - ${end.getMonth() + 1}/${end.getDate()}`
}

function isToday(dateStr: string) {
  return dateStr === taipeiDate.format(new Date())
}

function getClassesForDay(dateStr: string) {
  return classesByDay.value.get(dateStr) || []
}

function formatTime(dateStr: string) {
  if (!dateStr) return '-'
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return '-'
  return timeFormatter.format(d)
}

function getTone(status: string) {
  return STATUS_TONES[status] || 'tone-gray'
}

function isCancelled(status: string) {
  return status === 'CANCELLED' || status === 'COACH_CANCELLED'
}

function formatWeekday(dateStr: string) {
  return weekdayFormatter.format(new Date(dateStr))
}

function getStatusText(status: string) {
  return STATUS_TEXTS[status] || status
}

function goToClass(id: string) {
  router.push(`/classes/${id}`)
}

function weekRange() {
  const endDate = new Date(currentWeekStart.value)
  endDate.setDate(endDate.getDate() + 6)
  return [toLocalDateString(currentWeekStart.value), toLocalDateString(endDate)] as const
}

// The week whose lessons are on screen: reloading it keeps them there.
const shownWeek = ref('')
const blank = computed(() => loading.value && !(schedule.value && shownWeek.value === weekRange()[0]))

async function loadSchedule() {
  if (qrSession.value) closeQr()
  const [from, to] = weekRange()
  const revision = ++latestWeek
  ptError.value = ''
  if (shownWeek.value !== from) {
    shownWeek.value = ''
    ptLoading.value = true
    ptSessions.value = []
  }
  await Promise.all([getSchedule({ start_date: from, end_date: to }),
    pt.sessions(from, to).then(rows => {
      if (revision !== latestWeek) return
      ptSessions.value = rows
      shownWeek.value = from
    })
      .catch(() => { if (revision === latestWeek) ptError.value = '教練課載入失敗。' })
      .finally(() => { if (revision === latestWeek) ptLoading.value = false }),
  ])
}

const correction = ref<{ seat: CoachPtSession; attended: boolean } | null>(null)
const correctionReason = ref('')

function rollCall(seat: CoachPtSession, attended: boolean) {
  if (seat.status === 'BOOKED') return updatePt(seat.id, attended)
  correctionReason.value = ''
  correction.value = { seat, attended }
}

function submitCorrection() {
  const reason = correctionReason.value.trim()
  if (correction.value && reason) return updatePt(correction.value.seat.id, correction.value.attended, reason)
}

/** Seats with a write in flight; the value is the roll call being saved, if it is one. */
const seatSaving = ref(new Map<string, boolean | undefined>())
const correcting = computed(() => !!correction.value && seatSaving.value.has(correction.value.seat.id))

function patchSeats(ids: string[], patch: Partial<CoachPtSession>) {
  ptSessions.value = ptSessions.value.map(seat => ids.includes(seat.id) ? { ...seat, ...patch } : seat)
}

async function updatePt(id: string, attended: boolean, reason?: string) {
  if (seatSaving.value.has(id)) return
  const name = ptSessions.value.find(seat => seat.id === id)?.memberName
  seatSaving.value.set(id, attended)
  try {
    const saved = await pt.attendance(id, attended, reason) as Partial<CoachPtSession> | undefined
    toast.success('已儲存點名')
    if (correction.value?.seat.id === id) correction.value = null
    patchSeats([id], saved?.status
      ? { status: saved.status, attendanceMethod: saved.attendanceMethod, attendanceCorrectedAt: saved.attendanceCorrectedAt }
      : { status: attended ? 'COMPLETED' : 'NO_SHOW' })
    void loadSchedule()
  } catch (e) {
    const refused = (e as { data?: { error?: string } }).data?.error
    toast.error(`${name}：${refused || '更新教練課失敗'}`)
    // The seat changed on the server: show its real status, so the next tap can be a correction.
    if (refused) void loadSchedule()
  } finally { seatSaving.value.delete(id) }
}

function started(session: CoachPtSession) {
  return Date.parse(`${session.sessionDate}T${session.startTime.slice(0, 5)}+08:00`) <= Date.now()
}

const recordSeat = ref<CoachPtSession | null>(null)
const signSeat = ref<CoachPtSession | null>(null)

async function closeSignature(changed: boolean) {
  const id = signSeat.value?.id
  signSeat.value = null
  if (!changed || !id) return
  // The sheet does not say what was saved, so the seat stays locked until the reload shows it.
  seatSaving.value.set(id, undefined)
  try { await loadSchedule() }
  finally { seatSaving.value.delete(id) }
}

const addTarget = ref<PtLesson | null>(null)
const addIds = ref<string[]>([])

function closeAddModal() {
  addTarget.value = null
  addIds.value = []
}

async function addPartners() {
  const target = addTarget.value
  const [memberId, ...partnerIds] = addIds.value
  if (!target?.groupId || !memberId || ptBusy.value) return
  ptBusy.value = true
  try {
    await pt.book({
      memberId, partnerIds, groupId: target.groupId, groupSize: target.groupSize,
      sessionDate: target.sessionDate, startTime: target.startTime.slice(0, 5),
    })
    toast.success('已補加夥伴並通知學員')
    closeAddModal()
    void loadSchedule()
  } catch (e) { toast.error((e as { data?: { error?: string } }).data?.error || '補加夥伴失敗') }
  finally { ptBusy.value = false }
}

const cancelTarget = ref<CoachPtSession | null>(null)
const cancelFollowing = ref(false)
const wholeGroup = ref(false)
const cancelReason = ref('')
const cancelPreviewDates = ref<string[]>([])
const cancelAffected = ref(0)
const cancelPreviewLoading = ref(false)
const cancelPreviewError = ref('')
const needsPreview = computed(() => cancelFollowing.value || wholeGroup.value)
const canCancel = computed(() => !ptBusy.value && (!needsPreview.value ||
  (!cancelPreviewLoading.value && !cancelPreviewError.value && cancelPreviewDates.value.length > 0)))
let cancelPreviewSeq = 0

function openCancelModal(session: CoachPtSession) {
  cancelTarget.value = session
  cancelFollowing.value = false
  wholeGroup.value = false
  cancelReason.value = ''
  cancelPreviewDates.value = []
  cancelPreviewError.value = ''
  cancelPreviewLoading.value = false
}

function closeCancelModal() {
  cancelPreviewSeq++
  cancelTarget.value = null
}

watch([cancelFollowing, wholeGroup], async ([following, whole]) => {
  const seq = ++cancelPreviewSeq
  const target = cancelTarget.value
  cancelPreviewDates.value = []
  cancelPreviewError.value = ''
  if (!needsPreview.value || !target) {
    cancelPreviewLoading.value = false
    return
  }
  cancelPreviewLoading.value = true
  try {
    const res = await pt.cancel(target.id, '', { following, wholeGroup: whole, preview: true })
    if (seq === cancelPreviewSeq) {
      cancelPreviewDates.value = res.dates
      cancelAffected.value = res.affected
    }
  } catch (e) {
    if (seq === cancelPreviewSeq) {
      cancelPreviewError.value = (e as { data?: { error?: string } }).data?.error || '無法載入後續課程'
    }
  } finally {
    if (seq === cancelPreviewSeq) cancelPreviewLoading.value = false
  }
})

async function confirmCancelPt() {
  const target = cancelTarget.value
  if (!target || !canCancel.value) return
  ptBusy.value = true
  try {
    const res = await pt.cancel(target.id, cancelReason.value, { following: cancelFollowing.value, wholeGroup: wholeGroup.value, preview: false })
    toast.success(cancelFollowing.value ? `已取消 ${res.dates.length} 堂教練課` : '已取消教練課')
    const gone = ptSessions.value.filter(seat => seat.id === target.id || (wholeGroup.value && target.groupId &&
      seat.groupId === target.groupId && seat.sessionDate === target.sessionDate && seat.startTime === target.startTime))
    closeCancelModal()
    patchSeats(gone.filter(seat => seat.status === 'BOOKED').map(seat => seat.id), { status: 'CANCELLED' })
    void loadSchedule()
  } catch (e) { toast.error((e as { data?: { error?: string } }).data?.error || '取消教練課失敗') }
  finally { ptBusy.value = false }
}

const qrSession = ref<PtLesson | null>(null)
const qrSigned = computed(() => qrSession.value?.active.filter(s => s.status === 'COMPLETED').map(s => s.memberName) ?? [])
const qrImage = ref('')
const qrSecondsLeft = ref(0)
let qrExpiresAt = 0
let tokenRequest = 0
let qrTimers: ReturnType<typeof setInterval>[] = []

async function refreshQr() {
  const id = qrSession.value?.id
  if (!id) return
  const seq = ++tokenRequest
  try {
    const { token, expiresAt } = await pt.qrToken(id)
    const QRCode = (await import('qrcode')).default
    const image = await QRCode.toDataURL(token, { width: 280, margin: 2 })
    if (seq !== tokenRequest || qrSession.value?.id !== id) return
    qrImage.value = image
    qrExpiresAt = Date.parse(expiresAt)
    tickQr()
  } catch (e) {
    if (seq !== tokenRequest || qrSession.value?.id !== id) return
    // A scan can win the race with a token refresh.
    if ((e as { data?: { code?: string } }).data?.code === 'INVALID_STATUS') {
      await pollQrSession()
      return
    }
    toast.error((e as { data?: { error?: string } }).data?.error || '無法產生簽到 QR')
    closeQr()
  }
}

function tickQr() {
  qrSecondsLeft.value = Math.max(0, Math.ceil((qrExpiresAt - Date.now()) / 1000))
}

async function pollQrSession() {
  const previous = qrSession.value
  if (!previous) return
  const revision = latestWeek
  const rows = await pt.sessions(previous.sessionDate, previous.sessionDate).catch(() => null)
  if (!rows || revision !== latestWeek || previous !== qrSession.value) return
  const current = ptLessons(rows).find(s => s.seats.some(seat => seat.id === previous.id))
  if (!current) return
  ptSessions.value = [...ptSessions.value.filter(s => s.sessionDate !== previous.sessionDate), ...rows]
  const scanned = current.active.filter(s => s.status === 'COMPLETED' &&
    previous.seats.some(old => old.id === s.id && old.status === 'BOOKED'))
  if (current.status !== 'BOOKED') {
    closeQr()
    if (scanned.length) toast.success(`${scanned.map(s => s.memberName).join('、')} 已簽到`)
    return
  }
  qrSession.value = current
  if (previous.id !== current.id || scanned.length) {
    qrImage.value = ''
    await refreshQr()
  }
}

// No requests while the tab is hidden; catch up once when it comes back.
function whenVisible(task: () => void) {
  return () => { if (!document.hidden) task() }
}

const resumeQr = whenVisible(() => {
  refreshQr()
  pollQrSession()
})

function openQr(session: PtLesson) {
  closeQr()
  qrSession.value = session
  refreshQr()
  qrTimers = [setInterval(whenVisible(refreshQr), 20_000), setInterval(whenVisible(pollQrSession), 5_000), setInterval(tickQr, 1_000)]
  document.addEventListener('visibilitychange', resumeQr)
}

function closeQr() {
  document.removeEventListener('visibilitychange', resumeQr)
  qrTimers.forEach(clearInterval)
  qrTimers = []
  qrSession.value = null
  qrImage.value = ''
}

onMounted(async () => {
  await loadSchedule()
  if (route.query.pt) {
    await nextTick()
    document.querySelector('.pt-detail[open]')?.scrollIntoView({ block: 'center' })
  }
})
onBeforeUnmount(closeQr)
</script>

<style scoped>
.pt-detail { margin-bottom: 8px; }
.pt-detail summary { margin-bottom: 0; }
.pt-actions { display: flex; flex-wrap: wrap; gap: 8px; padding: 8px; }
.pt-actions .btn { min-height: 44px; max-width: 100%; padding-inline: 10px; white-space: normal; }
.seat-status { border-top: 1px solid var(--color-border); display: flex; gap: 6px; flex-wrap: wrap; justify-content: space-between; padding: 10px 8px 0; overflow-wrap: anywhere; }
.seat-status span { color: var(--color-text-secondary); font-size: var(--fs-footnote); }
.pt-detail .blk__m { overflow-wrap: anywhere; }
.qr-overlay {
  position: fixed; inset: 0; z-index: 1000; display: grid; place-items: center; padding: 20px;
  background: rgba(0, 0, 0, 0.45); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
  animation: qr-in 250ms ease-out;
}
.qr-card {
  width: min(360px, 100%); max-height: 100%; overflow: auto; overflow-wrap: anywhere; display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 24px 20px;
  border-radius: var(--radius-2xl); background: var(--color-bg-primary); box-shadow: var(--shadow-lg); text-align: center;
}
.qr-card h2 { font-size: 22px; font-weight: 700; }
.qr-card p { font-size: 14px; color: var(--color-text-secondary); }
.qr-card img, .qr-wait { width: 280px; height: auto; aspect-ratio: 1; flex-shrink: 0; max-width: 100%; border-radius: var(--radius-lg); background: #fff; }
.qr-wait { display: grid; place-items: center; }
.qr-card .qr-count { font-variant-numeric: tabular-nums; }
.qr-card .btn { min-height: 44px; width: 100%; }
@keyframes qr-in { from { opacity: 0; } }
.lt { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; padding: 12px 0 18px; }
.lt h1 { font-size: var(--fs-large-title); line-height: 1.15; font-weight: 700; letter-spacing: -0.01em; }
.lt p { margin-top: 4px; font-size: 15px; color: var(--color-text-secondary); }
.icon-btn--lg { width: 44px; height: 44px; }
.wk { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; }
.wk__c { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 6px; }
.wk__c b { font-size: 17px; font-weight: 700; font-variant-numeric: tabular-nums; }
.wk .btn-small { height: 44px; padding: 0 16px; font-size: 14px; }
.sum { display: flex; gap: 20px; align-items: center; padding: 20px; }
.sum .metric { font-size: 56px; line-height: 1; font-weight: 700; font-variant-numeric: tabular-nums; }
.sum__r { flex: 1; display: flex; flex-direction: column; gap: 12px; }
.seg { display: flex; height: 8px; border-radius: var(--radius-full); overflow: hidden; gap: 2px; }
.seg i { display: block; }
.legend { display: flex; justify-content: space-between; font-size: 13px; color: var(--color-text-secondary); }
.legend b { color: var(--color-text-primary); font-variant-numeric: tabular-nums; }
.legend span { display: flex; flex-direction: column; gap: 2px; }
.day { margin-top: 26px; }
.day__h { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
.day__d { width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; font-size: 18px; font-weight: 700; font-variant-numeric: tabular-nums; background: var(--color-bg-primary); box-shadow: var(--shadow-xs); }
.day--today .day__d { background: var(--color-accent-fill); color: #fff; box-shadow: var(--shadow-accent); }
.day__h b { font-size: 17px; font-weight: 700; display: block; line-height: 1.2; }
.day__n { margin-left: auto; font-size: 13px; color: var(--color-text-secondary); }
.blk { display: flex; align-items: flex-start; gap: 14px; padding: 14px 14px 14px 16px; margin-bottom: 8px; border-radius: var(--radius-xl); min-height: max(68px, calc(var(--d) * 1.15px)); text-decoration: none; box-shadow: var(--shadow-xs); cursor: pointer; }
.blk__t { width: 52px; flex-shrink: 0; font-size: 17px; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.3; }
.blk__t small { display: block; font-size: 12px; font-weight: 500; opacity: 0.85; }
.blk__m { flex: 1; min-width: 0; }
.blk__m b { display: block; font-size: 16px; font-weight: 700; line-height: 1.3; color: var(--color-text-primary); }
.blk__m span { display: block; font-size: 13px; margin-top: 2px; opacity: 0.92; }
.blk .badge { background: rgba(255, 255, 255, 0.7); color: inherit; }
.dark .blk .badge { background: rgba(255, 255, 255, 0.14); }
.dark .none { border-color: rgba(255, 255, 255, 0.24); }
.blk--x .blk__m b { text-decoration: line-through; }
.gap { display: flex; align-items: center; gap: 8px; margin: 0 4px 8px; font-size: 12px; color: var(--color-text-secondary); }
.gap::before, .gap::after { content: ''; flex: 1; border-top: 1px dashed var(--color-border-strong); }
.none { display: flex; align-items: center; justify-content: center; height: 52px; border-radius: var(--radius-xl); border: 1.5px dashed var(--color-border-strong); font-size: 14px; color: var(--color-text-secondary); }
.top { display: block; }
@media (min-width: 1024px) {
  .page--mobile.sched { max-width: 1120px; }
  .top { display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; }
  .lt { padding: 26px 0 20px; }
  .wk { margin-bottom: 20px; gap: 8px; }
  .wk__c { padding: 0 12px; }
  .sum { margin-bottom: 4px; }
  .legend { justify-content: flex-start; gap: 48px; }
  .week { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 12px; align-items: stretch; margin-top: 16px; }
  .day { margin-top: 0; display: flex; flex-direction: column; padding: 14px 10px; border-radius: var(--radius-2xl); background: var(--color-bg-primary); box-shadow: var(--shadow-sm); min-height: 280px; }
  .day--today { background: var(--color-accent-light); }
  .day__h { flex-wrap: wrap; gap: 4px 10px; margin-bottom: 12px; }
  .day__d { width: 36px; height: 36px; font-size: 16px; background: var(--color-bg-secondary); box-shadow: none; }
  .day--today .day__d { background: var(--color-accent-fill); }
  .day__h b { font-size: 15px; }
  .day__n { margin-left: 0; width: 100%; }
  .blk { flex-direction: column; gap: 6px; padding: 12px; min-height: 0; }
  .pt-actions .btn { width: 100%; font-size: 14px; padding-inline: 4px; }
  .blk__t { width: auto; font-size: 16px; }
  .blk__t small { display: inline; margin-left: 6px; }
  .blk .badge { align-self: flex-start; }
  .none { flex: 1; height: auto; min-height: 96px; border: 0; } /* plain text: a tile here would be a card inside the day card */
}
.cancel-modal-body { display: grid; gap: 16px; }
.cancel-scope { display: flex; flex-wrap: wrap; gap: 0 20px; border-bottom: 1px solid var(--color-border); }
.cancel-radios label { display: flex; align-items: center; gap: 8px; min-height: 44px; cursor: pointer; }
.cancel-preview ul { margin: 8px 0 0; padding-inline-start: 20px; display: grid; gap: 4px; max-height: 192px; overflow-y: auto; }
.cancel-error { color: var(--color-error); }
.cancel-reason { display: grid; gap: 6px; }
.cancel-actions { display: flex; justify-content: flex-end; gap: 12px; }
</style>
