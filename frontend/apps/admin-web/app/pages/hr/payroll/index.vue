<script lang="ts">
const statusOptions = [
  { value: '', label: '全部狀態' },
  { value: 'PENDING', label: '待審核' },
  { value: 'APPROVED', label: '已核准' },
  { value: 'PAID', label: '已發放' }
]
</script>

<script setup lang="ts">
/**
 * 薪資管理頁面
 */
import { MESSAGES, PAGINATION } from '~/constants'
import { usePayroll, useHrAccess } from '~/composables/hr'
import { apiErrorMessage } from '~/utils/api-error'
import { useFetch } from '~/composables/core/useFetch'
import { createLatestListRequest } from '~/utils/latest-list-request'

definePageMeta({
  middleware: 'auth'
})

const toast = useToast()
const { confirm } = useConfirm()

const {
  salaryRecords,
  totalCount,
  isLoading,
  fetchSalaryRecords,
  batchApproveSalary,
  getStatusLabel,
  getStatusVariant,
  formatCurrency
} = usePayroll()
const { branches, fetchBranches } = useBranches()
const { canViewPayroll, canWritePayroll } = useHrAccess()

const { user } = useAuth()
const eligibleSalary = (row: typeof salaryRecords.value[number]) => row.status === 'PENDING'
  && (user.value?.role === 'manager' || user.value?.employeeId !== row.employee_id)

// Filter state
const selectedPeriod = ref(getCurrentPeriod())
const selectedBranch = ref('')
const selectedStatus = ref('')
const currentPage = ref(1)
const pageSize = PAGINATION.DEFAULT_PAGE_SIZE

const totalPages = computed(() => Math.ceil(totalCount.value / pageSize))

// Batch approval selection; only ever covers rows currently listed
const selectedIds = ref<string[]>([])
watch([selectedPeriod, selectedBranch, selectedStatus, currentPage], () => {
  selectedIds.value = []
})

// Get current period (YYYY-MM)
function getCurrentPeriod() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

// Generate period options (last 12 months)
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

// Load records
const loadRecords = async () => {
  if (!canViewPayroll.value) return
  await fetchSalaryRecords({
    page: currentPage.value,
    limit: pageSize,
    period: selectedPeriod.value || undefined,
    branch_id: selectedBranch.value || undefined,
    status: selectedStatus.value || undefined
  })
}

// Watch filters
watch([selectedPeriod, selectedBranch, selectedStatus], () => {
  if (currentPage.value === 1) loadRecords()
  else currentPage.value = 1
})

watch(currentPage, loadRecords)

onMounted(async () => {
  if (!canViewPayroll.value) return
  await Promise.all([loadRecords(), loadStats(), fetchBranches()])
})

// Row click
const handleRowClick = (record: typeof salaryRecords.value[0]) => {
  navigateTo(`/hr/payroll/${record.id}`)
}

// Batch approval
const isBatchApproving = ref(false)
const handleBatchApprove = async () => {
  if (selectedIds.value.length === 0) {
    toast.warning('請先選擇要核准的薪資紀錄')
    return
  }

  const confirmed = await confirm({
    title: '批量核准',
    message: `確定要核准 ${selectedIds.value.length} 筆薪資紀錄嗎？`,
    confirmText: '確定核准',
    confirmVariant: 'primary'
  })

  if (!confirmed || isBatchApproving.value) return

  isBatchApproving.value = true
  try {
    const ids = [...selectedIds.value]
    const requested = ids.length
    const { approved_count, skipped } = await batchApproveSalary(ids)
    if (skipped.length > 0) {
      const details = skipped.map(s => `${s.employee_name}（${s.period}）${s.reason}`).join('；')
      toast.warning(`已核准 ${approved_count} 筆；以下 ${skipped.length} 筆未核准：${details}`)
    } else if (approved_count === 0) {
      toast.warning('沒有可核准的薪資紀錄')
    } else if (approved_count < requested) {
      toast.warning(`已核准 ${approved_count} 筆，其餘 ${requested - approved_count} 筆無法核准`)
    } else {
      toast.success(`已核准 ${approved_count} 筆薪資紀錄`)
    }
    selectedIds.value = selectedIds.value.filter(id => !ids.includes(id))
    void Promise.all([loadRecords(), loadStats()])
  } catch (error) {
    toast.error(apiErrorMessage(error, '批量核准失敗'))
  } finally {
    isBatchApproving.value = false
  }
}

// Summary stats: cover the whole period + branch (not just the current page, not narrowed by the status filter)
const { apiFetch } = useFetch()
// shortcut: limit 1000 (one period+branch fits), no server-side summary; upgrade when a period can exceed 1000 records or the API gains a summary endpoint
const statRows = ref<{ status: string, net_salary?: number | null }[]>([])
const statRequests = createLatestListRequest<string>()
let statParams = ''
const loadStats = async () => {
  if (!canViewPayroll.value) return
  const params = { period: selectedPeriod.value || undefined, branch_id: selectedBranch.value || undefined, limit: 1000, offset: 0 }
  await statRequests.run(JSON.stringify(params), true, async (isCurrent) => {
    try {
      const res = await apiFetch<typeof statRows.value>('/payroll/salary-records', { params }) as unknown as { data?: typeof statRows.value }
      if (isCurrent()) {
        statRows.value = res.data || []
        statParams = JSON.stringify(params)
      }
    } catch {
      // a failed reload of the same filter keeps the totals on screen
      if (isCurrent() && statParams !== JSON.stringify(params)) statRows.value = salaryRecords.value
    }
  })
}
watch([selectedPeriod, selectedBranch], loadStats)
const summaryStats = computed(() => {
  let pending = 0
  let approved = 0
  let paid = 0
  let totalAmount = 0
  for (const r of statRows.value) {
    if (r.status === 'PENDING') pending++
    else if (r.status === 'APPROVED') approved++
    else if (r.status === 'PAID') paid++
    totalAmount += (r.net_salary || 0)
  }
  return { pending, approved, paid, totalAmount }
})

// Table columns
const columns = [
  { key: 'employee', label: '員工', slot: 'employee' },
  { key: 'period', label: '薪資期間', slot: 'period' },
  { key: 'base_salary', label: '底薪', slot: 'base', align: 'right' as const },
  { key: 'net_salary', label: '實發金額', slot: 'net', align: 'right' as const },
  { key: 'status', label: '狀態', slot: 'status' }
]

const avatarTones = ['', 'avatar--lavender', 'avatar--mint', 'avatar--peach']
const avatarTone = (name?: string) => avatarTones[(name?.charCodeAt(0) ?? 0) % avatarTones.length]

// Flow bar widths (share of the period's records)
const flowTotal = computed(() => summaryStats.value.pending + summaryStats.value.approved + summaryStats.value.paid)
const flowPct = (n: number) => (flowTotal.value ? `${(n / flowTotal.value) * 100}%` : '0%')

// Status tiles act as filters
const toggleStatus = (value: string) => {
  selectedStatus.value = selectedStatus.value === value ? '' : value
}
const periodLabel = computed(() => periodOptions.value.find(o => o.value === selectedPeriod.value)?.label ?? '')
</script>

<template>
  <main class="page">
    <header class="page-header rise">
      <div>
        <p class="eyebrow">人資 · {{ periodLabel }}</p>
        <h1 class="page-header__title">薪資管理</h1>
        <p class="page-header__subtitle">管理員工薪資計算、核准與發放</p>
      </div>
      <div class="page-header__actions">
        <NuxtLink to="/hr/promotions" class="btn btn-ghost">異動紀錄</NuxtLink>
        <NuxtLink v-if="canViewPayroll" to="/hr/payroll/export" class="btn btn-tinted-gray">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" /></svg>
          匯出報表
        </NuxtLink>
        <NuxtLink v-if="canWritePayroll" to="/hr/payroll/generate" class="btn btn-primary">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          產生薪資
        </NuxtLink>
      </div>
    </header>

    <EmptyState
      v-if="!canViewPayroll"
      title="無權限"
      description="薪資資料僅限管理員、店長與人資檢視"
      icon="alert-circle"
    />

    <div v-else class="stack">
      <div class="bento">
        <section class="card--ink pay-hero span-6 rise" style="--i: 1">
          <div>
            <span class="eyebrow">本期總額</span>
            <div class="pay-hero__num"><span class="display-number">{{ formatCurrency(summaryStats.totalAmount) }}</span></div>
          </div>
          <div>
            <div class="flowbar" role="img" :aria-label="`待審核 ${summaryStats.pending}、已核准 ${summaryStats.approved}、已發放 ${summaryStats.paid}`">
              <i class="flow--pending" :style="{ width: flowPct(summaryStats.pending) }" />
              <i class="flow--approved" :style="{ width: flowPct(summaryStats.approved) }" />
              <i class="flow--paid" :style="{ width: flowPct(summaryStats.paid) }" />
            </div>
            <div class="flowlegend">
              <span><i class="flow--pending" />待審核 <b>{{ summaryStats.pending }}</b></span>
              <span><i class="flow--approved" />已核准 <b>{{ summaryStats.approved }}</b></span>
              <span><i class="flow--paid" />已發放 <b>{{ summaryStats.paid }}</b></span>
              <span class="flowlegend__total">共 <b>{{ flowTotal }}</b> 筆</span>
            </div>
          </div>
        </section>

        <button type="button" class="card stat-tile span-2 rise" style="--i: 2" :aria-pressed="selectedStatus === 'PENDING'" @click="toggleStatus('PENDING')">
          <span class="stat__label"><span class="stat__icon stat__icon--warning"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg></span>待審核</span>
          <span class="stat__value">{{ summaryStats.pending }}</span>
          <span class="caption">點擊篩選</span>
        </button>
        <button type="button" class="card stat-tile span-2 rise" style="--i: 3" :aria-pressed="selectedStatus === 'APPROVED'" @click="toggleStatus('APPROVED')">
          <span class="stat__label"><span class="stat__icon stat__icon--success"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10" /></svg></span>已核准</span>
          <span class="stat__value">{{ summaryStats.approved }}</span>
          <span class="caption">待發放</span>
        </button>
        <button type="button" class="card stat-tile span-2 rise" style="--i: 4" :aria-pressed="selectedStatus === 'PAID'" @click="toggleStatus('PAID')">
          <span class="stat__label"><span class="stat__icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" /></svg></span>已發放</span>
          <span class="stat__value">{{ summaryStats.paid }}</span>
          <span class="caption">本期完成</span>
        </button>
      </div>

      <div class="card card-pad toolbar rise" style="--i: 5">
        <select v-model="selectedPeriod" class="select tool-select" aria-label="薪資期間">
          <option v-for="opt in periodOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
        </select>
        <select v-model="selectedBranch" class="select tool-select" aria-label="分店">
          <option value="">{{ MESSAGES.COMMON.ALL_BRANCHES }}</option>
          <option v-for="branch in branches" :key="branch.id" :value="branch.id">{{ branch.name }}</option>
        </select>
        <div class="chips">
          <button
            v-for="opt in statusOptions"
            :key="opt.value"
            type="button"
            class="chip"
            :aria-pressed="selectedStatus === opt.value"
            @click="selectedStatus = opt.value"
          >
            {{ opt.label }}
          </button>
        </div>
        <div class="grow" />
        <span v-if="canWritePayroll && selectedIds.length > 0" class="batch">
          已選 {{ selectedIds.length }} 筆
          <button class="btn btn-primary btn-small" :disabled="isBatchApproving" @click="handleBatchApprove">
            {{ isBatchApproving ? '核准中…' : `批量核准 (${selectedIds.length})` }}
          </button>
        </span>
      </div>

      <DataTable
        v-model:selected="selectedIds"
        :data="salaryRecords"
        :columns="columns"
        :loading="isLoading"
        :loading-message="MESSAGES.ACTIONS.LOADING"
        empty-title="暫無薪資紀錄"
        empty-description="點擊「產生薪資」按鈕開始計算本月薪資"
        empty-icon="dollar-sign"
        row-clickable
        :selectable="canWritePayroll"
        :can-select-row="eligibleSalary"
        @row-click="handleRowClick"
      >
        <!-- Replace the default selection bar: the toolbar pill above already shows it -->
        <template #batch-actions><span /></template>

        <template #employee="{ row }">
          <div class="person">
            <span :class="['avatar', avatarTone(row.employee?.full_name)]">{{ row.employee?.full_name?.[0] || '?' }}</span>
            <span>
              <b>{{ row.employee?.full_name }}</b>
              <small>{{ row.employee?.employee_code }}</small>
            </span>
          </div>
        </template>

        <template #period="{ row }">
          <span class="amt text-secondary">{{ row.period }}</span>
        </template>

        <template #base="{ row }">
          <span class="amt">{{ formatCurrency(row.base_salary || 0) }}</span>
        </template>

        <template #net="{ row }">
          <span class="amt amt--strong">{{ formatCurrency(row.net_salary || 0) }}</span>
        </template>

        <template #status="{ row }">
          <AppBadge :label="getStatusLabel(row.status)" :variant="getStatusVariant(row.status)" />
        </template>

        <template #footer>
          <div class="table-footer">
            <span>共 <b class="num">{{ totalCount }}</b> 筆薪資紀錄 · 第 {{ currentPage }} / {{ Math.max(totalPages, 1) }} 頁</span>
            <DataPagination
              v-model="currentPage"
              :total-pages="totalPages"
              :prev-label="MESSAGES.ACTIONS.PREV_PAGE"
              :next-label="MESSAGES.ACTIONS.NEXT_PAGE"
            />
          </div>
        </template>
      </DataTable>
    </div>
  </main>
</template>

<style scoped>
.stack { display: flex; flex-direction: column; gap: var(--card-gap); }
.person { display: flex; align-items: center; gap: 12px; min-width: 0; }
.person b { display: block; font-weight: 600; line-height: 1.3; }
.person small { display: block; color: var(--color-text-secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
.amt { font-variant-numeric: tabular-nums; white-space: nowrap; }
.amt--strong { font-weight: 700; }
.num { color: var(--color-text-primary); font-variant-numeric: tabular-nums; }
.pay-hero { display: flex; flex-direction: column; justify-content: space-between; gap: 24px; min-height: 210px; }
.pay-hero__num { margin-top: 12px; }
.pay-hero .display-number { font-size: clamp(44px, 4.6vw, 64px); }
.flowbar { display: flex; height: 10px; border-radius: var(--radius-full); overflow: hidden; gap: 3px; }
.flowbar i { display: block; height: 100%; border-radius: var(--radius-full); }
.flow--pending { background: var(--color-warning); }
.flow--approved { background: var(--color-accent-fill); }
.flow--paid { background: var(--color-success); }
.flowlegend { display: flex; flex-wrap: wrap; gap: 8px 22px; margin-top: 12px; font-size: 12px; color: rgba(245, 245, 247, 0.7); }
.flowlegend span { display: inline-flex; align-items: center; gap: 6px; }
.flowlegend b { color: #f5f5f7; font-variant-numeric: tabular-nums; font-size: 14px; }
.flowlegend i { width: 8px; height: 8px; border-radius: 50%; }
.flowlegend__total { margin-left: auto; }
.stat-tile { padding: 20px; display: flex; flex-direction: column; justify-content: space-between; align-items: flex-start; gap: 14px; cursor: pointer; text-align: left; border: 0; font: inherit; color: inherit; }
.stat-tile .stat__value { font-size: 36px; }
.stat-tile[aria-pressed='true'] { box-shadow: 0 0 0 2px var(--color-accent), var(--shadow-md); }
.stat__icon--warning { background: var(--color-warning-light); color: var(--color-warning-ink); }
.stat__icon--success { background: var(--color-success-light); color: var(--color-success-ink); }
.toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.toolbar .grow { flex: 1; }
.tool-select { width: auto; min-width: 132px; height: 36px; border-radius: var(--radius-full); font-size: var(--fs-footnote); font-weight: 500; padding-left: 14px; }
.batch { display: inline-flex; align-items: center; gap: 10px; padding: 0 6px 0 16px; height: 36px; border-radius: var(--radius-full); background: var(--color-accent-light); color: var(--color-accent-ink); font-size: 13px; font-weight: 600; }
.batch .btn { height: 28px; }
:deep(.data-table th.text-right), :deep(.data-table td.text-right) { text-align: right; }
@media (max-width: 1024px) {
  .pay-hero { grid-column: 1 / -1; }
  .stat-tile { grid-column: span 4; }
}
</style>
