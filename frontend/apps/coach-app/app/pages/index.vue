<template>
  <div class="page--mobile home">
    <header class="lt rise">
      <div>
        <p class="eyebrow">{{ branchName }} · {{ formatDate(new Date()) }}</p>
        <h1>{{ greeting }}，{{ displayName }}</h1>
      </div>
      <span class="avatar avatar--lavender">{{ getInitials(displayName) }}</span>
    </header>

    <div class="home-grid">
      <div class="col col--side">
        <section class="card punch rise" style="--i: 1">
          <div class="punch__row">
            <div>
              <span class="stat__label">今日打卡</span>
              <p class="punch__state">{{ punchState }}</p>
            </div>
            <button v-if="punchStatus === 'failed'" type="button" class="btn btn-secondary" @click="loadPunch">重試</button>
            <button v-else class="btn btn-primary" :disabled="punching || !isOnline || punchStatus !== 'ready'" @click="punch">{{ isOpen ? '下班打卡' : '上班打卡' }}{{ punching ? '中…' : '' }}</button>
          </div>
          <p v-if="!isOnline" class="text-footnote text-secondary">目前離線，無法打卡，請改用<NuxtLink to="/account/makeup">補打卡申請</NuxtLink></p>
        </section>
        <div class="tiles tiles--side">
          <div class="card tile rise" style="--i: 2">
            <div class="stat">
              <span class="stat__label">
                <span class="stat__icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg></span>今日課程
              </span>
              <span class="stat__value">{{ todayClassCount }}<small>堂</small></span>
            </div>
          </div>
          <div class="card tile rise" style="--i: 3">
            <div class="stat">
              <span class="stat__label">
                <span class="stat__icon" style="background: var(--color-success-light); color: var(--color-success-ink)"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" /></svg></span>指派學員
              </span>
              <span class="stat__value">{{ studentCount }}<small>人</small></span>
            </div>
          </div>
        </div>
      </div>
      <div class="col col--main">
        <section v-if="nextClass" class="card--ink next rise" style="--i: 1">
          <div class="next__top">
            <span class="stat__label">下一堂</span>
            <span v-if="minutesUntilNext !== null" class="live">{{ startsIn }}後開始</span>
          </div>
          <div>
            <span class="display-number">{{ formatTime(nextClass.scheduled_at) }}</span>
          </div>
          <div>
            <p class="next__name">{{ nextClass.class_name }}</p>
            <p class="next__who">{{ nextClass.students }} · {{ nextClass.duration_minutes }} 分鐘</p>
          </div>
          <div class="next__foot">
            <div class="next__prog">
              <div class="caption"><span>今日進度</span><span class="num">{{ completedCount }} / {{ todayClasses.length }} 堂</span></div>
              <div class="progress"><span :style="{ width: `${progressPct}%` }"></span></div>
            </div>
            <NuxtLink :to="nextClass.path" class="btn btn-white btn-xl">查看課程<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6" /></svg></NuxtLink>
          </div>
        </section>
        <div class="today-col">
          <div class="sec rise" style="--i: 4">
            <h2>今日課程</h2>
            <NuxtLink to="/schedule">查看全部<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6" /></svg></NuxtLink>
          </div>

          <p v-if="loadError" role="alert">{{ loadError }}載入失敗。<button class="btn btn-secondary" @click="fetchTodayClasses">重試</button></p>
          <div v-if="loading" class="empty-state">
            <div class="spin" aria-hidden="true"></div>
            <p class="text-secondary">載入課程中...</p>
          </div>

          <div v-else-if="!loadError && todayClasses.length === 0" class="empty-state today-empty">
            <h3>今天沒有排定的課程</h3>
            <p class="text-secondary">享受您的休息時間，或查看明天的安排</p>
            <div class="today-empty__actions">
              <NuxtLink to="/schedule" class="btn btn-secondary">查看本週行事曆</NuxtLink>
              <NuxtLink to="/availability" class="btn btn-secondary">設定可預約時段</NuxtLink>
            </div>
          </div>

          <div v-else class="list today rise" style="--i: 5">
            <div
              v-for="classItem in todayClasses"
              :key="classItem.id"
              class="list-row list-row--interactive"
              :class="{ done: classItem.status !== 'SCHEDULED', now: classItem.id === nextClass?.id }"
              role="button"
              tabindex="0"
              @click="router.push(classItem.path)"
              @keydown.enter="router.push(classItem.path)"
            >
              <div class="t">
                <b>{{ formatTime(classItem.scheduled_at) }}</b>
                <span>{{ classItem.duration_minutes }} 分</span>
              </div>
              <div class="list-row__main">
                <div class="list-row__title">{{ classItem.class_name }}</div>
                <span class="list-row__sub">{{ classItem.students }}</span>
              </div>
              <span class="badge badge--dot" :class="getStatusClass(classItem.status)">{{ getStatusText(classItem.status) }}</span>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6" /></svg>
            </div>
          </div>
        </div>
      </div>
      <div class="quick-col">
        <section v-if="attention.length" class="attn rise" style="--i: 6" aria-labelledby="attn-h">
          <div class="sec"><h2 id="attn-h">需要關注的學員</h2><NuxtLink to="/students">全部學員</NuxtLink></div>
          <div class="list">
            <NuxtLink v-for="s in attention" :key="s.id" :to="`/students/${s.id}`" class="list-row list-row--interactive">
              <span class="avatar" aria-hidden="true">{{ getInitials(s.full_name) }}</span>
              <span class="list-row__main"><span class="list-row__title">{{ s.full_name }}</span><span class="list-row__sub">{{ s.reason }}</span></span>
              <svg class="list-row__chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6" /></svg>
            </NuxtLink>
          </div>
        </section>
        <div class="sec quick-h rise" style="--i: 6"><h2>快速操作</h2></div>
        <div class="quick rise" style="--i: 7">
          <NuxtLink to="/students" class="qa tone-sky">
            <i><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" /></svg></i>
            <div><b>學員管理</b><span>查看與管理指派學員</span></div>
          </NuxtLink>
          <NuxtLink to="/lessons" class="qa tone-mint">
            <i><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg></i>
            <div><b>教案管理</b><span>建立與管理訓練教案</span></div>
          </NuxtLink>
          <NuxtLink to="/schedule" class="qa tone-lav">
            <i><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg></i>
            <div><b>週行事曆</b><span>查看本週課程排程</span></div>
          </NuxtLink>
          <NuxtLink to="/library" class="qa tone-peach">
            <i><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" /></svg></i>
            <div><b>教學資源庫</b><span>動作示範與影片庫</span></div>
          </NuxtLink>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
const dateFormatter = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  weekday: 'long',
})

const timeFormatter = new Intl.DateTimeFormat('zh-TW', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

const COACH_CLASS_STATUS_CLASSES: Record<string, string> = {
  SCHEDULED: 'badge-accent',
  COMPLETED: 'badge-success',
  CANCELLED: 'badge-error',
}

const COACH_CLASS_STATUS_TEXTS: Record<string, string> = {
  SCHEDULED: '待上課',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
  NO_SHOW: '未到',
}
</script>

<script setup lang="ts">
import { useCoachDay } from '../composables/useCoachClasses'
import { useCoachAttendance } from '~/composables/useCoachAttendance'
import { toLocalDateString } from '@gym-nexus/shared/utils'
import { studentsNeedingAttention } from '~/utils/studentAttention'

definePageMeta({
  middleware: 'auth',
})

const router = useRouter()
const { displayName, branchName, studentCount } = useCoachAuth()
const toast = useToast()
const { isOnline } = useOfflineSync()
const attendance = useCoachAttendance()
const punching = ref(false)
// Without today's record, "not clocked in" would be a guess.
const punchStatus = ref<'loading' | 'ready' | 'failed'>('loading')
const loadPunch = async () => {
  punchStatus.value = 'loading'
  try {
    await attendance.load()
    punchStatus.value = 'ready'
  } catch {
    punchStatus.value = 'failed'
  }
}
const isOpen = computed(() => !!attendance.record.value && !attendance.record.value.checkOut)
const punchState = computed(() => {
  if (punchStatus.value !== 'ready') return punchStatus.value === 'failed' ? '無法取得打卡狀態' : '讀取中…'
  const record = attendance.record.value
  if (!record) return '尚未上班'
  if (!record.checkOut) return `${formatTime(record.checkIn ?? '')} 上班`
  return `今日工時 ${Number(record.workHours ?? 0)} 小時`
})
const punch = async () => {
  if (punching.value) return
  punching.value = true
  try {
    await (isOpen.value ? attendance.clockOut() : attendance.clockIn())
    toast.success(isOpen.value ? '已打卡上班' : '已打卡下班')
  } catch (error) {
    toast.error((error as { data?: { error?: string } }).data?.error || '打卡失敗，請稍後再試')
  } finally {
    punching.value = false
  }
}

// Students whose pack or membership is about to run out
const { students, fetchStudents } = useStudents()
const attention = computed(() => studentsNeedingAttention(students.value, toLocalDateString()).slice(0, 5))

const { sessions: todayClasses, loading, loadDay, loadError } = useCoachDay()
const fetchTodayClasses = () => loadDay(toLocalDateString())
const todayClassCount = computed(() => todayClasses.value.filter(c => c.status === 'SCHEDULED').length)

// Greeting based on time
const greeting = computed(() => {
  const hour = new Date().getHours()
  if (hour < 12) return '早安'
  if (hour < 18) return '午安'
  return '晚安'
})

// Next upcoming class (derived from already-loaded sessions)
const nextClass = computed(() => {
  const scheduled = todayClasses.value.filter(c => c.status === 'SCHEDULED')
  const now = Date.now()
  return scheduled.find(c => new Date(c.scheduled_at).getTime() + c.duration_minutes * 60_000 > now) ?? null
})
const minutesUntilNext = computed(() => {
  if (!nextClass.value) return null
  const diff = Math.round((new Date(nextClass.value.scheduled_at).getTime() - Date.now()) / 60000)
  return diff > 0 ? diff : null
})
const startsIn = computed(() => {
  const m = minutesUntilNext.value ?? 0
  return m < 60 ? `${m} 分鐘` : `${Math.floor(m / 60)} 小時${m % 60 ? ` ${m % 60} 分` : ''}`
})
const completedCount = computed(() => todayClasses.value.filter(c => c.status === 'COMPLETED').length)
const progressPct = computed(() => todayClasses.value.length ? Math.round((completedCount.value / todayClasses.value.length) * 100) : 0)

// Helper functions
const getInitials = (name: string) => {
  if (!name) return '?'
  const parts = name.trim().split(' ')
  if (parts.length === 1) {
    return (parts[0] ?? '').charAt(0).toUpperCase()
  }
  return ((parts[0] ?? '').charAt(0) + (parts[parts.length - 1] ?? '').charAt(0)).toUpperCase()
}

const formatDate = (date: Date) => {
  return dateFormatter.format(date)
}

const formatTime = (dateStr: string) => {
  if (!dateStr) return '-'
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return '-'
  return timeFormatter.format(d)
}

const getStatusClass = (status: string) => {
  return COACH_CLASS_STATUS_CLASSES[status] || 'badge-info'
}

const getStatusText = (status: string) => {
  return COACH_CLASS_STATUS_TEXTS[status] || status
}

onMounted(() => {
  fetchTodayClasses()
  loadPunch()
  fetchStudents({ limit: 100 }, true).catch(() => {})
})
</script>
<style scoped>
.lt { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; padding: 12px 0 18px; }
.lt h1 { margin-top: 6px; font-size: var(--fs-large-title); line-height: 1.15; font-weight: 700; letter-spacing: -0.01em; }
.lt .avatar { width: 48px; height: 48px; font-size: 18px; }
.btn-white { background: #fff; color: #1c1c1e; } /* on the ink card, white in both themes */
.next { display: flex; flex-direction: column; gap: 18px; padding: 22px; }
.next__top { display: flex; align-items: center; justify-content: space-between; }
.live { display: inline-flex; align-items: center; height: 26px; padding: 0 11px; border-radius: var(--radius-full); background: rgba(255, 255, 255, 0.14); font-size: 12px; font-weight: 600; color: #fff; }
.next .display-number { font-size: 72px; }
.next__name { font-size: 22px; font-weight: 700; line-height: 1.25; }
.next__who { margin-top: 4px; font-size: 15px; color: rgba(245, 245, 247, 0.72); }
.next__foot { display: flex; align-items: center; gap: 14px; }
.next__prog { flex: 1; }
.next__prog .caption { display: flex; justify-content: space-between; margin-bottom: 8px; }
.next__prog .progress { background: rgba(255, 255, 255, 0.16); }
.punch { padding: 18px 20px; margin-bottom: 12px; }
.punch__row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.punch__state { margin-top: 4px; font-size: 20px; font-weight: 700; }
.punch .text-footnote { margin-top: 10px; }
.tiles { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 12px; }
.tile { padding: 18px 20px; }
.tile .stat__value { font-size: 40px; line-height: 1; }
.today .list-row { position: relative; min-height: 76px; padding: 12px 16px 12px 0; gap: 0; }
.today .t { width: 84px; flex-shrink: 0; text-align: center; font-variant-numeric: tabular-nums; }
.today .t b { display: block; font-size: 19px; font-weight: 700; line-height: 1.2; }
.today .t span { font-size: 12px; color: var(--color-text-secondary); }
.today .list-row__main { padding-right: 10px; min-width: 0; }
.today .list-row__sub { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.today .done .t b, .today .done .list-row__title { color: var(--color-text-secondary); font-weight: 500; }
.today .now::after { content: ''; position: absolute; left: 0; top: 14px; bottom: 14px; width: 4px; border-radius: 0 4px 4px 0; background: var(--color-accent-fill); }
.today .now { background: var(--color-accent-light); }
.quick { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.qa { min-height: 112px; padding: 16px; border-radius: var(--radius-xl); display: flex; flex-direction: column; justify-content: space-between; text-decoration: none; box-shadow: var(--shadow-sm); transition: transform var(--duration-fast) var(--ease-out); }
.qa:active { transform: scale(0.98); }
.qa i { width: 44px; height: 44px; border-radius: 14px; display: grid; place-items: center; background: rgba(255, 255, 255, 0.72); }
.qa b { display: block; font-size: 16px; font-weight: 700; color: var(--color-text-primary); }
.qa span { font-size: 13px; font-weight: 500; color: inherit; }
.qa i { color: inherit; }
.dark .qa i { background: rgba(255, 255, 255, 0.12); }
.col { display: contents; }
.punch { order: 1; }
.next { order: 2; }
.tiles { order: 3; }
.today-col { order: 4; }
.quick-col { order: 5; }
.home-grid { display: flex; flex-direction: column; }
.today-empty { padding: 40px 20px; }
.today-empty__actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; margin-top: 20px; }
.attn .list-row { text-decoration: none; color: inherit; }
.attn .list-row__main { display: flex; flex-direction: column; gap: 2px; }
.attn .avatar { width: 40px; height: 40px; font-size: 16px; flex: none; }
@media (min-width: 768px) {
  .quick, .quick-h { display: none; } /* the sidebar already carries these links */
}
@media (min-width: 1024px) {
  .page--mobile.home { max-width: 1120px; }
  .lt { padding: 26px 0 20px; }
  .home-grid { display: grid; grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); grid-template-rows: auto 1fr; gap: 16px; align-items: start; }
  .col { display: flex; flex-direction: column; gap: 16px; }
  .col > * { margin: 0; order: 0; }
  /* DOM follows the phone order (clock-in, classes, shortcuts); the grid only moves the columns */
  .col--main { grid-column: 1; grid-row: 1 / span 2; }
  .col--side, .quick-col { grid-column: 2; }
  .today-col .sec { margin-bottom: 12px; }
  .today-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 300px; border-radius: var(--radius-2xl); background: var(--color-bg-primary); box-shadow: var(--shadow-sm); }
  .tiles { margin-top: 0; gap: 16px; }
  .attn .sec { margin-top: 8px; }
  .qa { min-height: 64px; flex-direction: row; align-items: center; justify-content: flex-start; gap: 14px; padding: 12px 16px; }
  .qa i { flex-shrink: 0; }
}
</style>
