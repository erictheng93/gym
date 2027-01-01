<script setup lang="ts">
import { isBookableContract } from '../composables/useMemberContracts'
import type { ClassSession } from '~/composables/useClasses'
import { toPtBooking, type PtAttendance } from '../composables/useMemberPt'
import { extractErrorMessage } from '../utils/apiHelpers'
import { bookingEndTime, byStart, type Booking } from '../composables/useBookings'
import type { ReviewEligibility } from '~/composables/useReviews'
import { formatDateWithDay } from '@gym-nexus/shared'
import { taipeiDate, toLocalDateString } from '@gym-nexus/shared/utils'

definePageMeta({
  middleware: 'auth'
})

const { member } = useMemberAuth()
const groupClassesEnabled = computed(() => member.value?.group_classes_enabled === true)
const { attendClass, upcomingSessions, fetchUpcomingSessions, isLoading: classesLoading } = useClasses()
const {
  upcomingBookings: upcomingGroupBookings,
  pastBookings: pastGroupBookings,
  fetchMyBookings,
  refreshBookingTimes,
  bookSession,
  cancelBooking,
  hasBookedSession,
  isLoading: bookingsLoading
} = useBookings()
const pt = useMemberPt()
const ptAvailabilityRevision = ref(0)
const ptBookings = ref<Booking[]>([])
const ptListError = ref('')
const now = ref(Date.now())
const upcomingPt = (b: Booking) => b.booking_status === 'CONFIRMED' && bookingEndTime(b) > now.value
const upcomingBookings = computed(() => [...upcomingGroupBookings.value, ...ptBookings.value.filter(upcomingPt)].sort(byStart))
const pastBookings = computed(() => [...pastGroupBookings.value, ...ptBookings.value.filter(b => !upcomingPt(b))].sort((a, b) => byStart(b, a)))
let latestList = 0
async function loadPtBookings() {
  const version = ++latestList
  const owner = member.value?.id
  if (!owner) return
  try {
    const rows = await pt.sessions()
    if (version !== latestList || member.value?.id !== owner) return
    ptBookings.value = rows.map(s => toPtBooking(s, owner))
    ptListError.value = ''
  } catch (cause) {
    if (version === latestList && member.value?.id === owner) ptListError.value = extractErrorMessage(cause, '無法載入教練課預約')
  }
}
const { contracts, fetchContracts } = useMemberContracts()
const { checkEligibility } = useReviews()
const toast = useToast()
const { lastSyncAt } = useOfflineSync()
watch(lastSyncAt, () => fetchMyBookings())

// State
const activeTab = ref<'schedule' | 'my-bookings'>('my-bookings')
const selectedSession = ref<ClassSession | null>(null)
const selectedContract = ref('')
const acceptNonCancellable = ref(false)
const refreshCredits = () => fetchContracts(true).catch(() => { error.value = '無法更新可預約堂數，請重新整理。' })
const contractsReady = ref(false)
const eligibleContracts = computed(() => {
  if (!contractsReady.value) return []
  const sessionDate = selectedSession.value?.session_date
  const today = taipeiDate.format(new Date())
  return sessionDate ? contracts.value.filter(c => isBookableContract(c, today, sessionDate)) : []
})
const showSessionModal = ref(false)
const showCancelConfirm = ref(false)
const bookingToCancel = ref<Booking | null>(null)
// Ids of the sessions being booked and the bookings being cancelled
const pending = reactive(new Set<string>())
const error = ref('')
const successMessage = ref('')
let endTimer: ReturnType<typeof setTimeout> | undefined
function refreshTimes() {
  now.value = Date.now()
  refreshBookingTimes()
}
function onVisibilityChange() {
  if (document.visibilityState !== 'visible') return
  refreshTimes()
  void loadPtBookings()
}
watch([upcomingBookings, now], ([rows]) => {
  clearTimeout(endTimer)
  if (!import.meta.client || !rows.length) return
  const deadlines = rows.flatMap(row => {
    const end = bookingEndTime(row)
    const start = Date.parse(row.session_date + 'T' + row.start_time + '+08:00')
    return [end, start, start - (row.cancel_before_hours ?? 0) * 3600_000 + 1]
  })
  const next = Math.min(...deadlines.filter(t => t > now.value))
  if (Number.isFinite(next)) endTimer = setTimeout(refreshTimes, Math.min(Math.max(0, next - Date.now()), 2_147_483_647))
})
let successTimer: ReturnType<typeof setTimeout> | null = null

const setSuccessMessage = (msg: string) => {
  if (successTimer) {
    clearTimeout(successTimer)
  }
  successMessage.value = msg
  successTimer = setTimeout(() => {
    successMessage.value = ''
    successTimer = null
  }, 3000)
}

onBeforeUnmount(() => {
  clearTimeout(endTimer)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  if (successTimer) {
    clearTimeout(successTimer)
    successTimer = null
  }
})

// Review state
const showReviewModal = ref(false)
const reviewBooking = ref<Booking | null>(null)
const reviewEligibility = ref<ReviewEligibility | null>(null)

const today = taipeiDate.format(new Date())
const scheduleStart = ref(today)
const showAllBranches = ref(false)
const weekQuery = () => {
  const end = new Date(`${scheduleStart.value}T12:00:00`)
  end.setDate(end.getDate() + 6)
  return {
    branchId: showAllBranches.value ? undefined : member.value?.branch_id || undefined,
    startDate: scheduleStart.value,
    endDate: toLocalDateString(end),
    limit: 500,
  }
}
const changeScheduleStart = (event: Event) => {
  const field = event.target as HTMLInputElement
  if (field.value && field.validity.valid) scheduleStart.value = field.value
  else field.value = scheduleStart.value
}
const loadGroupSchedule = () => groupClassesEnabled.value && fetchUpcomingSessions(weekQuery())
watch([scheduleStart, showAllBranches, groupClassesEnabled], loadGroupSchedule)

// Fetch data on mount
onMounted(async () => {
  refreshTimes()
  document.addEventListener('visibilitychange', onVisibilityChange)
  await Promise.all([
    loadGroupSchedule(),
    fetchMyBookings(),
    loadPtBookings()
  ])
})

// Handle session selection from weekly schedule
const handleSelectSession = async (session: ClassSession) => {
  selectedContract.value = ''
  acceptNonCancellable.value = false
  contractsReady.value = false
  selectedSession.value = session
  showSessionModal.value = true
  error.value = ''
  if (hasBookedSession(session.id)) return
  const loaded = await fetchContracts().catch(() => false)
  if (selectedSession.value?.id !== session.id) return
  contractsReady.value = loaded
  if (!loaded) error.value = '無法載入合約清單，您仍可使用自動選擇。'
}

// Book a session
const handleBook = async () => {
  const id = selectedSession.value?.id
  if (!id || pending.has(id)) return

  pending.add(id)
  error.value = ''

  try {
    // The sheet can be closed, or show another session, when the answer comes
    const result = await bookSession(id, selectedContract.value || undefined, acceptNonCancellable.value)

    if (result.success) {
      if (selectedSession.value?.id === id) showSessionModal.value = false
      setSuccessMessage(
        result.booking?.booking_status === 'WAITLISTED'
          ? `已加入候補名單 (第 ${result.waitlist_position} 順位)`
          : '預約成功！'
      )

      // Refresh sessions to update counts
      void loadGroupSchedule()
      void refreshCredits()
    } else {
      if (selectedSession.value?.id === id) error.value = result.message
      else toast.error(result.message)
      // The class may have changed since the timetable loaded, e.g. it can no longer be cancelled
      await loadGroupSchedule()
      const fresh = upcomingSessions.value.find(s => s.id === id)
      if (fresh && selectedSession.value?.id === id) selectedSession.value = fresh
    }
  } finally {
    pending.delete(id)
  }
}

// Start cancel flow
const startCancel = (booking: Booking) => {
  error.value = ''
  bookingToCancel.value = booking
  showCancelConfirm.value = true
}

// Confirm cancel
const confirmCancel = async () => {
  const target = bookingToCancel.value
  if (!target || pending.has(target.id)) return

  pending.add(target.id)
  error.value = ''
  const isShown = () => bookingToCancel.value?.id === target.id
  const done = (message: string) => {
    if (isShown()) closeCancelConfirm()
    setSuccessMessage(message)
  }
  const failed = (message: string) => {
    if (isShown()) error.value = message
    else toast.error(message)
  }

  try {
    if (target.kind === 'pt') {
      await pt.cancel(target.id)
      // Drop a list read that started before the cancel
      latestList++
      ptBookings.value = ptBookings.value.map(b => b.id === target.id ? { ...b, booking_status: 'CANCELLED' as const } : b)
      ptAvailabilityRevision.value++
      done('教練課預約已取消')
      void loadPtBookings()
      void refreshCredits()
      return
    }

    const result = await cancelBooking(target.id)

    if (result.success) {
      done(result.message || '預約已取消')

      // Refresh data
      void loadGroupSchedule()
      void fetchMyBookings()
      void refreshCredits()
    } else {
      failed(result.message)
    }
  } catch (cause) {
    failed(extractErrorMessage(cause, '取消失敗'))
  } finally {
    pending.delete(target.id)
  }
}

// Close modals
const closeSessionModal = () => {
  showSessionModal.value = false
  selectedSession.value = null
  error.value = ''
}

const closeCancelConfirm = () => {
  error.value = ''
  showCancelConfirm.value = false
  bookingToCancel.value = null
}

// Get class name from session
const getClassName = (session: ClassSession | null): string => {
  if (!session) return ''
  return session.class?.name || session.schedule?.class?.name || '課程'
}

const getSessionTime = (session: ClassSession | null): string => {
  if (!session) return ''
  const start = session.start_time?.slice(0, 5) || ''
  const end = session.end_time?.slice(0, 5) || ''
  return `${start} - ${end}`
}

const formatDateLocal = formatDateWithDay

const showAllUpcoming = ref(false)
const visibleUpcomingBookings = computed(() =>
  showAllUpcoming.value ? upcomingBookings.value : upcomingBookings.value.slice(0, 5)
)

const isLoading = computed(() => classesLoading.value || bookingsLoading.value)
// The spinner replaces a tab only when the tab has nothing to show, so the chosen day and scroll stay
const hasContent = computed(() => groupClassesEnabled.value && activeTab.value === 'schedule'
  ? upcomingSessions.value.length > 0
  : upcomingBookings.value.length + pastBookings.value.length > 0)

// Review handlers
let reviewSeq = 0
const handleReview = async (booking: Booking) => {
  const seq = ++reviewSeq
  reviewBooking.value = booking
  const eligibility = await checkEligibility(booking.id)
  if (seq !== reviewSeq) return
  // Without the saved review the form would open empty, as if none had been written
  if (booking.has_review && !eligibility.existing_review) {
    toast.error('無法載入評價，請稍後再試')
    return
  }
  reviewEligibility.value = eligibility
  showReviewModal.value = true
}

// The answer already says what the card shows, so the list is not reloaded
const setReviewed = (bookingId: string, reviewed: boolean) => {
  const row = pastGroupBookings.value.find(b => b.id === bookingId)
  if (row) row.has_review = reviewed
  if (reviewBooking.value?.id !== bookingId) return
  showReviewModal.value = false
  reviewBooking.value = null
  reviewEligibility.value = null
}

const getReviewClassName = (booking: Booking | null): string => {
  if (!booking) return ''
  return booking.class_name || booking.session?.schedule?.class?.name || '課程'
}

const getReviewSessionDate = (booking: Booking | null): string => {
  if (!booking) return ''
  const dateStr = booking.session_date || booking.session?.session_date || ''
  return formatDateLocal(dateStr)
}

const isSessionFullNow = computed(() =>
  (selectedSession.value?.current_count || 0) >= (selectedSession.value?.class?.max_capacity || 0))
const capacity = computed(() => selectedSession.value?.class?.max_capacity || 0)
const spotsLeft = computed(() => Math.max(0, capacity.value - (selectedSession.value?.current_count || 0)))
const capPercent = computed(() => capacity.value ? Math.round((1 - spotsLeft.value / capacity.value) * 100) : 100)
// 剩餘 <= 20% 轉橘色警示
const capLow = computed(() => !capacity.value || spotsLeft.value / capacity.value <= 0.2)

async function onPtBooked() {
  activeTab.value = 'my-bookings'
  showAllUpcoming.value = true
  setSuccessMessage('教練課預約成功')
  await Promise.all([loadPtBookings(), refreshCredits()])
}

const showPtScanner = ref(false)
const ptAttendance = ref<PtAttendance | null>(null)
const ptScanError = ref('')
const isScanning = ref(false)
function openPtScanner() {
  ptScanError.value = ''
  showPtScanner.value = true
}
async function onPtScan(token: string) {
  showPtScanner.value = false
  if (isScanning.value) return
  isScanning.value = true
  try {
    if (token.startsWith('group:')) {
      await attendClass(token)
      setSuccessMessage('團課簽到成功')
      void fetchMyBookings()
    } else {
      ptAttendance.value = await pt.attend(token)
      void loadPtBookings()
    }
    void refreshCredits()
  } catch (cause) {
    ptScanError.value = extractErrorMessage(cause, '簽到失敗，請重新掃描')
  } finally {
    isScanning.value = false
  }
}
</script>

<template>
  <div class="page--mobile bookings">
    <header class="hd rise">
      <h1 class="large-title">課程預約</h1>
      <button class="btn btn-secondary pt-scan" type="button" :disabled="isScanning" @click="openPtScanner">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 12h10" /></svg>
        <span aria-live="polite">{{ isScanning ? '簽到處理中…' : '掃碼簽到' }}</span>
      </button>
    </header>

    <PtInvite @joined="onPtBooked" />

    <Transition name="slide-down">
      <div v-if="successMessage" class="alert success-toast" role="status">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><path d="m22 4-10 10-3-3" /></svg>
        {{ successMessage }}
      </div>
    </Transition>

    <p v-if="ptScanError" class="alert alert--error pt-scan-error" role="alert">{{ ptScanError }}</p>

    <div class="bk-grid">
      <aside class="bk-side"><MemberPtBooking :availability-revision="ptAvailabilityRevision" @booked="onPtBooked" /></aside>
      <div class="bk-main">
        <div class="segmented sb rise" style="--i:1" role="tablist">
          <button v-if="groupClassesEnabled" type="button" role="tab" :aria-selected="activeTab === 'schedule'" @click="activeTab = 'schedule'">課程時間表</button>
          <button type="button" role="tab" :aria-selected="activeTab === 'my-bookings'" @click="activeTab = 'my-bookings'">
            我的預約
            <span v-if="upcomingBookings.length > 0" class="seg-count">{{ upcomingBookings.length }}</span>
          </button>
        </div>

        <div v-if="isLoading && !hasContent" class="loading-state" role="status">
          <div class="spin" />
          <p>載入中...</p>
        </div>

        <div v-else-if="groupClassesEnabled && activeTab === 'schedule'" class="tab-content" :class="{ 'is-refreshing': classesLoading }" :aria-busy="classesLoading">
          <div class="schedule-filter">
            <label>課表起日 <input type="date" class="input" :value="scheduleStart" :min="today" @change="changeScheduleStart"></label>
            <label><input v-model="showAllBranches" type="checkbox"> 顯示其他分店</label>
          </div>
          <WeeklySchedule :key="scheduleStart" :start-date="scheduleStart" :sessions="upcomingSessions" @select-session="handleSelectSession" />
        </div>

        <div v-else class="tab-content" :class="{ 'is-refreshing': bookingsLoading }" :aria-busy="bookingsLoading">
          <p v-if="ptListError" class="alert alert--error" role="alert">{{ ptListError }}</p>
          <template v-if="upcomingBookings.length > 0">
            <div class="sec"><h2>即將到來</h2><span class="footnote">{{ upcomingBookings.length }} 筆</span></div>
            <div class="bks">
              <BookingCard
                v-for="booking in visibleUpcomingBookings"
                :key="booking.id"
                upcoming
                :booking="booking"
                :now="now"
                @cancel="startCancel(booking)"
              />
            </div>
            <button
              v-if="upcomingBookings.length > 5"
              type="button"
              class="btn btn-secondary upcoming-toggle"
              data-test="toggle-upcoming"
              :aria-expanded="showAllUpcoming"
              @click="showAllUpcoming = !showAllUpcoming"
            >
              {{ showAllUpcoming ? '收合' : `顯示全部 ${upcomingBookings.length} 筆` }}
            </button>
          </template>

          <div v-else class="card state">
            <h2>目前沒有預約的課程</h2>
            <button v-if="groupClassesEnabled" class="btn btn-primary btn-large" type="button" @click="activeTab = 'schedule'">瀏覽課程時間表</button>
          </div>

          <template v-if="pastBookings.length > 0">
            <div class="sec"><h2>歷史紀錄</h2><span class="footnote">{{ pastBookings.length }} 筆</span></div>
            <div class="bks">
              <BookingCard
                v-for="booking in pastBookings"
                :key="booking.id"
                :booking="booking"
                :now="now"
                @review="handleReview(booking)"
              />
            </div>
          </template>
        </div>
      </div>
    </div>

    <!-- Session details sheet -->
    <Teleport to="body">
      <Transition name="modal">
        <div v-if="showSessionModal" class="scrim" @click.self="closeSessionModal">
          <div class="sheet session-sheet" role="dialog" aria-modal="true" :aria-label="getClassName(selectedSession)">
            <button class="icon-btn x" type="button" aria-label="關閉" @click="closeSessionModal">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
            </button>

            <h2 class="sheet-title">{{ getClassName(selectedSession) }}</h2>
            <p class="sub">{{ formatDateLocal(selectedSession?.session_date || '') }} · {{ getSessionTime(selectedSession) }}</p>

            <div class="grid2">
              <div v-if="selectedSession?.instructor?.full_name" class="card--nested info">
                <span class="tile"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg></span>
                <span><small>教練</small><b>{{ selectedSession.instructor.full_name }}</b></span>
              </div>
              <div v-if="selectedSession?.room" class="card--nested info">
                <span class="tile tile--lav"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><path d="M9 22V12h6v10" /></svg></span>
                <span><small>教室</small><b>{{ selectedSession.room }}</b></span>
              </div>
            </div>
            <div class="card--nested info mt10">
              <span class="tile tile--peach"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></svg></span>
              <span>
                <small>課程時長</small>
                <b class="num">{{ selectedSession?.class?.duration_minutes || selectedSession?.schedule?.class?.duration_minutes || 60 }} 分鐘</b>
              </span>
            </div>

            <div class="card--nested cap">
              <div class="cap__row">
                <span class="footnote cap__label">剩餘名額</span>
                <b :class="{ low: capLow }">{{ spotsLeft }} <small>/ {{ capacity }}</small></b>
              </div>
              <div class="progress"><span :style="{ width: capPercent + '%', background: capLow ? 'var(--color-warning)' : undefined }" /></div>
              <p v-if="isSessionFullNow" class="footnote cap__note">已額滿，您可以加入候補，有名額時依序遞補</p>
            </div>

            <label v-if="eligibleContracts.length && !hasBookedSession(selectedSession?.id || '')" class="contract-picker">
              預約合約
              <select v-model="selectedContract" class="input">
                <option value="">自動選擇有效合約</option>
                <option v-for="c in eligibleContracts" :key="c.id" :value="c.id">
                  {{ c.planName }} · {{ c.contractNo }} · {{ c.planType !== 'COUNT_BASED' && c.includesGroupClasses ? '團課免扣堂' : `可預約 ${c.availableCounts} 堂` }}
                </option>
              </select>
            </label>
            <label v-if="selectedSession?.class?.non_cancellable && !hasBookedSession(selectedSession.id)" class="accept-row">
              <input v-model="acceptNonCancellable" type="checkbox">
              <span>我了解此課程<b>報名後不可取消</b>{{ isSessionFullNow ? '；候補期間可退出，遞補成功後即不可取消' : '' }}。</span>
            </label>
            <div v-if="error" class="alert alert--error error-message" role="alert">{{ error }}</div>

            <div v-if="hasBookedSession(selectedSession?.id || '')" class="already-booked">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><path d="m22 4-10 10-3-3" /></svg>
              您已預約此課程
            </div>
            <div v-else class="acts2">
              <button class="btn btn-tinted-gray btn-large" type="button" @click="closeSessionModal">取消</button>
              <button class="btn btn-primary btn-large" type="button" :disabled="pending.has(selectedSession?.id || '') || (selectedSession?.class?.non_cancellable && !acceptNonCancellable)" @click="handleBook">
                <span v-if="pending.has(selectedSession?.id || '')" class="spin" />
                {{ pending.has(selectedSession?.id || '') ? '處理中…' : isSessionFullNow ? '加入候補' : '確認預約' }}
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- Cancel confirmation -->
    <Teleport to="body">
      <Transition name="modal">
        <div v-if="showCancelConfirm" class="scrim scrim--center" @click.self="closeCancelConfirm">
          <div class="modal confirm-modal" role="alertdialog" aria-modal="true" aria-label="確認取消預約">
            <span class="state__art">
              <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M12 8v4M12 16h.01" /></svg>
            </span>
            <h2>確認取消預約</h2>
            <p v-if="bookingToCancel?.group_id">確定要退出這堂小班課嗎？取消不扣堂，其他夥伴仍可上課。</p>
            <p v-else>確定要取消以下課程的預約嗎？取消不扣堂。</p>

            <div v-if="bookingToCancel" class="card--nested cancel-details">
              <b>{{ bookingToCancel.class_name || bookingToCancel.session?.schedule?.class?.name }}</b>
              <span>{{ formatDateLocal(bookingToCancel.session_date || bookingToCancel.session?.session_date || '') }}</span>
            </div>

            <div v-if="error" class="alert alert--error error-message" role="alert">{{ error }}</div>

            <div class="acts2">
              <button class="btn btn-tinted-gray btn-large" type="button" @click="closeCancelConfirm">返回</button>
              <button class="btn btn-large btn-solid-danger" type="button" :disabled="pending.has(bookingToCancel?.id || '')" @click="confirmCancel">
                <span v-if="pending.has(bookingToCancel?.id || '')" class="spin" />
                {{ pending.has(bookingToCancel?.id || '') ? '取消中…' : '確認取消' }}
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <Teleport to="body">
      <Transition name="modal">
        <div v-if="showPtScanner" class="scrim scrim--center" @click.self="showPtScanner = false">
          <div class="pt-scanner" role="dialog" aria-modal="true" aria-label="掃描課堂簽到 QR">
            <LazyQrScanner auto-start @scan="onPtScan" @close="showPtScanner = false" />
          </div>
        </div>
      </Transition>
    </Teleport>

    <Teleport to="body">
      <Transition name="modal">
        <div v-if="ptAttendance" class="scrim scrim--center" @click.self="ptAttendance = null">
          <div class="modal confirm-modal" role="dialog" aria-modal="true" aria-label="簽到完成">
            <span class="state__art state__art--ok">
              <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
            </span>
            <h2>{{ ptAttendance.alreadyAttended ? '已完成簽到' : '簽到成功' }}</h2>
            <div class="card--nested cancel-details">
              <b>一對一教練課 · {{ ptAttendance.session.coachName }}</b>
              <span>{{ formatDateLocal(ptAttendance.session.sessionDate) }} {{ ptAttendance.session.startTime }}</span>
            </div>
            <p v-if="ptAttendance.remainingCounts !== null">剩餘 <b class="num">{{ ptAttendance.remainingCounts }}</b> 堂</p>
            <div class="acts2">
              <button class="btn btn-primary btn-large" type="button" @click="ptAttendance = null">完成</button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <LazyReviewFormModal
      :show="showReviewModal"
      :booking-id="reviewBooking?.id || ''"
      :class-name="getReviewClassName(reviewBooking)"
      :session-date="getReviewSessionDate(reviewBooking)"
      :existing-review="reviewEligibility?.existing_review"
      @close="showReviewModal = false"
      @submitted="(_id: string, bookingId: string) => setReviewed(bookingId, true)"
      @queued="setReviewed($event, true)"
      @updated="setReviewed($event, true)"
      @deleted="setReviewed($event, false)"
    />
  </div>
</template>

<style scoped>
.schedule-filter { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
.schedule-filter label { display: flex; gap: 6px; align-items: center; }
.accept-row { display: flex; align-items: center; gap: 10px; min-height: 44px; margin: 14px 0; font-size: 15px; }
.accept-row input { width: 20px; height: 20px; flex-shrink: 0; }
.contract-picker { display: grid; gap: 6px; margin: 14px 0; }
.hd { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 18px 0 14px; }
.bk-grid { display: grid; gap: 16px; }
.bk-side { display: contents; }
.sb { display: flex; width: 100%; }
.sb button { flex: 1; height: 44px; }
/* group classes off leaves one tab: show it as a section title, a one-segment switch reads as a stray button */
.sb:has(> button:only-child) { width: auto; min-width: 0; padding: 0; background: none; }
.sb > button:only-child { flex: none; height: auto; padding: 0; background: none; box-shadow: none; font-size: var(--fs-title-2, 20px); font-weight: 700; color: var(--color-text-primary); cursor: default; }
.seg-count {
  display: inline-grid; place-items: center; min-width: 20px; height: 20px; padding: 0 6px; margin-left: 6px;
  border-radius: var(--radius-full); background: var(--color-error-fill); color: #fff; font-size: 12px; font-weight: 700;
}
.success-toast { margin-bottom: 16px; background: var(--color-success-light); color: var(--color-success-ink); }
.slide-down-enter-active, .slide-down-leave-active { transition: all 0.3s ease; }
.slide-down-enter-from, .slide-down-leave-to { opacity: 0; transform: translateY(-20px); }

.loading-state { display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 64px 24px; color: var(--color-text-secondary); }
.tab-content { min-height: 300px; }
.sec { display: flex; align-items: baseline; justify-content: space-between; margin: 26px 0 12px; }
.sec h2 { font-size: 22px; font-weight: 600; }
.bks { display: flex; flex-direction: column; gap: 12px; }
.state { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 32px 24px; margin-top: 20px; text-align: center; }
.state h2 { font-size: 20px; font-weight: 700; }
.state .btn { margin-top: 12px; }

/* sheet + modal */
.scrim {
  position: fixed; inset: 0; z-index: 1000; display: flex; align-items: flex-end; justify-content: center;
  background: rgba(0, 0, 0, 0.34); backdrop-filter: blur(2px); -webkit-backdrop-filter: blur(2px);
}
.scrim--center { align-items: center; padding: 20px; }
.session-sheet { position: relative; width: 100%; max-width: 500px; max-height: 90vh; overflow-y: auto; padding-bottom: calc(24px + env(safe-area-inset-bottom)); }
.session-sheet .x { position: absolute; right: 16px; top: 20px; width: 44px; height: 44px; }
.sheet-title { font-size: 24px; font-weight: 700; line-height: 1.25; padding-right: 56px; }
.sub { margin: 4px 0 18px; font-size: 15px; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.mt10 { margin-top: 10px; }
.info { display: flex; align-items: center; gap: 12px; padding: 12px; }
.tile {
  width: 36px; height: 36px; border-radius: 11px; display: grid; place-items: center; flex: none;
  background: var(--pastel-sky); color: var(--pastel-sky-ink);
}
.tile--lav { background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.tile--peach { background: var(--pastel-peach); color: var(--pastel-peach-ink); }
.info small { display: block; font-size: 13px; color: var(--color-text-secondary); }
.info b { font-size: 16px; font-weight: 600; }
.cap { margin-top: 10px; padding: 14px 16px; }
.cap__row { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 10px; }
.cap__label { font-weight: 600; }
.cap__row b { font-size: 28px; line-height: 1; font-weight: 700; font-variant-numeric: tabular-nums; }
.cap__row b.low { color: var(--color-warning-ink); }
.cap__row b small { font-size: 15px; color: var(--color-text-secondary); font-weight: 500; }
.cap__note { margin: 10px 0 0; color: var(--color-warning-ink); }
.error-message { margin-top: 12px; }
.already-booked {
  display: flex; align-items: center; justify-content: center; gap: 8px; margin-top: 18px; min-height: 50px;
  border-radius: var(--radius-lg); background: var(--color-success-light); color: var(--color-success-ink); font-weight: 600;
}
.acts2 { display: flex; gap: 10px; margin-top: 18px; }
.acts2 .btn { flex: 1; min-height: 50px; }
.acts2 .btn:last-child { flex: 2; }

.confirm-modal { width: min(420px, 100%); text-align: center; padding: 28px 20px 20px; }
.confirm-modal .state__art {
  width: 64px; height: 64px; margin: 0 auto 12px; border-radius: 50%; display: grid; place-items: center;
  background: var(--color-error-light); color: var(--color-error-ink);
}
.confirm-modal h2 { font-size: 22px; font-weight: 700; }
.confirm-modal p { margin: 6px 0 0; font-size: 15px; color: var(--color-text-secondary); }
.cancel-details { margin: 16px 0 0; padding: 12px 14px; text-align: left; }
.cancel-details b { display: block; font-size: 16px; }
.cancel-details span { font-size: 14px; color: var(--color-text-secondary); }
.btn-solid-danger { background: var(--color-error-fill); color: #fff; }
.confirm-modal .state__art--ok { background: var(--color-success-light); color: var(--color-success-ink); }
.pt-scan { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 44px; flex: none; }
/* phone: checking in happens one-handed at the gym, so the scan button gets the full row */
@media (max-width: 1023px) { .pt-scan { flex: 1 0 100%; min-height: 52px; } }
.pt-scan-error { margin-bottom: 16px; }
.pt-scanner { width: min(440px, 100%); }
.upcoming-toggle { width: 100%; margin-top: 12px; }

@media (min-width: 1024px) {
  .page--mobile.bookings { max-width: 1120px; }
  .hd { padding: 26px 0 20px; }
  .bk-grid { grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); align-items: start; }
  .bk-side { display: block; grid-column: 2; grid-row: 1; position: sticky; top: 24px; }
  .bk-main { grid-column: 1; grid-row: 1; }
  .sb { width: fit-content; min-width: 200px; }
  .sec:first-child { margin-top: 20px; }
}

.modal-enter-active, .modal-leave-active { transition: opacity 0.25s ease-out; }
.modal-enter-from, .modal-leave-to { opacity: 0; }
</style>
