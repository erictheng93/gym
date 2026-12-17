<script setup lang="ts">
import { formatNumber } from '@gym-nexus/shared/utils'
/**
 * Fitness Dashboard Page
 * Overview of goals, measurements, and workouts
 */

import { useSessionFetch } from '../../composables/useSessionFetch'

definePageMeta({
  middleware: 'auth',
})

const router = useRouter()
const sessionFetch = useSessionFetch()
const apiUrl = useRuntimeConfig().public.apiBaseUrl
const { getAuthHeader } = useMemberAuth()
const { activeGoals, fetchGoals, isLoading: goalsLoading } = useGoals()
const { latestMeasurement, fetchLatestMeasurement, stats, fetchStats, isLoading: measurementsLoading } = useMeasurements()
const { stats: workoutStats, fetchStats: fetchWorkoutStats, hasWorkoutToday, isLoading: workoutsLoading } = useWorkouts()

// Weekly target (contract §9). Falls back to the defaults if the endpoint is unavailable.
interface WeeklyTarget {
  targetDays?: number
  targetMinutes?: number
  week?: { actualDays?: number; actualMinutes?: number }
}
const weeklyTarget = ref<WeeklyTarget | null>(null)
const fetchWeeklyTarget = async () => {
  try {
    const res = await sessionFetch<{ data: WeeklyTarget }>(`${apiUrl}/api/member/fitness/weekly-target`, {
      headers: getAuthHeader(),
    })
    weeklyTarget.value = res.data
  } catch {
    weeklyTarget.value = null
  }
}

// Load data on mount
onMounted(async () => {
  await Promise.all([
    fetchWeeklyTarget(),
    fetchGoals({ status: 'IN_PROGRESS', limit: 3 }),
    fetchLatestMeasurement(),
    fetchStats('30'),
    fetchWorkoutStats('week'),
  ])
})

const isLoading = computed(() => goalsLoading.value || measurementsLoading.value || workoutsLoading.value)
const displayedActiveGoals = computed(() => activeGoals.value.slice(0, 2))

const targetDays = computed(() => weeklyTarget.value?.targetDays || 3)
const targetMinutes = computed(() => weeklyTarget.value?.targetMinutes || 150)
const actualDays = computed(() => weeklyTarget.value?.week?.actualDays ?? workoutStats.value?.workout_days ?? 0)
const actualMinutes = computed(() => weeklyTarget.value?.week?.actualMinutes ?? workoutStats.value?.total_duration ?? 0)

const RINGS = [
  { r: 62, color: 'var(--color-accent)' },
  { r: 46, color: 'var(--color-success)' },
  { r: 30, color: 'var(--color-warning)' },
]
const rings = computed(() => {
  const ratios = [
    actualDays.value / targetDays.value,
    actualMinutes.value / targetMinutes.value,
    hasWorkoutToday.value ? 1 : 0,
  ]
  return RINGS.map((ring, i) => {
    const len = 2 * Math.PI * ring.r
    return { ...ring, len, offset: len * (1 - Math.min(1, Math.max(0, ratios[i] ?? 0))) }
  })
})

const todayLabel = new Intl.DateTimeFormat('zh-TW', { month: 'long', day: 'numeric', weekday: 'short' }).format(new Date())
</script>

<template>
  <main class="page--mobile">
    <div class="nav-row">
      <NuxtLink to="/profile" class="nav-btn" aria-label="返回">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="15 18 9 12 15 6" />
        </svg>
      </NuxtLink>
      <span class="nav-spacer" />
    </div>
    <h1 class="large-title">健身追蹤</h1>
    <p class="lede">{{ todayLabel }} · 今天也來動一動</p>

    <div v-if="isLoading" class="loading-state" role="status">
      <div class="skeleton" style="height: 200px; border-radius: var(--radius-2xl)" />
      <p>載入中...</p>
    </div>

    <div v-else class="fit-grid">
      <div class="fit-main">
        <!-- Weekly activity hero -->
        <section class="card card--ink hero rise" style="--i: 0">
          <div class="hero-top">
            <svg class="ring" style="--size: 136px; --stroke: 12px" viewBox="0 0 136 136" role="img" aria-label="本週活動環">
              <template v-for="(ring, i) in rings" :key="ring.r">
                <circle class="ring-track" :style="{ stroke: ring.color, opacity: 0.22 }" cx="68" cy="68" :r="ring.r" />
                <circle
                  class="ring-fill"
                  :style="{ stroke: ring.color, '--len': ring.len, animationDelay: `${200 + i * 150}ms` }"
                  cx="68"
                  cy="68"
                  :r="ring.r"
                  :stroke-dasharray="ring.len"
                  :stroke-dashoffset="ring.offset"
                  transform="rotate(-90 68 68)"
                />
              </template>
            </svg>
            <div class="hero-num">
              <span class="eyebrow">本週運動</span>
              <div class="display-number">{{ workoutStats?.total_workouts || 0 }}<small>次</small></div>
              <span v-if="hasWorkoutToday" class="badge badge--dot hero-done">今日已完成</span>
              <span v-else class="badge badge--dot hero-todo">今日未完成</span>
            </div>
          </div>
          <div class="legend">
            <div class="legend-item">
              <span class="legend-k"><i style="background: var(--color-accent-fill)" />運動天數</span>
              <span class="legend-v">{{ actualDays }}<small>/ {{ targetDays }} 天</small></span>
            </div>
            <div class="legend-item">
              <span class="legend-k"><i style="background: var(--color-success)" />運動時間</span>
              <span class="legend-v">{{ actualMinutes }}<small>/ {{ targetMinutes }} 分</small></span>
            </div>
            <div class="legend-item">
              <span class="legend-k"><i style="background: var(--color-warning)" />消耗熱量</span>
              <span class="legend-v">{{ formatNumber(workoutStats?.total_calories || 0) }}<small>大卡</small></span>
            </div>
          </div>
          <NuxtLink to="/fitness/workouts" class="hero-link">
            運動紀錄
            <span>
              查看全部
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </span>
          </NuxtLink>
        </section>

        <div class="cta-row rise" style="--i: 1">
          <NuxtLink to="/fitness/workouts/new" class="btn btn-primary">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            記錄運動
          </NuxtLink>
          <NuxtLink to="/fitness/measurements/new" class="btn btn-secondary">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            記錄體態
          </NuxtLink>
        </div>
      </div>
      <div class="fit-side">
        <!-- Goals -->
        <section class="sec">
          <div class="sec-head">
            <h2>進行中的目標</h2>
            <NuxtLink to="/fitness/goals" class="sec-link">
              查看全部
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </NuxtLink>
          </div>
          <div v-if="activeGoals.length > 0" class="stack">
            <GoalCard
              v-for="goal in displayedActiveGoals"
              :key="goal.id"
              :goal="goal"
              @click="router.push(`/fitness/goals/${goal.id}`)"
            />
          </div>
          <div v-else class="card empty-section">
            <p>還沒有設定目標</p>
            <NuxtLink to="/fitness/goals/new" class="btn-link">設定第一個目標</NuxtLink>
          </div>
        </section>

        <!-- Measurements -->
        <section class="sec">
          <div class="sec-head">
            <h2>體態數據</h2>
            <NuxtLink to="/fitness/measurements" class="sec-link">
              查看更多
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </NuxtLink>
          </div>
          <div v-if="latestMeasurement" class="m-grid">
            <div v-if="latestMeasurement.weight" class="card m-tile rise" style="--i: 4">
              <div class="caption">體重</div>
              <div class="stat__value">{{ latestMeasurement.weight }}<small> kg</small></div>
              <span v-if="stats?.weight?.change" class="delta" :class="stats.weight.change < 0 ? 'delta--up' : 'delta--down'">
                {{ stats.weight.change > 0 ? '+' : '' }}{{ stats.weight.change }} kg
              </span>
            </div>
            <div v-if="latestMeasurement.body_fat" class="card m-tile rise" style="--i: 5">
              <div class="caption">體脂率</div>
              <div class="stat__value">{{ latestMeasurement.body_fat }}<small>%</small></div>
              <span v-if="stats?.body_fat?.change" class="delta" :class="stats.body_fat.change < 0 ? 'delta--up' : 'delta--down'">
                {{ stats.body_fat.change > 0 ? '+' : '' }}{{ stats.body_fat.change }}%
              </span>
            </div>
            <div v-if="latestMeasurement.muscle_mass" class="card m-tile rise" style="--i: 6">
              <div class="caption">肌肉量</div>
              <div class="stat__value">{{ latestMeasurement.muscle_mass }}<small> kg</small></div>
              <span v-if="stats?.muscle_mass?.change" class="delta" :class="stats.muscle_mass.change > 0 ? 'delta--up' : 'delta--down'">
                {{ stats.muscle_mass.change > 0 ? '+' : '' }}{{ stats.muscle_mass.change }} kg
              </span>
            </div>
          </div>
          <div v-else class="card empty-section">
            <p>還沒有體態記錄</p>
            <NuxtLink to="/fitness/measurements/new" class="btn-link">記錄第一筆數據</NuxtLink>
          </div>
        </section>
      </div>
    </div>
  </main>
</template>

<style scoped>
.nav-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 60px;
}

.nav-btn {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--color-bg-primary);
  color: var(--color-text-primary);
  box-shadow: var(--shadow-sm);
  text-decoration: none;
  transition: transform var(--duration-fast) var(--ease-out);
}

.nav-btn:active {
  transform: scale(0.92);
}

.nav-spacer {
  width: 44px;
}

.page--mobile > .large-title {
  margin: 0;
}

.lede {
  margin: 4px 0 20px;
  color: var(--color-text-secondary);
  font-size: var(--fs-body);
}

.loading-state {
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: var(--color-text-secondary);
  text-align: center;
}

.hero {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.hero-top {
  display: flex;
  align-items: center;
  gap: 20px;
}

.hero-num {
  display: flex;
  flex-direction: column;
  gap: 10px;
  align-items: flex-start;
}

.hero-num .display-number {
  font-size: 64px;
}

.hero-num .display-number small {
  opacity: 0.7;
}

.hero-done {
  background: rgba(48, 209, 88, 0.16);
  color: #30d158;
}

.hero-todo {
  background: rgba(255, 255, 255, 0.12);
  color: rgba(245, 245, 247, 0.8);
}

.legend {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  padding-top: 18px;
  border-top: 1px solid rgba(255, 255, 255, 0.12);
}

.legend-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.legend-k {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: rgba(245, 245, 247, 0.72);
}

.legend-k i {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.legend-v {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
}

.legend-v small {
  font-size: 12px;
  font-weight: 500;
  opacity: 0.7;
  margin-left: 2px;
}

.hero-link {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 44px;
  margin: -6px 0 -10px;
  font-size: 14px;
  font-weight: 600;
  color: #fff;
  text-decoration: none;
}

.hero-link span {
  display: flex;
  align-items: center;
  gap: 2px;
  color: #64b5ff;
}

.cta-row {
  display: flex;
  gap: 10px;
  margin-top: 16px;
}

.cta-row .btn {
  flex: 1;
  height: 48px;
}

.sec {
  margin-top: 28px;
}

.sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 0 4px 4px;
}

.sec-head h2 {
  font-size: var(--fs-title-2);
  font-weight: 600;
}

.sec-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-height: 44px;
  font-size: var(--fs-callout);
  font-weight: 500;
  color: var(--color-accent);
  text-decoration: none;
}

.stack {
  display: flex;
  flex-direction: column;
  gap: var(--card-gap);
}

.empty-section {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 24px;
}

.empty-section p {
  font-size: var(--fs-callout);
  color: var(--color-text-secondary);
  margin: 0;
}

.btn-link {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  font-size: var(--fs-callout);
  font-weight: 500;
  color: var(--color-accent);
  text-decoration: none;
}

.m-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.m-tile {
  padding: 16px 14px;
  min-width: 0;
}

.m-tile .stat__value {
  font-size: 26px;
  margin: 6px 0 8px;
}

.m-grid .delta {
  font-size: 12px;
}

/* Desktop: hero + actions left, goals + body data right */
@media (min-width: 1024px) {
  .page--mobile { max-width: 1120px; }
  .nav-row { height: auto; justify-content: flex-start; padding: 26px 0 0; }
  .lede { margin-bottom: 20px; }
  .fit-grid { display: grid; grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); gap: 24px; align-items: stretch; }
  .fit-main { display: flex; flex-direction: column; min-width: 0; }
  .fit-side { min-width: 0; }
  .fit-side .sec:first-child { margin-top: 0; }
  .hero { flex: 1; justify-content: space-between; padding: 32px; }
  .hero-top { gap: 32px; }
  .hero .ring { width: 188px; height: 188px; }
  .hero-num .display-number { font-size: 88px; }
  .legend-v { font-size: 28px; }
  .cta-row .btn { height: 52px; }
  .sec-head { margin-bottom: 8px; }
}
</style>
