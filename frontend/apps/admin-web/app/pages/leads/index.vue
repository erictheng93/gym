<script lang="ts">
const STATUS_OPTIONS = [
  { value: '', label: '全部狀態' },
  { value: 'NEW', label: '新建' },
  { value: 'CONTACTED', label: '已聯繫' },
  { value: 'QUALIFIED', label: '有意願' },
  { value: 'TRIAL', label: '體驗中' },
  { value: 'NEGOTIATION', label: '洽談中' },
  { value: 'CONVERTED', label: '已轉換' },
  { value: 'LOST', label: '已流失' }
]

const LEAD_DATE_FORMATTER = new Intl.DateTimeFormat('zh-TW')

const formatDate = (dateStr: string | null) => {
  if (!dateStr) return '—'
  return LEAD_DATE_FORMATTER.format(new Date(dateStr))
}

const STAGE_ORDER = ['NEW', 'CONTACTED', 'QUALIFIED', 'TRIAL', 'NEGOTIATION', 'CONVERTED']

const STATUS_BADGE: Record<string, string> = {
  NEW: 'badge-teal',
  CONTACTED: 'badge-accent',
  QUALIFIED: 'badge-accent',
  TRIAL: 'badge-purple',
  NEGOTIATION: 'badge-warning',
  CONVERTED: 'badge-success',
  LOST: ''
}

const SOURCE_BADGE: Record<string, string> = {
  SOCIAL_MEDIA: 'src-social',
  WEBSITE: 'badge-accent',
  REFERRAL: 'badge-purple',
  WALK_IN: 'badge-success',
  EVENT: 'badge-warning',
  AD: 'src-ad',
  OTHER: ''
}

// Filled stage dots: LOST shows none, CONVERTED all six
const stageDots = (status: string) => {
  const idx = STAGE_ORDER.indexOf(status)
  return STAGE_ORDER.map((_, i) => idx >= 0 && i <= idx)
}

const AVATAR_TONES = ['avatar--lavender', 'avatar--mint', 'avatar--peach', 'avatar--rose']
const avatarTone = (name: string | undefined) => AVATAR_TONES[(name?.charCodeAt(0) ?? 0) % AVATAR_TONES.length]

const COLUMNS = [
  { key: 'fullName', label: '姓名', slot: 'name' },
  { key: 'phone', label: '電話' },
  { key: 'source', label: '來源', slot: 'source' },
  { key: 'status', label: '跟進階段', slot: 'status' },
  { key: 'assignedTo', label: '負責人', slot: 'assignee', hideOnMobile: true },
  { key: 'createdAt', label: '建立日期', format: (v: string) => formatDate(v), hideOnMobile: true }
]
</script>

<script setup lang="ts">
import { useStoreManager } from '~/composables/useStoreManager'
import { exportList } from '~/utils/export-list'
/**
 * 潛在客戶管理頁面
 *
 * 支援篩選、批次操作、狀態管理
 */
import { MESSAGES, PAGINATION, TIMING } from '~/constants'

const { isStoreManager } = useStoreManager()

definePageMeta({
  middleware: 'auth'
})

// Data fetching
const {
  leads,
  totalCount,
  isLoading,
  fetchLeads,
  deleteLead,
  assignLead,
  getStatusLabel,
  getSourceLabel
} = useLeads()
const { branches, fetchBranches } = useBranches()
const { user } = useAuth()
const canSelectAssignee = computed(() => user.value?.role === 'admin' ||
  (user.value?.role !== 'marketing' && user.value?.permissions?.employees?.read === true))
const { fetchAllEmployees } = useEmployees()
const employees = ref<Awaited<ReturnType<typeof fetchAllEmployees>>>([])
const toast = useToast()
const { confirm } = useConfirm()

// Filter state
const search = ref('')
const selectedBranch = ref('')
const selectedStatus = ref('')
const selectedAssignee = ref('')
const currentPage = ref(1)
const pageSize = PAGINATION.DEFAULT_PAGE_SIZE

// Batch selection state
const selectedIds = ref<string[]>([])

const totalPages = computed(() => Math.ceil(totalCount.value / pageSize))

// Load leads with current filters
const loadLeads = async () => {
  await fetchLeads({
    page: currentPage.value,
    limit: pageSize,
    search: search.value || undefined,
    branchId: selectedBranch.value || undefined,
    status: selectedStatus.value || undefined,
    assignedToId: selectedAssignee.value || undefined
  })
}

// Debounced search
let searchTimeout: ReturnType<typeof setTimeout>
const handleSearch = () => {
  clearTimeout(searchTimeout)
  searchTimeout = setTimeout(() => {
    if (currentPage.value === 1) loadLeads()
    else currentPage.value = 1
  }, TIMING.DEBOUNCE)
}

// Watch filters
watch([selectedBranch, selectedStatus, selectedAssignee], () => {
  if (currentPage.value === 1) loadLeads()
  else currentPage.value = 1
})

watch(currentPage, () => {
  loadLeads()
})

onMounted(async () => {
  await Promise.all([loadLeads(), fetchBranches(), canSelectAssignee.value && fetchAllEmployees().then(rows => { employees.value = rows })])
})

onBeforeUnmount(() => {
  clearTimeout(searchTimeout)
})

// Row click handler
const handleRowClick = (lead: typeof leads.value[0]) => {
  navigateTo(`/leads/${lead.id}`)
}

// Batch action handlers
const assigningIds = new Set<string>()
const isDeletingBatch = ref(false)

const handleBatchAssign = async (employeeId: string) => {
  const chosen = [...selectedIds.value]
  if (chosen.length === 0) return

  const confirmed = await confirm({
    title: '批量指派',
    message: `確定要將 ${chosen.length} 筆潛在客戶指派給此業務嗎？`,
    confirmText: '確定指派',
    confirmVariant: 'primary'
  })
  showAssignModal.value = false

  if (!confirmed) return

  const ids = chosen.filter(id => !assigningIds.has(id))
  if (ids.length === 0) return
  const employee = employees.value.find(e => e.id === employeeId)
  const previous = new Map<string, Pick<typeof leads.value[number], 'assignedToId' | 'assignedTo'>>()
  for (const row of leads.value) {
    if (!ids.includes(row.id)) continue
    previous.set(row.id, { assignedToId: row.assignedToId, assignedTo: row.assignedTo })
    row.assignedToId = employeeId
    if (employee) row.assignedTo = { id: employeeId, fullName: employee.fullName }
  }
  ids.forEach(id => assigningIds.add(id))
  selectedIds.value = selectedIds.value.filter(id => !ids.includes(id))

  // assignLead shows the backend's reason itself and resolves null on failure
  const results = await Promise.all(ids.map(id => assignLead(id, employeeId)))
  ids.forEach(id => assigningIds.delete(id))
  const failedIds = ids.filter((_, i) => !results[i])
  for (const id of failedIds) {
    const row = leads.value.find(lead => lead.id === id)
    const before = previous.get(id)
    if (!row || !before || row.assignedToId !== employeeId) continue
    Object.assign(row, before)
    if (!selectedIds.value.includes(id)) selectedIds.value = [...selectedIds.value, id]
  }
  const succeeded = ids.length - failedIds.length
  if (succeeded > 0) toast.success(`成功指派 ${succeeded} 筆潛在客戶`)
  if (failedIds.length > 0) toast.error(`${failedIds.length} 筆潛在客戶指派失敗`)
  // A reload while another assignment is in flight would show its old values
  if (assigningIds.size === 0) await loadLeads()
}

const handleBatchDelete = async () => {
  const ids = [...selectedIds.value]
  if (ids.length === 0 || isDeletingBatch.value) return

  const confirmed = await confirm({
    title: '批量刪除',
    message: `確定要刪除 ${ids.length} 筆潛在客戶嗎？此操作無法復原。`,
    confirmText: '確定刪除',
    confirmVariant: 'danger'
  })

  if (!confirmed || isDeletingBatch.value) return

  isDeletingBatch.value = true
  let results: boolean[]
  try {
    // deleteLead shows the backend's reason itself and resolves false on failure
    results = await Promise.all(ids.map(id => deleteLead(id)))
  } finally {
    isDeletingBatch.value = false
  }
  const succeeded = results.filter(Boolean).length
  const failed = results.length - succeeded
  if (succeeded > 0) toast.success(`成功刪除 ${succeeded} 筆潛在客戶`)
  if (failed > 0) toast.error(`${failed} 筆潛在客戶刪除失敗`)
  selectedIds.value = selectedIds.value.filter(id => !ids.includes(id))
  await loadLeads()
}

const exportBaseUrl = useRuntimeConfig().public.apiBaseUrl || 'http://localhost:8056'
const handleExport = async (selected = false) => {
  try {
    await exportList(exportBaseUrl, 'leads', {
      search: search.value, branchId: selectedBranch.value, status: selectedStatus.value,
      assignedToId: selectedAssignee.value,
      ids: selected ? selectedIds.value.join(',') : ''
    })
  } catch {
    toast.error('匯出失敗')
  }
}

watch([currentPage, search, selectedBranch, selectedStatus, selectedAssignee], () => {
  selectedIds.value = []
})

// Assignee select modal
const showAssignModal = ref(false)
const assignEmployeeId = ref('')

const openAssignModal = () => {
  if (selectedIds.value.length === 0) {
    toast.warning('請先選擇要指派的潛在客戶')
    return
  }
  assignEmployeeId.value = ''
  showAssignModal.value = true
}

const confirmAssign = async () => {
  if (!assignEmployeeId.value) {
    toast.warning('請選擇負責人')
    return
  }
  await handleBatchAssign(assignEmployeeId.value)
}
</script>

<template>
  <PageContainer class="page">
    <!-- Header -->
    <PageHeader
      title="潛在客戶管理"
      description="管理所有潛在客戶，追蹤跟進狀態"
      action-label="新增潛在客戶"
      action-to="/leads/new"
      action-icon="user-plus"
    >
      <template #actions>
        <NuxtLink to="/leads/analytics" class="btn btn-tinted-gray">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 3v18h18" />
            <path d="m19 9-5 5-4-4-3 3" />
          </svg>
          數據分析
        </NuxtLink>
        <button v-if="isStoreManager" type="button" class="btn btn-tinted-gray" @click="handleExport()">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" x2="12" y1="15" y2="3" />
          </svg>
          匯出全部篩選結果
        </button>
      </template>
    </PageHeader>

    <!-- Filters -->
    <FilterBar>
      <template #search>
        <input
          v-model="search"
          type="text"
          class="input input-search"
          placeholder="搜尋姓名、電話..."
          aria-label="搜尋姓名、電話"
          @input="handleSearch"
        />
      </template>
      <template #filters>
        <select v-model="selectedBranch" class="select filter-select" aria-label="分店">
          <option value="">{{ MESSAGES.COMMON.ALL_BRANCHES }}</option>
          <option v-for="branch in branches" :key="branch.id" :value="branch.id">
            {{ branch.name }}
          </option>
        </select>
      </template>
      <div class="chips" role="group" aria-label="狀態篩選">
        <button
          v-for="opt in STATUS_OPTIONS"
          :key="opt.value"
          type="button"
          class="chip"
          :aria-pressed="selectedStatus === opt.value"
          @click="selectedStatus = opt.value"
        >
          {{ opt.label }}
        </button>
      </div>
      <template #actions>
        <span class="lead-count"><b class="display-count">{{ totalCount.toLocaleString() }}</b> 筆潛在客戶</span>
      </template>
    </FilterBar>

    <!-- Data Table -->
    <DataTable
      v-model:selected="selectedIds"
      :data="leads"
      :columns="COLUMNS"
      :loading="isLoading"
      :loading-message="MESSAGES.ACTIONS.LOADING"
      empty-title="暫無潛在客戶"
      empty-description="點擊上方按鈕新增第一位潛在客戶"
      empty-icon="users"
      empty-action-label="新增潛在客戶"
      empty-action-to="/leads/new"
      row-clickable
      show-actions
      selectable
      @row-click="handleRowClick"
    >
      <!-- Batch Actions -->
      <template #batch-actions="{ count }">
        <div class="batch-toolbar" role="toolbar" aria-label="批次操作">
          <span>已選擇 <b>{{ count }}</b> 項</span>
          <button type="button" class="ghost" @click="selectedIds = []">清除選擇</button>
          <button v-if="isStoreManager" type="button" @click="handleExport(true)">匯出</button>
          <button v-if="canSelectAssignee" type="button" :disabled="isDeletingBatch" @click="openAssignModal">指派</button>
          <button v-if="isStoreManager" type="button" class="danger" :disabled="isDeletingBatch" @click="handleBatchDelete">
            {{ isDeletingBatch ? '刪除中...' : '刪除' }}
          </button>
        </div>
      </template>

      <!-- Name Cell -->
      <template #name="{ row }">
        <div class="lead-cell">
          <span :class="['avatar', avatarTone(row.fullName)]">{{ row.fullName?.charAt(0) }}</span>
          <div class="lead-info">
            <span class="lead-name">{{ row.fullName }}</span>
            <span v-if="row.email" class="lead-email">{{ row.email }}</span>
          </div>
        </div>
      </template>

      <!-- Source Cell -->
      <template #source="{ row }">
        <span v-if="row.source" :class="['badge', SOURCE_BADGE[row.source]]">{{ getSourceLabel(row.source) }}</span>
        <span v-else class="muted">—</span>
      </template>

      <!-- Status Cell -->
      <template #status="{ row }">
        <span class="stage">
          <span class="stage__dots" :style="{ '--c': row.status === 'CONVERTED' ? 'var(--color-success)' : 'var(--color-accent)' }" aria-hidden="true">
            <i v-for="(on, i) in stageDots(row.status)" :key="i" :class="{ on }" />
          </span>
          <span :class="['badge badge--dot', STATUS_BADGE[row.status]]">{{ getStatusLabel(row.status) }}</span>
        </span>
      </template>

      <!-- Assignee Cell -->
      <template #assignee="{ row }">
        <div v-if="row.assignedTo" class="assignee-cell">
          <span class="avatar avatar--mint avatar--sm">{{ row.assignedTo.fullName?.charAt(0) }}</span>
          <span>{{ row.assignedTo.fullName }}</span>
        </div>
        <span v-else class="muted">未指派</span>
      </template>

      <!-- Actions Cell -->
      <template #actions="{ row }">
        <div class="actions-row">
          <NuxtLink :to="`/leads/${row.id}`" class="icon-btn icon-btn--sm" aria-label="查看詳情" title="查看詳情">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </NuxtLink>
        </div>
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

    <!-- Assign Modal -->
    <Teleport to="body">
      <div v-if="showAssignModal" class="assign-overlay" @click.self="showAssignModal = false">
        <div class="scrim" aria-hidden="true" />
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="assign-title">
          <div class="modal__head">
            <h3 id="assign-title">指派負責人</h3>
            <button type="button" class="icon-btn icon-btn--sm" aria-label="關閉" @click="showAssignModal = false">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <line x1="18" x2="6" y1="6" y2="18" />
                <line x1="6" x2="18" y1="6" y2="18" />
              </svg>
            </button>
          </div>
          <div class="modal__body">
            <div class="form-group">
              <label class="form-label" for="assign-employee">選擇負責人</label>
              <select id="assign-employee" v-model="assignEmployeeId" class="select">
                <option value="">請選擇</option>
                <option v-for="emp in employees" :key="emp.id" :value="emp.id">
                  {{ emp.fullName }}
                </option>
              </select>
            </div>
            <p class="assign-hint">
              將 {{ selectedIds.length }} 筆潛在客戶指派給選定的負責人
            </p>
          </div>
          <div class="modal__foot">
            <button type="button" class="btn btn-ghost" @click="showAssignModal = false">取消</button>
            <button type="button" class="btn btn-primary" @click="confirmAssign">確定指派</button>
          </div>
        </div>
      </div>
    </Teleport>
  </PageContainer>
</template>

<style scoped>
.filter-select { min-width: 150px; border-radius: var(--radius-full); }
.chips { flex-wrap: wrap; }
.lead-count { font-size: var(--fs-footnote); color: var(--color-text-secondary); white-space: nowrap; }
.display-count { font-size: 24px; font-weight: 700; color: var(--color-text-primary); font-variant-numeric: tabular-nums; }

.lead-cell { display: flex; align-items: center; gap: 12px; }
.lead-info { display: flex; flex-direction: column; }
.lead-name { font-weight: 600; line-height: 1.3; color: var(--color-text-primary); }
.lead-email { font-size: var(--fs-caption); color: var(--color-text-secondary); }
.muted { color: var(--color-text-secondary); }
.assignee-cell { display: flex; align-items: center; gap: 8px; }

.src-social { background: color-mix(in srgb, var(--color-error-ink) 12%, transparent); color: var(--color-error-ink); }
.src-ad { background: var(--pastel-sky); color: var(--pastel-sky-ink); }

.stage { display: inline-flex; align-items: center; gap: 10px; }
.stage__dots { display: inline-flex; gap: 3px; }
.stage__dots i { width: 12px; height: 5px; border-radius: 3px; background: var(--color-bg-tertiary); }
.stage__dots i.on { background: var(--c, var(--color-accent)); }

.actions-row { display: flex; justify-content: flex-end; }

/* Floating batch pill */
.batch-toolbar {
  position: fixed;
  left: 50%;
  bottom: 24px;
  transform: translateX(-50%);
  z-index: 50;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 8px 7px 20px;
  border-radius: var(--radius-full);
  background: rgba(28, 28, 30, 0.94);
  color: #fff;
  box-shadow: var(--shadow-xl);
  font-size: var(--fs-callout);
  backdrop-filter: blur(12px);
}
.batch-toolbar b { font-variant-numeric: tabular-nums; margin-right: 6px; }
.batch-toolbar button {
  height: 34px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--radius-full);
  background: rgba(255, 255, 255, 0.12);
  color: #fff;
  font: 600 var(--fs-footnote) / 1 var(--font-body);
  cursor: pointer;
}
.batch-toolbar button:disabled { opacity: .55; cursor: default; }
.batch-toolbar button.ghost { background: transparent; color: rgba(255, 255, 255, 0.72); }
.batch-toolbar button.danger { background: rgba(255, 69, 58, 0.22); color: #ff8a82; }

.assign-overlay { position: fixed; inset: 0; z-index: 100; display: grid; place-items: center; padding: var(--space-lg); }
.assign-overlay > .scrim { position: absolute; }
.assign-overlay > .modal { position: relative; }
.assign-hint { font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.form-group { margin-bottom: var(--space-lg); }
.form-label { display: block; font-size: var(--fs-footnote); font-weight: 600; margin-bottom: var(--space-sm); }
</style>
