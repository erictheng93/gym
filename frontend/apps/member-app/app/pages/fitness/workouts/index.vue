<script setup lang="ts">
import { formatNumber } from '@gym-nexus/shared/utils'
/**
 * Workouts List Page
 * View workout history
 */

definePageMeta({
  middleware: 'auth',
})

const router = useRouter()
const { workouts, totalWorkouts, isLoading, fetchWorkouts, fetchStats, stats, hasMoreWorkouts, isLoadingMore, loadMoreError, loadMoreWorkouts } = useWorkouts()

// Period selection for stats
const selectedPeriod = ref<'week' | 'month'>('week')

const { lastSyncAt } = useOfflineSync()
// shortcut: the API returns at most 100 rows, so pages after that are dropped on sync; reload page by page if members need more
watch(lastSyncAt, () => fetchWorkouts({ limit: Math.min(100, Math.max(20, Math.ceil(workouts.value.length / 20) * 20)) }))

// Load workouts on mount
onMounted(async () => {
  await Promise.all([
    fetchWorkouts({ limit: 20 }),
    fetchStats(selectedPeriod.value),
  ])
})

// Watch period changes
watch(selectedPeriod, async (newPeriod) => {
  await fetchStats(newPeriod)
})

const navigateToWorkout = (workout: { id: string }) => {
  router.push(`/fitness/workouts/${workout.id}`)
}

const navigateToNew = () => {
  router.push('/fitness/workouts/new')
}
</script>

<template>
  <div class="page--mobile">
    <header class="hd">
      <div class="nav-row">
        <NuxtLink to="/fitness" class="nav-btn" aria-label="返回">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </NuxtLink>
        <button class="nav-btn nav-btn--accent" aria-label="記錄運動" @click="navigateToNew">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
        </button>
      </div>
      <h1 class="large-title">運動紀錄</h1>
      <p class="lede">訓練日誌<template v-if="totalWorkouts"> · 共 {{ totalWorkouts }} 筆</template></p>
    </header>

    <div v-if="isLoading && workouts.length === 0" class="loading-state">
      <div class="spin loading-spinner" />
      <p>載入中...</p>
    </div>

    <template v-else>
      <div class="segmented seg-full" role="group" aria-label="統計期間">
        <button type="button" :aria-pressed="selectedPeriod === 'week'" @click="selectedPeriod = 'week'">本週</button>
        <button type="button" :aria-pressed="selectedPeriod === 'month'" @click="selectedPeriod = 'month'">本月</button>
      </div>

      <div v-if="stats" class="wstats">
        <section class="card card-pad wide rise" style="--i: 0">
          <div>
            <span class="eyebrow">運動次數</span>
            <div class="display-number">{{ stats.total_workouts }}<small>次</small></div>
          </div>
          <div class="side">
            <span class="caption">運動天數</span>
            <b>{{ stats.workout_days }}<small class="caption">天</small></b>
          </div>
        </section>
        <section class="card card-pad rise" style="--i: 1">
          <div class="stat">
            <span class="stat__label">總時長</span>
            <span class="stat__value">{{ stats.total_duration }}<small>分鐘</small></span>
          </div>
        </section>
        <section class="card card-pad rise" style="--i: 2">
          <div class="stat">
            <span class="stat__label">消耗卡路里</span>
            <span class="stat__value">{{ formatNumber(stats.total_calories) }}<small>大卡</small></span>
          </div>
        </section>
      </div>

      <div v-if="workouts.length === 0" class="empty-state">
        <h3 class="empty-state__title">還沒有運動紀錄</h3>
        <p class="empty-state__desc">開始記錄你的每次運動</p>
        <button class="btn btn-primary" @click="navigateToNew">記錄第一次運動</button>
      </div>

      <section v-else class="sec">
        <div class="sec-head">
          <h2>歷史紀錄</h2>
          <span class="caption">共 {{ totalWorkouts }} 筆</span>
        </div>
        <div class="workouts-list" :class="{ 'is-refreshing': isLoading }" :aria-busy="isLoading">
          <WorkoutCard
            v-for="workout in workouts"
            :key="workout.id"
            :workout="workout"
            @click="navigateToWorkout"
          />
        </div>
        <p v-if="loadMoreError" class="more-error" role="alert">{{ loadMoreError }}</p>
        <button v-if="hasMoreWorkouts" type="button" class="btn btn-tinted-gray btn-large btn-block more-btn" :disabled="isLoadingMore" @click="loadMoreWorkouts">
          {{ isLoadingMore ? '載入中...' : '載入更多' }}
        </button>
      </section>
    </template>
  </div>
</template>

<style scoped>
.nav-row { display: flex; align-items: center; justify-content: space-between; height: 60px; }
.nav-btn {
  width: 44px; height: 44px; border-radius: 50%; border: 0; display: grid; place-items: center;
  background: var(--color-bg-primary); color: var(--color-text-primary); box-shadow: var(--shadow-sm);
  text-decoration: none; cursor: pointer; transition: transform var(--duration-fast) var(--ease-out);
}
.nav-btn:active { transform: scale(0.92); }
.nav-btn--accent { background: var(--color-accent-fill); color: #fff; box-shadow: var(--shadow-accent); }
.large-title { margin: 0; }
.lede { margin: 4px 0 20px; color: var(--color-text-secondary); font-size: var(--fs-body); }
.loading-state { display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 48px 16px; color: var(--color-text-secondary); }
.loading-spinner { width: 32px; height: 32px; border: 3px solid var(--color-divider); border-top-color: var(--color-accent); border-radius: 50%; }
.seg-full { display: flex; width: 100%; margin-bottom: 20px; }
.seg-full button { flex: 1; min-width: 0; height: 38px; }
.wstats { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.wstats > .card { min-width: 0; }
.wstats .wide { grid-column: 1 / -1; display: flex; align-items: flex-end; justify-content: space-between; }
.wstats .wide .display-number { font-size: 64px; margin-top: 6px; }
.side { text-align: right; display: flex; flex-direction: column; gap: 2px; }
.side b { font-family: var(--font-display); font-size: 22px; letter-spacing: -0.02em; }
.sec { margin-top: 28px; }
.sec-head { display: flex; align-items: center; justify-content: space-between; margin: 0 4px 12px; }
.sec-head h2 { font-size: var(--fs-title-2); font-weight: 600; }
.workouts-list { display: flex; flex-direction: column; gap: 12px; }
.more-error { margin: 12px 0 0; text-align: center; font-size: var(--fs-footnote); color: var(--color-error-ink); }
.more-btn { margin-top: 12px; }
/* Desktop: back button above, title left and primary action right on one row */
@media (min-width: 1024px) {
  .page--mobile { max-width: 1040px; }
  .hd { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 16px; padding-top: 26px; }
  .hd .nav-row { display: contents; }
  .hd .nav-btn:first-child { grid-row: 1; grid-column: 1; justify-self: start; margin-bottom: 12px; }
  .hd .nav-btn--accent { grid-row: 2 / 4; grid-column: 2; align-self: center; }
  .hd .large-title { grid-column: 1; }
  .hd .lede { grid-column: 1; margin-bottom: 20px; }
  .seg-full { width: 360px; }
  .wstats { grid-template-columns: 1.5fr 1fr 1fr; gap: 16px; }
  .wstats .wide { grid-column: auto; }
  .workouts-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(420px, 1fr)); gap: 16px; }
}
/* desktop: the add button carries its label, an icon-only circle is a phone pattern */
@media (min-width: 1024px) {
  .nav-btn--accent { width: auto; height: 44px; padding: 0 18px 0 14px; border-radius: var(--radius-full); display: inline-flex; align-items: center; gap: 6px; font-size: 15px; font-weight: 600; }
  .nav-btn--accent::after { content: attr(aria-label); }
}
</style>
