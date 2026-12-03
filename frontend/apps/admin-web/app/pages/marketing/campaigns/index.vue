<script lang="ts">
const TYPE_OPTIONS = [
  { value: '', label: '全部類型' },
  { value: 'PROMOTION', label: '促銷活動' },
  { value: 'REFERRAL', label: '推薦活動' },
  { value: 'SEASONAL', label: '季節活動' },
  { value: 'MEMBERSHIP', label: '會籍活動' },
  { value: 'EVENT', label: '線下活動' },
  { value: 'OTHER', label: '其他' }
]

// The backend can only filter on "running now" (isActive and today inside the date range)
const STATUS_OPTIONS = [
  { value: '', label: '全部活動' },
  { value: 'ACTIVE', label: '僅進行中' }
]

const CAMPAIGN_DATE_FORMATTER = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric'
})

const CAMPAIGN_CURRENCY_FORMATTER = new Intl.NumberFormat('zh-TW', {
  style: 'currency',
  currency: 'TWD',
  maximumFractionDigits: 0
})

const formatDate = (dateStr: string | null) => {
  if (!dateStr) return '—'
  const d = new Date(dateStr)
  return isNaN(d.getTime()) ? '—' : CAMPAIGN_DATE_FORMATTER.format(d)
}

const formatCurrency = (amount: number | string) => {
  return CAMPAIGN_CURRENCY_FORMATTER.format(Number(amount))
}

const PROGRESS_COLOR: Record<string, string> = {
  ACTIVE: 'var(--color-accent)',
  SCHEDULED: 'var(--color-warning)',
  ENDED: 'var(--color-text-quaternary)',
  INACTIVE: 'var(--color-text-quaternary)'
}

// Badge tint per campaign type (pastel + ink text, AA)
const TYPE_BADGE: Record<string, string> = {
  PROMOTION: 'badge-warning',
  SEASONAL: 'badge-success',
  REFERRAL: 'badge-accent',
  MEMBERSHIP: 'badge-purple',
  EVENT: 'badge-teal'
}

const DAY_MS = 86_400_000
const dayNum = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`)

/** Where today falls inside start..end, 0-100 */
const periodPercent = (start: string, end: string, today: string) => {
  const s = dayNum(start)
  const total = dayNum(end) - s + DAY_MS
  if (!Number.isFinite(total) || total <= 0) return 0
  return Math.min(100, Math.max(0, Math.round(((dayNum(today) - s + DAY_MS) / total) * 100)))
}

const COLUMNS = [
  { key: 'name', label: '活動名稱', slot: 'name' },
  { key: 'campaignType', label: '類型', slot: 'type' },
  { key: 'date_range', label: '活動期間', slot: 'dates' },
  { key: 'budget', label: '預算', slot: 'budget', align: 'right' as const },
  { key: 'status', label: '狀態', slot: 'status' }
]
</script>

<script setup lang="ts">
/**
 * 行銷活動列表頁面
 */
import { toLocalDateString } from '@gym-nexus/shared/utils'
import { MESSAGES, PAGINATION } from '~/constants'

definePageMeta({
  middleware: 'auth'
})

const {
  campaigns,
  totalCount,
  isLoading,
  fetchCampaigns,
  getCampaignState,
  getStatusLabel,
  getStatusVariant,
  getTypeLabel
} = useCampaigns()

// Filter state
const selectedType = ref('')
const selectedStatus = ref('')
const currentPage = ref(1)
const pageSize = PAGINATION.DEFAULT_PAGE_SIZE

const totalPages = computed(() => Math.ceil(totalCount.value / pageSize))

// Load campaigns
const loadCampaigns = async () => {
  await fetchCampaigns({
    page: currentPage.value,
    limit: pageSize,
    campaignType: selectedType.value || undefined,
    activeOnly: selectedStatus.value === 'ACTIVE'
  })
}

watch([selectedType, selectedStatus], () => {
  currentPage.value = 1
  loadCampaigns()
})

watch(currentPage, loadCampaigns)

onMounted(loadCampaigns)

// Row click
const today = toLocalDateString()
const progressOf = (row: typeof campaigns.value[0]) => {
  const state = getCampaignState(row)
  return {
    width: `${state === 'SCHEDULED' ? 0 : periodPercent(row.startDate, row.endDate, today)}%`,
    background: PROGRESS_COLOR[state]
  }
}

const handleRowClick = (campaign: typeof campaigns.value[0]) => {
  navigateTo(`/marketing/campaigns/${campaign.id}`)
}
</script>

<template>
  <div class="page">
    <PageHeader
      title="行銷活動"
      description="管理促銷活動、季節活動與推薦計劃"
      action-label="新增活動"
      action-to="/marketing/campaigns/new"
      action-icon="megaphone"
    />

    <FilterBar>
      <div class="chips" role="group" aria-label="活動類型">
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
      <div class="segmented" role="group" aria-label="活動狀態">
        <button
          v-for="opt in STATUS_OPTIONS"
          :key="opt.value"
          type="button"
          :aria-pressed="selectedStatus === opt.value"
          @click="selectedStatus = opt.value"
        >
          {{ opt.label }}
        </button>
      </div>
    </FilterBar>

    <StatsBar :count="totalCount" label="個活動" />

    <DataTable
      :data="campaigns"
      :columns="COLUMNS"
      :loading="isLoading"
      :loading-message="MESSAGES.ACTIONS.LOADING"
      empty-title="暫無活動"
      empty-description="點擊上方按鈕新增第一個活動"
      empty-icon="megaphone"
      empty-action-label="新增活動"
      empty-action-to="/marketing/campaigns/new"
      row-clickable
      @row-click="handleRowClick"
    >
      <template #name="{ row }">
        <div class="name">
          <b>{{ row.name }}</b>
          <span v-if="row.description">{{ row.description }}</span>
        </div>
      </template>

      <template #type="{ row }">
        <span class="badge pill-type" :class="TYPE_BADGE[row.campaignType ?? '']">
          {{ getTypeLabel(row.campaignType) }}
        </span>
      </template>

      <template #dates="{ row }">
        <div class="span">
          <div class="span__dates">
            <span>{{ formatDate(row.startDate) }}</span>
            <span class="dim">{{ formatDate(row.endDate) }}</span>
          </div>
          <div class="progress"><span :style="progressOf(row)" /></div>
        </div>
      </template>

      <template #budget="{ row }">
        <span v-if="row.budget" class="amt">{{ formatCurrency(row.budget) }}</span>
        <span v-else class="dim">—</span>
      </template>

      <template #status="{ row }">
        <AppBadge
          :label="getStatusLabel(getCampaignState(row))"
          :variant="getStatusVariant(getCampaignState(row))"
        />
      </template>

      <template #footer>
        <DataPagination
          v-model="currentPage"
          :total-pages="totalPages"
          :total="totalCount"
          :prev-label="MESSAGES.ACTIONS.PREV_PAGE"
          :next-label="MESSAGES.ACTIONS.NEXT_PAGE"
        />
      </template>
    </DataTable>
  </div>
</template>

<style scoped>
.chips {
  flex: 1;
  min-width: 0;
}

.name b {
  display: block;
  font-weight: 600;
  line-height: 1.35;
}

.name span {
  display: block;
  max-width: 320px;
  overflow: hidden;
  font-size: var(--fs-caption);
  color: var(--color-text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pill-type {
  height: 24px;
  padding: 0 11px;
}

.span {
  min-width: 210px;
}

.span__dates {
  display: flex;
  justify-content: space-between;
  margin-bottom: 7px;
  font-size: var(--fs-footnote);
  font-variant-numeric: tabular-nums;
}

.span .progress {
  height: 5px;
}

.amt {
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.dim {
  color: var(--color-text-secondary);
}
</style>
