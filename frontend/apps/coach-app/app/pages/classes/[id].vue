<template>
  <div class="page--mobile">
    <button class="back rise" @click="router.back()">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 19l-7-7 7-7" /></svg>返回
    </button>

    <div v-if="loading" class="state-box">
      <div class="apple-spinner" />
    </div>

    <div v-else-if="!classData" class="empty-state">
      <div class="empty-state__art">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
        </svg>
      </div>
      <p class="empty-state__title">找不到課程資料</p>
    </div>

    <template v-else>
      <section class="card--ink hero rise" style="--i: 1">
        <div class="hero__top">
          <span class="eyebrow">{{ heroDate }}</span>
          <span class="badge badge-ink badge--dot">{{ cancelPending && classData.status === 'SCHEDULED' ? '取消待同步' : getStatusText(classData.status) }}</span>
        </div>
        <span class="display-number">{{ heroStart }}<small v-if="heroEnd">– {{ heroEnd }}</small></span>
        <h1>{{ classData.class_name || '課程詳情' }}</h1>
        <span v-if="classCategory" class="badge badge-ink">{{ CLASS_CATEGORY_LABELS[classCategory as ClassCategoryCode] ?? classCategory }}</span>
        <div class="hero__grid">
          <div>
            <span class="caption">時長</span>
            <b>{{ classData.duration_minutes }} 分鐘</b>
          </div>
          <div v-if="classData.room">
            <span class="caption">教室</span>
            <b>{{ classData.room }}</b>
          </div>
        </div>
      </section>

      <section v-if="classData.status === 'SCHEDULED'" class="class-qr">
        <button class="btn btn-secondary" type="button" :aria-expanded="showQr" @click="toggleQr">
          {{ showQr ? '關閉簽到 QR' : '顯示簽到 QR' }}
        </button>
        <template v-if="showQr">
          <img v-if="qrImage" :src="qrImage" width="280" height="280" alt="團課簽到 QR">
          <p class="caption">請學員開啟會員 App「課程預約」掃碼簽到。QR 會自動更新。</p>
        </template>
      </section>
      <div class="sec rise" style="--i: 2">
        <h2>學員點名</h2>
        <span class="caption">{{ classData.bookings.length }} 位學員</span>
      </div>
      <p v-if="!classData.bookings.length" class="muted">尚無學員預約</p>
      <div v-for="(booking, idx) in classData.bookings" :key="booking.id" class="card stu rise" role="group" :aria-label="booking.member_name" :style="{ '--i': idx + 3 }">
        <div class="stu__h">
          <span class="avatar avatar--peach">{{ booking.member_name?.charAt(0) }}</span>
          <div class="list-row__main">
            <b>{{ booking.member_name }}</b>
            <span class="num">{{ booking.member_code }} · {{ getStatusText(booking.booking_status) }}
              <span v-if="booking.attendance_method"> · {{ booking.attendance_method === 'MANUAL' ? '手動點名' : 'QR 簽到' }}</span>
              <span v-else-if="booking.booking_status === 'ATTENDED' || booking.booking_status === 'NO_SHOW'"> · 未記錄</span>
            </span>
          </div>
          <a v-if="booking.member_phone" class="icon-btn ph" :href="`tel:${booking.member_phone}`" :aria-label="`撥打 ${booking.member_phone}`">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" /></svg>
          </a>
          <a v-if="booking.member_email" class="icon-btn mail" :href="`mailto:${booking.member_email}`" :aria-label="`寄信 ${booking.member_email}`">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM22 6l-10 7L2 6" /></svg>
          </a>
        </div>
        <div v-if="booking.record?.coach_notes || booking.record?.next_plan" class="note">
          <div v-if="booking.record?.coach_notes"><small>教練筆記</small>{{ booking.record.coach_notes }}</div>
          <div v-if="booking.record?.next_plan"><small>下次計畫</small>{{ booking.record.next_plan }}</div>
        </div>
        <template v-if="classData.status === 'SCHEDULED' && classData.scheduled_at.slice(0, 10) <= taipeiDate.format(new Date()) && ['CONFIRMED', 'ATTENDED', 'NO_SHOW'].includes(booking.booking_status)">
          <span v-if="pendingAttendance.has(booking.id)" class="pend">點名待同步</span>
          <div class="att">
            <button v-if="booking.booking_status !== 'ATTENDED'" :disabled="submitting || saving.has(booking.id) || pendingAttendance.has(booking.id)" class="btn btn-ok" @click="openAttendance(booking.id, 'attended')">{{ saving.get(booking.id) === 'attended' ? '儲存中…' : '已出席' }}</button>
            <button v-if="booking.booking_status !== 'NO_SHOW'" :disabled="submitting || saving.has(booking.id) || pendingAttendance.has(booking.id)" class="btn btn-danger" @click="openAttendance(booking.id, 'no_show')">{{ saving.get(booking.id) === 'no_show' ? '儲存中…' : '未到' }}</button>
          </div>
        </template>
      </div>

      <template v-if="classData.lesson_plan">
        <div class="sec rise" style="--i: 5"><h2>教案</h2></div>
        <div class="card card-pad rise" style="--i: 6">
          <div class="lp">
            <span class="ic tone-lav">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
            </span>
            <b>{{ classData.lesson_plan.title }}</b>
          </div>
          <template v-if="classData.lesson_plan.objectives?.length">
            <p class="eyebrow" style="margin: 12px 0 4px">目標</p>
            <div v-for="(obj, idx) in classData.lesson_plan.objectives" :key="idx" class="goal">
              <i>{{ idx + 1 }}</i><span>{{ obj }}</span>
            </div>
          </template>
        </div>
      </template>
    </template>

    <div v-if="classData?.status === 'SCHEDULED'" class="dock">
      <button
        type="button"
        class="btn btn-primary btn-xl btn-block" :disabled="submitting || cancelPending || classData.bookings.some(row => row.booking_status === 'CONFIRMED')"
        @click="handleComplete"
      >
        完成課程
      </button>
      <button class="btn btn-danger btn-xl btn-block" :disabled="cancelPending" @click="showCancelModal = true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18L18 6M6 6l12 12" /></svg>取消課程
      </button>
    </div>

    <Transition name="sheet">
      <div v-if="showAttendanceModal" class="sheet-overlay" @click="showAttendanceModal = false">
        <div class="sheet" @click.stop>
          <h3 class="sheet-title">{{ attendanceType === 'attended' ? '確認出席' : '確認未到' }}</h3>
          <form @submit.prevent="handleAttendance">
            <div v-if="isCorrection" class="field">
              <label class="field__label" for="correction-reason">更正原因</label>
              <input id="correction-reason" v-model="correctionReason" type="text" class="input" maxlength="500" required placeholder="例如：點錯學員">
            </div>
            <div class="field">
              <label class="field__label" for="attendance-notes">備註（選填）</label>
              <textarea id="attendance-notes" v-model="attendanceNotes" class="textarea" rows="3" placeholder="課程記錄或備註..." />
            </div>
            <div class="sheet-actions">
              <button type="button" class="btn btn-secondary btn-xl" @click="showAttendanceModal = false">取消</button>
              <button type="submit" class="btn btn-xl" :class="attendanceType === 'attended' ? 'btn-ok' : 'btn-solid-danger'" :disabled="submitting">確認</button>
            </div>
          </form>
        </div>
      </div>
    </Transition>

    <Transition name="sheet">
      <div v-if="showCancelModal" class="sheet-overlay" @click="showCancelModal = false">
        <div class="sheet" @click.stop>
          <h3 class="sheet-title">取消課程</h3>
          <form @submit.prevent="handleCancel">
            <div class="field">
              <label class="field__label" for="cancel-reason">取消原因</label>
              <textarea id="cancel-reason" v-model="cancelReason" class="textarea" rows="3" placeholder="請輸入取消原因..." required />
            </div>
            <div class="sheet-actions">
              <button type="button" class="btn btn-secondary btn-xl" @click="showCancelModal = false">返回</button>
              <button type="submit" class="btn btn-solid-danger btn-xl" :disabled="submitting">
                {{ submitting ? '處理中...' : '確認取消' }}
              </button>
            </div>
          </form>
        </div>
      </div>
    </Transition>
  </div>
</template>

<script lang="ts">
const classDateFormatter = new Intl.DateTimeFormat('zh-TW', { month: 'long', day: 'numeric', weekday: 'short' })
const classTimeFormatter = new Intl.DateTimeFormat('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false })
const STATUS_TEXTS: Record<string, string> = {
  SCHEDULED: '待上課',
  CONFIRMED: '已預約',
  ATTENDED: '已出席',
  WAITLIST: '候補',
  CANCELLED: '已取消',
  COMPLETED: '已完成',
  MEMBER_CANCELLED: '學員取消',
  COACH_CANCELLED: '教練取消',
  NO_SHOW: '未到',
}

</script>

<script setup lang="ts">
import { CLASS_CATEGORY_LABELS, type ClassCategoryCode } from '@gym-nexus/shared/utils'
import { taipeiDate } from '@gym-nexus/shared/utils'

definePageMeta({
  middleware: 'auth',
})

const route = useRoute()
const router = useRouter()
const { success, error: showError } = useToast()
const { classQr, getClass, markAttendance, cancelClass, completeClass } = useCoachClasses()

const { pendingCount, getPendingRequests, isSyncing } = useOfflineSync()
const pendingAttendance = ref(new Set<string>())
const cancelPending = ref(false)
let readVersion = 0
// `keep`: an item that just left the queue stays locked until the server's answer is on screen.
const readPending = async (keep = isSyncing.value) => {
  const version = ++readVersion
  const rows = await getPendingRequests().catch(() => [])
  if (version !== readVersion) return
  const ids = rows.flatMap(row => row.type === 'attendance' && row.optimisticId ? [row.optimisticId] : [])
  pendingAttendance.value = new Set(keep ? [...pendingAttendance.value, ...ids] : ids)
  cancelPending.value = (keep && cancelPending.value) || rows.some(row => row.type === 'cancel_class' && row.optimisticId === route.params.id)
}
let isMounted = true
let detailRead = 0
// Reloads behind the content; only the newest one may write, and a failed one changes nothing.
const refresh = async () => {
  const read = ++detailRead
  const latest = await getClass(String(route.params.id), true)
  if (!isMounted || read !== detailRead || !latest) return
  classData.value = latest
  await readPending()
}
watch([pendingCount, isSyncing], async ([, syncing], [, wasSyncing]) => {
  if (wasSyncing && !syncing) return refresh()
  await readPending()
})

const loading = ref(true)
const classData = ref<Awaited<ReturnType<typeof getClass>>>(null)
const submitting = ref(false)
const qrImage = ref('')
const showQr = ref(false)
let qrTimer: ReturnType<typeof setTimeout>
let qrVersion = 0

function closeQr() {
  qrVersion++
  clearTimeout(qrTimer)
  showQr.value = false
  qrImage.value = ''
}

async function refreshQr(version: number) {
  const id = String(route.params.id)
  try {
    const { data } = await classQr(id)
    const QRCode = (await import('qrcode')).default
    const image = await QRCode.toDataURL(data.token, { width: 280, margin: 2 })
    if (version !== qrVersion) return
    qrImage.value = image
    // A hidden tab stops here; resumeQr picks the chain up again.
    qrTimer = setTimeout(() => { if (!document.hidden) refreshQr(version) }, Math.max(1000, Date.parse(data.expiresAt) - Date.now() - 5000))
  } catch {
    if (version !== qrVersion) return
    closeQr()
    showError('無法產生簽到 QR，請確認連線及課程狀態')
  }
}

function resumeQr() {
  if (document.hidden || !showQr.value) return
  clearTimeout(qrTimer)
  refreshQr(++qrVersion)
}
onMounted(() => document.addEventListener('visibilitychange', resumeQr))

async function toggleQr() {
  if (showQr.value) {
    closeQr()
    return refresh()
  }
  showQr.value = true
  await refreshQr(++qrVersion)
}
onBeforeUnmount(() => {
  isMounted = false
  document.removeEventListener('visibilitychange', resumeQr)
  closeQr()
})
watch(() => classData.value?.status, status => { if (status !== 'SCHEDULED') closeQr() })
// class_category is in contract §14 but not yet typed in the composable
const classCategory = computed(() => (classData.value as { class_category?: string | null } | null)?.class_category ?? '')

const showAttendanceModal = ref(false)
const attendanceType = ref<'attended' | 'no_show'>('attended')
const attendanceNotes = ref('')
const correctionReason = ref('')

const showCancelModal = ref(false)
const cancelReason = ref('')

const heroDate = computed(() => classDateFormatter.format(new Date(classData.value?.scheduled_at ?? '')))
const heroStart = computed(() => classTimeFormatter.format(new Date(classData.value?.scheduled_at ?? '')))
const heroEnd = computed(() => {
  const d = classData.value
  if (!d?.scheduled_at || !d.duration_minutes) return ''
  return classTimeFormatter.format(new Date(new Date(d.scheduled_at).getTime() + d.duration_minutes * 60000))
})

const getStatusText = (status: string) => {
  return STATUS_TEXTS[status] || status
}

const selectedBookingId = ref('')
const selectedBooking = computed(() => classData.value?.bookings.find(row => row.id === selectedBookingId.value))
const isCorrection = computed(() => selectedBooking.value?.booking_status !== 'CONFIRMED')
const openAttendance = (id: string, type: 'attended' | 'no_show') => {
  if (pendingAttendance.value.has(id) || saving.value.has(id) || submitting.value) return
  selectedBookingId.value = id
  attendanceType.value = type
  attendanceNotes.value = ''
  correctionReason.value = ''
  showAttendanceModal.value = true
}

// Each row saves on its own, so the coach can mark the next student while this one is in flight.
const saving = ref(new Map<string, 'attended' | 'no_show'>())
const handleAttendance = async () => {
  const id = selectedBookingId.value
  const booking = selectedBooking.value
  if (!showAttendanceModal.value || !booking || submitting.value || saving.value.has(id) || pendingAttendance.value.has(id)) return
  if (isCorrection.value && !correctionReason.value.trim()) return showError('請填寫更正原因')
  const type = attendanceType.value
  const reason = isCorrection.value ? correctionReason.value.trim() : undefined
  const notes = attendanceNotes.value
  showAttendanceModal.value = false
  saving.value.set(id, type)
  try {
    const result = await markAttendance(id, { attended: type === 'attended', reason, notes: notes || undefined }, booking.member_name)

    if (!result.success) {
      showError(`${booking.member_name}：${result.message || '操作失敗'}`)
      // Give the typed text back, unless the coach is already busy in another sheet.
      if ((reason || notes) && !showAttendanceModal.value && !showCancelModal.value) {
        selectedBookingId.value = id
        attendanceType.value = type
        attendanceNotes.value = notes
        correctionReason.value = reason ?? ''
        showAttendanceModal.value = true
      }
      // Refused because the student checked in meanwhile: the fresh status brings up the reason field.
      void refresh()
      return
    }
    success(result.message || '點名已儲存')
    if (result.queued) {
      pendingAttendance.value.add(id)
      return
    }
    const row = classData.value?.bookings.find(item => item.id === id)
    if (row) {
      row.booking_status = result.status ?? (type === 'attended' ? 'ATTENDED' : 'NO_SHOW')
      row.attendance_method = 'MANUAL'
    }
    void refresh()
  } finally {
    saving.value.delete(id)
  }
}

const handleComplete = async () => {
  if (submitting.value) return
  submitting.value = true
  try {
    const id = route.params.id as string
    const result = await completeClass(id)
    if (!result.success) {
      showError(result.message)
      return
    }
    success(result.message)
    if (classData.value?.id === id) classData.value.status = 'COMPLETED'
    void refresh()
  } finally {
    submitting.value = false
  }
}

const handleCancel = async () => {
  if (submitting.value) return
  submitting.value = true
  try {
    const result = await cancelClass(route.params.id as string, cancelReason.value)

    if (result.success) {
      success(result.message || '課程已取消')
      showCancelModal.value = false
      if (result.queued) {
        cancelPending.value = true
        return
      }
      if (classData.value) classData.value.status = 'CANCELLED'
      void refresh()
    } else {
      showError(result.message || '取消失敗')
    }
  } finally {
    submitting.value = false
  }
}

onMounted(async () => {
  loading.value = true
  try {
    const [detail] = await Promise.all([getClass(route.params.id as string), readPending()])
    classData.value = detail
  } finally {
    loading.value = false
  }
})
</script>

<style scoped>
.class-qr { display: grid; justify-items: center; gap: 12px; margin-top: 16px; text-align: center; }
.class-qr img { max-width: 100%; height: auto; }
.back { display: inline-flex; align-items: center; gap: 2px; height: 44px; margin: 4px 0 0 -10px; padding: 0 14px 0 6px; border: 0; background: none; color: var(--color-accent); font: 600 16px/1 var(--font-body); cursor: pointer; }
.state-box { display: flex; justify-content: center; padding: 80px 20px; }
.muted { color: var(--color-text-secondary); }

.hero { display: flex; flex-direction: column; align-items: flex-start; gap: 16px; padding: 22px; }
.hero__top { display: flex; justify-content: space-between; align-items: center; align-self: stretch; }
.hero .display-number { font-size: 60px; }
.hero .display-number small { font-size: 22px; }
.hero h1 { font-size: var(--fs-title-2); font-weight: 700; color: #fff; }
.hero__grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; align-self: stretch; }
.hero__grid div { padding: 12px 14px; border-radius: 16px; background: rgba(255, 255, 255, 0.1); display: flex; flex-direction: column; gap: 2px; }
.hero__grid b { font-size: 17px; font-weight: 600; }
.badge-ink { background: rgba(10, 132, 255, 0.28); color: #bcdcff; }

.stu { padding: 16px; margin-bottom: 12px; display: flex; flex-direction: column; gap: 14px; }
.stu__h { display: flex; align-items: center; gap: 12px; }
.stu__h b { font-size: 17px; font-weight: 600; display: block; }
.stu__h .num { font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.stu__h .icon-btn { width: 44px; height: 44px; text-decoration: none; }
.ph { color: var(--color-success-ink); background: var(--color-success-light); }
.mail { color: var(--color-accent-ink); background: var(--color-accent-light); }
.note { padding: 12px 14px; border-radius: 14px; background: var(--color-bg-quaternary); font-size: var(--fs-callout); display: flex; flex-direction: column; gap: 8px; }
.note small { display: block; font-size: var(--fs-caption); font-weight: 600; color: var(--color-text-secondary); margin-bottom: 1px; }
.att { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.att .btn { height: 52px; font-size: 16px; }
.att .btn:only-child { grid-column: 1 / -1; }
.btn-ok { background: var(--color-success-ink); color: #fff; }
.pend { display: inline-flex; align-items: center; gap: 6px; font-size: var(--fs-footnote); font-weight: 600; color: var(--color-warning-ink); background: var(--color-warning-light); padding: 6px 12px; border-radius: var(--radius-full); align-self: flex-start; }
.pend::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }

.lp { display: flex; align-items: center; gap: 12px; margin-bottom: 6px; }
.lp .ic { width: 44px; height: 44px; border-radius: 14px; display: grid; place-items: center; }
.lp b { font-size: var(--fs-title-3); font-weight: 600; }
.goal { display: flex; gap: 12px; align-items: flex-start; padding: 10px 0; }
.goal + .goal { border-top: 1px solid var(--color-divider); }
.goal i { width: 26px; height: 26px; border-radius: 50%; flex-shrink: 0; display: grid; place-items: center; font-style: normal; font-size: var(--fs-footnote); font-weight: 700; background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }


.sheet-overlay { position: fixed; inset: 0; z-index: 210; background: rgba(0, 0, 0, 0.4); display: flex; align-items: flex-end; }
.sheet { width: 100%; max-height: 85vh; overflow-y: auto; padding-bottom: calc(24px + env(safe-area-inset-bottom)); }
.sheet-title { font-size: var(--fs-title-2); font-weight: 700; margin-bottom: 16px; }
.field + .field { margin-top: 16px; }
.sheet-actions { display: flex; gap: 10px; margin-top: 20px; }
.sheet-actions .btn { flex: 1; }
.sheet-enter-active, .sheet-leave-active { transition: opacity var(--duration-normal) var(--ease-out); }
.sheet-enter-active .sheet, .sheet-leave-active .sheet { transition: transform var(--duration-normal) var(--ease-out); }
.sheet-enter-from, .sheet-leave-to { opacity: 0; }
.sheet-enter-from .sheet, .sheet-leave-to .sheet { transform: translateY(100%); }
</style>
