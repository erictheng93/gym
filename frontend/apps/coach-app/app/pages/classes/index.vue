<template>
  <div class="page--mobile">
    <header class="lt rise">
      <div>
        <h1>課程管理</h1>
        <p>{{ getDateLabel() }}</p>
      </div>
    </header>

    <div class="dates rise" style="--i: 1">
      <button
        v-for="day in weekDays"
        :key="day.date"
        class="dt"
        :class="{ on: day.date === selectedDate }"
        :aria-pressed="day.date === selectedDate"
        @click="selectDate(day.date)"
      >
        <span>{{ day.weekday }}</span>
        <b>{{ day.day }}</b>
        <i v-if="day.isToday" />
      </button>
    </div>

    <div class="chips rise" style="--i: 2">
      <button
        v-for="status in statusOptions"
        :key="status.value"
        class="chip"
        :aria-pressed="selectedStatus === status.value"
        @click="setStatusFilter(status.value)"
      >
        <i v-if="status.dot" :class="status.dot" />
        {{ status.label }}
      </button>
    </div>

    <div v-if="loading" class="state-box">
      <div class="apple-spinner" />
      <p>載入課程中...</p>
    </div>

    <div v-else-if="classes.length === 0" class="empty-state">
      <div class="empty-state__art">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
        </svg>
      </div>
      <h3 class="empty-state__title">沒有找到課程</h3>
      <p class="empty-state__desc">這天沒有排定的課程</p>
    </div>

    <div v-else class="list rise" style="--i: 3; margin-top: 8px">
      <div
        v-for="classItem in classes"
        :key="classItem.id"
        class="list-row list-row--interactive"
        @click="goToClass(classItem.id)"
      >
        <span class="tb" :class="getTimeBlockClass(classItem.status)">
          <b>{{ formatTime(classItem.scheduled_at) }}</b>
          <small>{{ classItem.duration_minutes }} 分</small>
        </span>
        <span class="list-row__main">
          <span class="list-row__title">{{ classItem.class_name }}</span>
          <span class="list-row__sub ellipsis">{{ classItem.bookings.map(b => b.member_name).join('、') || '尚無學員' }}</span>
        </span>
        <span class="badge badge--dot" :class="getStatusBadgeClass(classItem.status)">
          {{ getStatusText(classItem.status) }}
        </span>
        <svg class="list-row__chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6" /></svg>
      </div>
    </div>

    <button v-if="classes.length > 0 && classes.length < total" class="loadmore" :disabled="loading" @click="loadMore">
      載入更多
      <span>{{ classes.length }} / {{ total }}</span>
    </button>
  </div>
</template>

<script lang="ts">
const weekdayFormatter = new Intl.DateTimeFormat('zh-TW', { weekday: 'short' })
const dateLabelFormatter = new Intl.DateTimeFormat('zh-TW', {
  month: 'long',
  day: 'numeric',
  weekday: 'long',
})
const timeFormatter = new Intl.DateTimeFormat('zh-TW', {
  hour: '2-digit',
  minute: '2-digit',
})

const STATUS_OPTIONS = [
  { value: '', label: '全部', dot: null },
  { value: 'SCHEDULED', label: '待上課', dot: 'dot-accent' },
  { value: 'COMPLETED', label: '已完成', dot: 'dot-success' },
  { value: 'CANCELLED', label: '已取消', dot: 'dot-gray' },
]

const TIME_BLOCK_CLASSES: Record<string, string> = {
  SCHEDULED: 'tone-sky',
  COMPLETED: 'tone-mint',
  CANCELLED: 'tone-gray',
  COACH_CANCELLED: 'tone-gray',
  NO_SHOW: 'tone-rose',
}

const STATUS_BADGE_CLASSES: Record<string, string> = {
  SCHEDULED: 'badge-accent',
  COMPLETED: 'badge-success',
  CANCELLED: 'badge-gray',
  COACH_CANCELLED: 'badge-gray',
  NO_SHOW: 'badge-error',
}

const STATUS_TEXTS: Record<string, string> = {
  SCHEDULED: '待上課',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
  COACH_CANCELLED: '教練取消',
  NO_SHOW: '未到',
}
</script>

<script setup lang="ts">
import { toLocalDateString } from '@gym-nexus/shared/utils'
definePageMeta({
  middleware: 'auth',
})

const router = useRouter()
const { classes, loading, total, fetchClasses } = useCoachClasses()

const selectedDate = ref(toLocalDateString())
const selectedStatus = ref('')
const offset = ref(0)
const limit = 20

// Generate week days for date strip

const weekDays = computed(() => {
  const today = new Date()
  const days = []

  // Start from 3 days ago
  for (let i = -3; i <= 3; i++) {
    const date = new Date(today)
    date.setDate(today.getDate() + i)
    const dateStr = toLocalDateString(date) ?? ''

    days.push({
      date: dateStr,
      day: date.getDate(),
      weekday: weekdayFormatter.format(date).replace('週', ''),
      isToday: i === 0,
    })
  }

  return days
})

const statusOptions = STATUS_OPTIONS

const getDateLabel = () => {
  if (!selectedDate.value) return ''
  const date = new Date(selectedDate.value)
  const today = toLocalDateString()

  if (selectedDate.value === today) {
    return '今日課程'
  }

  return dateLabelFormatter.format(date)
}

const selectDate = (date: string) => {
  selectedDate.value = date
  offset.value = 0
  loadClasses()
}

const setStatusFilter = (status: string) => {
  selectedStatus.value = status
  offset.value = 0
  loadClasses()
}

const loadClasses = async () => {
  await fetchClasses({
    date: selectedDate.value || undefined,
    status: selectedStatus.value || undefined,
    limit,
    offset: offset.value,
  })
}

const loadMore = async () => {
  offset.value = classes.value.length
  await fetchClasses({
    date: selectedDate.value || undefined,
    status: selectedStatus.value || undefined,
    limit,
    offset: offset.value,
  })
}

const formatTime = (dateStr: string) => {
  return timeFormatter.format(new Date(dateStr))
}

const getTimeBlockClass = (status: string) => {
  return TIME_BLOCK_CLASSES[status] || 'tone-gray'
}

const getStatusBadgeClass = (status: string) => {
  return STATUS_BADGE_CLASSES[status] || 'badge-gray'
}

const getStatusText = (status: string) => {
  return STATUS_TEXTS[status] || status
}

const goToClass = (id: string) => {
  router.push(`/classes/${id}`)
}

onMounted(() => {
  loadClasses()
})
</script>

<style scoped>
.lt { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; padding: 12px 0 18px; }
.lt h1 { font-size: var(--fs-large-title); line-height: 1.15; font-weight: 700; letter-spacing: -0.01em; }
.lt p { margin-top: 4px; font-size: var(--fs-body); color: var(--color-text-secondary); }

.dates { display: grid; grid-template-columns: repeat(7, 1fr); gap: 6px; margin-bottom: 18px; }
.dt { position: relative; height: 68px; border: 0; border-radius: 16px; background: var(--color-bg-primary); box-shadow: var(--shadow-xs); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; font-family: inherit; cursor: pointer; transition: transform var(--duration-fast); }
.dt:active { transform: scale(0.95); }
.dt span { font-size: 12px; font-weight: 500; color: var(--color-text-secondary); }
.dt b { font-size: 19px; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--color-text-primary); }
.dt.on { background: var(--color-accent); box-shadow: var(--shadow-accent); }
.dt.on span, .dt.on b { color: #fff; }
.dt i { position: absolute; bottom: 7px; width: 4px; height: 4px; border-radius: 50%; background: var(--color-accent); }
.dt.on i { background: #fff; }

.chips { margin: 0 -20px; padding: 2px 20px 6px; gap: 6px; }
.chip { height: 44px; padding: 0 15px; font-size: var(--fs-callout); }
.chip i { width: 8px; height: 8px; border-radius: 50%; }
.dot-accent { background: var(--color-accent); }
.dot-success { background: var(--color-success); }
.dot-gray { background: var(--color-text-tertiary); }

.state-box { display: flex; flex-direction: column; align-items: center; padding: 80px 20px; color: var(--color-text-secondary); }
.state-box p { margin-top: 16px; }

.list .list-row { min-height: 84px; padding: 12px 16px; gap: 14px; --divider-inset: 90px; }
.list-row__title { font-size: 16px; font-weight: 600; }
.ellipsis { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tb { width: 60px; height: 60px; border-radius: 16px; flex-shrink: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; }
.tb b { font-size: 17px; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.2; }
.tb small { font-size: 12px; font-weight: 500; }
.tone-sky { background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.tone-mint { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.tone-rose { background: var(--pastel-rose, linear-gradient(180deg, #ffd6d2 0%, #ffecea 100%)); color: #92403a; }
.tone-gray { background: var(--pastel-gray, linear-gradient(180deg, #e6e6eb 0%, #f2f2f6 100%)); color: #5f5f66; }

.loadmore { display: flex; align-items: center; justify-content: center; gap: 10px; width: 100%; height: 52px; margin-top: 16px; border: 0; border-radius: var(--radius-full); background: var(--color-bg-primary); box-shadow: var(--shadow-sm); font: 600 15px/1 var(--font-body); color: var(--color-accent); cursor: pointer; }
.loadmore span { font-weight: 500; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
</style>
