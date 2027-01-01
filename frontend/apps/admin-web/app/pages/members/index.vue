<script lang="ts">
import { MESSAGES } from '~/constants'

const BATCH_STATUS_LABELS: Record<string, string> = {
  ACTIVE: '有效',
  SUSPENDED: '停權',
  BANNED: '封鎖'
}

const AVATAR_CLASSES: Record<string, string> = {
  ACTIVE: '',
  INACTIVE: '',
  EXPIRED: 'avatar--mint',
  SUSPENDED: 'avatar--peach',
  BANNED: 'avatar--lavender'
}

const AVATAR_VARIANTS: Record<string, 'blue' | 'green' | 'orange' | 'red' | 'purple' | 'gray'> = {
  ACTIVE: 'blue',
  EXPIRED: 'gray',
  INACTIVE: 'gray',
  SUSPENDED: 'orange',
  BANNED: 'red'
}

const statusOptions = [
  { value: '', label: MESSAGES.COMMON.ALL_STATUS },
  { value: 'ACTIVE', label: '有效' },
  { value: 'INACTIVE', label: '未啟用' },
  { value: 'EXPIRED', label: '過期' },
  { value: 'SUSPENDED', label: '停權' },
  { value: 'BANNED', label: '封鎖' }
]
</script>

<script setup lang="ts">
import { useStoreManager } from '~/composables/useStoreManager'
import { exportList } from '~/utils/export-list'
/**
 * 會員管理頁面
 *
 * Apple-style UI 設計
 * 使用 DataList 組件，卡片式呈現
 */
import { PAGES, PAGINATION, TIMING } from '~/constants'
import type { MemberStatus } from '~/composables/useMembers'

const { isStoreManager } = useStoreManager()

definePageMeta({
  middleware: 'auth'
})

// Data fetching
const { members, totalCount, isLoading, fetchMembers, updateMembersStatus, deleteMember } = useMembers()
const { branches, fetchBranches } = useBranches()
const toast = useToast()
const { confirm } = useConfirm()

// Filter state
const search = ref('')
const selectedBranch = ref('')
const missingPhone = ref(false)
const selectedStatus = ref<MemberStatus | ''>('')
const currentPage = ref(1)
const pageSize = PAGINATION.DEFAULT_PAGE_SIZE

// Batch selection state
const selectedIds = ref<string[]>([])
const hasInactiveSelected = computed(() => {
  if (selectedIds.value.length === 0) return false
  const selectedSet = new Set(selectedIds.value)
  return members.value.some(m => selectedSet.has(m.id) && m.status !== 'ACTIVE')
})


// Modal state
const showModal = ref(false)
const selectedMember = ref<typeof members.value[0] | null>(null)

const totalPages = computed(() => Math.ceil(totalCount.value / pageSize))

// Load members with current filters
const loadMembers = async () => {
  await fetchMembers({
    page: currentPage.value,
    limit: pageSize,
    search: search.value || undefined,
    branchId: selectedBranch.value || undefined,
    status: selectedStatus.value || undefined,
    missingPhone: missingPhone.value ? '1' : undefined
  })
}

// Debounced search
let searchTimeout: ReturnType<typeof setTimeout>
const handleSearch = () => {
  clearTimeout(searchTimeout)
  searchTimeout = setTimeout(() => {
    if (currentPage.value === 1) loadMembers()
    else currentPage.value = 1
  }, TIMING.DEBOUNCE)
}

// Watch filters
watch([selectedBranch, selectedStatus, missingPhone], () => {
  if (currentPage.value === 1) loadMembers()
  else currentPage.value = 1
})

watch(currentPage, () => {
  loadMembers()
})

// Initial load
onMounted(async () => {
  await Promise.all([loadMembers(), fetchBranches()])
})

onBeforeUnmount(() => {
  clearTimeout(searchTimeout)
})

// Toggle selection
const toggleSelection = (id: string, event: Event) => {
  event.stopPropagation()
  const index = selectedIds.value.indexOf(id)
  if (index === -1) {
    selectedIds.value.push(id)
  } else {
    selectedIds.value.splice(index, 1)
  }
}

// Row click handler - open modal
const handleRowClick = (member: typeof members.value[0]) => {
  selectedMember.value = member
  showModal.value = true
}

// Batch action handlers
/** Toasts how many of a batch went through, by what actually succeeded */
const reportBatch = (done: number, failed: number, success: string, failure: string) => {
  if (done > 0) toast.success(success.replace('{n}', String(done)))
  if (failed > 0) toast.error(failure.replace('{n}', String(failed)))
}

/** The batch in flight: one at a time, and its own button shows it */
const batching = ref<MemberStatus | 'ARCHIVE' | ''>('')

// PATCH /members/:id { status } per selected member (the backend has no bulk route)
const handleBatchStatusUpdate = async (status: MemberStatus) => {
  if (selectedIds.value.length === 0 || batching.value) return

  const confirmed = await confirm({
    title: '批量更新狀態',
    message: status === 'ACTIVE' ? '有啟用中合約的會員將恢復有效。解除停權或封鎖時，沒有啟用中合約者將改為已過期。確定繼續？' : `確定要將 ${selectedIds.value.length} 位會員的狀態更新為「${BATCH_STATUS_LABELS[status] || status}」嗎？`,
    confirmText: '確定更新',
    confirmVariant: 'primary'
  })

  if (!confirmed || batching.value) return

  const ids = [...selectedIds.value]
  batching.value = status
  const { updated, failed } = await updateMembersStatus(ids, status).finally(() => { batching.value = '' })
  reportBatch(updated, failed, status === 'ACTIVE' ? '已依合約更新 {n} 位會員狀態' : `已將 {n} 位會員設為「${BATCH_STATUS_LABELS[status] || status}」`, '{n} 位會員狀態更新失敗')
  selectedIds.value = selectedIds.value.filter(id => !ids.includes(id))
  void loadMembers()
}

// DELETE /members/:id archives each member (status SUSPENDED); nothing is removed
const handleBatchDelete = async () => {
  if (selectedIds.value.length === 0 || batching.value) return

  const confirmed = await confirm({
    title: '批量封存',
    message: `確定要封存 ${selectedIds.value.length} 位會員嗎？會員狀態將改為暫停，資料與合約紀錄會保留。`,
    confirmText: '確定封存',
    confirmVariant: 'danger'
  })

  if (!confirmed || batching.value) return

  const ids = [...selectedIds.value]
  batching.value = 'ARCHIVE'
  const results = await Promise.all(ids.map(id => deleteMember(id, { showToast: false }))).finally(() => { batching.value = '' })
  const archived = results.filter(Boolean).length
  reportBatch(archived, results.length - archived, '已封存 {n} 位會員', '{n} 位會員封存失敗')
  selectedIds.value = selectedIds.value.filter(id => !ids.includes(id))
  void loadMembers()
}

const exportBaseUrl = useRuntimeConfig().public.apiBaseUrl || 'http://localhost:8056'
const handleExport = async (selected = false) => {
  try {
    await exportList(exportBaseUrl, 'members', {
      search: search.value, branchId: selectedBranch.value, status: selectedStatus.value,
      missingPhone: missingPhone.value ? '1' : '',
      ids: selected ? selectedIds.value.join(',') : ''
    })
  } catch {
    toast.error('匯出失敗')
  }
}

watch([currentPage, search, selectedBranch, selectedStatus, missingPhone], () => {
  selectedIds.value = []
})

// Get avatar variant based on status
const getAvatarVariant = (status: string) => {
  return AVATAR_VARIANTS[status] || 'blue'
}

const getAvatarClass = (status: string) => AVATAR_CLASSES[status] ?? ''

// Branch name lookup map for O(1) row rendering
const branchMap = computed(() => new Map(branches.value.map(b => [b.id, b.name])))

// Get branch name by ID
const getBranchName = (branchId: string | null | undefined) => {
  if (!branchId) return '—'
  return branchMap.value.get(branchId) || '—'
}
</script>

<template>
  <PageContainer class="page">
    <!-- Header -->
    <PageHeader
      :title="PAGES.MEMBERS.TITLE"
      :description="PAGES.MEMBERS.DESCRIPTION"
      :action-label="PAGES.MEMBERS.ADD_MEMBER"
      action-to="/members/new"
      action-icon="user-plus"
    />

    <section class="table-card">
      <div class="table-toolbar">
        <div class="search search-box">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            v-model="search"
            type="text"
            class="input"
            :placeholder="PAGES.MEMBERS.SEARCH_PLACEHOLDER"
            aria-label="搜尋會員"
            @input="handleSearch"
          />
        </div>
        <select v-model="selectedBranch" class="select branch-select filter-select" aria-label="分店">
          <option value="">{{ MESSAGES.COMMON.ALL_BRANCHES }}</option>
          <option v-for="branch in branches" :key="branch.id" :value="branch.id">
            {{ branch.name }}
          </option>
        </select>
        <span class="grow" />
        <button v-if="isStoreManager" type="button" class="btn btn-small btn-tinted-gray" @click="handleExport()">匯出全部篩選結果</button>
        <span class="count footnote">共 <b class="mono">{{ totalCount.toLocaleString() }}</b> 筆{{ MESSAGES.COMMON.MATCHES }}</span>
      </div>
      <div class="toolbar-sub">
        <div class="chips" role="group" aria-label="狀態篩選">
          <button
            v-for="opt in statusOptions"
            :key="opt.value"
            type="button"
            class="chip"
            :aria-pressed="selectedStatus === opt.value"
            @click="selectedStatus = opt.value as MemberStatus | ''"
          >
            {{ opt.label }}
          </button>
        </div>
        <div class="chips phone-filter" role="group" aria-label="聯絡資料篩選">
          <button type="button" class="chip" :aria-pressed="missingPhone" @click="missingPhone = !missingPhone">缺電話</button>
        </div>
      </div>

      <div v-if="selectedIds.length > 0" class="batchbar batch-bar">
        <span class="grp">
          <span>已選擇 <b>{{ selectedIds.length }}</b> 位會員</span>
          <button type="button" class="btn btn-small btn-tinted-gray" @click="selectedIds = []">取消選擇</button>
        </span>
        <span class="grp">
          <button v-if="isStoreManager" type="button" class="btn btn-small btn-tinted-gray" @click="handleExport(true)">匯出</button>
          <button v-if="isStoreManager && hasInactiveSelected" type="button" class="btn btn-small btn-tinted-gray" :disabled="!!batching" @click="handleBatchStatusUpdate('ACTIVE')">{{ batching === 'ACTIVE' ? MESSAGES.ACTIONS.PROCESSING : '設為有效' }}</button>
          <button v-if="isStoreManager" type="button" class="btn btn-small btn-tinted-gray" :disabled="!!batching" @click="handleBatchStatusUpdate('SUSPENDED')">{{ batching === 'SUSPENDED' ? MESSAGES.ACTIONS.PROCESSING : '設為停權' }}</button>
          <button v-if="isStoreManager" type="button" class="btn btn-small btn-tinted-gray" :disabled="!!batching" @click="handleBatchStatusUpdate('BANNED')">{{ batching === 'BANNED' ? MESSAGES.ACTIONS.PROCESSING : '設為封鎖' }}</button>
          <button v-if="isStoreManager" type="button" class="btn btn-small btn-danger" :disabled="!!batching" @click="handleBatchDelete">{{ batching === 'ARCHIVE' ? MESSAGES.ACTIONS.PROCESSING : '封存' }}</button>
        </span>
      </div>

      <div v-if="isLoading && !members.length" class="empty-state">{{ MESSAGES.ACTIONS.LOADING }}</div>
      <div v-else-if="members.length === 0" class="empty-state">
        <p class="empty-state__title">{{ PAGES.MEMBERS.NO_MEMBERS }}</p>
        <p class="empty-state__desc">{{ PAGES.MEMBERS.NO_MEMBERS_HINT }}</p>
        <NuxtLink to="/members/new" class="btn btn-primary">{{ PAGES.MEMBERS.ADD_MEMBER }}</NuxtLink>
      </div>
      <table v-else class="table" :class="{ 'is-refreshing': isLoading }" :aria-busy="isLoading">
        <thead>
          <tr><th /><th>會員</th><th>電話</th><th>分店</th><th>狀態</th></tr>
        </thead>
        <tbody>
          <tr v-for="row in members" :key="row.id" :class="{ sel: selectedIds.includes(row.id) }" @click="handleRowClick(row)">
            <td class="col-check">
              <button
                type="button"
                class="cbx member-checkbox"
                role="checkbox"
                :aria-checked="selectedIds.includes(row.id)"
                :aria-label="`選取 ${row.fullName}`"
                @click="toggleSelection(row.id, $event)"
              >
                <svg v-if="selectedIds.includes(row.id)" xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </button>
            </td>
            <td>
              <div class="person">
                <span :class="['avatar', getAvatarClass(row.status)]">{{ row.fullName?.charAt(0) }}</span>
                <span>
                  <b>{{ row.fullName }}</b>
                  <small>{{ row.memberCode }}</small>
                </span>
              </div>
            </td>
            <td class="mono">{{ row.phone || '—' }}</td>
            <td>{{ getBranchName(row.branchId) }}</td>
            <td>
              <span :class="['badge', 'badge--dot', `badge-${getMemberStatusBadge(row.status).variant}`]">{{ getMemberStatusBadge(row.status).label }}</span>
            </td>
          </tr>
        </tbody>
      </table>
      <div class="table-footer">
        <span class="mono">顯示 {{ members.length ? (currentPage - 1) * pageSize + 1 : 0 }}–{{ (currentPage - 1) * pageSize + members.length }} / {{ totalCount.toLocaleString() }}</span>
        <span class="pager">
          <button type="button" class="btn btn-small btn-tinted-gray" :disabled="currentPage <= 1" @click="currentPage--">{{ MESSAGES.ACTIONS.PREV_PAGE }}</button>
          <span class="mono">第 {{ currentPage }} / {{ Math.max(totalPages, 1) }} 頁</span>
          <button type="button" class="btn btn-small btn-tinted-gray" :disabled="currentPage >= totalPages" @click="currentPage++">{{ MESSAGES.ACTIONS.NEXT_PAGE }}</button>
        </span>
      </div>
    </section>

    <!-- Member Detail Modal - Apple Style -->
    <AppModal v-model="showModal" max-width="lg">
      <template #header>
        <!-- Empty header, we'll use custom hero -->
      </template>

      <div class="member-modal-content">
        <!-- Hero Section -->
        <div class="member-hero">
          <div class="hero-avatar-wrapper">
            <AppAvatar
              :name="selectedMember?.fullName"
              size="xl"
              :variant="getAvatarVariant(selectedMember?.status || 'ACTIVE')"
            />
            <div class="hero-status-indicator" :class="`status-${selectedMember?.status?.toLowerCase()}`" />
          </div>
          <div class="hero-info">
            <h2 class="hero-name">{{ selectedMember?.fullName }}</h2>
            <div class="hero-meta">
              <code class="hero-code">{{ selectedMember?.memberCode }}</code>
              <span class="hero-divider">•</span>
              <AppBadge
                v-if="selectedMember?.status"
                :label="getMemberStatusBadge(selectedMember.status).label"
                :variant="getMemberStatusBadge(selectedMember.status).variant"
                size="sm"
              />
            </div>
          </div>
        </div>

        <!-- Info Cards -->
        <div class="info-cards">
          <!-- Contact Card -->
          <div class="info-card">
            <div class="card-header">
              <div class="card-icon card-icon-blue">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
                </svg>
              </div>
              <span class="card-title">聯絡資訊</span>
            </div>
            <div class="card-body">
              <div class="card-row">
                <span class="card-label">電話</span>
                <span class="card-value" :class="{ 'value-link': selectedMember?.phone }">
                  <template v-if="selectedMember?.phone">
                    <a :href="`tel:${selectedMember.phone}`" class="phone-link">{{ selectedMember.phone }}</a>
                  </template>
                  <template v-else>
                    <span class="value-empty">未設定</span>
                  </template>
                </span>
              </div>
              <div class="card-row">
                <span class="card-label">Email</span>
                <span class="card-value">
                  <template v-if="selectedMember?.email">
                    <a :href="`mailto:${selectedMember.email}`" class="email-link">{{ selectedMember.email }}</a>
                  </template>
                  <template v-else>
                    <span class="value-empty">未設定</span>
                  </template>
                </span>
              </div>
            </div>
          </div>

          <!-- Branch Card -->
          <div class="info-card">
            <div class="card-header">
              <div class="card-icon card-icon-green">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
                  <circle cx="12" cy="10" r="3" />
                </svg>
              </div>
              <span class="card-title">所屬分店</span>
            </div>
            <div class="card-body">
              <div class="branch-display">
                <span class="branch-name">{{ getBranchName(selectedMember?.branchId) }}</span>
              </div>
            </div>
          </div>

          <!-- Personal Info Card -->
          <div class="info-card info-card-wide">
            <div class="card-header">
              <div class="card-icon card-icon-purple">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
                  <circle cx="12" cy="7" r="4" />
                </svg>
              </div>
              <span class="card-title">個人資料</span>
            </div>
            <div class="card-body card-body-grid">
              <div class="card-row">
                <span class="card-label">性別</span>
                <span class="card-value">
                  {{ selectedMember?.gender === 'MALE' ? '男' : selectedMember?.gender === 'FEMALE' ? '女' : selectedMember?.gender === 'OTHER' ? '其他' : '未設定' }}
                </span>
              </div>
              <div class="card-row">
                <span class="card-label">生日</span>
                <span class="card-value">
                  {{ selectedMember?.birthday ? formatDate(selectedMember.birthday) : '未設定' }}
                </span>
              </div>
              <div class="card-row">
                <span class="card-label">加入日期</span>
                <span class="card-value">
                  {{ selectedMember?.joinDate ? formatDate(selectedMember.joinDate) : '未設定' }}
                </span>
              </div>
              <div class="card-row">
                <span class="card-label">身高</span>
                <span class="card-value">
                  {{ selectedMember?.height ? `${selectedMember.height} cm` : '未設定' }}
                </span>
              </div>
            </div>
          </div>
        </div>

        <!-- Action Buttons -->
        <div class="modal-actions">
          <button class="action-btn action-btn-secondary" @click="showModal = false">
            關閉
          </button>
          <NuxtLink :to="`/members/${selectedMember?.id}`" class="action-btn action-btn-primary">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M15.5 2H8.6c-.4 0-.8.2-1.1.5-.3.3-.5.7-.5 1.1v12.8c0 .4.2.8.5 1.1.3.3.7.5 1.1.5h9.8c.4 0 .8-.2 1.1-.5.3-.3.5-.7.5-1.1V6.5L15.5 2z" />
              <path d="M3 7.6v12.8c0 .4.2.8.5 1.1.3.3.7.5 1.1.5h9.8" />
              <path d="M15 2v5h5" />
            </svg>
            查看完整檔案
          </NuxtLink>
        </div>
      </div>
    </AppModal>
  </PageContainer>
</template>

<style scoped>
.mono { font-variant-numeric: tabular-nums; }
.grow { flex: 1; }
.search-box { flex: 1 1 220px; max-width: 420px; }
.table-toolbar { flex-wrap: wrap; }
.table-card .btn, .table-toolbar .branch-select { min-height: 44px; }
.branch-select { width: auto; height: 40px; border-radius: var(--radius-full); font-size: 14px; min-width: 132px; }
.count { color: var(--color-text-secondary); white-space: nowrap; }
.count b { color: var(--color-text-primary); font-size: 15px; }
.toolbar-sub { display: flex; align-items: center; gap: var(--space-md); padding: 0 20px 16px; }
.toolbar-sub .chip { min-height: 44px; }
.phone-filter { flex: none; padding-left: var(--space-md); border-left: 1px solid var(--color-divider); }
.batchbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; padding: 10px 12px 10px 16px; margin: 0 20px 8px; border-radius: var(--radius-full); background: var(--color-accent-light); }
.batchbar b { color: var(--color-accent); }
.grp { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.table tbody tr { cursor: pointer; }
.table tr.sel td { background: rgba(0, 122, 255, 0.045); }
.col-check { width: 56px; }
.cbx { width: 22px; height: 22px; border: 0; border-radius: 7px; background: var(--color-bg-tertiary); display: grid; place-items: center; color: #fff; cursor: pointer; padding: 0; }
.cbx[aria-checked='true'] { background: var(--color-accent-fill); box-shadow: var(--shadow-accent); }
.person { display: flex; align-items: center; gap: 12px; min-width: 0; }
.person b { display: block; font-weight: 600; line-height: 1.3; }
.person small { display: block; font-size: 12px; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.pager { display: flex; align-items: center; gap: 12px; }

/* ========================================
   Member Modal - Apple Style Design
   ======================================== */

.member-modal-content {
  padding: var(--space-md);
}

/* Hero Section */
.member-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: var(--space-lg) 0 var(--space-xl);
  background: linear-gradient(180deg, var(--color-bg-secondary) 0%, transparent 100%);
  border-radius: var(--radius-xl);
  margin: calc(-1 * var(--space-md));
  margin-bottom: var(--space-lg);
}

.hero-avatar-wrapper {
  position: relative;
  margin-bottom: var(--space-md);
}

.hero-avatar-wrapper :deep(.avatar) {
  width: 88px !important;
  height: 88px !important;
  font-size: 32px !important;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.12);
}

.hero-status-indicator {
  position: absolute;
  bottom: 4px;
  right: 4px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 3px solid var(--color-bg-primary);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
}

.hero-status-indicator.status-active {
  background: linear-gradient(135deg, #34d399, #10b981);
}

.hero-status-indicator.status-expired {
  background: linear-gradient(135deg, #9ca3af, #6b7280);
}

.hero-status-indicator.status-suspended {
  background: linear-gradient(135deg, #fbbf24, #f59e0b);
}

.hero-status-indicator.status-banned {
  background: linear-gradient(135deg, #f87171, #ef4444);
}

.hero-info {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-sm);
}

.hero-name {
  font-size: 26px;
  font-weight: 700;
  color: var(--color-text-primary);
  margin: 0;
  letter-spacing: -0.03em;
}

.hero-meta {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.hero-code {
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 500;
  color: var(--color-text-tertiary);
  background: var(--color-bg-tertiary);
  padding: 4px 10px;
  border-radius: var(--radius-full);
}

.hero-divider {
  color: var(--color-text-quaternary);
  font-size: 12px;
}

/* Info Cards */
.info-cards {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: var(--space-md);
  margin-bottom: var(--space-xl);
}

.info-card {
  background: var(--color-bg-secondary);
  border-radius: var(--radius-xl);
  padding: var(--space-lg);
  border: 1px solid var(--color-border);
  transition: all 0.2s ease;
}

.info-card:hover {
  border-color: var(--color-border-strong);
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.06);
}

.info-card-wide {
  grid-column: span 2;
}

.card-header {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  margin-bottom: var(--space-md);
}

.card-icon {
  width: 32px;
  height: 32px;
  border-radius: var(--radius-md);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.card-icon-blue {
  background: linear-gradient(135deg, rgba(59, 130, 246, 0.15), rgba(59, 130, 246, 0.05));
  color: #3b82f6;
}

.card-icon-green {
  background: linear-gradient(135deg, rgba(16, 185, 129, 0.15), rgba(16, 185, 129, 0.05));
  color: #10b981;
}

.card-icon-purple {
  background: linear-gradient(135deg, rgba(139, 92, 246, 0.15), rgba(139, 92, 246, 0.05));
  color: #8b5cf6;
}

.card-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.card-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
}

.card-body-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: var(--space-md);
}

.card-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.card-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--color-text-tertiary);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.card-value {
  font-size: 15px;
  font-weight: 500;
  color: var(--color-text-primary);
}

.value-empty {
  color: var(--color-text-quaternary);
  font-weight: 400;
}

.phone-link,
.email-link {
  color: var(--color-accent);
  text-decoration: none;
  transition: opacity 0.15s ease;
}

.phone-link:hover,
.email-link:hover {
  opacity: 0.8;
  text-decoration: underline;
}

.email-link {
  word-break: break-all;
}

/* Branch Display */
.branch-display {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.branch-name {
  font-size: 16px;
  font-weight: 600;
  color: var(--color-text-primary);
}

/* Modal Actions */
.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-md);
  padding-top: var(--space-lg);
  border-top: 1px solid var(--color-border);
}

.action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-sm);
  padding: 12px 24px;
  font-size: 15px;
  font-weight: 600;
  border-radius: var(--radius-lg);
  cursor: pointer;
  transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
  text-decoration: none;
  border: none;
}

.action-btn-secondary {
  background: var(--color-bg-tertiary);
  color: var(--color-text-primary);
  border: 1px solid var(--color-border);
}

.action-btn-secondary:hover {
  background: var(--color-bg-secondary);
  border-color: var(--color-border-strong);
}

.action-btn-primary {
  background: linear-gradient(135deg, var(--color-accent), #2563eb);
  color: white;
  box-shadow: 0 4px 14px rgba(59, 130, 246, 0.35);
}

.action-btn-primary:hover {
  transform: translateY(-1px);
  box-shadow: 0 6px 20px rgba(59, 130, 246, 0.4);
}

.action-btn-primary:active {
  transform: translateY(0);
}

/* Responsive */
@media (max-width: 768px) {
  .table-toolbar .grow { display: none; }
  .search-box { flex-basis: 100%; max-width: none; }
  .branch-select { flex: 1; }
  .toolbar-sub { flex-wrap: wrap; }
  .toolbar-sub .chips { flex-wrap: wrap; }
  .phone-filter { padding-left: 0; border-left: 0; }
  .table, .table tbody { display: block; }
  .table thead { position: absolute; clip-path: inset(50%); }
  .table tbody tr {
    display: grid;
    grid-template-columns: 44px minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--space-xs) var(--space-sm);
    padding: var(--space-md);
    border-top: 1px solid var(--color-divider);
  }
  .table tbody td { width: auto; height: auto; padding: 0; border: 0; white-space: normal; overflow-wrap: anywhere; }
  .table .col-check { justify-self: center; }
  .table td:nth-child(3), .table td:nth-child(4) { grid-column: 2 / -1; font-size: var(--fs-footnote); }
  .table td:nth-child(3)::before { content: '電話'; margin-right: 1em; color: var(--color-text-secondary); }
  .table td:nth-child(4)::before { content: '分店'; margin-right: 1em; color: var(--color-text-secondary); }
  .table td:last-child { grid-area: 1 / 3; }
  .cbx { position: relative; }
  .cbx::before { content: ''; position: absolute; inset: -11px; }
  .table-footer { flex-wrap: wrap; justify-content: center; gap: var(--space-sm); }
  .hide-mobile {
    display: none;
  }

  .member-meta {
    gap: var(--space-md);
  }

  .batch-bar {
    flex-direction: column;
    gap: var(--space-md);
    align-items: stretch;
  }

  .batch-info {
    justify-content: center;
  }

  .batch-actions {
    justify-content: center;
    flex-wrap: wrap;
  }

  /* Modal Responsive */
  .info-cards {
    grid-template-columns: 1fr;
  }

  .info-card-wide {
    grid-column: span 1;
  }

  .card-body-grid {
    grid-template-columns: 1fr;
  }

  .modal-actions {
    flex-direction: column-reverse;
  }

  .action-btn {
    width: 100%;
  }

  .hero-name {
    font-size: 22px;
  }

  .hero-avatar-wrapper :deep(.avatar) {
    width: 72px !important;
    height: 72px !important;
    font-size: 26px !important;
  }
}

@media (max-width: 480px) {
  .member-row {
    gap: var(--space-sm);
  }

  .meta-phone {
    display: none;
  }

  .member-modal-content {
    padding: var(--space-sm);
  }

  .member-hero {
    padding: var(--space-md) 0 var(--space-lg);
  }

  .info-card {
    padding: var(--space-md);
  }
}
</style>
