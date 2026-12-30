<script lang="ts">
import { PAGES, LABELS, STATUS } from '~/constants'
import type { Payment, PaymentRecordStatus } from '~/types/schema'

const paymentDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: 'short',
  day: 'numeric'
})

const PAYMENT_METHOD_LABEL_MAP: Record<string, string> = LABELS.PAYMENT_METHOD

/** Record status → label + design-system status color (orange / green / red) */
const PAYMENT_RECORD_STATUS_BADGE: Record<PaymentRecordStatus, { label: string; variant: 'default' | 'warning' | 'success' | 'error' }> = {
  PENDING: { label: STATUS.PAYMENT_RECORD.PENDING, variant: 'warning' },
  COMPLETED: { label: STATUS.PAYMENT_RECORD.COMPLETED, variant: 'success' },
  VOIDED: { label: STATUS.PAYMENT_RECORD.VOIDED, variant: 'default' },
  FAILED: { label: STATUS.PAYMENT_RECORD.FAILED, variant: 'error' }
}

const typeOptions = [
  { value: '', label: PAGES.PAYMENTS.ALL_TYPES },
  { value: 'INCOME', label: LABELS.PAYMENT_TYPE.INCOME },
  { value: 'REFUND', label: LABELS.PAYMENT_TYPE.REFUND }
]

const statusOptions = [
  { value: '', label: PAGES.PAYMENTS.ALL_STATUSES },
  { value: 'COMPLETED', label: STATUS.PAYMENT_RECORD.COMPLETED },
  { value: 'PENDING', label: STATUS.PAYMENT_RECORD.PENDING },
  { value: 'VOIDED', label: STATUS.PAYMENT_RECORD.VOIDED },
  { value: 'FAILED', label: STATUS.PAYMENT_RECORD.FAILED }
]

/** YYYY-MM-DD of the viewer's local calendar day (toISOString() would give the UTC day) */
const localIsoDate = (date: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Amount column: only a COMPLETED payment is shown as money in (+) or out (-) */
const amountClass = (row: Payment) => {
  if (row.status !== 'COMPLETED') return 'amount-muted'
  return row.type === 'INCOME' ? 'amount-income' : 'amount-refund'
}
</script>

<script setup lang="ts">
import { useStoreManager } from '~/composables/useStoreManager'
/**
 * 收款管理頁面
 *
 * 列表、統計與匯出對應 backend/src/routes/payments.ts 的實際回應格式。
 * 統計只計入已完成 (COMPLETED) 的收款，待付款／失敗的金流不算收入。
 */
import type { PaymentType } from '~/types/schema'
import { MESSAGES, PAGINATION, TIMING } from '~/constants'
import { EMPTY_PAYMENT_SUMMARY, type PaymentSummary } from '~/composables/usePayments'

const { isStoreManager } = useStoreManager()

definePageMeta({
  middleware: 'auth'
})

const route = useRoute()
const router = useRouter()
// In the address, so that going back from a contract returns to the same tab
const showReceivables = computed(() => route.query.tab === 'receivables')
const { payments, totalCount, isLoading, fetchPayments, getPaymentStats, exportPayments } = usePayments()
const { branches, fetchBranches } = useBranches()

const search = ref('')
const selectedBranch = ref('')
const selectedType = ref<'' | PaymentType>('')
const selectedStatus = ref<'' | PaymentRecordStatus>('')
const startDate = ref('')
const endDate = ref('')
const currentPage = ref(1)
const pageSize = PAGINATION.DEFAULT_PAGE_SIZE
const isExporting = ref(false)

const stats = ref<PaymentSummary>({ ...EMPTY_PAYMENT_SUMMARY })

const totalPages = computed(() => Math.ceil(totalCount.value / pageSize))

const branchNameById = computed(() => {
  const map: Record<string, string> = {}
  for (const branch of branches.value) map[branch.id] = branch.name
  return map
})

const loadPayments = async () => {
  await fetchPayments({
    page: currentPage.value,
    limit: pageSize,
    branchId: selectedBranch.value || undefined,
    type: selectedType.value || undefined,
    status: selectedStatus.value || undefined,
    startDate: startDate.value || undefined,
    endDate: endDate.value || undefined,
    search: search.value.trim() || undefined
  })
}

// Debounced search
let searchTimeout: ReturnType<typeof setTimeout>
const handleSearch = () => {
  clearTimeout(searchTimeout)
  searchTimeout = setTimeout(() => {
    if (currentPage.value === 1) loadPayments()
    else currentPage.value = 1
  }, TIMING.DEBOUNCE)
}

let statsRequest = 0
const loadStats = async () => {
  const request = ++statsRequest
  const result = await getPaymentStats(
    selectedBranch.value || undefined,
    startDate.value || undefined,
    endDate.value || undefined
  )
  // ignore a slower, older response
  if (request === statsRequest) stats.value = result
}

watch([selectedBranch, startDate, endDate], () => {
  if (currentPage.value === 1) {
    Promise.all([loadPayments(), loadStats()])
  } else {
    currentPage.value = 1
    loadStats()
  }
})

// type / status narrow the list only; the summary always compares completed income with refunds
watch([selectedType, selectedStatus], () => {
  if (currentPage.value === 1) loadPayments()
  else currentPage.value = 1
})

watch(currentPage, () => {
  loadPayments()
})

onMounted(async () => {
  await Promise.all([loadPayments(), loadStats(), fetchBranches()])
})

onBeforeUnmount(() => {
  clearTimeout(searchTimeout)
})

const handleExport = async () => {
  isExporting.value = true
  try {
    await exportPayments({
      branchId: selectedBranch.value || undefined,
      startDate: startDate.value || undefined,
      endDate: endDate.value || undefined
    })
  } finally {
    isExporting.value = false
  }
}

const formatDate = (dateStr: string | null) => {
  if (!dateStr) return '—'
  const date = new Date(dateStr)
  if (isNaN(date.getTime())) return '—'
  return paymentDateFormatter.format(date)
}

const getPaymentMethodLabel = (method: string | null) => {
  if (!method) return '—'
  return PAYMENT_METHOD_LABEL_MAP[method] || method
}

const getStatusBadge = (status: PaymentRecordStatus) =>
  PAYMENT_RECORD_STATUS_BADGE[status] || { label: status, variant: 'default' as const }

// 設定日期快捷選項
const setDateRange = (range: string) => {
  const today = new Date()
  const todayStr = localIsoDate(today)

  switch (range) {
    case 'today':
      startDate.value = todayStr
      endDate.value = todayStr
      break
    case 'week': {
      const weekAgo = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 7)
      startDate.value = localIsoDate(weekAgo)
      endDate.value = todayStr
      break
    }
    case 'month': {
      const monthStart = new Date(today.getFullYear(), today.getMonth(), 1)
      startDate.value = localIsoDate(monthStart)
      endDate.value = todayStr
      break
    }
    case 'all':
      startDate.value = ''
      endDate.value = ''
      break
  }
}

// Table columns config
const columns = [
  { key: 'paymentDate', slot: 'cell-paymentDate', label: PAGES.PAYMENTS.DATE },
  { key: 'type', slot: 'cell-type', label: PAGES.PAYMENTS.TYPE },
  { key: 'status', slot: 'cell-status', label: PAGES.PAYMENTS.STATUS },
  { key: 'member', slot: 'cell-member', label: PAGES.PAYMENTS.MEMBER },
  { key: 'contract', slot: 'cell-contract', label: PAGES.PAYMENTS.CONTRACT_NO },
  { key: 'paymentMethod', slot: 'cell-paymentMethod', label: PAGES.PAYMENTS.PAYMENT_METHOD },
  { key: 'branch', slot: 'cell-branch', label: PAGES.PAYMENTS.BRANCH },
  { key: 'amount', slot: 'cell-amount', label: PAGES.PAYMENTS.AMOUNT }
]
</script>

<template>
  <div class="page">
    <PageHeader
      :title="PAGES.PAYMENTS.TITLE"
      :description="PAGES.PAYMENTS.DESCRIPTION"
      :action-label="PAGES.PAYMENTS.ADD_PAYMENT"
      action-to="/payments/new"
      action-icon="plus"
    />

    <div class="segmented tabs" role="group" aria-label="收款檢視">
      <button type="button" :aria-pressed="!showReceivables" @click="router.replace({ query: {} })">收款紀錄</button>
      <button type="button" :aria-pressed="showReceivables" @click="router.replace({ query: { tab: 'receivables' } })">應收</button>
    </div>

    <ReceivablesList v-if="showReceivables" />
    <template v-else>
      <div class="bento stats">
        <section class="card--ink pnet span-6">
          <div class="stat">
            <span class="stat__label">{{ PAGES.PAYMENTS.NET_PAYMENT }}</span>
            <span class="display-number" data-testid="stat-net" :class="{ negative: stats.netIncome < 0 }">{{ formatCurrency(stats.netIncome) }}</span>
          </div>
          <div class="pnet__row">
            <div><span class="caption">{{ PAGES.PAYMENTS.COMPLETED_ENTRIES }}</span><strong>{{ stats.paymentCount }} {{ PAGES.PAYMENTS.ENTRIES }}</strong></div>
          </div>
        </section>
        <section class="card card-pad span-3">
          <div class="stat">
            <span class="stat__label">{{ PAGES.PAYMENTS.TOTAL_PAYMENT }}</span>
            <span class="stat__value mono income" data-testid="stat-income">{{ formatCurrency(stats.totalIncome) }}</span>
            <span class="caption">{{ PAGES.PAYMENTS.STATS_COMPLETED_ONLY }}</span>
          </div>
        </section>
        <section class="card card-pad span-3">
          <div class="stat">
            <span class="stat__label">{{ PAGES.PAYMENTS.TOTAL_REFUND }}</span>
            <span class="stat__value mono refund" data-testid="stat-refund">{{ formatCurrency(stats.totalRefund) }}</span>
            <span class="caption">{{ PAGES.PAYMENTS.STATS_COMPLETED_ONLY }}</span>
          </div>
        </section>
      </div>

      <section class="card toolbar-card">
        <div class="table-toolbar">
          <div class="search search-wide">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg>
            <input v-model="search" type="text" class="input" placeholder="搜尋會員姓名、合約編號..." aria-label="搜尋收款" @input="handleSearch">
          </div>
          <div class="segmented" role="group" aria-label="日期快捷">
            <button type="button" :aria-pressed="!startDate && !endDate" @click="setDateRange('all')">{{ PAGES.PAYMENTS.DATE_RANGE_ALL }}</button>
            <button type="button" aria-pressed="false" @click="setDateRange('today')">{{ PAGES.PAYMENTS.DATE_RANGE_TODAY }}</button>
            <button type="button" aria-pressed="false" @click="setDateRange('week')">{{ PAGES.PAYMENTS.DATE_RANGE_WEEK }}</button>
            <button type="button" aria-pressed="false" @click="setDateRange('month')">{{ PAGES.PAYMENTS.DATE_RANGE_MONTH }}</button>
          </div>
          <div class="dates">
            <input v-model="startDate" type="date" class="input" aria-label="起始日期">
            <span class="sep" aria-hidden="true">—</span>
            <input v-model="endDate" type="date" class="input" aria-label="結束日期">
          </div>
        </div>
        <div class="tb2">
          <select v-model="selectedBranch" class="select sm-sel" aria-label="分店">
            <option value="">{{ MESSAGES.COMMON.ALL_BRANCHES }}</option>
            <option v-for="branch in branches" :key="branch.id" :value="branch.id">{{ branch.name }}</option>
          </select>
          <select v-model="selectedType" class="select sm-sel" data-testid="filter-type" aria-label="類型">
            <option v-for="opt in typeOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
          </select>
          <select v-model="selectedStatus" class="select sm-sel" data-testid="filter-status" aria-label="狀態">
            <option v-for="opt in statusOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
          </select>
          <span class="spacer" />
          <button
            v-if="isStoreManager"
            type="button"
            class="btn btn-tinted-gray"
            data-testid="export-payments"
            :disabled="isExporting"
            @click="handleExport"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" x2="12" y1="15" y2="3" />
            </svg>
            {{ PAGES.PAYMENTS.EXPORT }}
          </button>
          <span class="footnote"><b class="mono">{{ totalCount }}</b> {{ MESSAGES.COMMON.MATCHES }}</span>
        </div>
      </section>

      <LoadingState v-if="isLoading" :message="MESSAGES.ACTIONS.LOADING" />

      <div v-else-if="payments.length === 0" class="card">
        <EmptyState
          :title="PAGES.PAYMENTS.NO_PAYMENTS"
          :description="PAGES.PAYMENTS.NO_PAYMENTS_HINT"
          icon="dollar"
          :action-label="PAGES.PAYMENTS.ADD_PAYMENT"
          action-to="/payments/new"
        />
      </div>

      <DataTable v-else :columns="columns" :data="payments" row-key="id">
        <template #cell-paymentDate="{ row }">
          <span class="mono date-cell">{{ formatDate(row.paymentDate) }}</span>
        </template>

        <template #cell-type="{ row }">
          <AppBadge
            :label="row.type === 'INCOME' ? LABELS.PAYMENT_TYPE.INCOME : LABELS.PAYMENT_TYPE.REFUND"
            :variant="row.type === 'INCOME' ? 'success' : 'warning'"
          />
        </template>

        <template #cell-status="{ row }">
          <AppBadge
            :label="getStatusBadge(row.status).label"
            :variant="getStatusBadge(row.status).variant"
            data-testid="payment-status"
          />
        </template>

        <template #cell-member="{ row }">
          <div class="person">
            <AppAvatar :name="row.member?.fullName || '?'" size="sm" />
            <span>
              <b>{{ row.member?.fullName || '—' }}</b>
              <small>{{ row.member?.memberCode }}</small>
            </span>
          </div>
        </template>

        <template #cell-contract="{ row }">
          <NuxtLink v-if="row.contract?.contractNo" :to="`/contracts/${row.contract.id}`" class="code-tag">{{ row.contract.contractNo }}</NuxtLink>
          <span v-else class="muted">—</span>
        </template>

        <template #cell-paymentMethod="{ row }">
          <span>{{ getPaymentMethodLabel(row.paymentMethod) }}</span>
        </template>

        <template #cell-branch="{ row }">
          <span>{{ branchNameById[row.branchId] || '—' }}</span>
        </template>

        <template #cell-amount="{ row }">
          <span class="amount mono" :class="amountClass(row)" data-testid="payment-amount">
            {{ row.status === 'COMPLETED' && row.type === 'REFUND' ? '-' : '' }}{{ formatCurrency(row.amount) }}
          </span>
        </template>
      </DataTable>

      <DataPagination
        v-if="totalPages > 1"
        v-model="currentPage"
        :total-pages="totalPages"
        :total="totalCount"
      />
    </template>
  </div>
</template>

<style scoped>
.tabs { margin-bottom: var(--space-md); }
.stats { margin-bottom: var(--space-md); }
.toolbar-card { padding: 16px 0 0; margin-bottom: var(--space-md); }
.pnet { padding: 24px; }
.pnet .display-number { font-size: clamp(36px, 11vw, 64px); } /* a seven-figure total must fit a phone card */
.pnet .negative { color: var(--color-error); }
.pnet__row { display: flex; gap: 36px; margin-top: 22px; padding-top: 16px; border-top: 1px solid rgba(255, 255, 255, 0.12); }
.pnet__row div { display: flex; flex-direction: column; gap: 2px; }
.pnet__row strong { font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; }
.income { color: var(--color-success-ink); }
.refund { color: var(--color-warning-ink); }
.mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
.search-wide { flex: 1; max-width: 340px; }
.tb2 { display: flex; align-items: center; gap: 12px; padding: 0 20px 16px; flex-wrap: wrap; }
.spacer { flex: 1; }
.dates { display: flex; align-items: center; gap: 8px; min-width: 0; max-width: 100%; }
.dates .input { width: 150px; min-width: 0; flex-shrink: 1; height: 40px; border-radius: 99px; padding: 0 14px; font-size: 14px; }
.sep { color: var(--color-text-tertiary); }
.sm-sel { width: auto; height: 40px; border-radius: 99px; font-size: 14px; min-width: 128px; }
.date-cell { color: var(--color-text-secondary); }
.muted { color: var(--color-text-tertiary); }
.person { display: flex; align-items: center; gap: 10px; }
.person span { display: flex; flex-direction: column; }
.person b { font-weight: 500; color: var(--color-text-primary); font-size: 14px; }
.person small { font-size: 12px; color: var(--color-text-secondary); }
.code-tag {
  display: inline-block;
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  background: var(--color-accent-light);
  color: var(--color-accent-ink);
  font-family: var(--font-mono);
  font-size: 12px;
  text-decoration: none;
}
.amount { font-weight: 700; font-size: 15px; }
.amount-income { color: var(--color-success-ink); }
.amount-refund { color: var(--color-warning-ink); }
/* Open (PENDING) or failed (FAILED) gateway checkouts are not money received */
.amount-muted { color: var(--color-text-secondary); }

@media (max-width: 1024px) {
  .stats > * { grid-column: 1 / -1; }
}
</style>
