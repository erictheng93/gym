<script lang="ts">
import { MESSAGES, PAGES, STATUS } from '~/constants'


// Status options
const statusOptions = [
  { value: '', label: MESSAGES.COMMON.ALL_STATUS },
  { value: 'DRAFT', label: STATUS.CONTRACT.DRAFT },
  { value: 'ACTIVE', label: STATUS.CONTRACT.ACTIVE },
  { value: 'PAUSED', label: STATUS.CONTRACT.PAUSED },
  { value: 'EXPIRED', label: STATUS.CONTRACT.EXPIRED },
  { value: 'CANCELLED', label: STATUS.CONTRACT.CANCELLED },
  { value: 'TRANSFERRED', label: STATUS.CONTRACT.TRANSFERRED }
]

// Table columns configuration
const columns = [
  { key: 'contractNo', label: PAGES.CONTRACTS.CONTRACT_NUMBER, slot: 'contractNo' },
  { key: 'member.fullName', label: PAGES.CONTRACTS.MEMBER, slot: 'member' },
  { key: 'plan.name', label: PAGES.CONTRACTS.PLAN },
  { key: 'startDate', label: PAGES.CONTRACTS.PERIOD, slot: 'period', hideOnMobile: true },
  { key: 'totalAmount', label: PAGES.CONTRACTS.AMOUNT, slot: 'amount', align: 'right' as const, hideOnMobile: true },
  { key: 'paymentStatus', label: PAGES.CONTRACTS.PAYMENT_STATUS, slot: 'paymentStatus' },
  { key: 'status', label: PAGES.CONTRACTS.CONTRACT_STATUS, slot: 'contractStatus' }
]
</script>

<script setup lang="ts">
import { useStoreManager } from '~/composables/useStoreManager'
import { exportList } from '~/utils/export-list'
/**
 * 合約管理頁面
 *
 * 使用 @gym-nexus/ui 組件庫重構
 * 支援批量選擇與匯出。狀態變更只在合約詳情頁進行（各自有專屬 API 與異動紀錄），
 * 因此不提供批量改狀態。
 */
import { TIMING } from '~/constants'
import { getContractStatusBadge, getPaymentStatusBadge } from '@gym-nexus/shared'
import type { ContractStatus, ContractView } from '~/composables/useContracts'

const { isStoreManager } = useStoreManager()

definePageMeta({
  middleware: 'auth'
})

// Data fetching
const { contracts, isLoading, fetchContracts, getContractStats } = useContracts()
const { branches, fetchBranches } = useBranches()
const toast = useToast()

// Filter state
const search = ref('')
const selectedBranch = ref('')
const selectedStatus = ref<ContractStatus | ''>('')
const stats = ref({ active: 0, expired: 0, draft: 0 })

// Batch selection state
const selectedIds = ref<string[]>([])

// Load contracts
const loadContracts = async () => {
  await fetchContracts({
    branchId: selectedBranch.value || undefined,
    status: selectedStatus.value || undefined,
    search: search.value || undefined
  })
}

const loadStats = async () => {
  stats.value = await getContractStats(selectedBranch.value || undefined)
}

// Debounced search
let searchTimeout: ReturnType<typeof setTimeout>
const handleSearch = () => {
  clearTimeout(searchTimeout)
  searchTimeout = setTimeout(() => {
    selectedIds.value = [] // Clear selection on search
    loadContracts()
  }, TIMING.DEBOUNCE)
}

// Watch filters
watch([selectedBranch, selectedStatus], () => {
  selectedIds.value = [] // Clear selection on filter change
  Promise.all([loadContracts(), loadStats()])
})

// Initial load
onMounted(async () => {
  await Promise.all([loadContracts(), loadStats(), fetchBranches()])
})

onBeforeUnmount(() => {
  if (searchTimeout) clearTimeout(searchTimeout)
})

// Row click handler
const handleRowClick = (contract: ContractView) => {
  navigateTo(`/contracts/${contract.id}`)
}

const exportBaseUrl = useRuntimeConfig().public.apiBaseUrl || 'http://localhost:8056'
const handleExport = async (selected = false) => {
  try {
    await exportList(exportBaseUrl, 'contracts', {
      search: search.value, branchId: selectedBranch.value, status: selectedStatus.value,
      ids: selected ? selectedIds.value.join(',') : ''
    })
  } catch {
    toast.error('匯出失敗')
  }
}
</script>

<template>
  <PageContainer class="page">
    <!-- Header -->
    <PageHeader
      :title="PAGES.CONTRACTS.TITLE"
      :description="PAGES.CONTRACTS.DESCRIPTION"
      :action-label="PAGES.CONTRACTS.ADD_CONTRACT"
      action-to="/contracts/new"
      action-icon="file-plus"
    />

    <!-- Stats -->
    <div class="bento stats-bento">
      <section class="card card-pad span-6">
        <div class="stat">
          <span class="stat__label">
            <span class="stat__icon stat__icon--success">
              <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><path d="m9 11 3 3L22 4" /></svg>
            </span>
            {{ PAGES.CONTRACTS.ACTIVE_CONTRACTS }}
          </span>
          <span class="display-number">{{ stats.active }}</span>
        </div>
      </section>
      <section class="card card-pad span-3">
        <div class="stat">
          <span class="stat__label">
            <span class="stat__icon stat__icon--error">
              <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" /><path d="M12 9v4" /><path d="M12 17h.01" /></svg>
            </span>
            {{ PAGES.CONTRACTS.EXPIRED_CONTRACTS }}
          </span>
          <span class="stat__value">{{ stats.expired }}</span>
        </div>
      </section>
      <section class="card card-pad span-3">
        <div class="stat">
          <span class="stat__label">
            <span class="stat__icon">
              <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" /><path d="M14 2v4a2 2 0 0 0 2 2h4" /></svg>
            </span>
            {{ PAGES.CONTRACTS.DRAFT_CONTRACTS }}
          </span>
          <span class="stat__value">{{ stats.draft }}</span>
        </div>
      </section>
    </div>

    <!-- Filters -->
    <FilterBar class="contracts-filter">
      <template #search>
        <input
          v-model="search"
          type="text"
          class="input input-search"
          placeholder="搜尋合約編號、會員姓名..."
          aria-label="搜尋合約"
          @input="handleSearch"
        />
      </template>
      <template #filters>
        <select v-model="selectedBranch" class="input filter-select" aria-label="分店">
          <option value="">{{ MESSAGES.COMMON.ALL_BRANCHES }}</option>
          <option v-for="branch in branches" :key="branch.id" :value="branch.id">
            {{ branch.name }}
          </option>
        </select>
      </template>
      <div class="chips status-chips" role="group" aria-label="合約狀態">
        <button
          v-for="opt in statusOptions"
          :key="opt.value"
          type="button"
          class="chip"
          :aria-pressed="selectedStatus === opt.value"
          @click="selectedStatus = opt.value as ContractStatus | ''"
        >
          {{ opt.label }}
        </button>
      </div>
      <template #actions>
        <button v-if="isStoreManager" type="button" class="btn btn-tinted-gray" @click="handleExport()">匯出全部篩選結果</button>
      </template>
    </FilterBar>

    <!-- Data Table -->
    <DataTable
      v-model:selected="selectedIds"
      :data="contracts"
      :columns="columns"
      :loading="isLoading"
      :loading-message="MESSAGES.ACTIONS.LOADING"
      :empty-title="PAGES.CONTRACTS.NO_CONTRACTS"
      :empty-description="PAGES.CONTRACTS.NO_CONTRACTS_HINT"
      empty-icon="files"
      :empty-action-label="PAGES.CONTRACTS.ADD_CONTRACT"
      empty-action-to="/contracts/new"
      row-clickable
      show-actions
      selectable
      @row-click="handleRowClick"
    >
      <!-- Batch Actions -->
      <template #batch-actions="{ count }">
        <div class="batch-toolbar">
          <div class="batch-info">
            <span class="batch-count">已選擇 {{ count }} 份合約</span>
            <button type="button" class="btn btn-ghost btn-small" @click="selectedIds = []">
              清除選擇
            </button>
          </div>
          <div class="batch-actions">
            <button v-if="isStoreManager" type="button" class="btn btn-secondary btn-small" @click="handleExport(true)">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" x2="12" y1="15" y2="3" />
              </svg>
              匯出
            </button>
          </div>
        </div>
      </template>
      <!-- Contract Number Cell -->
      <template #contractNo="{ row }">
        <code class="item-code">{{ row.contractNo }}</code>
      </template>

      <!-- Member Cell -->
      <template #member="{ row }">
        <div class="member-cell">
          <AppAvatar :name="row.member?.fullName" size="md" variant="blue" />
          <div class="member-info">
            <span class="member-name">{{ row.member?.fullName || '—' }}</span>
            <span class="member-code text-caption text-secondary">{{ row.member?.memberCode }}</span>
          </div>
        </div>
      </template>

      <!-- Period Cell -->
      <template #period="{ row }">
        <div class="date-range">
          <span>{{ formatDate(row.startDate) }}</span>
          <span class="date-separator" aria-hidden="true">→</span>
          <span><template v-if="row.plan?.planType === 'COUNT_BASED'">{{ PAGES.CONTRACTS.REFUNDABLE_UNTIL + ' ' }}</template>{{ formatDate(row.endDate) }}</span>
        </div>
      </template>

      <!-- Amount Cell -->
      <template #amount="{ row }">
        <span class="amount">{{ formatCurrency(row.totalAmount) }}</span>
      </template>

      <!-- Payment Status Cell -->
      <template #paymentStatus="{ row }">
        <AppBadge
          class="badge--dot"
          :label="getPaymentStatusBadge(row.displayPaymentStatus).label"
          :variant="getPaymentStatusBadge(row.displayPaymentStatus).variant"
        />
      </template>

      <!-- Contract Status Cell -->
      <template #contractStatus="{ row }">
        <AppBadge
          class="badge--dot"
          :label="getContractStatusBadge(row.status).label"
          :variant="getContractStatusBadge(row.status).variant"
        />
      </template>

      <!-- Actions Cell -->
      <template #actions="{ row }">
        <div class="actions-row">
          <NuxtLink :to="`/contracts/${row.id}`" class="action-btn" :title="MESSAGES.ACTIONS.VIEW_DETAILS">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </NuxtLink>
        </div>
      </template>
    </DataTable>
  </PageContainer>
</template>

<style scoped>
.filter-select {
  min-width: 160px;
}

.stats-bento {
  margin-bottom: var(--space-lg);
}

.stat__icon--success {
  background: var(--color-success-light);
  color: var(--color-success-ink);
}

.stat__icon--error {
  background: var(--color-error-light);
  color: var(--color-error-ink);
}

@media (min-width: 1025px) { .contracts-filter { flex-wrap: wrap; } } /* below that FilterBar stacks its children */
.contracts-filter :deep(.search-wrapper) { min-width: min(260px, 100%); }
.status-chips {
  flex: 1 0 100%;
  order: 3;
}
.status-chips .chip[aria-pressed='true'] { background: var(--color-text-primary); color: var(--color-bg-primary); }
.stats-bento .stat { height: 100%; justify-content: space-between; }

.item-code {
  font: 600 13px/1.4 var(--font-mono);
  letter-spacing: 0;
  padding: 3px 10px;
  background: var(--color-bg-tertiary);
  border-radius: 8px;
  color: var(--color-text-secondary);
  white-space: nowrap;
}

/* Member Cell */
.member-cell {
  display: flex;
  align-items: center;
  gap: var(--space-md);
}

.member-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.member-name {
  font-weight: 500;
  color: var(--color-text-primary);
}

/* Date Range */
.date-range {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  font-size: 14px;
  color: var(--color-text-secondary);
}

.date-separator {
  color: var(--color-text-tertiary);
}

/* Amount */
.amount {
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

/* Actions */
.actions-row {
  display: flex;
  gap: var(--space-xs);
}

.action-btn {
  width: 32px;
  height: 32px;
  border-radius: var(--radius-sm);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-secondary);
  transition: all var(--duration-fast) var(--ease-out);
}

.action-btn:hover {
  background: var(--color-accent-light);
  color: var(--color-accent-ink);
}

/* Batch Toolbar */
.batch-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--space-md) var(--space-lg);
  background: var(--color-accent-light);
  border-bottom: 1px solid var(--color-accent);
}

.batch-info {
  display: flex;
  align-items: center;
  gap: var(--space-md);
}

.batch-count {
  font-size: 14px;
  font-weight: 500;
  color: var(--color-accent);
}

.batch-actions {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.batch-actions .btn {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
}
</style>
