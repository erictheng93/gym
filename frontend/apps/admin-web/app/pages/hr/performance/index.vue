<script lang="ts">
const reviewDateFormatter = new Intl.DateTimeFormat('zh-TW')

const formatDate = (dateStr: string | null) => {
  if (!dateStr) return '—'
  const d = new Date(dateStr)
  return isNaN(d.getTime()) ? '—' : reviewDateFormatter.format(d)
}

const columns = [
  { key: 'employee', label: '員工', slot: 'employee' },
  { key: 'review_period', label: '考核期間' },
  { key: 'review_type', label: '類型', slot: 'type' },
  { key: 'score', label: '分數', slot: 'score' },
  { key: 'status', label: '狀態', slot: 'status' },
  { key: 'date_created', label: '建立日期', format: (v: string) => formatDate(v), align: 'right' as const }
]

const TYPE_BADGE: Record<string, string> = { MONTHLY: 'badge-accent', QUARTERLY: 'badge-purple', ANNUAL: 'badge-warning' }
// ring: r=17.5 on a 40 viewbox
const RING_LEN = 110
const scoreTone = (n: number) => n >= 80 ? 'good' : n >= 60 ? 'warning' : 'poor'
const ringOffset = (n: number) => RING_LEN * (1 - Math.min(Math.max(n, 0), 100) / 100)

const typeOptions = [
  { value: '', label: '全部類型' },
  { value: 'MONTHLY', label: '月考核' },
  { value: 'QUARTERLY', label: '季考核' },
  { value: 'ANNUAL', label: '年度考核' }
]

const statusOptions = [
  { value: '', label: '全部狀態' },
  { value: 'DRAFT', label: '草稿' },
  { value: 'SUBMITTED', label: '待審核' },
  { value: 'APPROVED', label: '已核准' }
]
</script>

<script setup lang="ts">
/**
 * 績效考核列表頁面
 */
import { MESSAGES, PAGINATION } from '~/constants'
import { usePerformance, useHrAccess } from '~/composables/hr'

definePageMeta({
  middleware: 'auth'
})

const { currentEmployee } = useAuth()
// the employee is restored client-side only: render the personal tab after mount to keep hydration clean
const mounted = ref(false)
onMounted(() => { mounted.value = true })
const { canViewHr } = useHrAccess()

const {
  reviews,
  totalCount,
  isLoading,
  fetchReviews,
  getStatusLabel,
  getStatusVariant,
  getReviewTypeLabel
} = usePerformance()

// Filter state
const activeTab = ref<'all' | 'pending' | 'mine'>('all')
const selectedType = ref('')
const selectedStatus = ref('')
const currentPage = ref(1)
const pageSize = PAGINATION.DEFAULT_PAGE_SIZE

const totalPages = computed(() => Math.ceil(totalCount.value / pageSize))

// Load reviews
const loadReviews = async () => {
  if (!canViewHr.value) return
  const filters: Record<string, unknown> = {
    page: currentPage.value,
    limit: pageSize,
    review_type: selectedType.value || undefined,
    status: selectedStatus.value || undefined
  }

  if (activeTab.value === 'pending') {
    filters.status = 'SUBMITTED'
  } else if (activeTab.value === 'mine') {
    // no linked employee record: an undefined filter would list everybody's reviews
    if (!currentEmployee.value?.id) {
      return
    }
    filters.employee_id = currentEmployee.value.id
  }

  await fetchReviews(filters)
}

// Watch filters
watch([activeTab, selectedType, selectedStatus], () => {
  if (currentPage.value === 1) loadReviews()
  else currentPage.value = 1
})

watch(currentPage, loadReviews)

onMounted(loadReviews)

// Row click
const handleRowClick = (review: typeof reviews.value[0]) => {
  navigateTo(`/hr/performance/${review.id}`)
}
</script>

<template>
  <PageContainer class="page">
    <!-- Header -->
    <PageHeader
      title="績效考核"
      description="管理員工績效考核與 KPI 追蹤"
      action-label="新增考核"
      action-to="/hr/performance/new"
      action-icon="clipboard-check"
    >
      <template #actions>
        <NuxtLink to="/hr/performance/templates" class="btn btn-tinted-gray">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
            <polyline points="14 2 14 8 20 8" />
          </svg>
          KPI 範本
        </NuxtLink>
        <NuxtLink to="/hr/performance/dashboard" class="btn btn-ghost">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 3v18h18" />
            <path d="m19 9-5 5-4-4-3 3" />
          </svg>
          團隊儀表板
        </NuxtLink>
      </template>
    </PageHeader>

    <EmptyState
      v-if="!canViewHr"
      title="無權限"
      description="績效考核僅限管理員與店長檢視"
      icon="alert-circle"
    />

    <template v-else>
      <FilterBar>
        <template #filters>
          <div class="segmented" role="group" aria-label="考核範圍">
            <button :aria-pressed="activeTab === 'all'" @click="activeTab = 'all'">全部考核</button>
            <button :aria-pressed="activeTab === 'pending'" @click="activeTab = 'pending'">待審核</button>
            <button v-if="mounted && currentEmployee?.id" :aria-pressed="activeTab === 'mine'" @click="activeTab = 'mine'">我的考核</button>
          </div>
          <select v-model="selectedType" class="select filter-select" aria-label="考核類型">
            <option v-for="opt in typeOptions" :key="opt.value" :value="opt.value">
              {{ opt.label }}
            </option>
          </select>
          <select v-if="activeTab === 'all'" v-model="selectedStatus" class="select filter-select" aria-label="考核狀態">
            <option v-for="opt in statusOptions" :key="opt.value" :value="opt.value">
              {{ opt.label }}
            </option>
          </select>
        </template>
      </FilterBar>

      <!-- Stats -->
      <StatsBar :count="totalCount" label="筆考核紀錄" />

      <!-- Data Table -->
      <DataTable
        :data="reviews"
        :columns="columns"
        :loading="isLoading"
        :loading-message="MESSAGES.ACTIONS.LOADING"
        empty-title="暫無考核紀錄"
        empty-description="點擊上方按鈕新增第一筆考核"
        empty-icon="clipboard"
        empty-action-label="新增考核"
        empty-action-to="/hr/performance/new"
        row-clickable
        @row-click="handleRowClick"
      >
        <!-- Employee Cell -->
        <template #employee="{ row }">
          <div class="employee-cell">
            <span class="avatar avatar--lavender">{{ (row.employee?.full_name || '?').charAt(0) }}</span>
            <div class="employee-info">
              <span class="employee-name">{{ row.employee?.full_name }}</span>
              <span class="employee-code">{{ row.employee?.employee_code }}</span>
            </div>
          </div>
        </template>

        <!-- Type Cell -->
        <template #type="{ row }">
          <span class="badge" :class="TYPE_BADGE[row.review_type]">
            {{ getReviewTypeLabel(row.review_type) }}
          </span>
        </template>

        <!-- Score Cell -->
        <template #score="{ row }">
          <div v-if="row.score != null" class="score-display" :class="scoreTone(row.score)">
            <span class="ringbox">
              <svg class="ring" viewBox="0 0 40 40" aria-hidden="true">
                <circle class="ring-track" cx="20" cy="20" r="17.5" />
                <circle class="ring-fill" cx="20" cy="20" r="17.5" :stroke-dasharray="RING_LEN" :stroke-dashoffset="ringOffset(row.score)" />
              </svg>
              <span>{{ Math.round(row.score) }}</span>
            </span>
            <small>/ 100</small>
          </div>
          <span v-else class="text-secondary">—</span>
        </template>

        <!-- Status Cell -->
        <template #status="{ row }">
          <AppBadge
            class="badge--dot"
            :label="getStatusLabel(row.status)"
            :variant="getStatusVariant(row.status)"
          />
        </template>

        <!-- Pagination -->
        <template #footer>
          <DataPagination
            v-model="currentPage"
            :total-pages="totalPages"
            :prev-label="MESSAGES.ACTIONS.PREV_PAGE"
            :next-label="MESSAGES.ACTIONS.NEXT_PAGE"
          />
        </template>
      </DataTable>
    </template>
  </PageContainer>
</template>

<style scoped>
.filter-select { min-width: 140px; width: auto; }

.employee-cell { display: flex; align-items: center; gap: var(--space-md); }
.employee-info { display: flex; flex-direction: column; }
.employee-name { font-weight: 600; color: var(--color-text-primary); }
.employee-code { font-size: 12px; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }

.score-display { display: flex; align-items: center; gap: 8px; --size: 40px; --stroke: 5px; --tone: var(--color-success); }
.score-display.warning { --tone: var(--color-warning); }
.score-display.poor { --tone: var(--color-error); }
.score-display small { font-size: 12px; color: var(--color-text-secondary); }
.ringbox { position: relative; width: 40px; height: 40px; flex-shrink: 0; }
.ringbox .ring { display: block; transform: rotate(-90deg); --size: 40px; --stroke: 5px; --len: 110; }
.ringbox .ring-fill { stroke: var(--tone); }
.ringbox > span { position: absolute; inset: 0; display: grid; place-items: center; font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums; }
</style>
