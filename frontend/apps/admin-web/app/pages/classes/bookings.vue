<script lang="ts">
import { MESSAGES, PAGES } from '~/constants'

const statusOptions = [
  { value: '', label: '全部狀態' },
  { value: 'CONFIRMED', label: PAGES.CLASS_BOOKINGS.CONFIRMED },
  { value: 'WAITLIST', label: PAGES.CLASS_BOOKINGS.WAITLIST },
  { value: 'ATTENDED', label: PAGES.CLASS_BOOKINGS.ATTENDED },
  { value: 'NO_SHOW', label: PAGES.CLASS_BOOKINGS.NO_SHOW },
  { value: 'CANCELLED', label: PAGES.CLASS_BOOKINGS.CANCELLED }
]
</script>

<script setup lang="ts">
/**
 * 課程預約管理頁面
 *
 * GET /api/bookings (status / session date filters, `meta` totals),
 * POST /api/bookings/:id/cancel, POST /api/bookings/:id/attend.
 * New bookings are made per session on the class detail page.
 */
import { PAGINATION } from '~/constants'
import { getBookingStatusBadge, formatDate } from '@gym-nexus/shared'
import { taipeiDate } from '@gym-nexus/shared/utils'
import AppModal from '@ui/components/feedback/AppModal.vue'
import type { ApiBooking, BookingStatus, BookingStats } from '~/composables/useClassBookings'

definePageMeta({
  middleware: 'auth'
})

const { bookings, totalCount, isLoading, fetchBookings, cancelBooking, attendClass, getBookingStats } = useClassBookings()
const { user } = useAuth()
const canRecordClasses = computed(() => ['admin', 'manager', 'vice_manager'].includes(user.value?.role ?? ''))
const toast = useToast()
const { confirm } = useConfirm()

const selectedStatus = ref<BookingStatus | ''>('')
const selectedDate = ref('')
const currentPage = ref(1)
const pageSize = PAGINATION.DEFAULT_PAGE_SIZE
const totalPages = computed(() => Math.max(1, Math.ceil(totalCount.value / pageSize)))

const noStats = (): BookingStats => ({ confirmed: 0, waitlist: 0, attended: 0, noShow: 0, cancelled: 0 })
const stats = ref<BookingStats>(noStats())
let statsDate = ''

const loadPage = () => fetchBookings({
  page: currentPage.value, limit: pageSize, status: selectedStatus.value, date: selectedDate.value || undefined
})

let latestStatsRequest = 0
const loadStats = async () => {
  const request = ++latestStatsRequest
  const date = selectedDate.value
  const result = await getBookingStats(date || undefined)
  if (request !== latestStatsRequest) return
  // A failed refresh keeps the counts, but not counts of another date
  if (result) stats.value = result
  else if (date !== statsDate) stats.value = noStats()
  statsDate = date
}

const loadBookings = () => Promise.all([loadPage(), loadStats()])

watch([selectedStatus, selectedDate, currentPage], ([status, date, page], [oldStatus, oldDate]) => {
  if (date !== oldDate) loadStats()
  if ((status !== oldStatus || date !== oldDate) && page !== 1) {
    // The page change triggers this watcher again. Only that pass should fetch rows.
    currentPage.value = 1
    return
  }
  loadPage()
})

onMounted(loadBookings)

// Chip counts come from the per-date stats; 全部/已取消 carry no count
const statusCounts: Record<string, () => number | null> = {
  CONFIRMED: () => stats.value.confirmed,
  WAITLIST: () => stats.value.waitlist,
  ATTENDED: () => stats.value.attended,
  NO_SHOW: () => stats.value.noShow
}

const avatarTones = ['', 'lavender', 'peach', 'mint'] as const
const avatarTone = (name: string | undefined) => {
  const tone = avatarTones[(name?.codePointAt(0) ?? 0) % avatarTones.length]
  return tone ? `avatar--${tone}` : ''
}

// Booking ids with a write in flight; other rows stay usable
const pending = ref(new Set<string>())

/** The list may have been reloaded meanwhile, so find the row again */
const patchRow = (id: string, changes: Partial<ApiBooking>) => {
  const row = bookings.value.find(item => item.id === id)
  if (row) Object.assign(row, changes)
}

const handleCancelBooking = async (booking: ApiBooking) => {
  if (pending.value.has(booking.id)) return
  const confirmed = await confirm({
    title: PAGES.CLASS_BOOKINGS.CANCEL_BOOKING,
    message: `${PAGES.CLASS_BOOKINGS.CONFIRM_CANCEL}（取消不扣堂）`,
    confirmText: '確定取消',
    confirmVariant: 'danger'
  })
  if (!confirmed || pending.value.has(booking.id)) return

  pending.value.add(booking.id)
  try {
    const result = await cancelBooking(booking.id)
    if (result.ok) {
      patchRow(booking.id, { bookingStatus: 'CANCELLED', waitlistPosition: null })
      toast.success(PAGES.CLASS_BOOKINGS.CANCEL_SUCCESS)
    } else {
      toast.error(result.error)
    }
    loadBookings()
  } finally {
    pending.value.delete(booking.id)
  }
}

const canMarkAttendance = (booking: ApiBooking) => {
  const session = booking.session
  const today = taipeiDate.format(new Date())
  if (!canRecordClasses.value || !session || session.sessionDate > today || !['SCHEDULED', 'COMPLETED'].includes(session.sessionStatus ?? '')) return false
  return session.sessionDate === today && session.sessionStatus === 'SCHEDULED'
    || booking.bookingStatus === 'ATTENDED' || booking.bookingStatus === 'NO_SHOW'
}

const correction = ref<{ booking: ApiBooking; attended: boolean } | null>(null)
const correctionReason = ref('')
const isSaving = ref(false)

const handleAttendClass = async (booking: ApiBooking, attended: boolean) => {
  if (pending.value.has(booking.id)) return
  if (booking.bookingStatus !== 'CONFIRMED') {
    correctionReason.value = ''
    correction.value = { booking, attended }
    return
  }
  const confirmed = await confirm({
    title: attended ? PAGES.CLASS_BOOKINGS.ATTEND : '標記未出席',
    message: attended ? PAGES.CLASS_BOOKINGS.CONFIRM_ATTEND : '確定將這筆預約標記為未出席？',
    confirmText: attended ? '確定簽到' : '確定未出席',
    confirmVariant: 'primary'
  })
  if (confirmed) await saveAttendance(booking, attended)
}

const submitCorrection = async () => {
  const reason = correctionReason.value.trim()
  if (!correction.value || !reason || isSaving.value) return
  isSaving.value = true
  try {
    if (await saveAttendance(correction.value.booking, correction.value.attended, reason)) correction.value = null
  } finally {
    isSaving.value = false
  }
}

const saveAttendance = async (booking: ApiBooking, attended: boolean, ...reason: string[]) => {
  if (pending.value.has(booking.id)) return false
  pending.value.add(booking.id)
  const result = await attendClass(booking.id, attended, ...reason).finally(() => pending.value.delete(booking.id))
  if (result.ok) {
    patchRow(booking.id, { bookingStatus: attended ? 'ATTENDED' : 'NO_SHOW', attendanceMethod: 'MANUAL' })
    const remaining = result.data.remainingCounts
    const message = attended ? PAGES.CLASS_BOOKINGS.ATTEND_SUCCESS : '已標記未出席'
    toast.success(remaining === null ? message : `${message}，剩餘 ${remaining} 堂`)
  } else {
    toast.error(result.error)
  }
  loadBookings()
  return result.ok
}

const viewMember = (memberId: string | undefined) => {
  if (memberId) navigateTo(`/members/${memberId}`)
}
</script>

<template>
  <div class="page">
    <header class="page-header rise">
      <div>
        <p class="eyebrow">課程</p>
        <h1 class="page-header__title">{{ PAGES.CLASS_BOOKINGS.TITLE }}</h1>
        <p class="page-header__subtitle">{{ PAGES.CLASS_BOOKINGS.DESCRIPTION }}</p>
      </div>
      <div class="page-header__actions">
        <NuxtLink to="/classes" class="btn btn-tinted-gray">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 19-7-7 7-7" /><path d="M19 12H5" /></svg>
          回到課程列表
        </NuxtLink>
      </div>
    </header>
    <p class="footnote hint">新增預約請至課程詳情的場次列表操作。</p>

    <!-- Stats -->
    <section class="card card-pad rise" style="--i: 1; margin-bottom: 16px">
      <div class="stat4">
        <div class="stat">
          <span class="stat__label"><span class="dot" style="background: var(--color-success)" />{{ PAGES.CLASS_BOOKINGS.CONFIRMED_COUNT }}</span>
          <span class="display-number">{{ stats.confirmed }}</span>
        </div>
        <div class="stat">
          <span class="stat__label"><span class="dot" style="background: var(--color-warning)" />{{ PAGES.CLASS_BOOKINGS.WAITLIST_COUNT }}</span>
          <span class="display-number">{{ stats.waitlist }}</span>
        </div>
        <div class="stat">
          <span class="stat__label"><span class="dot" style="background: var(--color-accent-fill)" />{{ PAGES.CLASS_BOOKINGS.ATTENDED_COUNT }}</span>
          <span class="display-number">{{ stats.attended }}</span>
        </div>
        <div class="stat">
          <span class="stat__label"><span class="dot" style="background: var(--color-error-fill)" />{{ PAGES.CLASS_BOOKINGS.NO_SHOW_COUNT }}</span>
          <span class="display-number">{{ stats.noShow }}</span>
        </div>
      </div>
      <div class="dist" aria-hidden="true">
        <span :style="{ flex: stats.confirmed, background: 'var(--color-success)' }" />
        <span :style="{ flex: stats.waitlist, background: 'var(--color-warning)' }" />
        <span :style="{ flex: stats.attended, background: 'var(--color-accent)' }" />
        <span :style="{ flex: stats.noShow, background: 'var(--color-error)' }" />
      </div>
    </section>

    <section class="table-card rise" style="--i: 2">
      <div class="toolbar">
        <div class="field date-field">
          <label class="field__label" for="booking-date">課程日期</label>
          <input id="booking-date" v-model="selectedDate" class="input" type="date">
        </div>
        <span class="divider-v" />
        <div class="chips" role="group" aria-label="預約狀態">
          <button
            v-for="opt in statusOptions"
            :key="opt.value"
            type="button"
            class="chip"
            :aria-pressed="selectedStatus === opt.value"
            @click="selectedStatus = opt.value as BookingStatus | ''"
          >
            {{ opt.label }}
            <span v-if="statusCounts[opt.value]" class="chip__count">{{ statusCounts[opt.value]!() }}</span>
          </button>
        </div>
      </div>

      <div v-if="isLoading && !bookings.length" class="state-block" role="status">
        <div v-for="n in 5" :key="n" class="skeleton" style="height: 44px" />
      </div>
      <div v-else-if="bookings.length === 0" class="empty-state">
        <h2 class="empty-state__title">{{ PAGES.CLASS_BOOKINGS.NO_BOOKINGS }}</h2>
        <p class="empty-state__desc">{{ PAGES.CLASS_BOOKINGS.NO_BOOKINGS_HINT }}</p>
      </div>
      <div v-else class="table-scroll" :class="{ 'is-refreshing': isLoading }" :aria-busy="isLoading">
        <table class="table">
          <thead>
            <tr>
              <th>{{ PAGES.CLASS_BOOKINGS.MEMBER }}</th>
              <th>{{ PAGES.CLASS_BOOKINGS.SESSION }}</th>
              <th class="hide-mobile">{{ PAGES.CLASS_BOOKINGS.BOOKING_TIME }}</th>
              <th>狀態</th>
              <th><span class="sr-only">操作</span></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in bookings" :key="row.id">
              <td>
                <div class="cell member-cell" @click="viewMember(row.member?.id)">
                  <span class="avatar" :class="avatarTone(row.member?.fullName)" aria-hidden="true">{{ row.member?.fullName?.slice(0, 1) }}</span>
                  <span class="cell__main">
                    <span class="cell__title">{{ row.member?.fullName }}</span>
                    <span class="cell__sub mono">{{ row.member?.memberCode }}</span>
                  </span>
                </div>
              </td>
              <td>
                <div class="cell__main">
                  <span class="cell__title">{{ row.class?.name }}</span>
                  <span class="cell__sub num">{{ row.session?.sessionDate ? formatDate(row.session.sessionDate) : '' }} {{ row.session?.startTime?.substring(0, 5) }}</span>
                </div>
              </td>
              <td class="num text-secondary hide-mobile">
                {{ row.bookedAt ? formatDate(row.bookedAt) : '—' }}
                <span v-if="row.waitlistPosition" class="badge badge-warning waitlist-position">候補 #{{ row.waitlistPosition }}</span>
              </td>
              <td>
                <AppBadge
                  :label="getBookingStatusBadge(row.bookingStatus).label"
                  :variant="getBookingStatusBadge(row.bookingStatus).variant"
                />
                <small v-if="row.attendanceMethod">{{ row.attendanceMethod === 'MANUAL' ? '手動點名' : 'QR 簽到' }}</small>
                <small v-else-if="row.bookingStatus === 'ATTENDED' || row.bookingStatus === 'NO_SHOW'">未記錄</small>
              </td>
              <td>
                <div class="row-actions" :aria-busy="pending.has(row.id)">
                  <span v-if="pending.has(row.id)" class="row-pending" role="status">處理中…</span>
                  <button
                    v-if="canMarkAttendance(row) && ['CONFIRMED', 'NO_SHOW'].includes(row.bookingStatus ?? '')"
                    type="button"
                    class="act act--ok"
                    title="簽到"
                    aria-label="簽到"
                    :disabled="pending.has(row.id)"
                    @click="handleAttendClass(row, true)"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                      <polyline points="22 4 12 14.01 9 11.01" />
                    </svg>
                  </button>

                  <button
                    v-if="canMarkAttendance(row) && ['CONFIRMED', 'ATTENDED'].includes(row.bookingStatus ?? '')"
                    type="button"
                    class="act act--warn"
                    title="標記未出席"
                    aria-label="標記未出席"
                    :disabled="pending.has(row.id)"
                    @click="handleAttendClass(row, false)"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <circle cx="12" cy="12" r="10" />
                      <line x1="12" x2="12" y1="8" y2="12" />
                      <line x1="12" x2="12.01" y1="16" y2="16" />
                    </svg>
                  </button>

                  <button
                    v-if="row.bookingStatus === 'CONFIRMED' || row.bookingStatus === 'WAITLIST'"
                    type="button"
                    class="act act--bad"
                    title="取消預約"
                    aria-label="取消預約"
                    :disabled="pending.has(row.id)"
                    @click="handleCancelBooking(row)"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M18 6 6 18" /><path d="m6 6 12 12" />
                    </svg>
                  </button>

                  <NuxtLink :to="`/members/${row.member?.id}`" class="act" title="查看會員" aria-label="查看會員">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  </NuxtLink>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="table-footer">
        <span>共 <strong class="num">{{ totalCount }}</strong> 筆符合條件</span>
        <span class="pager">
          <button type="button" class="btn btn-ghost btn-small" :disabled="currentPage <= 1" @click="currentPage--">{{ MESSAGES.ACTIONS.PREV_PAGE }}</button>
          <span class="num">第 {{ currentPage }} / {{ totalPages }} 頁</span>
          <button type="button" class="btn btn-secondary btn-small" :disabled="currentPage >= totalPages" @click="currentPage++">{{ MESSAGES.ACTIONS.NEXT_PAGE }}</button>
        </span>
      </div>
    </section>

    <AppModal
      :model-value="!!correction"
      title="更正點名"
      max-width="md"
      @update:model-value="v => { if (!v && !isSaving) correction = null }"
    >
      <form v-if="correction" class="correction" @submit.prevent="submitCorrection">
        <p>
          {{ correction.booking.member?.fullName }} 將更正為{{ correction.attended ? '已出席' : '未出席' }}。
          <template v-if="!correction.attended && correction.booking.countDeducted">若本館未到不扣堂，系統會退回原先扣除的堂數。</template>
        </p>
        <label>
          更正原因
          <input v-model="correctionReason" type="text" class="input" maxlength="500" required :disabled="isSaving" placeholder="例如：點錯學員">
        </label>
        <div class="correction__actions">
          <button type="button" class="btn btn-secondary" :disabled="isSaving" @click="correction = null">返回</button>
          <button type="submit" class="btn btn-primary" :disabled="isSaving || !correctionReason.trim()">{{ isSaving ? '處理中…' : '確認更正' }}</button>
        </div>
      </form>
    </AppModal>
  </div>
</template>

<style scoped>
.hint { margin: -12px 0 20px; }
.dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
.stat4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 24px; }
.stat4 .stat { position: relative; }
.stat4 .stat + .stat::before { content: ''; position: absolute; left: -12px; top: 6px; bottom: 6px; width: 1px; background: var(--color-divider); }
.stat4 .display-number { font-size: 52px; }
.dist { display: flex; height: 10px; border-radius: 99px; overflow: hidden; gap: 3px; margin-top: 20px; }
.dist span { display: block; height: 100%; border-radius: 99px; transform-origin: left; animation: grow 700ms var(--ease-out) both; }

.toolbar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 16px 20px; }
.date-field { flex-direction: row; align-items: center; }
.date-field .input { width: auto; border-radius: 99px; height: 40px; }
.divider-v { width: 1px; height: 20px; background: var(--color-divider); }
.chips { display: flex; flex-wrap: wrap; gap: 8px; }

.cell { display: flex; align-items: center; gap: 12px; min-width: 0; }
.member-cell { cursor: pointer; }
.cell__main { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.cell__title { font-weight: 600; line-height: 1.3; }
.cell__sub { font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.mono { font-family: var(--font-mono); font-size: 12px; }
.waitlist-position { margin-left: 8px; }

.row-actions { display: flex; gap: 2px; justify-content: flex-end; align-items: center; }
.row-pending { font-size: var(--fs-footnote); color: var(--color-text-secondary); white-space: nowrap; }
.act:disabled { opacity: .4; cursor: default; }
.act {
  width: 34px; height: 34px; border-radius: 50%; border: 0; display: grid; place-items: center; background: transparent;
  color: var(--color-text-secondary); cursor: pointer; text-decoration: none;
  transition: background-color var(--duration-fast), color var(--duration-fast);
}
.act:hover { background: var(--color-accent-light); color: var(--color-accent-ink); }
.act--ok:hover { background: var(--color-success-light); color: var(--color-success-ink); }
.act--warn:hover { background: var(--color-warning-light); color: var(--color-warning-ink); }
.act--bad:hover { background: var(--color-error-light); color: var(--color-error-ink); }

.correction, .correction label { display: grid; gap: 6px; }
.correction { gap: 16px; }
.correction__actions { display: flex; justify-content: flex-end; gap: 12px; }

.table-scroll { overflow-x: auto; }
.state-block { display: flex; flex-direction: column; gap: 12px; padding: 20px; }
.pager { display: flex; align-items: center; gap: 12px; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

@media (max-width: 768px) {
  .stat4 { grid-template-columns: repeat(2, 1fr); }
  .stat4 .stat + .stat::before { display: none; }
  .hide-mobile { display: none; }
}
</style>
