<script lang="ts">
const employeeDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: 'long',
  day: 'numeric'
})


const EMPLOYEE_STATUS_BADGE_MAP: Record<string, { label: string; class: string }> = {
  ACTIVE: { label: '在職', class: 'badge-success' },
  RESIGNED: { label: '離職', class: 'badge-error' },
  LEAVE: { label: '留停', class: 'badge-warning' }
}

const EMPLOYEE_EMPLOYMENT_TYPE_BADGE_MAP: Record<string, { label: string; class: string }> = {
  FULL_TIME: { label: '正職', class: 'badge-accent' },
  PART_TIME: { label: '兼職', class: 'badge-secondary' },
  FREELANCE: { label: '外包', class: 'badge-secondary' }
}
</script>

<script setup lang="ts">
import PendingLessons from '~/components/classes/PendingLessons.vue'
import OverpaidSalariesDialog from '~/components/OverpaidSalariesDialog.vue'
import type { OverpaidSalary } from '~/composables/useEmployees'
import { validateUUIDParam } from '~/utils/validation'
import { formatCurrency } from '@shared/utils/formatters'
import { MESSAGES } from '~/constants'
import { HR_ADMIN_ROLES } from '~/composables/hr/useHrAccess'

definePageMeta({
  middleware: 'auth',
  validate: validateUUIDParam('employeeId')
})

const route = useRoute()
const router = useRouter()
const overpaid = ref<OverpaidSalary[]>([])
const { getEmployee, deleteEmployee, getEmployeeBranches } = useEmployees()
const otherBranches = ref('')
const { user } = useAuth()
// DELETE /api/employees/:id is admin only
const canDelete = computed(() => HR_ADMIN_ROLES.includes(user.value?.role ?? ''))

const employee = ref<Awaited<ReturnType<typeof getEmployee>> | null>(null)
const isLoading = ref(true)
const isDeleting = ref(false)
const showDeleteModal = ref(false)
const loadError = ref(false)

const employeeId = computed(() => route.params.employeeId as string)

const loadEmployee = async () => {
  isLoading.value = true
  loadError.value = false
  try {
    otherBranches.value = ''
    employee.value = await getEmployee(employeeId.value)
    if (!employee.value) {
      loadError.value = true
      useToast().error(MESSAGES.ERRORS.GENERIC)
      return
    }
    if (user.value?.role === 'admin' || user.value?.role === 'manager') {
      const result = await getEmployeeBranches(employeeId.value)
      otherBranches.value = result?.branches.map(b => b.name).join('、') ?? ''
    }
  } catch (error) {
    console.error('Failed to load employee:', error)
    loadError.value = true
    useToast().error(MESSAGES.ERRORS.GENERIC)
  } finally {
    isLoading.value = false
  }
}

onMounted(loadEmployee)

const formatDate = (dateStr?: string | null) => {
  if (!dateStr) return '—'
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return dateStr
  return employeeDateFormatter.format(d)
}

const formatNumber = (amount?: number | string | null) => {
  if (amount === null || amount === undefined) return '—'
  return Number(amount).toLocaleString('zh-TW')
}

// Tenure in whole years + remaining months, from the loaded hireDate.
const tenure = computed(() => {
  const hire = employee.value?.hireDate ? new Date(employee.value.hireDate) : null
  if (!hire || Number.isNaN(hire.getTime())) return null
  const now = new Date()
  const total = Math.max(0, (now.getFullYear() - hire.getFullYear()) * 12 + now.getMonth() - hire.getMonth() - (now.getDate() < hire.getDate() ? 1 : 0))
  return { years: Math.floor(total / 12), months: total % 12 }
})

const getStatusBadge = (status: string) => {
  const normalizedStatus = status?.toUpperCase()
  return EMPLOYEE_STATUS_BADGE_MAP[normalizedStatus] || { label: status, class: '' }
}

const getEmploymentTypeBadge = (type?: string) => {
  return EMPLOYEE_EMPLOYMENT_TYPE_BADGE_MAP[type || ''] || { label: type || '—', class: '' }
}

const handleDelete = async () => {
  if (!employee.value) return
  isDeleting.value = true
  try {
    const slips = await deleteEmployee(employee.value.id)
    if (!slips) return
    if (slips.length) {
      overpaid.value = slips
      return
    }
    useToast().success(MESSAGES.SUCCESS.EMPLOYEE_DELETED)
    router.push('/hr/employees')
  } finally {
    isDeleting.value = false
    showDeleteModal.value = false
  }
}
</script>

<template>
  <main class="page">
    <div v-if="isLoading" class="state-box">
      <div class="spin" />
      <p class="caption">載入中...</p>
    </div>

    <div v-else-if="loadError" class="empty-state">
      <h2 class="empty-state__title">無法載入員工資料</h2>
      <p class="empty-state__desc">員工可能不存在或您沒有權限查看</p>
      <div class="state-actions">
        <NuxtLink to="/hr/employees" class="btn btn-secondary">返回員工管理</NuxtLink>
        <button class="btn btn-primary" @click="loadEmployee">重試</button>
      </div>
    </div>

    <template v-else-if="employee">
      <NuxtLink to="/hr/employees" class="crumb rise">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
        員工管理
      </NuxtLink>
      <PendingLessons v-if="user?.role === 'admin' && ['COACH', 'SRCOACH'].includes(employee.jobTitle?.code ?? '')" :coach-id="employeeId" />
      <div class="bento">
        <section class="card card--hero span-12 hero rise" style="--i: 0">
          <span class="avatar avatar--lavender avatar--xl">{{ employee.fullName?.[0] || '?' }}</span>
          <div class="hero__main">
            <div class="hero__title">
              <h1>{{ employee.fullName }}</h1>
              <span :class="['badge badge--dot', getStatusBadge(employee.status).class]">{{ getStatusBadge(employee.status).label }}</span>
            </div>
            <div class="hero__meta">
              <span v-if="employee.employeeCode" class="num">{{ employee.employeeCode }}</span>
              <span v-if="employee.jobTitle">{{ employee.jobTitle.name }}</span>
              <span v-if="employee.branch">{{ employee.branch.name }}</span>
              <span v-if="employee.hireDate">{{ formatDate(employee.hireDate) }} 加入</span>
              <span v-if="employee.status === 'RESIGNED' && employee.resignDate">{{ formatDate(employee.resignDate) }} 離職</span>
            </div>
          </div>
          <dl v-if="tenure" class="hero__facts">
            <div>
              <dt>年資</dt>
              <dd class="display-number">{{ tenure.years }}<small>年</small> {{ tenure.months }}<small>月</small></dd>
            </div>
          </dl>
          <div class="page-header__actions">
            <NuxtLink :to="`/hr/employees/${employee.id}/edit`" class="btn btn-secondary">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
              編輯
            </NuxtLink>
            <button v-if="canDelete" class="btn btn-danger" @click="showDeleteModal = true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" /></svg>
              刪除
            </button>
          </div>
        </section>

        <section class="card card-pad span-5 rise" style="--i: 1">
          <div class="card-title-row">
            <span class="stat__icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="14" x="2" y="7" rx="2" /><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" /></svg></span>
            <h2 class="card__title">任職資訊</h2>
          </div>
          <dl class="kv-grid">
            <div><dt>任職狀態</dt><dd><span :class="['badge badge--dot', getStatusBadge(employee.status).class]">{{ getStatusBadge(employee.status).label }}</span></dd></div>
            <div><dt>聘用類型</dt><dd><span :class="['badge', getEmploymentTypeBadge(employee.employmentType).class]">{{ getEmploymentTypeBadge(employee.employmentType).label }}</span></dd></div>
            <div><dt>主店</dt><dd>{{ employee.branch?.name || '—' }}</dd></div>
            <div v-if="otherBranches"><dt>其他分店</dt><dd>{{ otherBranches }}</dd></div>
            <div><dt>職位</dt><dd>{{ employee.jobTitle?.name || '—' }}</dd></div>
          </dl>
        </section>

        <section class="card card-pad span-4 sal rise" style="--i: 2">
          <div class="card-title-row sal__head">
            <span class="stat__icon stat__icon--success"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" /></svg></span>
            <h2 class="card__title">薪資資訊</h2>
          </div>
          <div>
            <p class="caption sal__label">基本薪資（月）</p>
            <span v-if="employee.basicSalary != null" class="display-number"><small class="cur">NT$</small>{{ formatNumber(employee.basicSalary) }}</span>
            <p v-else class="caption">尚未設定基本薪資，可於編輯頁填寫</p>
            <p v-if="employee.basicSalary != null" class="caption sal__year">年薪約 {{ formatCurrency(Number(employee.basicSalary) * 12) }}</p>
          </div>
        </section>

        <section class="card card-pad span-3 rise" style="--i: 3">
          <div class="card-title-row">
            <span class="stat__icon stat__icon--lavender"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="4" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></svg></span>
            <h2 class="card__title">紀錄資訊</h2>
          </div>
          <dl class="kv-grid kv-grid--one">
            <div><dt>建立日期</dt><dd>{{ formatDate(employee.createdAt) }}</dd></div>
            <div><dt>最後更新</dt><dd>{{ formatDate(employee.updatedAt) }}</dd></div>
          </dl>
        </section>
      </div>
    </template>

    <Teleport to="body">
      <div v-if="showDeleteModal" class="scrim modal-wrap" @click.self="showDeleteModal = false">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="delete-title">
          <div class="modal__head"><h3 id="delete-title" class="card__title">確定要刪除嗎？</h3></div>
          <p class="modal__body">刪除後將無法恢復員工「{{ employee?.fullName }}」的資料。</p>
          <div class="modal__foot">
            <button class="btn btn-secondary" @click="showDeleteModal = false">取消</button>
            <button class="btn btn-solid-danger" :disabled="isDeleting" @click="handleDelete">
              {{ isDeleting ? '刪除中...' : '確定刪除' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
    <OverpaidSalariesDialog :slips="overpaid" @acknowledge="router.push('/hr/employees')" />
  </main>
</template>

<style scoped>
.state-box { display: flex; flex-direction: column; align-items: center; gap: var(--space-md); padding: var(--space-3xl); }
.state-actions { display: flex; gap: var(--space-sm); justify-content: center; margin-top: var(--space-md); }
.modal-wrap { display: flex; align-items: center; justify-content: center; z-index: 1000; }
.crumb { display: inline-flex; align-items: center; gap: 2px; font-size: 13px; font-weight: 600; color: var(--color-accent); text-decoration: none; margin: 0 0 8px -4px; padding: 2px 6px 2px 2px; border-radius: var(--radius-full); }
.crumb:hover { background: var(--color-accent-light); }
.hero { display: flex; align-items: center; gap: 24px; padding: 28px; flex-wrap: wrap; }
.hero__main { flex: 1; min-width: 220px; }
.hero__title { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.hero h1 { font-size: var(--fs-title-1); }
.hero__meta { display: flex; flex-wrap: wrap; gap: 6px 18px; margin-top: 10px; color: var(--color-text-secondary); font-size: var(--fs-callout); }
.num { font-variant-numeric: tabular-nums; }
.hero__facts { margin: 0; padding: 0 28px; border-inline: 1px solid var(--color-divider); }
.hero__facts dt { font-size: 12px; font-weight: 500; color: var(--color-text-secondary); margin-bottom: 6px; }
.hero__facts dd { margin: 0; font-size: 40px; white-space: nowrap; }
.card-title-row { display: flex; align-items: center; gap: 10px; margin-bottom: 18px; }
.card-title-row .stat__icon { width: 32px; height: 32px; border-radius: 10px; }
.stat__icon--success { background: var(--color-success-light); color: var(--color-success-ink); }
.stat__icon--lavender { background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.kv-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px 16px; margin: 0; }
.kv-grid--one { grid-template-columns: 1fr; }
.kv-grid > div { display: flex; flex-direction: column; gap: 3px; }
.kv-grid dt { font-size: 12px; font-weight: 500; color: var(--color-text-secondary); }
.kv-grid dd { margin: 0; font-size: 15px; font-weight: 500; font-variant-numeric: tabular-nums; }
.sal { display: flex; flex-direction: column; justify-content: space-between; gap: 20px; }
.sal__head { margin: 0; }
.sal__label { margin-bottom: 6px; }
.sal__year { margin-top: 8px; font-variant-numeric: tabular-nums; }
.sal .display-number { font-size: clamp(44px, 4.4vw, 60px); }
@media (max-width: 900px) {
  .hero__facts { border-inline: 0; padding: 0; }
}
</style>
