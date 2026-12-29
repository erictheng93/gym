<script lang="ts">
const employmentStatusOptions = [
  { value: 'ACTIVE', label: '在職' },
  { value: 'RESIGNED', label: '離職' },
  { value: 'LEAVE', label: '留停' }
]

const employmentTypeOptions = [
  { value: 'FULL_TIME', label: '正職' },
  { value: 'PART_TIME', label: '兼職' },
  { value: 'FREELANCE', label: '外包' }
]
</script>

<script setup lang="ts">
import OverpaidSalariesDialog from '~/components/OverpaidSalariesDialog.vue'
import OtherBranchesField from '~/components/OtherBranchesField.vue'
import { useOtherBranches, BRANCH_SAVE_ERROR } from '~/composables/useOtherBranches'
import type { OverpaidSalary } from '~/composables/useEmployees'
import { PAYROLL_READ_ROLES } from '~/composables/hr/useHrAccess'
import { validateUUIDParam } from '~/utils/validation'
import { PERMISSION_MODULES, createEmptyPermissions, editablePermissions } from '~/constants/permissions'
import { MESSAGES } from '~/constants'
import { formatNumber } from '@gym-nexus/shared/utils'
import { resignDateError, todayTaipei } from '~/utils/resign-date'
import type { ApiJobTitle } from '~/composables/useJobTitles'
import type { PermissionMatrix, UpdateEmployeeInput } from '~/composables/useEmployees'
import { HR_ADMIN_ROLES } from '~/composables/hr/useHrAccess'

definePageMeta({
  middleware: 'auth',
  validate: validateUUIDParam('employeeId')
})

const route = useRoute()
const router = useRouter()
const overpaid = ref<OverpaidSalary[]>([])
const { getEmployee, updateEmployee, getEmployeeBranches, updateEmployeeBranches } = useEmployees()
const { canEdit, original, selected, loadBranches, changedIds } = useOtherBranches(getEmployeeBranches)
const { branches, fetchBranches } = useBranches()
const { jobTitles, fetchJobTitles, getJobTitle } = useJobTitles()

const isLoading = ref(true)
const isSubmitting = ref(false)
const errors = ref<Record<string, string>>({})

const employeeId = computed(() => route.params.employeeId as string)

// Backend: only super_admin / admin may send customPermissions, managers may also change
// job titles (decision 43); nobody may change their own salary, job title or permissions.
const { user } = useAuth()
const canEditPermissions = computed(() => HR_ADMIN_ROLES.includes(user.value?.role ?? ''))
const canEditSalary = computed(() => PAYROLL_READ_ROLES.includes(user.value?.role ?? ''))
const isSelf = computed(() => !!user.value?.employeeId && user.value.employeeId === employeeId.value)
const permissionsLocked = computed(() => isSelf.value || !canEditPermissions.value)
const jobTitleLocked = computed(() => isSelf.value || ![...HR_ADMIN_ROLES, 'manager'].includes(user.value?.role ?? ''))
const permissionsLockHint = computed(() =>
  isSelf.value ? '不可修改自己的薪資、職稱或權限' : '僅管理員可調整權限'
)

// Loaded values, so only fields that actually changed are sent
const initial = ref({ jobTitleId: '', basicSalary: null as number | null, customPermissions: 'null' })

// Custom permissions state
const useCustomPermissions = ref(false)
const currentJobTitle = ref<ApiJobTitle | null>(null)

const form = reactive({
  full_name: '',
  employee_code: '',
  phone: '',
  email: '',
  branch_id: '',
  job_title_id: '',
  employment_status: 'ACTIVE' as 'ACTIVE' | 'RESIGNED' | 'LEAVE',
  employment_type: 'FULL_TIME' as 'FULL_TIME' | 'PART_TIME' | 'FREELANCE',
  hire_date: '',
  resign_date: '',
  basic_salary: null as number | null,
  custom_permissions: createEmptyPermissions()
})

// shown with thousands separators (NT$ prefix is rendered by the field), stored as a plain number
const salaryText = computed({
  get: () => (form.basic_salary == null ? '' : formatNumber(form.basic_salary)),
  set: (v: string) => {
    // drop grouping commas / NT$ but keep the decimal point (column is numeric(12,2))
    const cleaned = v.replace(/[^\d.]/g, '')
    const n = Number(cleaned)
    if (!cleaned) form.basic_salary = null
    else if (Number.isFinite(n)) form.basic_salary = Math.round(n * 100) / 100
  }
})

const branchOptions = computed(() =>
  branches.value.filter(b => b.status !== 'archived' || b.id === form.branch_id).map(b => ({ value: b.id, label: b.name }))
)

const jobTitleOptions = computed(() =>
  jobTitles.value.map(j => ({ value: j.id, label: j.name }))
)

// null when the override toggle is off
const effectiveCustomPermissions = () => (useCustomPermissions.value ? form.custom_permissions : null)

const loadEmployee = async () => {
  isLoading.value = true
  try {
    const employee = await getEmployee(employeeId.value)
    if (!employee) {
      throw new Error('Employee not found')
    }
    form.full_name = employee.fullName || ''
    form.employee_code = employee.employeeCode || ''
    form.phone = employee.phone || ''
    form.email = employee.email || ''
    form.branch_id = employee.branchId || ''
    form.job_title_id = employee.jobTitleId || ''
    form.employment_status = employee.status || 'ACTIVE'
    form.employment_type = employee.employmentType || 'FULL_TIME'
    form.hire_date = employee.hireDate || ''
    form.resign_date = employee.resignDate || ''
    // decimal columns arrive as strings ("45000.00")
    form.basic_salary = employee.basicSalary !== null && employee.basicSalary !== undefined ? Number(employee.basicSalary) : null
    initial.value.jobTitleId = form.job_title_id
    initial.value.basicSalary = form.basic_salary || null

    // Load custom permissions if exists, overlaid on the full module list so every checkbox has a slot
    const customPerms = employee.customPermissions
    if (customPerms && typeof customPerms === 'object') {
      form.custom_permissions = editablePermissions(customPerms)
      useCustomPermissions.value = true
    }
    initial.value.customPermissions = JSON.stringify(effectiveCustomPermissions())

    // Load job title permissions
    if (employee.jobTitleId) {
      await loadJobTitlePermissions(employee.jobTitleId)
    }
  } catch (error) {
    console.error('Failed to load employee:', error)
    useToast().error(MESSAGES.ERRORS.EMPLOYEE_FETCH_FAILED)
  } finally {
    isLoading.value = false
  }
}

const loadJobTitlePermissions = async (jobTitleId: string) => {
  try {
    const jobTitle = await getJobTitle(jobTitleId)
    currentJobTitle.value = jobTitle
  } catch (error) {
    console.error('Failed to load job title:', error)
  }
}

// Watch job title changes to load permissions
watch(() => form.job_title_id, async (newJobTitleId) => {
  if (newJobTitleId) {
    await loadJobTitlePermissions(newJobTitleId)
  } else {
    currentJobTitle.value = null
  }
})

// Permission helpers
const toggleModuleAll = (moduleKey: string, value: boolean) => {
  const module = PERMISSION_MODULES.find(m => m.key === moduleKey)
  if (!module || !form.custom_permissions[moduleKey]) return

  const modulePerms = form.custom_permissions[moduleKey]!
  module.actions.forEach(action => {
    modulePerms[action.key as keyof typeof modulePerms] = value
  })
}

const isModuleFullyEnabled = (moduleKey: string) => {
  const module = PERMISSION_MODULES.find(m => m.key === moduleKey)
  if (!module || !form.custom_permissions[moduleKey]) return false

  const modulePerms = form.custom_permissions[moduleKey]!
  return module.actions.every(action =>
    modulePerms[action.key as keyof typeof modulePerms] === true
  )
}

const isPermOn = (moduleKey: string, actionKey: string) =>
  !!(form.custom_permissions[moduleKey] as Record<string, boolean> | undefined)?.[actionKey]

const togglePerm = (moduleKey: string, actionKey: string) => {
  const perms = form.custom_permissions[moduleKey] as Record<string, boolean> | undefined
  if (perms) perms[actionKey] = !perms[actionKey]
}

const moduleOnCount = (module: typeof PERMISSION_MODULES[number]) =>
  module.actions.filter(a => isPermOn(module.key, a.key)).length

const totalActions = PERMISSION_MODULES.reduce((n, m) => n + m.actions.length, 0)
const selectedActions = computed(() => PERMISSION_MODULES.reduce((n, m) => n + moduleOnCount(m), 0))
const overrideCount = computed(() =>
  PERMISSION_MODULES.reduce((n, m) => n + m.actions.filter(a => isCustomPermission(m.key, a.key)).length, 0)
)

// Check if permission is custom (different from job title)
const isCustomPermission = (moduleKey: string, actionKey: string): boolean => {
  if (!useCustomPermissions.value || !currentJobTitle.value) return false
  const jobTitlePerm = (currentJobTitle.value.permissionsConfig?.[moduleKey] as Record<string, boolean> | undefined)?.[actionKey] || false
  const customPerm = (form.custom_permissions[moduleKey] as Record<string, boolean> | undefined)?.[actionKey] || false
  return jobTitlePerm !== customPerm
}

// Toggle custom permissions on/off.
// Off: the page saves customPermissions = null, so the job title's permissions apply again.
// On: start from the job title's permissions unless an override was already loaded.
const toggleCustomPermissions = () => {
  useCustomPermissions.value = !useCustomPermissions.value
  const hasOverride = Object.values(form.custom_permissions).some(m => Object.values(m).some(Boolean))
  if (useCustomPermissions.value && !hasOverride && currentJobTitle.value?.permissionsConfig) {
    form.custom_permissions = editablePermissions(currentJobTitle.value.permissionsConfig)
  }
}

onMounted(async () => {
  await Promise.all([
    loadEmployee(),
    fetchBranches(canEdit.value),
    loadBranches(employeeId.value),
    fetchJobTitles()
  ])
})

const validate = () => {
  errors.value = {}

  if (!form.full_name.trim()) {
    errors.value.full_name = '請輸入員工姓名'
  }

  if (form.employment_status === 'RESIGNED') {
    const error = resignDateError(form.resign_date, form.hire_date)
    if (error) errors.value.resign_date = error
  }

  return Object.keys(errors.value).length === 0
}

const selectStatus = (status: typeof form.employment_status) => {
  form.employment_status = status
  if (status === 'RESIGNED' && !form.resign_date) form.resign_date = todayTaipei()
}

const acknowledgeOverpaid = () => {
  overpaid.value = []
  if (!errors.value.submit) router.push(`/hr/employees/${employeeId.value}`)
}

const handleSubmit = async () => {
  if (!validate()) return

  isSubmitting.value = true
  try {
    // Field names are exactly the backend updateEmployeeSchema (camelCase).
    // Phone / email are sent as null when emptied so they can be cleared.
    const employeeData: UpdateEmployeeInput = {
      fullName: form.full_name.trim(),
      phone: form.phone.trim() || null,
      email: form.email.trim() || null,
      status: form.employment_status,
      employmentType: form.employment_type,
      ...(form.employment_status === 'RESIGNED' ? { resignDate: form.resign_date } : {})
    }

    // The backend rejects these keys (even unchanged) for managers and for self edits,
    // so send each one only when its value changed.
    // customPermissions null removes the override and falls back to the job title's permissions.
    if (JSON.stringify(effectiveCustomPermissions()) !== initial.value.customPermissions) {
      employeeData.customPermissions = useCustomPermissions.value ? form.custom_permissions as PermissionMatrix : null
    }
    const salary = form.basic_salary ? Number(form.basic_salary) : null
    if (canEditSalary.value && !isSelf.value && salary !== initial.value.basicSalary) employeeData.basicSalary = salary
    if (!jobTitleLocked.value && form.job_title_id && form.job_title_id !== initial.value.jobTitleId) employeeData.jobTitleId = form.job_title_id

    if (form.branch_id) employeeData.branchId = form.branch_id
    if (form.hire_date) employeeData.hireDate = form.hire_date

    // updateEmployee toasts the backend's reason and returns null on failure
    const updated = await updateEmployee(employeeId.value, employeeData)
    if (!updated) {
      errors.value.submit = '更新員工失敗，請稍後再試'
      return
    }
    const ids = changedIds(form.branch_id)
    if (ids) {
      // Only after a transfer can GET reveal a hidden canTeach flag for the former main branch.
      const source = original.value && ids.includes(original.value.mainBranch.id)
        ? await getEmployeeBranches(employeeId.value)
        : original.value
      const saved = source && await updateEmployeeBranches(employeeId.value, ids.map(branchId => ({
        branchId, canTeach: source.branches.find(b => b.branchId === branchId)?.canTeach ?? false
      })))
      if (!saved) errors.value.submit = BRANCH_SAVE_ERROR
    }
    if (updated.overpaidSalaries?.length) {
      overpaid.value = updated.overpaidSalaries
      return
    }
    if (errors.value.submit) return
    useToast().success(MESSAGES.SUCCESS.EMPLOYEE_UPDATED)
    router.push(`/hr/employees/${employeeId.value}`)
  } finally {
    isSubmitting.value = false
  }
}
</script>

<template>
  <div class="page">
    <div v-if="isLoading" class="loading-container" aria-busy="true">
      <div class="skeleton skeleton-block" />
    </div>

    <div v-else class="formwrap">
      <PageHeader
        title="編輯員工"
        description="修改員工資料與職務資訊"
        :back-to="`/hr/employees/${employeeId}`"
        :back-label="form.full_name ? `員工管理 / ${form.full_name}` : '員工管理'"
      />

      <form class="card card--flush rise" style="--i: 1" @submit.prevent="handleSubmit">
        <section class="form-section">
          <div class="sec-head">
            <span class="sec-no">1</span>
            <div>
              <h2 class="form-section__title">基本資料</h2>
              <p class="form-section__desc">員工編號由系統產生，無法修改</p>
            </div>
          </div>
          <div class="form-grid">
            <div class="field">
              <label class="field__label" for="emp-name">姓名<span class="req"> *</span></label>
              <input id="emp-name" v-model="form.full_name" type="text" class="input" placeholder="請輸入員工姓名" />
              <span v-if="errors.full_name" class="field__error">{{ errors.full_name }}</span>
            </div>
            <div class="field">
              <label class="field__label" for="emp-code">員工編號</label>
              <input id="emp-code" v-model="form.employee_code" type="text" class="input" readonly disabled placeholder="系統自動產生" />
              <span class="field__hint">系統自動產生</span>
            </div>
            <div class="field">
              <label class="field__label" for="emp-phone">聯絡電話</label>
              <input id="emp-phone" v-model="form.phone" type="tel" class="input" placeholder="請輸入聯絡電話" />
            </div>
            <div class="field">
              <label class="field__label" for="emp-email">Email</label>
              <input id="emp-email" v-model="form.email" type="email" class="input" placeholder="請輸入 Email" />
            </div>
          </div>
        </section>

        <section class="form-section">
          <div class="sec-head">
            <span class="sec-no">2</span>
            <div>
              <h2 class="form-section__title">組織架構</h2>
              <p class="form-section__desc">決定此員工的主店與預設權限</p>
            </div>
          </div>
          <div class="form-grid">
            <div class="field">
              <label class="field__label" for="emp-branch">主店<span class="req"> *</span></label>
              <select id="emp-branch" v-model="form.branch_id" class="select">
                <option value="">請選擇分店</option>
                <option v-for="branch in branchOptions" :key="branch.value" :value="branch.value">{{ branch.label }}</option>
              </select>
            </div>
            <div class="field">
              <label class="field__label" for="emp-job">職位</label>
              <select id="emp-job" v-model="form.job_title_id" class="select" :disabled="jobTitleLocked">
                <option value="">請選擇職位</option>
                <option v-for="jobTitle in jobTitleOptions" :key="jobTitle.value" :value="jobTitle.value">{{ jobTitle.label }}</option>
              </select>
              <span v-if="isSelf" class="field__hint">不可修改自己的薪資、職稱或權限</span>
            </div>
          </div>
          <OtherBranchesField v-if="canEdit && original" v-model="selected" :branches="branches" :main-branch-id="form.branch_id" />
        </section>

        <section class="form-section">
          <div class="sec-head">
            <span class="sec-no">3</span>
            <div>
              <h2 class="form-section__title">任職資訊</h2>
              <p class="form-section__desc">任職狀態、聘用類型與薪資</p>
            </div>
          </div>
          <div class="form-grid">
            <div class="field">
              <span class="field__label">任職狀態</span>
              <div class="segmented" role="group" aria-label="任職狀態">
                <button
                  v-for="opt in employmentStatusOptions"
                  :key="opt.value"
                  type="button"
                  :aria-pressed="form.employment_status === opt.value"
                  @click="selectStatus(opt.value as typeof form.employment_status)"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>
            <div v-if="form.employment_status === 'RESIGNED'" class="field">
              <label class="field__label" for="emp-resign">離職日（最後在職日）<span class="req"> *</span></label>
              <input id="emp-resign" v-model="form.resign_date" type="date" class="input" />
              <span v-if="errors.resign_date" class="field__error">{{ errors.resign_date }}</span>
              <span v-else class="field__hint">薪資底薪依此日期按在職天數計算</span>
            </div>
            <div class="field">
              <span class="field__label">聘用類型</span>
              <div class="segmented" role="group" aria-label="聘用類型">
                <button
                  v-for="opt in employmentTypeOptions"
                  :key="opt.value"
                  type="button"
                  :aria-pressed="form.employment_type === opt.value"
                  @click="form.employment_type = opt.value as typeof form.employment_type"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>
            <div class="field">
              <label class="field__label" for="emp-hire">到職日期</label>
              <input id="emp-hire" v-model="form.hire_date" type="date" class="input" />
            </div>
            <div v-if="canEditSalary" class="field">
              <label class="field__label" for="emp-salary">基本薪資</label>
              <div class="affix">
                <span class="pre">NT$</span>
                <input id="emp-salary" v-model="salaryText" type="text" inputmode="numeric" class="input" placeholder="請輸入金額" :disabled="isSelf" />
              </div>
              <span v-if="isSelf" class="field__hint">不可修改自己的薪資、職稱或權限</span>
            </div>
          </div>
        </section>

        <section v-if="currentJobTitle" class="form-section">
          <div class="sec-head sec-head--toggle">
            <span class="sec-no">4</span>
            <div class="sec-grow">
              <h2 class="form-section__title">自訂權限</h2>
              <p class="form-section__desc">預設沿用職位「{{ currentJobTitle.name }}」的權限，開啟後可逐項覆寫</p>
              <p v-if="permissionsLocked" class="field__hint">{{ permissionsLockHint }}</p>
            </div>
            <label class="switch-label">
              <span>{{ useCustomPermissions ? '使用自訂權限' : '使用職位預設權限' }}</span>
              <button
                type="button"
                class="switch"
                role="switch"
                :aria-checked="useCustomPermissions"
                aria-label="使用自訂權限"
                :disabled="permissionsLocked"
                @click="toggleCustomPermissions"
              />
            </label>
          </div>

          <div v-if="!useCustomPermissions" class="alert alert--info">
            <span>此員工使用職位「{{ currentJobTitle.name }}」的預設權限</span>
          </div>

          <template v-else>
            <div class="perm-legend">
              <span><i class="perm__dot" />已覆寫職位預設權限（{{ overrideCount }}）</span>
              <span class="text-secondary">已選 {{ selectedActions }} / {{ totalActions }} 項</span>
            </div>
            <div class="perm-grid">
              <div v-for="module in PERMISSION_MODULES" :key="module.key" class="card card--nested perm">
                <div class="perm__head">
                  <div>
                    <b>{{ module.label }}</b>
                    <small>{{ module.description }}</small>
                  </div>
                  <button
                    type="button"
                    class="perm__count num"
                    :title="isModuleFullyEnabled(module.key) ? '全部取消' : '全選'"
                    :disabled="permissionsLocked"
                    @click="toggleModuleAll(module.key, !isModuleFullyEnabled(module.key))"
                  >
                    {{ moduleOnCount(module) }} / {{ module.actions.length }}
                  </button>
                </div>
                <div class="perm__actions">
                  <button
                    v-for="action in module.actions"
                    :key="action.key"
                    type="button"
                    class="perm__pill"
                    :class="{ 'is-on': isPermOn(module.key, action.key), 'is-custom': isCustomPermission(module.key, action.key) }"
                    :aria-pressed="isPermOn(module.key, action.key)"
                    :disabled="permissionsLocked"
                    @click="togglePerm(module.key, action.key)"
                  >
                    <svg v-if="isPermOn(module.key, action.key)" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10" /></svg>
                    {{ action.label }}
                    <i v-if="isCustomPermission(module.key, action.key)" class="perm__dot" title="已覆寫職位預設權限" />
                  </button>
                </div>
              </div>
            </div>
          </template>
        </section>

        <div v-if="errors.submit" class="alert alert--error submit-error" role="alert">
          {{ errors.submit }}
        </div>

        <div class="form-actions">
          <button type="button" class="btn btn-tinted-gray" @click="router.back()">取消</button>
          <button type="submit" class="btn btn-primary" :disabled="isSubmitting">
            <svg v-if="isSubmitting" class="spin" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-6.219-8.56" />
            </svg>
            {{ isSubmitting ? '更新中...' : '儲存變更' }}
          </button>
        </div>
      </form>
    </div>
    <OverpaidSalariesDialog :slips="overpaid" @acknowledge="acknowledgeOverpaid" />
  </div>
</template>

<style scoped>
.formwrap { max-width: 900px; margin: 0 auto; }
.skeleton-block { height: 320px; border-radius: var(--radius-xl); }
.req { color: var(--color-error-ink); }
.sec-head { display: flex; gap: 14px; align-items: flex-start; margin-bottom: 20px; }
.sec-head--toggle { margin-bottom: 16px; }
.sec-grow { flex: 1; }
.sec-no { width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; font-size: 13px; font-weight: 700; background: var(--color-accent-light); color: var(--color-accent-ink); flex-shrink: 0; margin-top: 1px; }
.sec-head .form-section__title { margin: 0; }
.sec-head .form-section__desc { margin: 2px 0 0; }
.switch-label { display: flex; align-items: center; gap: 12px; font-size: 14px; font-weight: 600; }
.submit-error { margin: 0 var(--space-lg) var(--space-md); }

.affix { position: relative; }
.affix > .pre { position: absolute; left: 14px; top: 50%; transform: translateY(-50%); font-size: var(--fs-callout); font-weight: 600; color: var(--color-text-secondary); pointer-events: none; }
.affix > .input { padding-left: 50px; font-variant-numeric: tabular-nums; }

.perm { display: flex; flex-direction: column; gap: 14px; }
.perm__head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
.perm__head b { display: block; font-size: var(--fs-body); font-weight: 600; }
.perm__head small { color: var(--color-text-secondary); font-size: 12px; }
.perm__count:disabled, .perm__pill:disabled, .switch:disabled { opacity: 0.5; cursor: not-allowed; }
.perm__count { border: 0; cursor: pointer; font-size: 12px; font-weight: 600; color: var(--color-text-secondary); background: var(--color-bg-primary); border-radius: var(--radius-full); padding: 2px 9px; font-variant-numeric: tabular-nums; }
.perm__actions { display: flex; flex-wrap: wrap; gap: 8px; }
.perm__pill { position: relative; display: inline-flex; align-items: center; gap: 5px; height: 34px; padding: 0 14px; border: 0; border-radius: var(--radius-full); background: var(--color-bg-primary); color: var(--color-text-secondary); font: 500 13px/1 var(--font-body); box-shadow: var(--shadow-xs); cursor: pointer; transition: all var(--duration-fast) var(--ease-out); }
.perm__pill.is-on { background: var(--color-accent-light); color: var(--color-accent-ink); box-shadow: none; font-weight: 600; }
.perm__pill.is-custom { box-shadow: inset 0 0 0 1.5px var(--color-warning); }
.perm__dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--color-warning); margin-left: 2px; vertical-align: middle; }
.perm-legend { display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 12px; align-items: center; }
.perm-legend span { display: inline-flex; align-items: center; gap: 6px; color: var(--color-warning-ink); font-weight: 600; }
.perm-legend .text-secondary { font-weight: 500; color: var(--color-text-secondary); }
.perm-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }

@media (max-width: 768px) {
  .form-grid,
  .perm-grid { grid-template-columns: 1fr; }
}
</style>
