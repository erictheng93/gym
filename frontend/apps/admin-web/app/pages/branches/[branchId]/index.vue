<script lang="ts">
const branchDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit'
})
</script>

<script setup lang="ts">
import { MESSAGES, PAGES, STATUS, LABELS } from '~/constants'
import { isBranchActive, type ApiBranch } from '~/composables/useBranches'
import type { ApiEmployee } from '~/composables/useEmployees'
import { HR_ADMIN_ROLES } from '~/composables/hr/useHrAccess'

definePageMeta({
  middleware: 'auth',
  validate: (route) => {
    const id = route.params.branchId as string
    return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
  }
})

const route = useRoute()
const router = useRouter()
const { fetchBranch, fetchBranchEmployees, updateBranch, deleteBranch } = useBranches()
const { user } = useAuth()
// Delete and status changes are admin only on the backend
const isAdmin = computed(() => HR_ADMIN_ROLES.includes(user.value?.role ?? ''))

const branch = ref<ApiBranch | null>(null)
const employees = ref<ApiEmployee[]>([])
const isLoading = ref(true)
const isDeleting = ref(false)
const isArchiving = ref(false)
const showDeleteModal = ref(false)
const showArchiveModal = ref(false)

const branchId = computed(() => route.params.branchId as string)

const loadBranch = async () => {
  isLoading.value = true
  try {
    const [branchData, employeesData] = await Promise.all([
      fetchBranch(branchId.value),
      fetchBranchEmployees(branchId.value),
    ])
    branch.value = branchData
    employees.value = employeesData
  } catch (error) {
    console.error('Failed to load branch:', error)
    useToast().error(MESSAGES.ERRORS.BRANCH_LOAD_FAILED)
  } finally {
    isLoading.value = false
  }
}

onMounted(loadBranch)

const formatDate = (dateStr: string | null) => {
  if (!dateStr) return '—'
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return '—'
  return branchDateFormatter.format(d)
}

const branchTypeLabel = (type: string) => {
  return type === 'HEADQUARTER' ? LABELS.BRANCH_TYPE.HEADQUARTER : LABELS.BRANCH_TYPE.BRANCH
}

const avatarTones = ['lavender', 'sky', 'peach', 'mint'] as const
const avatarTone = (i: number) => `avatar--${avatarTones[i % avatarTones.length]}`

const handleToggleStatus = async () => {
  if (!branch.value || isArchiving.value) return
  const newStatus = isBranchActive(branch.value) ? 'archived' : 'published'
  // updateBranch toasts the backend's reason and returns null on failure
  isArchiving.value = true
  const updated = await updateBranch(branch.value.id, { status: newStatus }).finally(() => { isArchiving.value = false })
  if (!updated) return
  branch.value.status = updated.status
  useToast().success(newStatus === 'published' ? MESSAGES.SUCCESS.BRANCH_ACTIVATED : MESSAGES.SUCCESS.BRANCH_ARCHIVED)
  showArchiveModal.value = false
}

const handleDelete = async () => {
  if (!branch.value || isDeleting.value) return
  isDeleting.value = true
  try {
    // deleteBranch toasts the backend's reason (HQ, branch with employees, no permission) and returns false
    if (!(await deleteBranch(branch.value.id))) return
    useToast().success(MESSAGES.SUCCESS.BRANCH_DELETED)
    router.push('/branches')
  } finally {
    isDeleting.value = false
    showDeleteModal.value = false
  }
}
</script>

<template>
  <div class="page">
    <div class="crumb">
      <NuxtLink to="/branches" class="pill-link">
        <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
        {{ PAGES.BRANCHES.TITLE }}
      </NuxtLink>
    </div>

    <div v-if="isLoading" class="card card-pad loading" role="status" :aria-label="MESSAGES.ACTIONS.LOADING">
      <div class="skeleton" style="height: 88px" />
      <div class="skeleton" style="height: 160px" />
    </div>

    <template v-else-if="branch">
      <!-- Hero -->
      <section class="hero rise" :class="{ 'hero--off': !isBranchActive(branch) }">
        <div class="hero__icon" :class="branch.type === 'HEADQUARTER' ? 'hero__icon--hq' : 'hero__icon--br'">
          <svg v-if="branch.type === 'HEADQUARTER'" xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9h18v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9Z" /><path d="m3 9 2.45-4.9A2 2 0 0 1 7.24 3h9.52a2 2 0 0 1 1.8 1.1L21 9" /><path d="M12 3v6" /></svg>
          <svg v-else xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><polyline points="9 22 9 12 15 12 15 22" /></svg>
        </div>
        <div class="hero__main">
          <div class="hero__badges">
            <span class="badge" :class="branch.type === 'HEADQUARTER' ? 'badge-warning' : 'badge-accent'">{{ branchTypeLabel(branch.type) }}</span>
            <span class="badge badge--dot" :class="branch.status === 'archived' ? '' : 'badge-success'">
              {{ branch.status === 'archived' ? STATUS.DISABLED : STATUS.OPERATING }}
            </span>
          </div>
          <h1>{{ branch.name }}</h1>
          <div class="hero__meta">
            <span v-if="branch.address"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="3" /></svg>{{ branch.address }}</span>
            <span v-if="branch.phone" class="num"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" /></svg>{{ branch.phone }}</span>
          </div>
        </div>
        <div class="hero__acts">
          <NuxtLink :to="`/branches/${branch.id}/edit`" class="btn btn-primary">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /><path d="m15 5 4 4" /></svg>
            {{ MESSAGES.FORM.EDIT }}
          </NuxtLink>
          <div v-if="isAdmin" class="hero__row">
            <button type="button" data-testid="archive-btn" class="btn btn-small" :class="isBranchActive(branch) ? 'btn-warn' : 'btn-ok'" @click="showArchiveModal = true">
              <svg v-if="isBranchActive(branch)" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="5" x="2" y="3" rx="1" /><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" /><path d="M10 12h4" /></svg>
              <svg v-else xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><polyline points="22 4 12 14.01 9 11.01" /></svg>
              {{ isBranchActive(branch) ? PAGES.BRANCHES.ARCHIVE_BRANCH : PAGES.BRANCHES.ACTIVATE_BRANCH }}
            </button>
            <button type="button" data-testid="delete-btn" class="btn btn-danger btn-small" @click="showDeleteModal = true">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" /></svg>
              {{ MESSAGES.FORM.DELETE }}
            </button>
          </div>
        </div>
      </section>

      <div class="bento info-grid">
        <section class="card card-pad span-4 rise" style="--i: 1">
          <div class="card__header"><h2 class="card__title">{{ PAGES.BRANCHES.BASIC_INFO }}</h2></div>
          <dl class="dl">
            <dt>{{ PAGES.BRANCHES.BRANCH_NAME }}</dt><dd>{{ branch.name }}</dd>
            <dt>{{ PAGES.BRANCHES.BRANCH_TYPE }}</dt><dd>{{ branchTypeLabel(branch.type) }}</dd>
            <dt>{{ PAGES.BRANCHES.STATUS }}</dt>
            <dd>
              <span class="badge badge--dot" :class="isBranchActive(branch) ? 'badge-success' : ''">
                {{ isBranchActive(branch) ? STATUS.OPERATING : STATUS.DISABLED }}
              </span>
            </dd>
            <dt>{{ PAGES.BRANCHES.TAX_ID }}</dt><dd class="num">{{ branch.taxId || '—' }}</dd>
          </dl>
        </section>

        <section class="card card-pad span-4 rise" style="--i: 2">
          <div class="card__header"><h2 class="card__title">{{ PAGES.BRANCHES.CONTACT_INFO }}</h2></div>
          <dl class="dl dl--stack">
            <dt>{{ PAGES.BRANCHES.ADDRESS }}</dt><dd>{{ branch.address || '—' }}</dd>
            <dt>{{ PAGES.BRANCHES.PHONE }}</dt><dd class="num">{{ branch.phone || '—' }}</dd>
            <dt>週一至週五</dt><dd class="num">{{ branch.settings?.openingHours?.weekday || '—' }}</dd>
            <dt>週六、週日</dt><dd class="num">{{ branch.settings?.openingHours?.weekend || '—' }}</dd>
            <dt>國定假日</dt><dd class="num">{{ branch.settings?.openingHours?.holiday || '—' }}</dd>
          </dl>
        </section>

        <section class="card card-pad span-4 rise" style="--i: 3">
          <div class="card__header"><h2 class="card__title">系統資訊</h2></div>
          <dl class="dl">
            <dt>{{ PAGES.BRANCHES.CREATED_AT }}</dt><dd class="num">{{ formatDate(branch.createdAt) }}</dd>
            <dt>{{ PAGES.BRANCHES.UPDATED_AT }}</dt><dd class="num">{{ formatDate(branch.updatedAt) }}</dd>
          </dl>
        </section>

        <section class="card card-pad span-12 rise" style="--i: 4">
          <div class="card__header">
            <h2 class="card__title">
              {{ PAGES.BRANCHES.EMPLOYEES }}
              <span class="text-secondary" style="font-weight: 500">{{ employees.length }}</span>
            </h2>
            <NuxtLink to="/hr/employees/new" class="btn btn-secondary btn-small">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14" /><path d="M12 5v14" /></svg>
              {{ PAGES.EMPLOYEES.ADD_EMPLOYEE }}
            </NuxtLink>
          </div>

          <div v-if="employees.length === 0" class="empty-state">
            <p class="empty-state__desc">{{ PAGES.BRANCHES.NO_EMPLOYEES }}</p>
          </div>

          <div v-else class="emp">
            <NuxtLink
              v-for="(employee, i) in employees"
              :key="employee.id"
              :to="`/hr/employees/${employee.id}`"
              class="row"
            >
              <span class="avatar" :class="avatarTone(i)" aria-hidden="true">{{ employee.fullName[0] }}</span>
              <span class="cell__main">
                <span class="cell__title">{{ employee.fullName }}</span>
                <span class="cell__sub">{{ employee.jobTitle?.name || '—' }}</span>
              </span>
              <svg class="chev" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
            </NuxtLink>
          </div>
        </section>
      </div>
    </template>

    <!-- Not Found -->
    <div v-else class="card empty-state">
      <h2 class="empty-state__title">{{ PAGES.BRANCHES.ERROR_NOT_FOUND }}</h2>
      <NuxtLink to="/branches" class="btn btn-primary">{{ MESSAGES.ACTIONS.BACK }}</NuxtLink>
    </div>

    <!-- Archive Modal -->
    <Teleport to="body">
      <div v-if="showArchiveModal" class="branch-overlay" @click.self="!isArchiving && (showArchiveModal = false)">
        <div class="modal branch-modal" role="dialog" aria-modal="true" aria-labelledby="archive-title">
          <div class="modal-icon" :class="branch && isBranchActive(branch) ? 'modal-icon-warning' : 'modal-icon-success'">
            <svg v-if="branch && isBranchActive(branch)" xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="5" x="2" y="3" rx="1" /><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" /><path d="M10 12h4" /></svg>
            <svg v-else xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><polyline points="22 4 12 14.01 9 11.01" /></svg>
          </div>
          <h3 id="archive-title" class="modal-title">
            {{ branch && isBranchActive(branch) ? PAGES.BRANCHES.ARCHIVE_BRANCH : PAGES.BRANCHES.ACTIVATE_BRANCH }}
          </h3>
          <p class="modal-desc text-secondary">
            {{ branch && isBranchActive(branch) ? PAGES.BRANCHES.CONFIRM_ARCHIVE : `確定要啟用「${branch?.name}」嗎？` }}
          </p>
          <div class="modal-actions">
            <button type="button" class="btn btn-tinted-gray" :disabled="isArchiving" @click="showArchiveModal = false">{{ MESSAGES.FORM.CANCEL }}</button>
            <button type="button" data-testid="archive-confirm" class="btn" :class="branch && isBranchActive(branch) ? 'btn-warn' : 'btn-primary'" :disabled="isArchiving" @click="handleToggleStatus">
              {{ isArchiving ? '處理中…' : MESSAGES.ACTIONS.CONFIRM }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- Delete Modal -->
    <Teleport to="body">
      <div v-if="showDeleteModal" class="branch-overlay" @click.self="showDeleteModal = false">
        <div class="modal branch-modal" role="dialog" aria-modal="true" aria-labelledby="delete-title">
          <div class="modal-icon modal-icon-danger">
            <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" /></svg>
          </div>
          <h3 id="delete-title" class="modal-title">{{ PAGES.BRANCHES.DELETE_BRANCH }}</h3>
          <p class="modal-desc text-secondary">{{ PAGES.BRANCHES.CONFIRM_DELETE }}</p>
          <div class="modal-actions">
            <button type="button" class="btn btn-tinted-gray" @click="showDeleteModal = false">{{ MESSAGES.FORM.CANCEL }}</button>
            <button type="button" data-testid="delete-confirm" class="btn btn-danger" :disabled="isDeleting" @click="handleDelete">
              {{ isDeleting ? MESSAGES.ACTIONS.DELETING : MESSAGES.CONFIRM.CONFIRM_DELETE }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.loading { display: flex; flex-direction: column; gap: var(--space-md); }
.crumb { margin-bottom: 8px; }
.pill-link {
  display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 14px 0 10px; margin-left: -10px;
  border-radius: 99px; font-size: 14px; font-weight: 600; color: var(--color-accent); text-decoration: none;
  transition: background-color var(--duration-fast);
}
.pill-link:hover { background: var(--color-accent-light); }

.hero {
  display: flex; gap: 24px; align-items: center; padding: 28px; border-radius: var(--radius-2xl); box-shadow: var(--shadow-lg);
  background: linear-gradient(180deg, var(--color-warning-light) 0%, var(--color-bg-primary) 62%);
}
.hero--off { background: var(--color-bg-quaternary); box-shadow: none; }
.hero__icon { width: 88px; height: 88px; border-radius: 28px; display: grid; place-items: center; flex-shrink: 0; }
.hero__icon--hq { background: var(--pastel-peach); color: var(--pastel-peach-ink); }
.hero__icon--br { background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.hero__main { flex: 1; min-width: 0; }
.hero h1 { font-size: 34px; line-height: 1.15; font-weight: 700; letter-spacing: -0.01em; }
.hero__badges { display: flex; gap: 8px; margin-bottom: 10px; }
.hero__meta { display: flex; flex-wrap: wrap; gap: 8px 24px; margin-top: 10px; color: var(--color-text-secondary); font-size: 15px; }
.hero__meta span { display: flex; gap: 8px; align-items: center; }
.hero__acts { display: flex; flex-direction: column; gap: 8px; align-items: stretch; flex-shrink: 0; }
.hero__acts .btn { justify-content: flex-start; }
.hero__row { display: flex; gap: 8px; flex-wrap: wrap; }
.btn-warn { color: var(--color-warning-ink); background: var(--color-warning-light); }
.btn-ok { color: var(--color-success-ink); background: var(--color-success-light); }

.info-grid { margin-top: 16px; }
.dl { display: grid; grid-template-columns: auto 1fr; gap: 0; margin: 0; }
.dl dt, .dl dd { margin: 0; padding: 12px 0; min-height: 46px; display: flex; align-items: center; }
.dl dt { padding-right: 24px; font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.dl dd { justify-content: flex-end; font-weight: 500; text-align: right; }
.dl dt:not(:first-of-type), .dl dd:not(:first-of-type) { border-top: 1px solid var(--color-divider); }
.dl--stack { grid-template-columns: 1fr; }
.dl--stack dt { padding-bottom: 0; min-height: 0; }
.dl--stack dd { justify-content: flex-start; text-align: left; padding-top: 4px; min-height: 0; border-top: 0 !important; }
.dl--stack dt:not(:first-of-type) { border-top: 1px solid var(--color-divider); padding-top: 12px; }

.cell__main { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1; }
.cell__title { font-weight: 600; line-height: 1.3; }
.cell__sub { font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.emp { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.emp .row {
  display: flex; align-items: center; gap: 12px; padding: 14px; border-radius: var(--radius-lg); background: var(--color-bg-quaternary);
  text-decoration: none; color: inherit; transition: background-color var(--duration-fast), transform var(--duration-fast) var(--ease-out);
}
.emp .row:hover { background: var(--color-bg-tertiary); }
.emp .row:active { transform: scale(0.98); }
.emp .avatar { width: 44px; height: 44px; font-size: 17px; }
.chev { color: var(--color-text-quaternary); flex-shrink: 0; }

.branch-overlay {
  position: fixed; inset: 0; background: rgba(0, 0, 0, 0.4); backdrop-filter: blur(4px);
  display: flex; align-items: center; justify-content: center; z-index: 1000;
}
.branch-modal { text-align: center; }
.modal-icon { width: 64px; height: 64px; border-radius: var(--radius-full); display: flex; align-items: center; justify-content: center; margin: 0 auto var(--space-md); }
.modal-icon-danger { background: var(--color-error-light); color: var(--color-error-ink); }
.modal-icon-warning { background: var(--color-warning-light); color: var(--color-warning-ink); }
.modal-icon-success { background: var(--color-success-light); color: var(--color-success-ink); }
.modal-title { font-size: 20px; font-weight: 600; margin-bottom: var(--space-sm); }
.modal-desc { font-size: 15px; margin-bottom: var(--space-lg); }
.modal-actions { display: flex; gap: var(--space-md); justify-content: center; }

@media (max-width: 900px) {
  .hero { flex-direction: column; align-items: flex-start; }
  .hero__acts { width: 100%; }
  .info-grid > .span-4 { grid-column: 1 / -1; }
  .emp { grid-template-columns: 1fr; }
}
</style>
