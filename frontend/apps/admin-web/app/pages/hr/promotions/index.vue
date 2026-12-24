<script lang="ts">
const TYPE_OPTIONS = [
  { value: '', label: '全部類型' },
  { value: 'PROMOTION', label: '升遷' },
  { value: 'TRANSFER', label: '調動' },
  { value: 'DEMOTION', label: '降職' }
]

const PROMOTION_DATE_FORMATTER = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: 'long',
  day: 'numeric'
})

const TYPE_BADGE_CLASS_MAP: Record<string, string> = {
  PROMOTION: 'badge-success',
  TRANSFER: 'badge-accent',
  DEMOTION: 'badge-warning'
}

const formatDate = (dateStr: string | null) => {
  if (!dateStr) return '—'
  const d = new Date(dateStr)
  return isNaN(d.getTime()) ? '—' : PROMOTION_DATE_FORMATTER.format(d)
}

const getTypeBadgeClass = (type: string) => {
  return TYPE_BADGE_CLASS_MAP[type] || ''
}

const COLUMNS = [
  { key: 'employee', label: '員工', slot: 'employee' },
  { key: 'type', label: '異動類型', slot: 'type' },
  { key: 'change', label: '異動內容', slot: 'change' },
  { key: 'effective_date', label: '生效日期', format: (v: string) => formatDate(v) },
  { key: 'new_base_salary', label: '新底薪', slot: 'salary', align: 'right' as const }
]
</script>

<script setup lang="ts">
/**
 * 員工異動紀錄頁面
 */
import { MESSAGES, PAGINATION } from '~/constants'
import { usePayroll, useHrAccess } from '~/composables/hr'

definePageMeta({
  middleware: 'auth'
})

const {
  promotions,
  promotionCount,
  isPromotionLoading,
  fetchPromotions,
  getPromotionTypeLabel,
  formatCurrency
} = usePayroll()
const { canViewHr, canManagePromotions } = useHrAccess()
const { branches, fetchBranches } = useBranches()
const { jobTitles, fetchJobTitles } = useJobTitles()

// The API sends only ids for the from/to title and branch; resolve the names here
const branchName = (id: string | null) => (id ? branches.value.find(b => b.id === id)?.name ?? '—' : '—')
const jobTitleName = (id: string | null) => (id ? jobTitles.value.find(j => j.id === id)?.name ?? '—' : '—')

// Filter state
const selectedType = ref('')
const currentPage = ref(1)
const pageSize = PAGINATION.DEFAULT_PAGE_SIZE

const totalPages = computed(() => Math.ceil(promotionCount.value / pageSize))

// Load promotions
const loadPromotions = async () => {
  if (!canViewHr.value) return
  await fetchPromotions({
    page: currentPage.value,
    limit: pageSize,
    type: selectedType.value || undefined
  })
}

watch([selectedType], () => {
  if (currentPage.value === 1) loadPromotions()
  else currentPage.value = 1
})

watch(currentPage, loadPromotions)

onMounted(async () => {
  await Promise.all([loadPromotions(), canViewHr.value ? fetchBranches() : undefined, canViewHr.value ? fetchJobTitles() : undefined])
})
</script>

<template>
  <PageContainer class="page">
    <!-- Header -->
    <PageHeader
      title="員工異動紀錄"
      description="管理員工升遷、調動、降職等異動"
      :action-label="canManagePromotions ? '新增異動' : undefined"
      action-to="/hr/promotions/new"
      action-icon="user-plus"
    />

    <EmptyState
      v-if="!canViewHr"
      title="無權限"
      description="異動紀錄僅限管理員與店長檢視"
      icon="alert-circle"
    />

    <template v-else>
      <!-- Filters -->
      <div class="chips promo-chips" role="group" aria-label="異動類型">
        <button
          v-for="opt in TYPE_OPTIONS"
          :key="opt.value"
          type="button"
          class="chip"
          :aria-pressed="selectedType === opt.value"
          @click="selectedType = opt.value"
        >
          {{ opt.label }}
        </button>
      </div>

      <!-- Data Table -->
      <DataTable
        :data="promotions"
        :columns="COLUMNS"
        :loading="isPromotionLoading"
        :loading-message="MESSAGES.ACTIONS.LOADING"
        empty-title="暫無異動紀錄"
        empty-description="點擊上方按鈕新增第一筆異動"
        empty-icon="users"
        :empty-action-label="canManagePromotions ? '新增異動' : undefined"
        empty-action-to="/hr/promotions/new"
      >
        <!-- Employee Cell -->
        <template #employee="{ row }">
          <div class="employee-cell">
            <span class="avatar">{{ (row.employee?.full_name || '?').charAt(0) }}</span>
            <div class="employee-info">
              <span class="employee-name">{{ row.employee?.full_name }}</span>
              <span class="employee-code">{{ row.employee?.employee_code }}</span>
            </div>
          </div>
        </template>

        <!-- Type Cell -->
        <template #type="{ row }">
          <span class="badge badge--dot" :class="getTypeBadgeClass(row.type)">
            {{ getPromotionTypeLabel(row.type) }}
          </span>
        </template>

        <!-- Change Cell -->
        <template #change="{ row }">
          <div class="change-info">
            <div v-if="row.to_job_title_id" class="change-row">
              <span class="change-label">職稱</span>
              <span class="change-from">{{ jobTitleName(row.from_job_title_id) }}</span>
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M5 12h14" /><path d="m12 5 7 7-7 7" />
              </svg>
              <span class="change-to">{{ jobTitleName(row.to_job_title_id) }}</span>
            </div>
            <div v-if="row.to_branch_id" class="change-row">
              <span class="change-label">分店</span>
              <span class="change-from">{{ branchName(row.from_branch_id) }}</span>
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M5 12h14" /><path d="m12 5 7 7-7 7" />
              </svg>
              <span class="change-to">{{ branchName(row.to_branch_id) }}</span>
            </div>
          </div>
        </template>

        <!-- Salary Cell -->
        <template #salary="{ row }">
          <span v-if="row.new_base_salary" class="salary-amount">
            {{ formatCurrency(row.new_base_salary) }}
          </span>
          <span v-else class="text-secondary">—</span>
        </template>

        <!-- Pagination -->
        <template #footer>
          <div class="promo-foot">
            <span>共 <b>{{ promotionCount }}</b> 筆異動紀錄</span>
            <DataPagination
              v-model="currentPage"
              :total-pages="totalPages"
              :prev-label="MESSAGES.ACTIONS.PREV_PAGE"
              :next-label="MESSAGES.ACTIONS.NEXT_PAGE"
            />
          </div>
        </template>
      </DataTable>
    </template>
  </PageContainer>
</template>

<style scoped>
.promo-chips { margin-bottom: var(--space-md); }
.employee-cell { display: flex; align-items: center; gap: var(--space-md); }
.employee-info { display: flex; flex-direction: column; }
.employee-name { font-weight: 600; color: var(--color-text-primary); }
.employee-code { font-size: 12px; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }

.change-info { display: flex; flex-direction: column; gap: var(--space-xs); }
.change-row { display: flex; align-items: center; gap: 6px; font-size: 14px; }
.change-label { color: var(--color-text-secondary); font-size: 12px; min-width: 28px; }
.change-from { color: var(--color-text-secondary); }
.change-row svg { color: var(--color-text-secondary); flex-shrink: 0; }
.change-to { color: var(--color-text-primary); font-weight: 600; }

.salary-amount { font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }

.promo-foot { display: flex; align-items: center; justify-content: space-between; gap: var(--space-md); padding: 14px 20px; border-top: 1px solid var(--color-divider); font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.promo-foot b { color: var(--color-text-primary); font-variant-numeric: tabular-nums; }
</style>
