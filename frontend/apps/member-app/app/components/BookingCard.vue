<script lang="ts">
const bookingWeekdayFormatter = new Intl.DateTimeFormat('zh-TW', { weekday: 'short', timeZone: 'Asia/Taipei' })
</script>

<script setup lang="ts">
import PtInviteLink from './PtInviteLink.vue'
import type { Booking } from '~/composables/useBookings'

const props = defineProps<{
  booking: Booking
  upcoming?: boolean
  now?: number
}>()

const emit = defineEmits<{
  (e: 'cancel'): void
  (e: 'details'): void
  (e: 'review'): void
}>()

const { getStatusLabel, getStatusColor, canCancel, formatBookingDate } = useBookings()

const className = computed(() =>
  props.booking.class_name ||
  props.booking.session?.schedule?.class?.name ||
  '課程'
)

const sessionDate = computed(() =>
  props.booking.session_date ||
  props.booking.session?.session_date ||
  ''
)

const startTime = computed(() =>
  props.booking.start_time ||
  props.booking.session?.schedule?.start_time?.slice(0, 5) ||
  ''
)

const endTime = computed(() =>
  props.booking.end_time ||
  props.booking.session?.schedule?.end_time?.slice(0, 5) ||
  ''
)

const instructor = computed(() =>
  props.booking.instructor_name ||
  props.booking.session?.instructor?.full_name ||
  props.booking.session?.schedule?.class?.instructor?.full_name ||
  ''
)

const room = computed(() =>
  props.booking.room ||
  props.booking.session?.schedule?.room ||
  ''
)

const formattedDate = computed(() => formatBookingDate(sessionDate.value))

const showCancel = computed(() => canCancel(props.booking, props.now))

const canInvite = computed(() => {
  const b = props.booking
  return props.upcoming && b.kind === 'pt' && b.booking_status === 'CONFIRMED'
    && b.group_count != null && b.group_size != null && b.group_count < b.group_size
    && (props.now ?? Date.now()) < Date.parse(sessionDate.value + 'T' + startTime.value + '+08:00')
})

const isWaitlisted = computed(() => props.booking.booking_status === 'WAITLISTED')
const waitlistPosition = computed(() => props.booking.waitlist_position || 0)

// Check if review button should be shown (ATTENDED status, within 7 days)
const canShowReview = computed(() => {
  if (props.booking.kind === 'pt' || props.booking.booking_status !== 'ATTENDED') return false

  const sessionDateValue = sessionDate.value
  if (!sessionDateValue) return false

  const sessionDateTime = new Date(sessionDateValue)
  const now = new Date()
  const diffMs = now.getTime() - sessionDateTime.getTime()
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))

  return diffDays >= 0 && diffDays <= 7
})

const hasReview = computed(() => props.booking.has_review || false)

const waitlistTotal = computed(() => props.booking.waitlist_total ?? 0)

const dateParts = computed(() => {
  const d = new Date(`${sessionDate.value.slice(0, 10)}T00:00:00+08:00`)
  if (Number.isNaN(d.getTime())) return null
  return {
    month: `${Number(sessionDate.value.slice(5, 7))}月`,
    day: Number(sessionDate.value.slice(8, 10)),
    weekday: bookingWeekdayFormatter.format(d)
  }
})

const badgeClass = computed(() => ({
  success: 'badge-success',
  warning: 'badge-warning',
  error: 'badge-error',
  primary: 'badge-accent',
  muted: ''
}[getStatusColor(props.booking.booking_status)] ?? ''))
</script>

<template>
  <article
    class="card bk"
    :class="{ past: !upcoming, cancelled: booking.booking_status === 'CANCELLED', nofoot: !upcoming && !canShowReview }"
  >
    <div
      class="bk__row"
      role="button"
      tabindex="0"
      :aria-label="`${className}，${booking.branch_name ? booking.branch_name + '，' : ''}${formattedDate} ${startTime} 至 ${endTime}，狀態：${getStatusLabel(booking.booking_status)}`"
      @click="emit('details')"
      @keydown.enter="emit('details')"
      @keydown.space.prevent="emit('details')"
    >
      <div v-if="dateParts" class="cal" :class="{ 'cal--gray': !upcoming }" aria-hidden="true">
        <small>{{ dateParts.month }}</small>
        <b>{{ dateParts.day }}</b>
        <i>{{ dateParts.weekday }}</i>
      </div>

      <div class="bk__main">
        <div class="bk__top">
          <h3 class="bk__name">{{ booking.kind === 'pt' ? className : '團課 · ' + className }}</h3>
          <span class="badge badge--dot" :class="badgeClass" role="status">
            {{ getStatusLabel(booking.booking_status) }}
            <template v-if="isWaitlisted && waitlistPosition"> #{{ waitlistPosition }}</template>
          </span>
        </div>
        <div class="bk__time">{{ startTime }} – {{ endTime }}</div>

        <div class="bk__meta">
          <span v-if="instructor">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>
            <span class="sr-only">教練：</span>{{ instructor }}
          </span>
          <span v-if="booking.branch_name"><span class="sr-only">上課分店：</span>{{ booking.branch_name }}</span>
          <span v-if="booking.group_id">目前 {{ booking.group_count }}／{{ booking.group_size }} 人</span>
          <span v-if="room">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><path d="M9 22V12h6v10" /></svg>
            <span class="sr-only">教室：</span>{{ room }}
          </span>
        </div>

        <p v-if="upcoming && !showCancel" class="wl">{{ booking.non_cancellable ? '此課程報名後不可取消。' : booking.cancel_before_hours ? `本館須於課前 ${booking.cancel_before_hours} 小時取消正式預約。` : '已超過可取消的時間。' }}</p>
        <p v-if="isWaitlisted && waitlistPosition" class="wl" data-testid="waitlist-position">
          候補第 {{ waitlistPosition }} 位<template v-if="waitlistTotal >= waitlistPosition">，共 {{ waitlistTotal }} 人候補</template>
        </p>
      </div>
    </div>

    <PtInviteLink v-if="canInvite && booking.group_id" :group-id="booking.group_id" sender />

    <div v-if="upcoming || canShowReview" class="bk__foot">
      <button
        v-if="upcoming"
        :disabled="!showCancel"
        type="button"
        class="btn btn-tinted-gray"
        :aria-label="`取消 ${className} 預約`"
        @click.stop="emit('cancel')"
        @keydown.enter.stop="emit('cancel')"
      >
        取消預約
      </button>
      <button
        v-if="canShowReview"
        type="button"
        class="btn btn-secondary"
        :aria-label="`${hasReview ? '查看' : '撰寫'} ${className} 評價`"
        @click.stop="emit('review')"
        @keydown.enter.stop="emit('review')"
      >
        {{ hasReview ? '查看評價' : '評價' }}
      </button>
    </div>
  </article>
</template>

<style scoped>
.sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
}
.bk { padding: 16px 16px 0; overflow: hidden; }
.bk__row:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
.bk.nofoot { padding-bottom: 16px; }
.bk__row { cursor: pointer; display: flex; gap: 14px; align-items: flex-start; }
.cal {
  width: 56px; height: 64px; border-radius: 16px; display: flex; flex-direction: column;
  align-items: center; justify-content: center; flex: none;
  background: var(--pastel-sky); color: var(--pastel-sky-ink);
}
.cal--gray { background: var(--color-bg-tertiary); color: var(--color-text-secondary); }
.cal small { font-size: 12px; font-weight: 600; line-height: 1; }
.cal b { font-size: 24px; font-weight: 700; line-height: 1.15; font-variant-numeric: tabular-nums; }
.cal i { font-style: normal; font-size: 11px; line-height: 1; font-weight: 600; }
.bk__main { flex: 1; min-width: 0; }
.bk__top { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.bk__name { font-size: 17px; font-weight: 600; line-height: 1.3; }
.bk__time { font-size: 15px; color: var(--color-text-primary); font-variant-numeric: tabular-nums; margin-top: 2px; }
.bk__meta { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-top: 8px; font-size: 14px; color: var(--color-text-secondary); }
.bk__meta > span { display: inline-flex; align-items: center; gap: 5px; }
.bk__foot {
  display: flex; justify-content: flex-end; gap: 8px; margin: 14px -16px 0;
  padding: 8px 12px; border-top: 1px solid var(--color-divider);
}
.bk__foot .btn { height: 44px; padding: 0 18px; }
.bk.cancelled .bk__name { text-decoration: line-through; color: var(--color-text-secondary); }
.wl { margin: 8px 0 0; font-size: 13px; color: var(--color-warning-ink); font-weight: 600; }
</style>
