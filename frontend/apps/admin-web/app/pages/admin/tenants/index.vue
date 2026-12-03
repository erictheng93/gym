<script lang="ts">
const tenantDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const TENANT_STATUS_BADGES: Record<string, { label: string; class: string }> = {
  active: { label: '正常', class: 'badge-success' },
  trial: { label: '試用中', class: 'badge-warning' },
  suspended: { label: '已暫停', class: 'badge-error' },
  cancelled: { label: '已取消', class: 'badge-default' },
}

const TENANT_PLAN_LABELS: Record<string, string> = {
  starter: '入門版',
  professional: '專業版',
  enterprise: '企業版',
  custom: '自訂版',
}
</script>

<script setup lang="ts">
/**
 * Admin Tenant Dashboard - MVP
 * 租戶管理儀表板
 */

definePageMeta({
  middleware: 'auth'
})

const config = useRuntimeConfig()
const apiBaseUrl = config.public?.apiBaseUrl || 'http://localhost:8056'

interface TenantStats {
  totalTenants: number
  activeTenants: number
  trialTenants: number
  suspendedTenants: number
  tenantsAtRisk: number
  totalMembers: number
  totalEmployees: number
  totalBranches: number
}

interface Tenant {
  id: string
  name: string
  slug: string
  email: string
  plan_type: string
  tenant_status: string
  max_members: number
  max_employees: number
  max_branches: number
  current_members: number
  current_employees: number
  current_branches: number
  members_usage_percent: number
  employees_usage_percent: number
  branches_usage_percent: number
  active_contracts: number
  trial_ends_at: string | null
  date_created: string
}

const stats = ref<TenantStats>({
  totalTenants: 0,
  activeTenants: 0,
  trialTenants: 0,
  suspendedTenants: 0,
  tenantsAtRisk: 0,
  totalMembers: 0,
  totalEmployees: 0,
  totalBranches: 0
})

const tenants = ref<Tenant[]>([])
const isLoading = ref(true)
// tenant management is platform-level: the API answers 403 for tenant admins
const forbidden = ref(false)
const sortBy = ref<'name' | 'usage' | 'created'>('name')
const filterStatus = ref<string>('all')

// Fetch tenant data
const fetchTenants = async () => {
  isLoading.value = true
  try {
    const response = await fetch(`${apiBaseUrl}/api/admin/tenants`, {
      method: 'GET',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
      },
    })

    if (response.status === 403) {
      forbidden.value = true
      return
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }

    const result = await response.json()

    if (result.success) {
      stats.value = result.stats
      tenants.value = result.tenants
    }
  } catch (error) {
    console.error('Failed to fetch tenants:', error)
    useToast().error('載入租戶資料失敗')
  } finally {
    isLoading.value = false
  }
}

// Computed filtered and sorted tenants
const filteredTenants = computed(() => {
  let filtered = tenants.value

  // Filter by status
  if (filterStatus.value !== 'all') {
    filtered = filtered.filter(t => t.tenant_status === filterStatus.value)
  }

  // Sort
  return [...filtered].sort((a, b) => {
    if (sortBy.value === 'name') {
      return a.name.localeCompare(b.name, 'zh-TW')
    } else if (sortBy.value === 'usage') {
      const aMax = Math.max(a.members_usage_percent, a.employees_usage_percent)
      const bMax = Math.max(b.members_usage_percent, b.employees_usage_percent)
      return bMax - aMax
    } else {
      return new Date(b.date_created).getTime() - new Date(a.date_created).getTime()
    }
  })
})

// Status badge helper
const getStatusBadge = (status: string) => {
  return TENANT_STATUS_BADGES[status] || { label: status, class: 'badge-default' }
}

// Plan type helper
const getPlanLabel = (planType: string) => {
  return TENANT_PLAN_LABELS[planType] || planType
}

// Format date
const formatDate = (dateStr: string) => {
  if (!dateStr) return ''
  return tenantDateFormatter.format(new Date(dateStr))
}

const statusFilters = [
  { value: 'all', label: '全部' },
  { value: 'active', label: '正常' },
  { value: 'trial', label: '試用中' },
  { value: 'suspended', label: '已暫停' },
]
const sortOptions = [
  { value: 'name', label: '名稱' },
  { value: 'usage', label: '配額使用率' },
  { value: 'created', label: '建立時間' },
] as const
const statusCount = (value: string) =>
  value === 'all' ? tenants.value.length : tenants.value.filter(t => t.tenant_status === value).length

const AVATAR_TONES = ['', 'avatar--lavender', 'avatar--mint', 'avatar--peach']
const avatarTone = (name: string) => AVATAR_TONES[(name.codePointAt(0) || 0) % AVATAR_TONES.length]

// Load data on mount
onMounted(() => {
  fetchTenants()
})
</script>

<template>
  <main class="page">
    <header class="page-header rise">
      <div>
        <p class="eyebrow">系統管理</p>
        <h1 class="page-header__title">租戶管理</h1>
        <p class="page-header__subtitle">監控和管理所有租戶的使用情況</p>
      </div>
      <div class="page-header__actions">
        <button v-if="!forbidden" type="button" class="btn btn-tinted-gray" @click="fetchTenants">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
            <path d="M21 3v5h-5" />
          </svg>
          重新載入
        </button>
        <NuxtLink v-if="!forbidden" to="/admin/tenants/new" class="btn btn-primary">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
          建立租戶
        </NuxtLink>
      </div>
    </header>

    <div v-if="isLoading" class="loading-container" role="status">
      <div class="skeleton skeleton-block" />
      <p class="sec">載入租戶資料中...</p>
    </div>

    <AdminPlatformOnly v-else-if="forbidden" />

    <template v-else>
      <div class="bento">
        <section class="card--ink kpi-ink span-5 rise" style="--i: 1">
          <div class="stat">
            <span class="stat__label">總租戶數</span>
            <span class="display-number">{{ stats.totalTenants }}<small>個租戶</small></span>
          </div>
          <div class="split">
            <div><span class="caption">正常</span><strong>{{ stats.activeTenants }}</strong></div>
            <div><span class="caption">試用中</span><strong>{{ stats.trialTenants }}</strong></div>
            <div><span class="caption">已暫停</span><strong>{{ stats.suspendedTenants }}</strong></div>
          </div>
        </section>

        <section class="card card-pad kpi-card2 kpi-risk span-3 rise" style="--i: 2">
          <span class="stat__label">
            <span class="stat__icon" aria-hidden="true">
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" /><path d="M12 9v4" /><path d="M12 17h.01" /></svg>
            </span>
            配額警告
          </span>
          <div>
            <span class="big">{{ stats.tenantsAtRisk }}</span>
            <p class="footnote">超過 90% 配額的租戶</p>
          </div>
        </section>

        <section class="card card-pad kpi-card2 span-4 rise" style="--i: 3">
          <span class="stat__label">
            <span class="stat__icon kpi-green" aria-hidden="true">
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></svg>
            </span>
            總會員數
          </span>
          <div>
            <span class="big">{{ stats.totalMembers.toLocaleString('zh-TW') }}</span>
            <p class="footnote">{{ stats.totalEmployees }} 位員工 · 活躍租戶 {{ stats.activeTenants }}（{{ stats.trialTenants }} 試用中）</p>
          </div>
        </section>
      </div>

      <div class="table-card rise" style="--i: 4; margin-top: 16px">
        <div class="table-toolbar">
          <div class="chips" role="group" aria-label="狀態篩選">
            <button
              v-for="f in statusFilters"
              :key="f.value"
              type="button"
              class="chip"
              :aria-pressed="filterStatus === f.value"
              @click="filterStatus = f.value"
            >
              {{ f.label }} <span class="chip__count">{{ statusCount(f.value) }}</span>
            </button>
          </div>
          <span class="grow" />
          <span class="sortlabel">排序</span>
          <div class="segmented" role="group" aria-label="排序">
            <button
              v-for="o in sortOptions"
              :key="o.value"
              type="button"
              :aria-pressed="sortBy === o.value"
              @click="sortBy = o.value"
            >
              {{ o.label }}
            </button>
          </div>
        </div>

        <div class="table-scroll">
          <table class="table">
            <thead>
              <tr>
                <th>租戶名稱</th>
                <th>套餐</th>
                <th>狀態</th>
                <th>會員配額</th>
                <th>員工配額</th>
                <th>分店配額</th>
                <th>健康度</th>
                <th>建立日期</th>
                <th><span class="sr">操作</span></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="tenant in filteredTenants" :key="tenant.id">
                <td>
                  <div class="tcell">
                    <span class="avatar" :class="avatarTone(tenant.name)">{{ tenant.name[0] }}</span>
                    <div>
                      <div class="tname">{{ tenant.name }}</div>
                      <div class="temail">{{ tenant.email }}</div>
                    </div>
                  </div>
                </td>
                <td><span class="badge">{{ getPlanLabel(tenant.plan_type) }}</span></td>
                <td>
                  <span class="badge badge--dot" :class="getStatusBadge(tenant.tenant_status).class">
                    {{ getStatusBadge(tenant.tenant_status).label }}
                  </span>
                </td>
                <td><AdminQuotaBar :current="tenant.current_members" :limit="tenant.max_members" compact /></td>
                <td><AdminQuotaBar :current="tenant.current_employees" :limit="tenant.max_employees" compact /></td>
                <td><AdminQuotaBar :current="tenant.current_branches" :limit="tenant.max_branches" compact /></td>
                <td>
                  <AdminHealthBadge
                    :members-percent="tenant.members_usage_percent"
                    :employees-percent="tenant.employees_usage_percent"
                    :branches-percent="tenant.branches_usage_percent"
                  />
                </td>
                <td class="num sec">{{ formatDate(tenant.date_created) }}</td>
                <td>
                  <NuxtLink :to="`/admin/tenants/${tenant.id}`" class="btn btn-ghost btn-small" :aria-label="`查看 ${tenant.name} 詳情`">
                    查看
                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
                  </NuxtLink>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-if="filteredTenants.length === 0" class="empty-state">
          <p class="empty-state__title">沒有找到租戶</p>
        </div>

        <div class="table-footer">
          <span>顯示 {{ filteredTenants.length }} / {{ tenants.length }} 個租戶</span>
          <span class="caption">配額 ≥ 80% 轉橘、≥ 90% 轉紅</span>
        </div>
      </div>
    </template>
  </main>
</template>

<style scoped>
.kpi-ink { display: flex; flex-direction: column; justify-content: space-between; min-height: 176px; }
.kpi-ink .split { display: flex; gap: 28px; padding-top: 14px; border-top: 1px solid rgba(255, 255, 255, 0.12); margin-top: 18px; }
.kpi-ink .split div { display: flex; flex-direction: column; gap: 2px; }
.kpi-ink .split strong { font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; }
.kpi-risk { background: linear-gradient(180deg, var(--color-warning-light) 0%, var(--color-bg-primary) 70%); }
.kpi-risk .stat__icon { background: var(--color-warning-light); color: var(--color-warning-ink); }
.kpi-green { background: var(--color-success-light); color: var(--color-success-ink); }
.kpi-card2 { display: flex; flex-direction: column; justify-content: space-between; min-height: 176px; }
.kpi-card2 .big { font-size: 48px; line-height: 1; font-weight: 700; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; }
.kpi-card2 .footnote { margin-top: 6px; }
.table-toolbar .grow { flex: 1; }
.table-scroll { overflow-x: auto; }
.tcell { display: flex; align-items: center; gap: 12px; }
.tname { font-weight: 600; line-height: 1.3; }
.temail { font-size: 12px; color: var(--color-text-secondary); }
.sec { color: var(--color-text-secondary); }
.table td, .table th { padding-left: 14px; padding-right: 14px; }
.table td { height: 64px; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.sortlabel { font-size: 12px; color: var(--color-text-secondary); font-weight: 600; }
.loading-container { display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 64px 0; }
.skeleton-block { width: 100%; height: 176px; border-radius: var(--radius-xl); }
@media (max-width: 960px) {
  .span-5, .span-3, .span-4 { grid-column: 1 / -1; }
}

</style>
