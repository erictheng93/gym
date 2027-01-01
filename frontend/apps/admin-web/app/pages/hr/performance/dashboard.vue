<script setup lang="ts">
/**
 * 團隊績效儀表板
 */
import { usePerformance, useHrAccess } from '~/composables/hr'

definePageMeta({
  middleware: 'auth'
})

const { fetchTeamDashboard, isLoading } = usePerformance()
const { canViewHr } = useHrAccess()

const selectedPeriod = ref(getCurrentPeriod())
const dashboardData = ref<any>(null)

// Get current period
function getCurrentPeriod() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

// Generate period options
const periodOptions = computed(() => {
  const options = []
  const now = new Date()
  for (let i = 0; i < 12; i++) {
    const date = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
    const label = `${date.getFullYear()} 年 ${date.getMonth() + 1} 月`
    options.push({ value, label })
  }
  return options
})

// The backend aggregates the whole tenant per period (it has no branch filter)
const loadDashboard = async () => {
  if (!canViewHr.value) return
  dashboardData.value = await fetchTeamDashboard({ period: selectedPeriod.value })
}

watch(selectedPeriod, loadDashboard)

onMounted(loadDashboard)

const distribution = computed(() => {
  const d = dashboardData.value
  const total = d?.total_reviews || 0
  const rows = [
    { key: 'excellent', label: '優秀', range: '80–100 分', color: 'var(--color-success)', n: d?.score_distribution?.excellent || 0 },
    { key: 'good', label: '合格', range: '60–79 分', color: 'var(--color-accent)', n: d?.score_distribution?.good || 0 },
    { key: 'poor', label: '待改進', range: '< 60 分', color: 'var(--color-warning)', n: d?.score_distribution?.poor || 0 }
  ]
  const max = Math.max(...rows.map(r => r.n), 1)
  return rows.map(r => ({ ...r, pct: total ? Math.round((r.n / total) * 100) : 0, h: Math.max((r.n / max) * 170, 22) }))
})

const avatarTones = ['', 'avatar--lavender', 'avatar--mint', 'avatar--peach']

// Get score class
const getScoreClass = (score: number | null) => {
  if (score === null) return ''
  if (score >= 80) return 'excellent'
  if (score >= 60) return 'good'
  return 'poor'
}
</script>

<template>
  <div class="page">
    <header class="page-header rise">
      <div>
        <NuxtLink to="/hr/performance" class="crumb">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6" /></svg>
          績效考核
        </NuxtLink>
        <h1 class="page-header__title">團隊績效儀表板</h1>
        <p class="page-header__subtitle">查看團隊整體績效表現</p>
      </div>
      <div v-if="canViewHr" class="page-header__actions">
        <select v-model="selectedPeriod" class="select select--pill" aria-label="考核期間">
          <option v-for="opt in periodOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
        </select>
      </div>
    </header>

    <EmptyState
      v-if="!canViewHr"
      title="無權限"
      description="績效考核僅限管理員與店長檢視"
      icon="alert-circle"
    />

    <template v-else>
      <LoadingState v-if="isLoading && !dashboardData" />

      <div v-else-if="dashboardData" class="bento">
        <section class="card--ink hero span-5 rise" style="--i: 1">
          <div class="cap-row">
            <span class="eyebrow">平均分數</span>
            <span v-if="dashboardData.average_score != null" class="badge badge--dot ink-badge" :class="getScoreClass(dashboardData.average_score)">
              {{ dashboardData.average_score >= 80 ? '優秀' : dashboardData.average_score >= 60 ? '合格' : '待改進' }}
            </span>
          </div>
          <div><span class="display-number">{{ dashboardData.average_score?.toFixed(1) || '—' }}</span><p v-if="dashboardData.average_score == null" class="caption" style="margin-top: 8px">本期尚無評分</p></div>
          <div class="ink-row">
            <div><span class="caption">考核總數</span><strong>{{ dashboardData.total_reviews || 0 }}</strong></div>
            <div><span class="caption">已完成</span><strong>{{ dashboardData.completed_reviews || 0 }}</strong></div>
            <div><span class="caption">待審核</span><strong :class="{ warn: dashboardData.pending_reviews }">{{ dashboardData.pending_reviews || 0 }}</strong></div>
          </div>
        </section>

        <section class="card card-pad span-7 rise" style="--i: 2">
          <div class="card__header" style="margin-bottom: 0">
            <h2 class="card__title">分數分布</h2>
            <span class="caption">共 {{ dashboardData.total_reviews || 0 }} 份考核</span>
          </div>
          <div v-if="!dashboardData.total_reviews" class="empty-state">
            <div class="empty-state__art"><svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v16a2 2 0 0 0 2 2h16" /><path d="M7 16v-5M12 16V8M17 16v-3" /></svg></div>
            <p class="empty-state__title">本期尚無考核</p>
            <p class="empty-state__desc">所選期間沒有績效考核紀錄，切換其他月份查看。</p>
          </div>
          <div v-else class="cols">
            <div v-for="(row, idx) in distribution" :key="row.key" class="col">
              <b>{{ row.n }}</b>
              <i :style="{ height: `${row.h}px`, background: `linear-gradient(180deg, ${row.color}, color-mix(in srgb, ${row.color} 60%, transparent))`, animationDelay: `${idx * 90}ms` }" />
              <span>{{ row.label }}</span>
              <small>{{ row.range }} · {{ row.pct }}%</small>
            </div>
          </div>
        </section>

        <section class="card card-pad span-12 rise" style="--i: 3">
          <div class="card__header" style="margin-bottom: 2px">
            <h2 class="card__title">表現最佳員工</h2>
            <span class="caption">依考核分數排序</span>
          </div>
          <template v-if="dashboardData.top_performers?.length">
            <div v-for="(performer, index) in dashboardData.top_performers" :key="performer.id" class="pf">
              <span class="medal" :class="`medal--${Number(index) + 1}`">{{ Number(index) + 1 }}</span>
              <span class="avatar" :class="avatarTones[Number(index) % avatarTones.length]">{{ (performer.full_name || '?').charAt(0) }}</span>
              <span class="pf__name">{{ performer.full_name }}</span>
              <div class="progress"><span :style="{ width: `${Math.min(performer.score, 100)}%`, background: performer.score >= 80 ? 'var(--color-success)' : 'var(--color-accent)' }" /></div>
              <b :style="{ color: performer.score >= 80 ? 'var(--color-success-ink)' : 'var(--color-accent)' }">{{ performer.score }}</b>
            </div>
          </template>
          <p v-else class="empty-text">{{ dashboardData.total_reviews ? '暫無數據' : '本期尚無考核，排行將於有考核資料後顯示' }}</p>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.crumb { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; color: var(--color-text-secondary); text-decoration: none; }
.crumb:hover { color: var(--color-text-primary); }
.select--pill { width: auto; min-width: 132px; height: 40px; border-radius: var(--radius-full); font-size: 14px; font-weight: 500; }
.cap-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.hero { display: flex; flex-direction: column; justify-content: space-between; gap: 20px; min-height: 300px; }
.ink-badge { background: rgba(48, 209, 88, 0.16); color: #30d158; }
.ink-badge.good { background: rgba(10, 132, 255, 0.2); color: #64d2ff; }
.ink-badge.poor { background: rgba(255, 159, 10, 0.2); color: #ffd60a; }
.ink-row { display: flex; gap: 36px; padding-top: 16px; border-top: 1px solid rgba(255, 255, 255, 0.12); }
.ink-row div { display: flex; flex-direction: column; gap: 2px; }
.ink-row strong { font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; }
.ink-row strong.warn { color: #ffd60a; }
.cols { display: flex; align-items: flex-end; justify-content: space-around; height: 240px; padding-top: 40px; }
.col { display: flex; flex-direction: column; align-items: center; gap: 8px; width: 30%; }
.col b { font: 700 26px/1 var(--font-display); font-variant-numeric: tabular-nums; }
.col i { display: block; width: 56px; border-radius: 18px 18px 8px 8px; transform-origin: bottom; animation: rise2 700ms var(--ease-out) both; }
@keyframes rise2 { from { transform: scaleY(0); } }
.col span { font-weight: 600; font-size: 14px; }
.col small { color: var(--color-text-secondary); font-size: 12px; }
.pf { display: grid; grid-template-columns: 28px 40px 1fr 1fr 64px; align-items: center; gap: 14px; padding: 12px 0; }
.pf + .pf { border-top: 1px solid var(--color-divider); }
.pf__name { font-weight: 600; }
.pf b { text-align: right; font: 700 22px var(--font-display); font-variant-numeric: tabular-nums; }
.pf .progress { height: 8px; }
.pf .progress > span { animation: none; }
.medal { width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 700; background: var(--color-bg-tertiary); color: var(--color-text-secondary); }
.medal--1 { background: #fff1c2; color: #8a6500; }
.medal--2 { background: #e9ecf1; color: #55606e; }
.medal--3 { background: #fde3d0; color: #92500f; }
.empty-text { font-size: 14px; color: var(--color-text-secondary); text-align: center; padding: var(--space-xl); }
@media (max-width: 768px) {
  .pf { grid-template-columns: 28px 40px 1fr 56px; }
  .pf .progress { display: none; }
  .ink-row { gap: 20px; }
}
</style>
