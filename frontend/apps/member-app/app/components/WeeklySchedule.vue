<script setup lang="ts">
import { toLocalDateString } from '@gym-nexus/shared/utils'
import type { ClassSession } from '~/composables/useClasses'

const props = defineProps<{
  startDate?: string
  sessions: ClassSession[]
}>()

const emit = defineEmits<{
  (e: 'select-session', session: ClassSession): void
  (e: 'select-date', date: string): void
}>()

const { getDayName, isSessionFull, getAvailableSpots } = useClasses()
const { hasBookedSession } = useBookings()

// Generate dates for the week
const weekDates = computed(() => {
  const today = props.startDate ? new Date(`${props.startDate}T12:00:00`) : new Date()
  const dates: Array<{
    date: string
    dayOfWeek: number
    dayName: string
    dayNumber: number
    month: number
  }> = []

  for (let i = 0; i < 7; i++) {
    const date = new Date(today)
    date.setDate(today.getDate() + i)
    const dateStr = toLocalDateString(date) ?? ''
    dates.push({
      date: dateStr,
      dayOfWeek: date.getDay(),
      dayName: getDayName(date.getDay()),
      dayNumber: date.getDate(),
      month: date.getMonth() + 1,
    })
  }

  return dates
})

const selectedDate = ref(weekDates.value[0]?.date || '')

// Sessions for selected date
const sessionsForDate = computed(() => {
  return props.sessions
    .filter(s => s.session_date === selectedDate.value)
    .sort((a, b) => {
      const timeA = a.start_time || ''
      const timeB = b.start_time || ''
      return timeA.localeCompare(timeB)
    })
})

const sessionCountByDate = computed(() => {
  const counts = new Map<string, number>()
  for (const s of props.sessions) {
    counts.set(s.session_date, (counts.get(s.session_date) ?? 0) + 1)
  }
  return counts
})

// Get session count for a date
const getSessionCount = (date: string): number => {
  return sessionCountByDate.value.get(date) ?? 0
}

// Select a date
const selectDate = (date: string) => {
  selectedDate.value = date
  emit('select-date', date)
}

// Get class info
const getClassName = (session: ClassSession): string => {
  return session.class?.name || session.schedule?.class?.name || '課程'
}

const getStartTime = (session: ClassSession): string => {
  return session.start_time?.slice(0, 5) || ''
}

const getEndTime = (session: ClassSession): string => {
  return session.end_time?.slice(0, 5) || ''
}

const getInstructor = (session: ClassSession): string => {
  return session.instructor?.full_name || session.schedule?.class?.instructor?.full_name || ''
}

// Format month name
const monthName = computed(() => {
  const date = new Date(`${selectedDate.value}T12:00:00`)
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月`
})

const todayLabel = computed(() => {
  const today = new Date()
  return `今天 ${today.getMonth() + 1}/${today.getDate()}`
})

const selectedLabel = computed(() => {
  const d = weekDates.value.find(x => x.date === selectedDate.value)
  return d ? `${d.month} 月 ${d.dayNumber} 日 ${d.dayName}` : ''
})
</script>

<template>
  <div class="weekly-schedule">
    <div class="mh">
      <h2>{{ monthName }}</h2>
      <span class="badge badge-accent">{{ todayLabel }}</span>
    </div>

    <div class="days" role="group" aria-label="選擇日期">
      <button
        v-for="day in weekDates"
        :key="day.date"
        type="button"
        class="day"
        :class="{ 'day--empty': getSessionCount(day.date) === 0 }"
        :aria-pressed="selectedDate === day.date"
        @click="selectDate(day.date)"
      >
        <span class="w">{{ day.dayName }}</span>
        <span class="n">{{ day.dayNumber }}</span>
        <span class="c">{{ getSessionCount(day.date) > 0 ? `${getSessionCount(day.date)} 堂` : '' }}</span>
      </button>
    </div>

    <div class="section-header">
      <h2>{{ selectedLabel }}</h2>
      <span class="footnote">{{ sessionsForDate.length }} 堂課程</span>
    </div>

    <div v-if="sessionsForDate.length === 0" class="card no-sessions">
      <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
        <path d="M16 2v4M8 2v4M3 10h18" />
      </svg>
      <p>當天沒有排定課程</p>
    </div>

    <div v-else class="list">
      <button
        v-for="session in sessionsForDate"
        :key="session.id"
        type="button"
        class="list-row list-row--interactive sess"
        :class="{
          booked: hasBookedSession(session.id),
          cancelled: session.session_status === 'CANCELLED'
        }"
        @click="emit('select-session', session)"
      >
        <span class="tm">
          <b>{{ getStartTime(session) }}</b>
          <span>{{ getEndTime(session) }}</span>
        </span>
        <span class="list-row__main">
          <span class="nm">{{ getClassName(session) }}</span>
          <span v-if="session.class?.non_cancellable" class="in">報名後不可取消</span>
          <span v-if="session.branch" class="in">{{ session.branch.name }}</span>
          <span v-if="getInstructor(session)" class="in">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>
            {{ getInstructor(session) }}
          </span>
        </span>
        <span v-if="hasBookedSession(session.id)" class="badge badge--solid">已預約</span>
        <span v-else-if="session.session_status === 'CANCELLED'" class="badge">已取消</span>
        <span v-else-if="isSessionFull(session)" class="badge badge-warning badge--dot">額滿 · 可候補</span>
        <span v-else class="badge badge-success badge--dot">尚餘 {{ getAvailableSpots(session) }} 位</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.weekly-schedule { display: flex; flex-direction: column; }
.mh { display: flex; align-items: center; justify-content: space-between; margin: 20px 0 12px; }
.mh h2 { font-size: 22px; font-weight: 600; }
.days { display: grid; grid-template-columns: repeat(7, 1fr); gap: 6px; }
.day {
  display: flex; flex-direction: column; align-items: center; gap: 1px; min-height: 76px;
  padding: 10px 0 8px; border: 0; border-radius: 18px; background: var(--color-bg-primary);
  box-shadow: var(--shadow-xs); font: inherit; color: var(--color-text-primary); cursor: pointer;
}
.day .w { font-size: 12px; color: var(--color-text-secondary); font-weight: 500; }
.day .n { font-size: 20px; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.3; }
.day .c { font-size: 12px; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; min-height: 16px; }
/* quieter, still readable (text-secondary keeps >= 4.5:1) */
.day--empty { background: transparent; box-shadow: none; }
.day--empty:not([aria-pressed='true']) .n { font-weight: 500; color: var(--color-text-secondary); }
.day[aria-pressed='true'] { background: var(--color-accent-fill); box-shadow: var(--shadow-accent); color: #fff; }
.day[aria-pressed='true'] .w, .day[aria-pressed='true'] .c { color: rgba(255, 255, 255, 0.86); }
.section-header { display: flex; align-items: baseline; justify-content: space-between; margin: 24px 0 12px; }
.section-header h2 { font-size: 20px; font-weight: 600; }
.no-sessions { display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 40px 24px; color: var(--color-text-secondary); }
.no-sessions p { margin: 0; font-size: 15px; }
.sess {
  --divider-inset: 88px; width: 100%; min-height: 76px; padding: 12px 16px; gap: 14px;
  border: 0; background: none; text-align: left; font: inherit; color: inherit;
}
.sess .tm { width: 52px; flex: none; display: flex; flex-direction: column; align-items: flex-start; }
.sess .tm b { font-size: 17px; line-height: 1.2; font-weight: 700; font-variant-numeric: tabular-nums; }
.sess .tm span { font-size: 13px; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.sess .list-row__main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.sess .nm { font-size: 16px; font-weight: 600; line-height: 1.3; }
.sess .in { display: flex; align-items: center; gap: 6px; margin-top: 2px; font-size: 14px; color: var(--color-text-secondary); }
.sess.booked { background: var(--color-accent-light); }
.sess.cancelled .nm { text-decoration: line-through; color: var(--color-text-secondary); }
.badge--solid { background: var(--color-accent-fill); color: #fff; }
.sess .badge { height: 26px; padding: 0 11px; font-size: 13px; white-space: nowrap; }
</style>
