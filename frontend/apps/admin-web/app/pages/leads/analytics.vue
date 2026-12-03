<script setup lang="ts">
/**
 * 潛在客戶數據分析頁面
 *
 * 資料來源：GET /api/leads/stats/summary（總數、各階段數量、轉換率）
 */
import { MESSAGES } from '~/constants'
import { LEAD_STATUSES } from '~/composables/useLeads'

definePageMeta({
  middleware: 'auth'
})

const { fetchStats, getStatusLabel } = useLeads()
const { branches, fetchBranches } = useBranches()

const stats = ref<Awaited<ReturnType<typeof fetchStats>> | null>(null)
const isLoading = ref(true)
const selectedBranch = ref('')

const loadStats = async () => {
  isLoading.value = true
  try {
    stats.value = await fetchStats({ branchId: selectedBranch.value || undefined }, true)
  } finally {
    isLoading.value = false
  }
}

onMounted(async () => {
  await Promise.all([loadStats(), fetchBranches()])
})

watch(selectedBranch, loadStats)

const convertedCount = computed(() => stats.value?.byStatus.CONVERTED ?? 0)
const lostCount = computed(() => stats.value?.byStatus.LOST ?? 0)

// Pipeline: every backend stage, in order
const funnelData = computed(() => {
  const byStatus = stats.value?.byStatus ?? {}
  return LEAD_STATUSES.map(status => ({
    status,
    label: getStatusLabel(status),
    count: byStatus[status] ?? 0
  }))
})

const maxFunnelCount = computed(() => {
  return Math.max(...funnelData.value.map(f => f.count), 1)
})

const pct = (n: number) => (stats.value?.total ? ((n / stats.value.total) * 100).toFixed(1) : '0.0')
const conversionRate = computed(() => Number(stats.value?.conversionRate ?? 0))

// In-progress stages fade out in blue; outcomes get semantic colours
const barStyle = (status: string, index: number) => {
  const color = status === 'CONVERTED' ? 'var(--color-success)' : status === 'LOST' ? 'var(--color-error)' : 'var(--color-primary)'
  return { background: `linear-gradient(90deg, color-mix(in srgb, ${color} 80%, transparent), ${color})`, opacity: status === 'CONVERTED' || status === 'LOST' ? 1 : 1 - index * 0.13 }
}
const countColor = (status: string) => status === 'CONVERTED' ? 'var(--color-success-ink)' : status === 'LOST' ? 'var(--color-error-ink)' : 'inherit'
</script>

<template>
  <div class="page">
    <header class="page-header rise">
      <div>
        <NuxtLink to="/leads" class="crumb">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6" /></svg>
          潛在客戶
        </NuxtLink>
        <h1 class="page-header__title">數據分析</h1>
        <p class="page-header__subtitle">潛在客戶各階段分佈與轉換率</p>
      </div>
      <div class="page-header__actions">
        <select v-model="selectedBranch" class="select select--pill">
          <option value="">{{ MESSAGES.COMMON.ALL_BRANCHES }}</option>
          <option v-for="branch in branches" :key="branch.id" :value="branch.id">{{ branch.name }}</option>
        </select>
      </div>
    </header>

    <LoadingState v-if="isLoading" />

    <div v-else-if="stats" class="bento">
      <section class="card--ink hero span-5 rise" style="--i: 1">
        <div class="cap-row">
          <span class="eyebrow">轉換率</span>
          <span class="caption">{{ convertedCount }} / {{ stats.total }} 位</span>
        </div>
        <div><span class="display-number">{{ stats.conversionRate }}<small>%</small></span></div>
        <div class="progress ink-track"><span :style="{ width: `${Math.min(conversionRate, 100)}%` }" /></div>
      </section>

      <div class="span-7 trio rise" style="--i: 2">
        <section class="card card-pad">
          <span class="stat__label"><span class="stat__icon"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /></svg></span>總潛在客戶</span>
          <div class="big">{{ stats.total }}</div>
        </section>
        <section class="card card-pad">
          <span class="stat__label"><span class="stat__icon ok"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12" /></svg></span>已轉換</span>
          <div class="big" style="color: var(--color-success-ink)">{{ convertedCount }}</div>
        </section>
        <section class="card card-pad">
          <span class="stat__label"><span class="stat__icon bad"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10" /><line x1="15" x2="9" y1="9" y2="15" /><line x1="9" x2="15" y1="9" y2="15" /></svg></span>已流失</span>
          <div class="big" style="color: var(--color-error-ink)">{{ lostCount }}</div>
        </section>
      </div>

      <section class="card card-pad span-12 rise" style="--i: 3">
        <div class="card__header" style="margin-bottom: 4px">
          <h2 class="card__title">各階段分佈</h2>
          <span class="caption">長條長度為該階段人數，百分比為佔總潛在客戶</span>
        </div>
        <template v-if="stats.total > 0">
          <template v-for="(item, index) in funnelData" :key="item.status">
            <div v-if="item.status === 'CONVERTED'" class="fn-sep" />
            <div class="fn">
              <span class="fn__s">{{ index + 1 }}</span>
              <span class="fn__label">{{ item.label }}</span>
              <div class="fn__t">
                <span :style="{ '--i': index, width: `${(item.count / maxFunnelCount) * 100}%`, ...barStyle(item.status, index) }" />
              </div>
              <b :style="{ color: countColor(item.status) }">{{ item.count }}</b>
              <span class="fn__p">{{ pct(item.count) }}%</span>
            </div>
          </template>
        </template>
        <EmptyState v-else title="暫無資料" icon="chart" />
      </section>
    </div>
    <EmptyState v-else title="無法載入統計資料" icon="chart" />
  </div>
</template>

<style scoped>
.crumb { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; color: var(--color-text-secondary); text-decoration: none; }
.crumb:hover { color: var(--color-text-primary); }
.select--pill { width: auto; min-width: 132px; height: 40px; border-radius: var(--radius-full); font-size: 14px; font-weight: 500; }
.cap-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.hero { display: flex; flex-direction: column; justify-content: space-between; min-height: 250px; }
.ink-track { background: rgba(255, 255, 255, 0.14); }
.ink-track > span { background: linear-gradient(90deg, #30d158, #5eead4); }
.trio { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; }
.trio .card { display: flex; flex-direction: column; justify-content: space-between; gap: 14px; }
.big { font: 700 44px/1 var(--font-display); letter-spacing: -0.03em; font-variant-numeric: tabular-nums; }
.stat__icon.ok { background: var(--color-success-light); color: var(--color-success-ink); }
.stat__icon.bad { background: var(--color-error-light); color: var(--color-error-ink); }
.fn { display: grid; grid-template-columns: 36px 76px 1fr 56px 56px; align-items: center; gap: 14px; padding: 11px 0; }
.fn__s { width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 700; background: var(--color-bg-tertiary); color: var(--color-text-secondary); }
.fn__label { font-weight: 600; font-size: 14px; }
.fn__t { height: 22px; border-radius: 12px; background: var(--color-bg-tertiary); overflow: hidden; }
.fn__t > span { display: block; height: 100%; border-radius: 12px; transform-origin: left; animation: grow 800ms var(--ease-out) both; animation-delay: calc(var(--i) * 70ms); }
.fn b { text-align: right; font-size: 17px; font-variant-numeric: tabular-nums; }
.fn__p { text-align: right; font-size: 12px; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.fn-sep { border-top: 1px dashed var(--color-divider); margin: 6px 0 2px; }
@media (max-width: 768px) {
  .trio { grid-template-columns: 1fr; }
  .fn { grid-template-columns: 28px 64px 1fr 40px 48px; gap: 8px; }
}
</style>
