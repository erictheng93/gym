<script lang="ts">
const statusOptions = [
  { value: '', label: '全部狀態' },
  { value: 'ACTIVE', label: '在職' },
  { value: 'RESIGNED', label: '離職' },
  { value: 'LEAVE', label: '留停' }
]
</script>

<script setup lang="ts">
/**
 * 員工管理頁面
 *
 * 使用 @gym-nexus/ui 組件庫重構
 */
import { formatCurrency } from '@shared/utils/formatters'
import { TIMING } from '~/constants'

definePageMeta({
  middleware: 'auth'
})

// Data fetching
const { employees, totalCount, isLoading, fetchEmployees } = useEmployees()
const { branches, fetchBranches } = useBranches()
const { jobTitles, fetchJobTitles } = useJobTitles()

// Filter state
const search = ref('')
const selectedBranch = ref('')
const selectedStatus = ref('')
const selectedJobTitle = ref('')
const currentPage = ref(1)
const pageSize = 20

// Quick-view state
const selectedEmployee = ref<typeof employees.value[0] | null>(null)

const totalPages = computed(() => Math.ceil(totalCount.value / pageSize))

// Load employees
const loadEmployees = async () => {
  await fetchEmployees({
    page: currentPage.value,
    limit: pageSize,
    search: search.value || undefined,
    branchId: selectedBranch.value || undefined,
    status: selectedStatus.value || undefined,
    jobTitleId: selectedJobTitle.value || undefined
  })
}

// Debounced search
let searchTimeout: ReturnType<typeof setTimeout>
const handleSearch = () => {
  clearTimeout(searchTimeout)
  searchTimeout = setTimeout(() => {
    if (currentPage.value === 1) loadEmployees()
    else currentPage.value = 1
  }, TIMING.DEBOUNCE)
}

// Watch filters
watch([selectedBranch, selectedStatus, selectedJobTitle], () => {
  if (currentPage.value === 1) loadEmployees()
  else currentPage.value = 1
})

watch(currentPage, () => {
  loadEmployees()
})

onMounted(async () => {
  await Promise.all([loadEmployees(), fetchBranches(), fetchJobTitles()])
})

onBeforeUnmount(() => {
  clearTimeout(searchTimeout)
})

// Row click handler - show quick view
const handleRowClick = (employee: typeof employees.value[0]) => {
  selectedEmployee.value = employee
}

const AVATAR_TONES = ['', 'avatar--lavender', 'avatar--mint', 'avatar--peach'] as const
const avatarTone = (e: { id: string, status: string }) => {
  if (e.status === 'RESIGNED') return 'avatar--gray'
  return AVATAR_TONES[[...e.id].reduce((n, c) => n + c.charCodeAt(0), 0) % AVATAR_TONES.length]
}
const statusClass = (status: string) => ({ ACTIVE: 'badge-success', LEAVE: 'badge-warning' }[status] ?? '')
</script>

<template>
  <PageContainer class="page">
    <PageHeader
      title="員工管理"
      description="管理所有員工資料與權限"
      action-label="新增員工"
      action-to="/hr/employees/new"
      action-icon="plus"
    />

    <div class="bento">
      <section class="table-card rise" :class="selectedEmployee ? 'span-8' : 'span-12'" style="--i: 1">
        <div class="table-toolbar toolbar-wrap">
          <div class="search">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
            <input
              v-model="search"
              type="text"
              class="input"
              placeholder="搜尋員工姓名或編號"
              aria-label="搜尋員工姓名或編號"
              @input="handleSearch"
            />
          </div>
          <div class="grow" />
          <select v-model="selectedBranch" class="select tool-select" aria-label="分店">
            <option value="">全部分店</option>
            <option v-for="branch in branches" :key="branch.id" :value="branch.id">{{ branch.name }}</option>
          </select>
          <select v-model="selectedJobTitle" class="select tool-select" aria-label="職位">
            <option value="">全部職位</option>
            <option v-for="jobTitle in jobTitles" :key="jobTitle.id" :value="jobTitle.id">{{ jobTitle.name }}</option>
          </select>
        </div>
        <div class="chip-row">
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
        </div>

        <div v-if="isLoading && employees.length === 0" class="skeleton-list" aria-busy="true">
          <div v-for="n in 5" :key="n" class="skeleton skeleton-row" />
        </div>
        <div v-else-if="employees.length === 0" class="empty-state">
          <h3 class="empty-state__title">尚無員工資料</h3>
          <p class="empty-state__desc">新增第一位員工開始使用系統</p>
          <NuxtLink to="/hr/employees/new" class="btn btn-primary">新增員工</NuxtLink>
        </div>
        <table v-else class="table" :class="{ 'is-refreshing': isLoading }" :aria-busy="isLoading">
          <thead>
            <tr>
              <th>員工</th>
              <th>職位</th>
              <th>分店</th>
              <th>狀態</th>
              <th class="col-chevron" />
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in employees"
              :key="row.id"
              class="row-click"
              :class="{ 'is-selected': selectedEmployee?.id === row.id }"
              tabindex="0"
              @click="handleRowClick(row)"
              @keydown.enter="handleRowClick(row)"
            >
              <td>
                <div class="person">
                  <span class="avatar" :class="avatarTone(row)">{{ row.fullName?.charAt(0) }}</span>
                  <span>
                    <b>{{ row.fullName }}</b>
                    <small>{{ row.employeeCode || '—' }}</small>
                  </span>
                </div>
              </td>
              <td>{{ row.jobTitle?.name || '—' }}</td>
              <td class="col-pos">{{ row.branch?.name || '—' }}</td>
              <td>
                <span class="badge badge--dot" :class="statusClass(row.status)">{{ getEmployeeStatusBadge(row.status).label }}</span>
              </td>
              <td class="text-secondary">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
              </td>
            </tr>
          </tbody>
        </table>

        <div class="table-footer">
          <span>符合條件 <b class="num footer-num">{{ totalCount }}</b> 位員工 · 第 {{ currentPage }} / {{ Math.max(totalPages, 1) }} 頁</span>
          <div class="footer-btns">
            <button class="btn btn-tinted-gray btn-small" :disabled="currentPage <= 1" @click="currentPage--">上一頁</button>
            <button class="btn btn-tinted-gray btn-small" :disabled="currentPage >= totalPages" @click="currentPage++">下一頁</button>
          </div>
        </div>
      </section>

      <aside v-if="selectedEmployee" class="card span-4 qv rise" style="--i: 2" aria-label="員工快速檢視">
        <div class="qv__hero">
          <span class="avatar avatar--lg" :class="avatarTone(selectedEmployee)">{{ selectedEmployee.fullName?.charAt(0) }}</span>
          <h3>{{ selectedEmployee.fullName }}</h3>
          <span class="badge badge--dot" :class="statusClass(selectedEmployee.status)">{{ getEmployeeStatusBadge(selectedEmployee.status).label }}</span>
          <span class="caption num">{{ selectedEmployee.employeeCode || '—' }}</span>
        </div>
        <div class="qv__group">
          <h4>職務資訊</h4>
          <dl class="kv-grid">
            <div><dt>職位</dt><dd>{{ selectedEmployee.jobTitle?.name || '—' }}</dd></div>
            <div><dt>分店</dt><dd>{{ selectedEmployee.branch?.name || '—' }}</dd></div>
            <div>
              <dt>聘用類型</dt>
              <dd>
                <span v-if="selectedEmployee.employmentType" class="badge badge-accent">{{ getEmploymentTypeBadge(selectedEmployee.employmentType).label }}</span>
                <template v-else>—</template>
              </dd>
            </div>
            <div><dt>基本薪資</dt><dd>{{ selectedEmployee.basicSalary ? formatCurrency(Number(selectedEmployee.basicSalary)) : '—' }}</dd></div>
          </dl>
        </div>
        <div class="qv__group">
          <h4>聯絡方式</h4>
          <dl class="kv-grid">
            <div><dt>電話</dt><dd>{{ selectedEmployee.phone || '—' }}</dd></div>
            <div class="kv-wide"><dt>Email</dt><dd class="kv-email">{{ selectedEmployee.email || '—' }}</dd></div>
          </dl>
        </div>
        <div class="qv__group">
          <h4>其他資訊</h4>
          <dl class="kv-grid">
            <div><dt>加入日期</dt><dd>{{ selectedEmployee.createdAt ? formatDate(selectedEmployee.createdAt) : '—' }}</dd></div>
            <div><dt>員工編號</dt><dd>{{ selectedEmployee.employeeCode || '—' }}</dd></div>
          </dl>
        </div>
        <div class="qv__actions">
          <button type="button" class="btn btn-tinted-gray" @click="selectedEmployee = null">關閉</button>
          <NuxtLink :to="`/hr/employees/${selectedEmployee.id}`" class="btn btn-primary">
            查看完整檔案
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
          </NuxtLink>
        </div>
      </aside>
    </div>
  </PageContainer>
</template>

<style scoped>
.person { display: flex; align-items: center; gap: 12px; min-width: 0; }
.person b { display: block; font-weight: 600; line-height: 1.3; }
.person small { display: block; color: var(--color-text-secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
.toolbar-wrap { flex-wrap: wrap; }
.toolbar-wrap .grow { flex: 1; }
.toolbar-wrap .search { width: 260px; }
.tool-select { width: auto; min-width: 132px; height: 36px; border-radius: var(--radius-full); font-size: var(--fs-footnote); font-weight: 500; padding-left: 14px; }
.chip-row { padding: 0 20px 14px; }
.row-click { cursor: pointer; }
.table tr.is-selected td { background: var(--color-accent-light); }
.col-chevron { width: 32px; }
.col-pos { color: var(--color-text-secondary); }
.footer-num { color: var(--color-text-primary); }
.footer-btns { display: flex; gap: 8px; }
.skeleton-list { display: flex; flex-direction: column; gap: 8px; padding: 0 20px 16px; }
.skeleton-row { height: 52px; border-radius: var(--radius-md); }

.qv { position: sticky; top: 20px; align-self: start; padding: 20px; }
.qv__hero { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 4px; padding-bottom: 20px; }
.qv__hero .avatar--lg { margin-bottom: 8px; font-size: 28px; }
.qv__hero h3 { font-size: var(--fs-title-2); margin: 0; }
.qv__group { padding: 16px 0; border-top: 1px solid var(--color-divider); }
.qv__group h4 { font-size: 12px; letter-spacing: 0.06em; text-transform: uppercase; color: var(--color-text-secondary); font-weight: 600; margin: 0 0 12px; }
.qv__actions { display: flex; gap: 8px; margin-top: 4px; }
.qv__actions .btn { flex: 1; }
.kv-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px 16px; margin: 0; }
.kv-grid > div { display: flex; flex-direction: column; gap: 3px; }
.kv-grid dt { font-size: 12px; font-weight: 500; color: var(--color-text-secondary); }
.kv-grid dd { margin: 0; font-size: 15px; font-weight: 500; font-variant-numeric: tabular-nums; }
.kv-wide { grid-column: 1 / -1; }
.kv-email { word-break: break-all; font-size: 14px !important; }

@media (max-width: 900px) {
  .qv { position: static; }
  .toolbar-wrap .search { width: 100%; }
}
</style>
