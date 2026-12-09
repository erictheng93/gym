<script setup lang="ts">
/**
 * 產生薪資頁面
 */
import { formatCurrency } from '@shared/utils/formatters'
import { MESSAGES } from '~/constants'
import { generatePayrollSchema, type GeneratePayrollInput } from '~/schemas/payroll.schema'
import { useZodFormValidation } from '~/composables/core/useZodFormValidation'
import { useFormSubmit } from '~/composables/useFormSubmit'
import { usePayroll, useHrAccess } from '~/composables/hr'
import type { ApiEmployee } from '~/composables/useEmployees'

definePageMeta({
  middleware: 'auth'
})

const router = useRouter()
const toast = useToast()
const { generatePayroll } = usePayroll()
const { branches, fetchBranches } = useBranches()
const { fetchAllEmployees } = useEmployees()
const { canViewPayroll } = useHrAccess()

// GET /api/employees (active, unpaginated) answers in camelCase
const employees = ref<ApiEmployee[]>([])

// Get current period
function getCurrentPeriod() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

// Form state
const initialData: GeneratePayrollInput = {
  period: getCurrentPeriod(),
  branch_id: undefined,
  employee_ids: undefined
}

const {
  formData: form,
  errors,
  validate,
  setError,
  clearErrors
} = useZodFormValidation(generatePayrollSchema, initialData)

const { isSubmitting, submit } = useFormSubmit()

// Selection mode
const overtimeRate = ref<number | string>('')
const selectionMode = ref<'all' | 'branch' | 'selected'>('all')
const selectedEmployeeIds = ref<string[]>([])

// Filter employees by branch
const filteredEmployees = computed(() => {
  if (selectionMode.value === 'branch' && form.branch_id) {
    return employees.value.filter(e => e.branchId === form.branch_id)
  }
  return employees.value
})

onMounted(async () => {
  if (!canViewPayroll.value) return
  const [, all] = await Promise.all([fetchBranches(), fetchAllEmployees()])
  employees.value = all as unknown as ApiEmployee[]
})

// Generate period options
const periodOptions = computed(() => {
  const options = []
  const now = new Date()
  for (let i = 0; i < 3; i++) {
    const date = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
    const label = `${date.getFullYear()} 年 ${date.getMonth() + 1} 月`
    options.push({ value, label })
  }
  return options
})

// Form submission
const handleSubmit = async () => {
  clearErrors()

  if (!validate()) return

  // The backend generates for everybody when no scope is sent, so an empty scope must not pass
  if (selectionMode.value === 'branch' && !form.branch_id) {
    setError('branch_id', '請選擇分店')
    return
  }
  if (selectionMode.value === 'selected' && selectedEmployeeIds.value.length === 0) {
    setError('submit', '請至少選擇一位員工')
    return
  }

  await submit(
    async () => {
      const payload: GeneratePayrollInput = {
        period: form.period
      }

      if (overtimeRate.value !== '') payload.overtime_rate = Number(overtimeRate.value)
      if (selectionMode.value === 'branch' && form.branch_id) {
        payload.branch_id = form.branch_id
      } else if (selectionMode.value === 'selected' && selectedEmployeeIds.value.length > 0) {
        payload.employee_ids = selectedEmployeeIds.value
      }

      return await generatePayroll(payload)
    },
    {
      showSuccessToast: false,
      onSuccess: async (result) => {
        toast.success(`已新增 ${result.generated} 筆、重算 ${result.recalculated} 筆，略過 ${result.skipped} 筆`)
        await router.push('/hr/payroll')
      },
      onError: (error) => setError('submit', error.message)
    }
  )
}

// Toggle employee selection
const toggleEmployee = (employeeId: string) => {
  const index = selectedEmployeeIds.value.indexOf(employeeId)
  if (index === -1) {
    selectedEmployeeIds.value.push(employeeId)
  } else {
    selectedEmployeeIds.value.splice(index, 1)
  }
}

const toggleAll = () => {
  if (selectedEmployeeIds.value.length === filteredEmployees.value.length) {
    selectedEmployeeIds.value = []
  } else {
    selectedEmployeeIds.value = filteredEmployees.value.map(e => e.id)
  }
}

const avatarTones = ['', 'avatar--lavender', 'avatar--mint', 'avatar--peach']
const avatarTone = (name?: string) => avatarTones[(name?.charCodeAt(0) ?? 0) % avatarTones.length]

const modeOptions = [
  { value: 'all', title: '全部員工', desc: '為可管理範圍內的所有員工產生薪資' },
  { value: 'branch', title: '依分店', desc: '選擇特定分店的員工' },
  { value: 'selected', title: '自選員工', desc: '手動選擇特定員工' }
] as const

const periodLabel = computed(() => periodOptions.value.find(o => o.value === form.period)?.label ?? form.period)
const modeLabel = computed(() => modeOptions.find(o => o.value === selectionMode.value)?.title ?? '')

// Estimate only: sums basic salary of the employees in scope
const scopeEmployees = computed(() =>
  selectionMode.value === 'selected'
    ? employees.value.filter(e => selectedEmployeeIds.value.includes(e.id))
    : selectionMode.value === 'branch'
      ? (form.branch_id ? filteredEmployees.value : [])
      : employees.value
)
const estimatedBase = computed(() => scopeEmployees.value.reduce((sum, e) => sum + Number(e.basicSalary || 0), 0))

const scopeSummary = computed(() =>
  selectionMode.value === 'selected'
    ? `自選 ${selectedEmployeeIds.value.length} 位員工`
    : selectionMode.value === 'branch' ? '依分店' : '全部員工'
)
</script>

<template>
  <main class="page">
    <div class="formwrap">
      <NuxtLink to="/hr/payroll" class="crumb rise">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
        薪資管理
      </NuxtLink>
      <header class="page-header rise">
        <div>
          <h1 class="page-header__title">產生薪資</h1>
          <p class="page-header__subtitle">選擇期間與員工範圍，系統將自動計算薪資</p>
        </div>
      </header>

      <EmptyState
        v-if="!canViewPayroll"
        title="無權限"
        description="薪資單僅限管理員、店長與人資製作"
        icon="alert-circle"
        action-label="返回列表"
        action-to="/hr/payroll"
      />

      <template v-else>
        <ol class="stepper" aria-label="進度">
          <li class="step is-done">
            <span class="step__dot"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10" /></svg></span>
            <span><b>薪資期間</b><small>{{ periodLabel }}</small></span>
          </li>
          <li class="step-line is-done" aria-hidden="true" />
          <li class="step is-current" aria-current="step">
            <span class="step__dot">2</span>
            <span><b>員工範圍</b><small>{{ scopeSummary }}</small></span>
          </li>
          <li class="step-line" aria-hidden="true" />
          <li class="step">
            <span class="step__dot">3</span>
            <span><b>確認並產生</b><small>檢視說明</small></span>
          </li>
        </ol>

        <div class="gen">
          <form class="card card--flush rise" style="--i: 1" @submit.prevent="handleSubmit">
            <section class="form-section">
              <div class="sec-head">
                <span class="sec-no"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10" /></svg></span>
                <div>
                  <h2 class="form-section__title">薪資期間</h2>
                  <p class="form-section__desc">一次產生一個月份的薪資紀錄</p>
                </div>
              </div>
              <FormSelect
                v-model="form.period"
                label="選擇月份"
                :options="periodOptions"
                :required="true"
                :error="errors.period"
              />
            </section>

            <section class="form-section">
              <div class="sec-head">
                <span class="sec-no">2</span>
                <div>
                  <h2 class="form-section__title">員工範圍</h2>
                  <p class="form-section__desc">全部員工、依分店，或手動挑選</p>
                </div>
              </div>

              <div class="choices" role="radiogroup" aria-label="員工範圍">
                <label
                  v-for="opt in modeOptions"
                  :key="opt.value"
                  class="choice"
                  :aria-checked="selectionMode === opt.value"
                >
                  <input v-model="selectionMode" class="sr-radio" type="radio" :value="opt.value">
                  <b>{{ opt.title }}</b>
                  <span>{{ opt.desc }}</span>
                </label>
              </div>

              <div v-if="selectionMode === 'branch'" class="branch-select">
                <FormSelect
                  v-model="form.branch_id"
                  label="選擇分店"
                  :options="branches.map(b => ({ value: b.id, label: b.name }))"
                  placeholder="請選擇分店"
                  :error="errors.branch_id"
                />
              </div>

              <template v-if="selectionMode === 'selected'">
                <div class="pick-head">
                  <button type="button" class="btn btn-secondary btn-small" @click="toggleAll">
                    {{ selectedEmployeeIds.length === filteredEmployees.length ? '取消全選' : '全選' }}
                  </button>
                  <span class="hint-count">已選 <b class="num">{{ selectedEmployeeIds.length }}</b> 人</span>
                </div>
                <div class="emp-pick">
                  <label
                    v-for="employee in filteredEmployees"
                    :key="employee.id"
                    :class="['emp-opt', { 'is-on': selectedEmployeeIds.includes(employee.id) }]"
                  >
                    <input
                      class="sr-radio"
                      type="checkbox"
                      :checked="selectedEmployeeIds.includes(employee.id)"
                      @change="toggleEmployee(employee.id)"
                    >
                    <span :class="['avatar', avatarTone(employee.fullName)]">{{ employee.fullName?.[0] }}</span>
                    <span><b>{{ employee.fullName }}</b><small>{{ employee.employeeCode }}</small></span>
                    <span class="tick"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10" /></svg></span>
                  </label>
                </div>
              </template>
            </section>

            <section class="form-section">
              <div class="sec-head">
                <span class="sec-no">3</span>
                <div>
                  <h2 class="form-section__title">確認並產生</h2>
                  <p class="form-section__desc">產生前請確認以下說明</p>
                </div>
              </div>
              <label class="field">
                本次適用的每小時加班費（元，選填）
                <input v-model.number="overtimeRate" class="input" type="number" min="0" max="999999.99" step="0.01">
              </label>
              <div class="alert alert--info">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 16v-4M12 8h.01" /></svg>
                <div><b>薪資計算說明</b><br>產生或重算待核准薪資，更新出勤、加班時數與已核准假別。填寫費率會套用至所選員工，以加班時數乘上此費率計薪。留白沿用各明細的費率或人工金額。獎金、扣款以及已核准或已發放的薪資會保留。</div>
              </div>
              <div v-if="errors.submit" class="alert alert--error submit-error" role="alert">{{ errors.submit }}</div>
            </section>

            <div class="form-actions">
              <button type="button" class="btn btn-tinted-gray" @click="router.back()">{{ MESSAGES.FORM.CANCEL }}</button>
              <button type="submit" class="btn btn-primary" :disabled="isSubmitting">
                <svg v-if="isSubmitting" class="spin" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.219-8.56" /></svg>
                {{ isSubmitting ? '計算中...' : '產生或重算薪資' }}
              </button>
            </div>
          </form>

          <aside class="card card-pad summary rise" style="--i: 2">
            <h2 class="card__title summary__title">即將產生</h2>
            <p class="caption">依目前選擇的條件</p>
            <dl>
              <div><dt>薪資期間</dt><dd>{{ periodLabel }}</dd></div>
              <div><dt>範圍</dt><dd>{{ modeLabel }}</dd></div>
              <div><dt>員工數</dt><dd>{{ scopeEmployees.length }} 位</dd></div>
              <div><dt>預估底薪合計</dt><dd>{{ estimatedBase > 0 ? formatCurrency(estimatedBase) : '尚無底薪資料' }}</dd></div>
            </dl>
            <p class="field__hint">預估值僅加總範圍內員工的底薪；實際金額於明細頁調整後為準。</p>
          </aside>
        </div>
      </template>
    </div>
  </main>
</template>

<style scoped>
.formwrap { max-width: 1100px; margin: 0 auto; }
.crumb { display: inline-flex; align-items: center; gap: 2px; font-size: 13px; font-weight: 600; color: var(--color-accent); text-decoration: none; margin: 0 0 8px -4px; padding: 2px 6px 2px 2px; border-radius: var(--radius-full); }
.crumb:hover { background: var(--color-accent-light); }
.formwrap .page-header { margin-bottom: 20px; }
.num { color: var(--color-text-primary); font-variant-numeric: tabular-nums; }
.stepper { display: flex; align-items: center; gap: 14px; list-style: none; margin: 0 0 var(--card-gap); padding: 16px 24px; background: var(--color-bg-primary); border-radius: var(--radius-xl); box-shadow: var(--shadow-md); }
.step { display: flex; align-items: center; gap: 12px; flex: none; }
.step__dot { width: 32px; height: 32px; border-radius: 50%; display: grid; place-items: center; font-size: 14px; font-weight: 700; background: var(--color-bg-tertiary); color: var(--color-text-secondary); font-variant-numeric: tabular-nums; transition: all var(--duration-normal) var(--ease-out); }
.step b { display: block; font-size: var(--fs-callout); font-weight: 600; line-height: 1.25; color: var(--color-text-secondary); }
.step small { display: block; font-size: 12px; color: var(--color-text-secondary); }
.step.is-done .step__dot { background: var(--color-success-light); color: var(--color-success-ink); }
.step.is-done b, .step.is-current b { color: var(--color-text-primary); }
.step.is-current .step__dot { background: var(--color-accent); color: #fff; box-shadow: var(--ring-focus); }
.step-line { flex: 1; height: 2px; border-radius: 2px; background: var(--color-bg-tertiary); min-width: 24px; }
.step-line.is-done { background: var(--color-success); }
.gen { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: var(--card-gap); align-items: start; }
.sec-head { display: flex; gap: 14px; align-items: flex-start; margin-bottom: 20px; }
.sec-no { width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; font-size: 13px; font-weight: 700; background: var(--color-accent-light); color: var(--color-accent); flex-shrink: 0; margin-top: 1px; }
.sec-head .form-section__title { margin: 0; }
.sec-head .form-section__desc { margin: 2px 0 0; }
.choices { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.choice { position: relative; display: flex; flex-direction: column; gap: 4px; padding: 16px; border-radius: var(--radius-lg); background: var(--color-bg-quaternary); box-shadow: inset 0 0 0 1.5px transparent; cursor: pointer; transition: all var(--duration-normal) var(--ease-out); }
.choice:hover { background: var(--color-bg-tertiary); }
.choice b { font-size: var(--fs-body); font-weight: 600; }
.choice span { font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.choice[aria-checked='true'] { background: var(--color-accent-light); box-shadow: inset 0 0 0 1.5px var(--color-accent); }
.choice:focus-within, .emp-opt:focus-within { box-shadow: var(--ring-focus); }
.sr-radio { position: absolute; opacity: 0; pointer-events: none; }
.branch-select { margin-top: 16px; }
.pick-head { display: flex; justify-content: space-between; align-items: center; margin-top: 20px; }
.hint-count { font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.emp-pick { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 14px; max-height: 300px; overflow: auto; }
.emp-opt { display: flex; align-items: center; gap: 10px; padding: 8px 12px 8px 10px; border-radius: var(--radius-lg); background: var(--color-bg-quaternary); cursor: pointer; position: relative; box-shadow: inset 0 0 0 1.5px transparent; }
.emp-opt .avatar { width: 32px; height: 32px; font-size: 13px; }
.emp-opt b { display: block; font-size: 14px; font-weight: 600; line-height: 1.3; }
.emp-opt small { font-size: 12px; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.emp-opt.is-on { background: var(--color-accent-light); box-shadow: inset 0 0 0 1.5px var(--color-accent); }
.emp-opt .tick { margin-left: auto; width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; background: var(--color-bg-tertiary); color: transparent; }
.emp-opt.is-on .tick { background: var(--color-accent); color: #fff; }
.submit-error { margin-top: 16px; }
.summary { position: sticky; top: 20px; }
.summary__title { margin-bottom: 6px; }
.summary .caption { margin-bottom: 8px; }
.summary dl { margin: 0; display: flex; flex-direction: column; }
.summary dl > div { display: flex; justify-content: space-between; gap: 12px; padding: 11px 0; font-size: var(--fs-callout); }
.summary dl > div + div { border-top: 1px solid var(--color-divider); }
.summary dt { color: var(--color-text-secondary); }
.summary dd { margin: 0; font-weight: 600; text-align: right; font-variant-numeric: tabular-nums; }
.summary .field__hint { margin-top: 8px; }
@media (max-width: 900px) {
  .stepper { flex-wrap: wrap; }
  .choices, .emp-pick { grid-template-columns: 1fr; }
  .gen { grid-template-columns: 1fr; }
  .summary { position: static; }
}
</style>
