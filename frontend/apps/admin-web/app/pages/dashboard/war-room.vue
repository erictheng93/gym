<script lang="ts">
const PERIOD_OPTIONS = [
  { value: 'today', label: '今日' },
  { value: 'week', label: '本週' },
  { value: 'month', label: '本月' },
  { value: 'year', label: '今年' }
] as const
</script>

<script setup lang="ts">
import { toLocalDateString, taipeiDate } from '@gym-nexus/shared/utils'
/**
 * War Room Dashboard
 * 總部戰情室儀表板
 */

definePageMeta({
  middleware: 'auth'
})

const { user } = useAuth()
const { fetchBranches, branches } = useBranches()
const {
  isLoading,
  kpis,
  liveMetrics,
  liveStatus,
  contractAlerts,
  revenueTargets,
  savingTargets,
  fetchKPIs,
  fetchContractAlerts,
  fetchRevenueTargets,
  setRevenueTarget,
  startLiveUpdates,
  stopLiveUpdates
} = useDashboard()

// State
const selectedPeriod = ref<'today' | 'week' | 'month' | 'year'>('today')
const selectedBranch = ref<string>('')
const showLiveUpdates = ref(false)

// 熱力圖數據
const heatmapData = ref<number[][] | undefined>(undefined)

// the session user only exists on the client, so role-gated markup waits for mount (avoids a hydration mismatch)
const mounted = ref(false)
onMounted(() => { mounted.value = true })

// 權限檢查 - 是否為 HQ
const isHeadquarter = computed(() => {
  // 管理員或總部用戶
  return mounted.value && (user.value?.role === 'super_admin' || user.value?.role === 'admin' ||
         user.value?.role === 'manager')
})

// 營收目標：僅 admin / super_admin 可設定
const canEditTargets = computed(() =>
  mounted.value && (user.value?.role === 'admin' || user.value?.role === 'super_admin')
)

// Reporting month follows the backend's Asia/Taipei calendar, not the browser's timezone
const taipeiYearMonth = () => {
  const [y, m] = taipeiDate.format(new Date()).split('-').map(Number)
  return { year: y!, month: m! }
}

// A rejected target: the table reopens its editor with the typed amount
const failedTarget = ref<{ branchId: string; amount: number } | null>(null)

const saveTarget = async (branchId: string, amount: number) => {
  if (savingTargets.value.has(branchId)) return
  const { year, month } = taipeiYearMonth()
  // setRevenueTarget shows the new amount at once, and the error itself
  if (await setRevenueTarget(branchId, year, month, amount)) useToast().success('營收目標已更新')
  else failedTarget.value = { branchId, amount }
}

// 期間選項
const periodOptions = PERIOD_OPTIONS

// 載入數據
const loadData = async () => {
  const branchId = selectedBranch.value || undefined
  const { year, month } = taipeiYearMonth()

  await Promise.all([
    fetchKPIs(selectedPeriod.value, branchId),
    fetchContractAlerts(30, branchId),
    fetchRevenueTargets(year, branchId, month),
    loadHeatmapData(branchId)
  ])
}

// 載入熱力圖數據
let heatmapRequest = 0
const loadHeatmapData = async (branchId?: string) => {
  const request = ++heatmapRequest
  try {
    const config = useRuntimeConfig()
    const baseURL = config.public.apiBaseUrl || 'http://localhost:8056'

    const params = new URLSearchParams()
    params.append('weeks', '4')
    if (branchId) params.append('branch_id', branchId)

    const response = await fetch(`${baseURL}/api/admin/analytics/checkin-heatmap?${params}`, {
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json'
      }
    })

    if (response.ok) {
      const data = await response.json()
      if (request === heatmapRequest) heatmapData.value = data.data?.heatmap || undefined
    }
  } catch (error) {
    console.error('Failed to load heatmap data:', error)
  }
}

// 切換即時更新
const toggleLiveUpdates = () => {
  showLiveUpdates.value = !showLiveUpdates.value
  if (showLiveUpdates.value) {
    startLiveUpdates(selectedBranch.value || undefined)
  } else {
    stopLiveUpdates()
  }
}

// 查看合約詳情
const handleViewContract = (contractId: string) => {
  navigateTo(`/contracts/${contractId}`)
}

// 查看所有警示
const handleViewAllAlerts = () => {
  navigateTo('/reports?tab=contract-expiry')
}

// 刷新數據
const refresh = async () => {
  await loadData()
  useToast().success('數據已更新')
}

// 匯出功能
const showExportMenu = ref(false)

const exportData = async (type: 'kpis' | 'revenue' | 'contracts' | 'checkins', format: 'csv' | 'json' = 'csv') => {
  try {
    const config = useRuntimeConfig()
    const baseURL = config.public.apiBaseUrl || 'http://localhost:8056'

    const params = new URLSearchParams()
    params.append('type', type)
    params.append('format', format)
    // Same calendar period as the KPIs on screen (week/month/year to date)
    params.append('period', selectedPeriod.value)
    if (selectedBranch.value) {
      params.append('branch_id', selectedBranch.value)
    }

    const response = await fetch(`${baseURL}/api/admin/dashboard/export?${params}`, {
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json'
      }
    })

    if (response.ok) {
      const blob = await response.blob()
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${type}-${toLocalDateString()}.${format}`
      document.body.appendChild(a)
      a.click()
      window.URL.revokeObjectURL(url)
      document.body.removeChild(a)
      useToast().success('匯出成功')
    } else {
      const body = await response.json().catch(() => null)
      throw new Error(body?.error || '匯出失敗')
    }
  } catch (error: any) {
    useToast().error(error.message || '匯出失敗')
  }
  showExportMenu.value = false
}

// Watch for filter changes
watch([selectedPeriod, selectedBranch], ([, branch], [, previousBranch]) => {
  if (branch !== previousBranch && showLiveUpdates.value) startLiveUpdates(branch || undefined)
  loadData()
})

// 初始化
onMounted(async () => {
  await Promise.all([
    fetchBranches(),
    loadData()
  ])
})

onUnmounted(() => {
  stopLiveUpdates()
})
</script>

<template>
  <div class="page war-room">
    <header class="page-header rise">
      <div>
        <h1 class="page-header__title">戰情室</h1>
        <p class="page-header__subtitle">即時掌握營運狀態</p>
      </div>

      <div class="page-header__actions header-controls">
        <select v-if="isHeadquarter && branches.length > 1" v-model="selectedBranch" class="select select--pill" aria-label="分店">
          <option value="">全部分店</option>
          <option v-for="branch in branches" :key="branch.id" :value="branch.id">
            {{ branch.name }}
          </option>
        </select>

        <div class="segmented" role="group" aria-label="期間">
          <button
            v-for="option in periodOptions"
            :key="option.value"
            type="button"
            :aria-pressed="selectedPeriod === option.value"
            @click="selectedPeriod = option.value as any"
          >
            {{ option.label }}
          </button>
        </div>

        <button
          type="button"
          :class="['live-toggle', { active: liveStatus === 'live' }]"
          @click="toggleLiveUpdates"
        >
          <span class="live-dot" />
          {{ { off: '開啟即時更新', connecting: '連線中', live: '即時', retrying: '連線中斷・重試中', paused: '暫停更新', unauthorized: '已停止更新' }[liveStatus] }}
        </button>

        <div class="export-dropdown">
          <button type="button" class="btn btn-tinted-gray" @click="showExportMenu = !showExportMenu">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" x2="12" y1="15" y2="3" />
            </svg>
            匯出
          </button>
          <div v-if="showExportMenu" class="export-menu">
            <button type="button" @click="exportData('revenue', 'csv')">營收報表 (CSV)</button>
            <button type="button" @click="exportData('contracts', 'csv')">合約報表 (CSV)</button>
            <button type="button" @click="exportData('checkins', 'csv')">打卡記錄 (CSV)</button>
            <button type="button" @click="exportData('kpis', 'json')">KPI 數據 (JSON)</button>
          </div>
        </div>

        <button type="button" class="btn btn-tinted-gray icon-btn" aria-label="重新整理" :disabled="isLoading" @click="refresh">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" :class="{ spinning: isLoading }">
            <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
            <path d="M21 3v5h-5" />
          </svg>
        </button>
      </div>
    </header>

    <div class="bento">
      <div class="span-12 rise" style="--i: 1">
        <LazyDashboardKpiGrid
          :kpis="kpis"
          :loading="isLoading"
          :show-live="liveStatus === 'live'"
        />
      </div>

      <div class="span-4 rise" style="--i: 2">
        <LazyDashboardRevenueChart
          :kpis="kpis"
          chart-type="bar"
          :loading="isLoading"
        />
      </div>

      <!-- heatmap card hugs its content: align-self start keeps it from stretching to the row height -->
      <div class="span-8 heatmap-cell-wrap rise" style="--i: 3">
        <LazyDashboardCheckinHeatmap
          :data="heatmapData"
          :loading="isLoading"
        />
      </div>

      <div v-if="isHeadquarter && !selectedBranch" class="span-12 rise" style="--i: 4">
        <LazyDashboardBranchComparison
          :kpis="kpis"
          :targets="revenueTargets"
          :can-edit-targets="canEditTargets"
          :saving-targets="savingTargets"
          :failed-target="failedTarget"
          :loading="isLoading"
          @save-target="saveTarget"
        />
      </div>

      <div class="span-6 rise" style="--i: 5">
        <LazyDashboardContractAlerts
          :alerts="contractAlerts"
          :loading="isLoading"
          :limit="8"
          @view-contract="handleViewContract"
          @view-all="handleViewAllAlerts"
        />
      </div>

      <div class="span-6 rise" style="--i: 6">
        <LazyDashboardLiveFeed
          :metrics="liveMetrics"
          :loading="isLoading && showLiveUpdates"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.header-controls { align-items: center; flex-wrap: wrap; justify-content: flex-end; }
.page-header { flex-wrap: wrap; }
.select--pill { width: auto; min-width: 132px; height: 40px; border-radius: var(--radius-full); font-size: var(--fs-callout); font-weight: 500; }

.live-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--radius-full);
  background: var(--color-bg-tertiary);
  color: var(--color-text-secondary);
  font: 600 var(--fs-footnote) / 1 var(--font-body);
  cursor: pointer;
  transition: background-color var(--duration-normal) var(--ease-out), color var(--duration-normal) var(--ease-out);
}
.live-toggle.active { background: var(--color-success-light); color: var(--color-success-ink); }
.live-toggle .live-dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
.live-toggle.active .live-dot { background: var(--color-success); animation: pulse 2s infinite; }
@keyframes pulse { 50% { opacity: 0.35; } }

/* the header animates (own stacking context); lift it so the open export menu is not painted under the bento cards */
.page-header { position: relative; z-index: 2; }
.export-dropdown { position: relative; }
.export-menu {
  position: absolute;
  top: 100%;
  right: 0;
  margin-top: var(--space-xs);
  padding: 6px;
  min-width: 190px;
  background: var(--color-bg-elevated);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lg);
  z-index: 100;
}
.export-menu button {
  display: block;
  width: 100%;
  min-height: 40px;
  padding: 0 var(--space-md);
  border: 0;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-primary);
  font-size: var(--fs-callout);
  text-align: left;
  cursor: pointer;
}
.export-menu button:hover { background: var(--color-bg-tertiary); }

svg.spinning { animation: spin 1s linear infinite; }

.heatmap-cell-wrap { align-self: start; }

@media (max-width: 1200px) {
  .bento > * { grid-column: 1 / -1; }
}
</style>
