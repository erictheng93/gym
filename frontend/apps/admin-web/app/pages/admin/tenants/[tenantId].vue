<script lang="ts">
const PLAN_LABEL_MAP: Record<string, string> = {
  starter: '入門版',
  professional: '專業版',
  enterprise: '企業版',
  custom: '自訂版',
}

const STATUS_BADGE_MAP: Record<string, { label: string; class: string }> = {
  active: { label: '正常', class: 'badge-success' },
  trial: { label: '試用中', class: 'badge-warning' },
  suspended: { label: '已暫停', class: 'badge-error' },
  cancelled: { label: '已取消', class: 'badge-default' },
}

const tenantDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})

const tenantNumberFormatter = new Intl.NumberFormat('zh-TW')
</script>

<script setup lang="ts">
/**
 * Tenant Detail Page
 * 租戶詳情頁面
 */

definePageMeta({
  middleware: 'auth'
})

const route = useRoute()
const router = useRouter()
const config = useRuntimeConfig()
const apiBaseUrl = config.public?.apiBaseUrl || 'http://localhost:8056'

const tenantId = route.params.tenantId as string

const tenant = ref<any>(null)
const isLoading = ref(true)
const forbidden = ref(false)
const isEditing = ref(false)
const isSaving = ref(false)
const isChangingStatus = ref(false)
const showStatusDialog = ref(false)
const newStatus = ref<string>('')

// Edit form
const editForm = ref({
  name: '',
  email: '',
  phone: '',
  max_members: 0,
  max_employees: 0,
  max_branches: 0,
  billing_cycle: 'monthly'
})

// Fetch tenant details
const fetchTenantDetails = async () => {
  isLoading.value = true
  try {
    const response = await fetch(`${apiBaseUrl}/api/admin/tenants/${tenantId}`, {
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
      // GET /api/admin/tenants/:id returns camelCase under `data` (counts only); map to the shape this page renders
      const d = result.data
      tenant.value = result.tenant ?? (d && {
        ...d,
        plan_type: d.planType,
        billing_cycle: d.billingCycle,
        tenant_status: d.tenantStatus,
        trial_ends_at: d.trialEndsAt,
        date_created: d.createdAt,
        max_members: d.maxMembers,
        max_employees: d.maxEmployees,
        max_branches: d.maxBranches,
        branches: (d.branches ?? []).map((b: any) => ({
          ...b,
          status: b.status === 'published' ? 'active' : b.status,
          date_created: b.createdAt,
        })),
        recentActivity: (d.recentActivity ?? []).map((m: any) => ({
          id: m.id,
          full_name: m.fullName,
          member_code: m.memberCode,
          branch_name: m.branchName,
          date_created: m.createdAt,
        })),
        usage: {
          activeContracts: d.activeContracts ?? 0,
          members: { current: d.usage?.members ?? 0, limit: d.maxMembers ?? 0 },
          employees: { current: d.usage?.employees ?? 0, limit: d.maxEmployees ?? 0 },
          branches: { current: d.usage?.branches ?? 0, limit: d.maxBranches ?? 0 },
        },
      })
    }
  } catch (error) {
    console.error('Failed to fetch tenant details:', error)
    useToast().error('載入租戶詳情失敗')
    router.push('/admin/tenants')
  } finally {
    isLoading.value = false
  }
}

// Plan type helper
const getPlanLabel = (planType: string) => {
  return PLAN_LABEL_MAP[planType] || planType
}

// Status badge helper
const getStatusBadge = (status: string) => {
  return STATUS_BADGE_MAP[status] || { label: status, class: 'badge-default' }
}

// Format date
const formatDate = (dateStr: string) => {
  if (!dateStr) return '-'
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return '-'
  return tenantDateFormatter.format(d)
}

// Format number
const formatNumber = (num: number) => {
  return tenantNumberFormatter.format(num)
}

// Check if trial is expiring soon
const isTrialExpiringSoon = computed(() => {
  if (!tenant.value?.trial_ends_at) return false
  const daysUntilExpiry = Math.ceil(
    (new Date(tenant.value.trial_ends_at).getTime() - Date.now()) / (1000 * 60 * 60 * 24)
  )
  return daysUntilExpiry <= 7 && daysUntilExpiry > 0
})

const trialDaysLeft = computed(() =>
  tenant.value?.trial_ends_at
    ? Math.ceil((new Date(tenant.value.trial_ends_at).getTime() - Date.now()) / (1000 * 60 * 60 * 24))
    : 0
)

const isTrialExpired = computed(() => {
  if (!tenant.value?.trial_ends_at) return false
  return new Date(tenant.value.trial_ends_at) < new Date()
})

// Enable edit mode
const enableEdit = () => {
  if (!tenant.value) return

  editForm.value = {
    name: tenant.value.name,
    email: tenant.value.email,
    phone: tenant.value.phone || '',
    max_members: tenant.value.max_members,
    max_employees: tenant.value.max_employees,
    max_branches: tenant.value.max_branches,
    billing_cycle: tenant.value.billing_cycle || 'monthly'
  }

  isEditing.value = true
}

// Cancel edit
const cancelEdit = () => {
  isEditing.value = false
}

// Save edit
const saveEdit = async () => {
  isSaving.value = true
  try {
    const response = await fetch(`${apiBaseUrl}/api/admin/tenants/${tenantId}`, {
      method: 'PATCH',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(editForm.value),
    })

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }

    const result = await response.json()

    if (result.success) {
      useToast().success('租戶資訊已更新')
      isEditing.value = false
      await fetchTenantDetails()
    } else {
      useToast().error(result.message || '更新失敗')
    }
  } catch (error) {
    console.error('Failed to update tenant:', error)
    useToast().error('更新租戶資訊時發生錯誤')
  } finally {
    isSaving.value = false
  }
}

// Open status change dialog
const openStatusDialog = (status: string) => {
  newStatus.value = status
  showStatusDialog.value = true
}

// Change tenant status
const changeStatus = async () => {
  if (!newStatus.value) return

  isChangingStatus.value = true
  try {
    const response = await fetch(`${apiBaseUrl}/api/admin/tenants/${tenantId}/status`, {
      method: 'PATCH',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ status: newStatus.value }),
    })

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }

    const result = await response.json()

    if (result.success) {
      useToast().success('租戶狀態已更新')
      showStatusDialog.value = false
      await fetchTenantDetails()
    } else {
      useToast().error(result.message || '狀態更新失敗')
    }
  } catch (error) {
    console.error('Failed to change tenant status:', error)
    useToast().error('更新租戶狀態時發生錯誤')
  } finally {
    isChangingStatus.value = false
  }
}

const statusOptions = [
  { value: 'active', label: '正常' },
  { value: 'trial', label: '試用中' },
  { value: 'suspended', label: '暫停' },
]

// Load data on mount
const onKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape') showStatusDialog.value = false
}
onMounted(() => {
  fetchTenantDetails()
  window.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <main class="page">
    <header class="page-header rise">
      <button type="button" class="btn btn-ghost btn-small back" @click="router.back()">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
        返回列表
      </button>
      <div v-if="tenant && !isLoading" class="page-header__actions">
        <template v-if="isEditing">
          <button type="button" class="btn btn-tinted-gray" :disabled="isSaving" @click="cancelEdit">取消</button>
          <button type="button" class="btn btn-primary" :disabled="isSaving" @click="saveEdit">
            {{ isSaving ? '儲存中...' : '儲存變更' }}
          </button>
        </template>
        <button v-else type="button" class="btn btn-tinted-gray" @click="enableEdit">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
          </svg>
          編輯
        </button>
      </div>
    </header>

    <div v-if="isLoading" class="loading-container" role="status">
      <div class="skeleton skeleton-block" />
      <p class="sec">載入租戶詳情中...</p>
    </div>

    <AdminPlatformOnly v-else-if="forbidden" />

    <template v-else-if="tenant">
      <div class="bento">
        <section class="card card--hero hero span-12 rise" style="--i: 1">
          <div class="hero__top">
            <span class="avatar hero__av avatar--lavender">{{ (isEditing ? editForm.name : tenant.name)[0] }}</span>
            <div class="hero__main">
              <template v-if="isEditing">
                <input v-model="editForm.name" type="text" class="input" aria-label="租戶名稱" placeholder="租戶名稱" />
                <div class="hero__meta">
                  <span class="slug">{{ tenant.slug }}</span>
                  <input v-model="editForm.email" type="email" class="input" aria-label="電子郵件" placeholder="電子郵件" />
                </div>
              </template>
              <template v-else>
                <h1>{{ tenant.name }}</h1>
                <div class="hero__meta">
                  <span class="slug">{{ tenant.slug }}</span>
                  <span>{{ tenant.email }}</span>
                </div>
              </template>
            </div>
            <div class="hero__side">
              <div class="hero__badges">
                <span class="badge badge-purple">{{ getPlanLabel(tenant.plan_type) }}</span>
                <span class="badge badge--dot" :class="getStatusBadge(tenant.tenant_status).class">
                  {{ getStatusBadge(tenant.tenant_status).label }}
                </span>
              </div>
              <div v-if="!isEditing" class="hero__switch">
                <span class="lab">變更狀態</span>
                <div class="segmented" role="group" aria-label="租戶狀態">
                  <button
                    v-for="o in statusOptions"
                    :key="o.value"
                    type="button"
                    :aria-pressed="tenant.tenant_status === o.value"
                    @click="tenant.tenant_status !== o.value && openStatusDialog(o.value)"
                  >
                    {{ o.label }}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div v-if="isTrialExpired" class="alert alert--error" role="alert">
            <span><strong>試用期已過期</strong>：{{ formatDate(tenant.trial_ends_at) }}</span>
          </div>
          <div v-else-if="isTrialExpiringSoon" class="alert alert--warning" role="alert">
            <span><strong>試用期即將到期</strong>：{{ formatDate(tenant.trial_ends_at) }}，剩餘 {{ trialDaysLeft }} 天</span>
          </div>

          <div class="facts">
            <div>
              <span class="k">活躍合約</span>
              <span class="v v--big">{{ tenant.usage?.activeContracts || 0 }}<small>個</small></span>
            </div>
            <div>
              <span class="k">建立日期</span>
              <span class="v">{{ formatDate(tenant.date_created) }}</span>
            </div>
            <div>
              <span class="k">電話</span>
              <input v-if="isEditing" v-model="editForm.phone" type="tel" class="input" aria-label="電話" placeholder="電話號碼" />
              <span v-else class="v">{{ tenant.phone || '-' }}</span>
            </div>
            <div>
              <span class="k">計費週期</span>
              <select v-if="isEditing" v-model="editForm.billing_cycle" class="select" aria-label="計費週期">
                <option value="monthly">月付</option>
                <option value="yearly">年付</option>
              </select>
              <span v-else class="v">{{ tenant.billing_cycle === 'monthly' ? '月付' : '年付' }}</span>
            </div>
          </div>

          <div v-if="isEditing" class="quota-edit">
            <div class="field">
              <label class="field__label" for="edit-max-members">最大會員數</label>
              <input id="edit-max-members" v-model.number="editForm.max_members" type="number" class="input" min="1" />
            </div>
            <div class="field">
              <label class="field__label" for="edit-max-employees">最大員工數</label>
              <input id="edit-max-employees" v-model.number="editForm.max_employees" type="number" class="input" min="1" />
            </div>
            <div class="field">
              <label class="field__label" for="edit-max-branches">最大分店數</label>
              <input id="edit-max-branches" v-model.number="editForm.max_branches" type="number" class="input" min="1" />
            </div>
          </div>
        </section>
      </div>

      <div class="section-header"><h2>配額使用情況</h2></div>
      <div class="bento">
        <section class="card card-pad span-4 rise">
          <span class="stat__label"><span class="stat__icon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></svg></span>會員數</span>
          <div class="qnum"><span class="display-number qbig">{{ formatNumber(tenant.usage?.members.current || 0) }}</span><span class="qlim">/ {{ formatNumber(tenant.usage?.members.limit || 0) }}</span></div>
          <AdminQuotaBar :current="tenant.usage?.members.current || 0" :limit="tenant.usage?.members.limit || 0" />
        </section>
        <section class="card card-pad span-4 rise">
          <span class="stat__label"><span class="stat__icon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /></svg></span>員工數</span>
          <div class="qnum"><span class="display-number qbig">{{ formatNumber(tenant.usage?.employees.current || 0) }}</span><span class="qlim">/ {{ formatNumber(tenant.usage?.employees.limit || 0) }}</span></div>
          <AdminQuotaBar :current="tenant.usage?.employees.current || 0" :limit="tenant.usage?.employees.limit || 0" />
        </section>
        <section class="card card-pad span-4 rise">
          <span class="stat__label"><span class="stat__icon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg></span>分店數</span>
          <div class="qnum"><span class="display-number qbig">{{ formatNumber(tenant.usage?.branches.current || 0) }}</span><span class="qlim">/ {{ formatNumber(tenant.usage?.branches.limit || 0) }}</span></div>
          <AdminQuotaBar :current="tenant.usage?.branches.current || 0" :limit="tenant.usage?.branches.limit || 0" />
        </section>
      </div>

      <template v-if="tenant.branches?.length > 0">
        <div class="section-header"><h2>分店列表</h2><span class="caption">{{ tenant.branches.length }} 間</span></div>
        <div class="table-card rise">
          <table class="table">
            <thead>
              <tr><th>分店名稱</th><th>地址</th><th>狀態</th><th>建立日期</th></tr>
            </thead>
            <tbody>
              <tr v-for="branch in tenant.branches" :key="branch.id">
                <td>
                  <span class="cellname">
                    <span class="avatar avatar--mint cellicon" aria-hidden="true">
                      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>
                    </span>
                    {{ branch.name }}
                  </span>
                </td>
                <td class="sec">{{ branch.address || '-' }}</td>
                <td>
                  <span class="badge badge--dot" :class="branch.status === 'active' ? 'badge-success' : ''">
                    {{ branch.status === 'active' ? '活躍' : branch.status }}
                  </span>
                </td>
                <td class="num sec">{{ formatDate(branch.date_created) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <template v-if="tenant.recentActivity?.length > 0">
        <div class="section-header"><h2>最近活動</h2><span class="caption">最近加入的會員</span></div>
        <div class="table-card rise">
          <table class="table">
            <thead>
              <tr><th>會員姓名</th><th>會員編號</th><th>分店</th><th>加入日期</th></tr>
            </thead>
            <tbody>
              <tr v-for="activity in tenant.recentActivity" :key="activity.id">
                <td>
                  <span class="cellname">
                    <span class="avatar cellicon cellicon--text">{{ activity.full_name?.[0] }}</span>
                    {{ activity.full_name }}
                  </span>
                </td>
                <td class="num sec">{{ activity.member_code }}</td>
                <td>{{ activity.branch_name }}</td>
                <td class="num sec">{{ formatDate(activity.date_created) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </template>

    <div v-if="showStatusDialog" class="scrim dialog-wrap" @click="showStatusDialog = false">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="status-dialog-title" @click.stop>
        <h3 id="status-dialog-title" class="dialog-title">確認狀態變更</h3>
        <p class="dialog-message">
          確定要將租戶狀態切換至 <strong>{{ getStatusBadge(newStatus).label }}</strong> 嗎？
        </p>
        <div class="dialog-actions">
          <button type="button" class="btn btn-tinted-gray" :disabled="isChangingStatus" @click="showStatusDialog = false">取消</button>
          <button type="button" class="btn btn-primary" :disabled="isChangingStatus" @click="changeStatus">
            {{ isChangingStatus ? '變更中...' : '確定變更' }}
          </button>
        </div>
      </div>
    </div>
  </main>
</template>

<style scoped>
.back { margin-left: -14px; }
.sec { color: var(--color-text-secondary); }
.loading-container { display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 64px 0; }
.skeleton-block { width: 100%; height: 220px; border-radius: var(--radius-xl); }
.hero { padding: 28px 32px; }
.hero__top { display: flex; align-items: center; gap: 20px; }
.hero__av { width: 76px; height: 76px; border-radius: 24px; font-size: 32px; }
.hero__main { min-width: 0; flex: 1; }
.hero h1 { font-size: var(--fs-title-1); font-weight: 700; line-height: 1.2; }
.hero__meta { display: flex; align-items: center; gap: 10px; margin-top: 6px; font-size: 14px; color: var(--color-text-secondary); flex-wrap: wrap; }
.slug { font-family: var(--font-mono); font-size: 13px; padding: 2px 10px; border-radius: var(--radius-full); background: var(--color-bg-tertiary); color: var(--color-text-primary); }
.hero__side { margin-left: auto; display: flex; flex-direction: column; align-items: flex-end; gap: 10px; }
.hero__badges, .hero__switch { display: flex; align-items: center; gap: 8px; }
.hero__switch { gap: 10px; }
.hero .lab { font-size: 12px; color: var(--color-text-secondary); font-weight: 600; }
.hero .alert { margin-top: 22px; }
.facts { display: grid; grid-template-columns: repeat(4, 1fr); margin-top: 24px; padding-top: 22px; border-top: 1px solid var(--color-divider); }
.facts > div { display: flex; flex-direction: column; gap: 4px; padding-left: 24px; border-left: 1px solid var(--color-divider); min-width: 0; }
.facts > div:first-child { padding-left: 0; border-left: 0; }
.facts .k { font-size: 12px; font-weight: 600; color: var(--color-text-secondary); }
.facts .v { font-size: 18px; font-weight: 600; font-variant-numeric: tabular-nums; }
.facts .v--big { font-size: 32px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.1; }
.facts .v--big small { font-size: 14px; color: var(--color-text-secondary); font-weight: 600; margin-left: 3px; }
.quota-edit { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; margin-top: 22px; padding-top: 22px; border-top: 1px solid var(--color-divider); }
.qnum { display: flex; align-items: baseline; gap: 8px; margin-top: 14px; }
.qbig { font-size: 52px; }
.qlim { font-size: 18px; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.cellname { display: flex; align-items: center; gap: 12px; font-weight: 600; }
.cellicon { width: 32px; height: 32px; border-radius: 10px; }
.cellicon--text { font-size: 13px; border-radius: 50%; }
.dialog-wrap { display: flex; align-items: center; justify-content: center; z-index: 1000; }
.dialog-title { font-size: var(--fs-title-3); font-weight: 600; margin: 0 0 8px; }
.dialog-message { color: var(--color-text-secondary); margin: 0 0 20px; }
.dialog-actions { display: flex; justify-content: flex-end; gap: 8px; }
@media (max-width: 960px) {
  .hero { padding: 20px; }
  .hero__top { flex-wrap: wrap; }
  .hero__side { margin-left: 0; align-items: flex-start; }
  .facts { grid-template-columns: repeat(2, 1fr); gap: 16px 0; }
  .facts > div:nth-child(odd) { padding-left: 0; border-left: 0; }
  .quota-edit { grid-template-columns: minmax(0, 1fr); }
  .span-4 { grid-column: 1 / -1; }
}
</style>
