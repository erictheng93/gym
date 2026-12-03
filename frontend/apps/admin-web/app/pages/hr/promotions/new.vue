<script lang="ts">
const TYPE_OPTIONS = [
  { value: 'PROMOTION', label: '升遷' },
  { value: 'TRANSFER', label: '調動' },
  { value: 'DEMOTION', label: '降職' }
]

const SALARY_NUMBER_FORMATTER = new Intl.NumberFormat('zh-TW')

const formatSalary = (salary: number | string | null | undefined) => {
  if (salary === null || salary === undefined || salary === '') return '—'
  const num = Number(salary)
  if (Number.isNaN(num)) return '—'
  return `NT$ ${SALARY_NUMBER_FORMATTER.format(num)}`
}
</script>

<script setup lang="ts">
/**
 * 新增員工異動頁面
 */
import { MESSAGES } from '~/constants'
import { usePayroll, useHrAccess } from '~/composables/hr'
import type { PromotionRecord } from '~/composables/hr'
import type { ApiEmployee } from '~/composables/useEmployees'
import { apiErrorMessage } from '~/utils/api-error'

definePageMeta({
  middleware: 'auth'
})

const toast = useToast()
const router = useRouter()
const { createPromotion } = usePayroll()
const { canManagePayroll } = useHrAccess()
const { fetchAllEmployees } = useEmployees()

// GET /api/employees (active, unpaginated) answers in camelCase
const employees = ref<ApiEmployee[]>([])
const isSaving = ref(false)
const { branches, fetchBranches } = useBranches()
const { jobTitles, fetchJobTitles } = useJobTitles()

const formData = ref({
  employee_id: '',
  type: 'PROMOTION' as PromotionRecord['type'],
  effective_date: '',
  to_job_title_id: '',
  to_branch_id: '',
  new_base_salary: null as number | null,
  reason: ''
})

const errors = ref<Record<string, string>>({})

// Selected employee info
const selectedEmployee = computed(() => {
  return employees.value.find(e => e.id === formData.value.employee_id)
})

const targetJobTitle = computed(() => jobTitles.value.find(j => j.id === formData.value.to_job_title_id))
const targetBranch = computed(() => branches.value.find(b => b.id === formData.value.to_branch_id))
const salaryDelta = computed(() => {
  const cur = Number(selectedEmployee.value?.basicSalary)
  const next = Number(formData.value.new_base_salary)
  if (!cur || !next || Number.isNaN(cur) || Number.isNaN(next)) return null
  return Math.round(((next - cur) / cur) * 100)
})

onMounted(async () => {
  if (!canManagePayroll.value) return
  const [all] = await Promise.all([fetchAllEmployees(), fetchBranches(), fetchJobTitles()])
  employees.value = all as unknown as ApiEmployee[]
})

// Validate form
const validateForm = () => {
  errors.value = {}

  if (!formData.value.employee_id) {
    errors.value.employee_id = '請選擇員工'
  }

  if (!formData.value.effective_date) {
    errors.value.effective_date = '請選擇生效日期'
  }

  if (formData.value.type === 'TRANSFER' && !formData.value.to_branch_id) {
    errors.value.to_branch_id = '調動需選擇目標分店'
  }

  if ((formData.value.type === 'PROMOTION' || formData.value.type === 'DEMOTION') && !formData.value.to_job_title_id) {
    errors.value.to_job_title_id = '升遷/降職需選擇目標職稱'
  }

  return Object.keys(errors.value).length === 0
}

// Submit form
const handleSubmit = async () => {
  if (!validateForm()) {
    toast.error(MESSAGES.COMMON.VALIDATION_ERROR)
    return
  }

  isSaving.value = true
  try {
    await createPromotion({
      employee_id: formData.value.employee_id,
      type: formData.value.type,
      effective_date: formData.value.effective_date,
      // the section that does not apply to the type is hidden but may still hold a stale value
      to_job_title_id: formData.value.type !== 'TRANSFER' ? formData.value.to_job_title_id : undefined,
      to_branch_id: formData.value.type === 'TRANSFER' ? formData.value.to_branch_id : undefined,
      new_base_salary: formData.value.new_base_salary ? Number(formData.value.new_base_salary) : null,
      reason: formData.value.reason
    })
    toast.success('異動紀錄建立成功')
    await navigateTo('/hr/promotions')
  } catch (error) {
    toast.error(apiErrorMessage(error, '建立失敗'))
  } finally {
    isSaving.value = false
  }
}
</script>

<template>
  <PageContainer class="page">
    <PageHeader
      title="新增員工異動"
      description="建立升遷、調動或降職紀錄"
      back-to="/hr/promotions"
    />

    <EmptyState
      v-if="!canManagePayroll"
      title="無權限"
      description="僅管理員可建立員工異動"
      icon="alert-circle"
      action-label="返回列表"
      action-to="/hr/promotions"
    />

    <div v-else class="gen">
      <form class="card card--flush rise" style="--i: 1" @submit.prevent="handleSubmit">
        <section class="form-section">
          <div class="sec-head">
            <span class="sec-no">1</span>
            <div>
              <h2 class="form-section__title">異動資訊</h2>
              <p class="form-section__desc">選擇員工與異動類型，下方會顯示其目前任職資料</p>
            </div>
          </div>
          <div class="stack">
            <FormSelect
              v-model="formData.employee_id"
              label="選擇員工"
              required
              :error="errors.employee_id"
            >
              <option value="">請選擇員工</option>
              <option v-for="emp in employees" :key="emp.id" :value="emp.id">
                {{ emp.fullName }} ({{ emp.employeeCode }})
              </option>
            </FormSelect>

            <dl v-if="selectedEmployee" class="card card--nested kv-grid">
              <div><dt>目前職稱</dt><dd>{{ selectedEmployee.jobTitle?.name || '—' }}</dd></div>
              <div><dt>目前分店</dt><dd>{{ selectedEmployee.branch?.name || '—' }}</dd></div>
              <div><dt>目前底薪</dt><dd>{{ formatSalary(selectedEmployee.basicSalary) }}</dd></div>
            </dl>

            <div class="two">
              <div class="field">
                <span class="field__label">異動類型<span class="req"> *</span></span>
                <div class="segmented" role="group" aria-label="異動類型">
                  <button
                    v-for="opt in TYPE_OPTIONS"
                    :key="opt.value"
                    type="button"
                    :aria-pressed="formData.type === opt.value"
                    @click="formData.type = opt.value as PromotionRecord['type']"
                  >
                    {{ opt.label }}
                  </button>
                </div>
              </div>
              <FormDatePicker
                v-model="formData.effective_date"
                label="生效日期"
                required
                :error="errors.effective_date"
              />
            </div>
          </div>
        </section>

        <section class="form-section">
          <div class="sec-head">
            <span class="sec-no">2</span>
            <div>
              <h2 class="form-section__title">異動內容</h2>
              <p class="form-section__desc">升遷／降職填新職稱；調動則改填新分店</p>
            </div>
          </div>
          <div class="stack">
            <div class="two">
              <FormSelect
                v-if="formData.type !== 'TRANSFER'"
                v-model="formData.to_job_title_id"
                label="新職稱"
                required
                :error="errors.to_job_title_id"
              >
                <option value="">請選擇職稱</option>
                <option v-for="jt in jobTitles" :key="jt.id" :value="jt.id">
                  {{ jt.name }}
                </option>
              </FormSelect>

              <FormSelect
                v-else
                v-model="formData.to_branch_id"
                label="調動至分店"
                required
                :error="errors.to_branch_id"
              >
                <option value="">請選擇分店</option>
                <option v-for="branch in branches" :key="branch.id" :value="branch.id">
                  {{ branch.name }}
                </option>
              </FormSelect>

              <FormInput
                v-model="formData.new_base_salary"
                label="新底薪（選填）"
                type="number"
                placeholder="不填則維持原薪資"
                hint="不填則維持原薪資"
                class="salary-input"
              >
                <template #prefix>NT$</template>
              </FormInput>
            </div>

            <FormTextarea
              v-model="formData.reason"
              label="異動原因"
              :rows="3"
              placeholder="說明異動原因..."
            />
          </div>
        </section>

        <div class="form-actions">
          <button type="button" class="btn btn-tinted-gray" @click="router.back()">
            取消
          </button>
          <button type="submit" class="btn btn-primary" :disabled="isSaving">
            {{ isSaving ? '建立中...' : '建立異動' }}
          </button>
        </div>
      </form>

      <aside class="card card-pad summary rise" style="--i: 2">
        <h2 class="card__title">異動預覽</h2>
        <p v-if="!selectedEmployee" class="pv-empty">選擇員工後即可預覽異動結果</p>
        <template v-else>
          <div class="person">
            <span class="avatar avatar--lavender">{{ selectedEmployee.fullName?.charAt(0) }}</span>
            <span>
              <b>{{ selectedEmployee.fullName }}</b>
              <small>{{ formData.effective_date ? `${formData.effective_date} 生效` : '尚未選擇生效日' }}</small>
            </span>
          </div>
          <div class="pv">
            <div class="pv__row">
              <span>職稱</span>
              <div v-if="formData.type !== 'TRANSFER' && targetJobTitle">
                <span class="pv__old">{{ selectedEmployee.jobTitle?.name || '—' }}</span>
                <div class="pv__new">{{ targetJobTitle.name }}</div>
              </div>
              <div v-else class="pv__new">{{ selectedEmployee.jobTitle?.name || '—' }} <span class="badge">不變</span></div>
            </div>
            <div class="pv__row">
              <span>分店</span>
              <div v-if="formData.type === 'TRANSFER' && targetBranch">
                <span class="pv__old">{{ selectedEmployee.branch?.name || '—' }}</span>
                <div class="pv__new">{{ targetBranch.name }}</div>
              </div>
              <div v-else class="pv__new">{{ selectedEmployee.branch?.name || '—' }} <span class="badge">不變</span></div>
            </div>
            <div class="pv__row">
              <span>底薪</span>
              <div v-if="formData.new_base_salary">
                <span class="pv__old">{{ formatSalary(selectedEmployee.basicSalary) }}</span>
                <div class="pv__new">
                  {{ formatSalary(formData.new_base_salary) }}
                  <span
                    v-if="salaryDelta !== null"
                    class="delta"
                    :class="salaryDelta >= 0 ? 'delta--up' : 'delta--down'"
                  >{{ salaryDelta >= 0 ? '↑' : '↓' }} {{ Math.abs(salaryDelta) }}%</span>
                </div>
              </div>
              <div v-else class="pv__new">{{ formatSalary(selectedEmployee.basicSalary) }} <span class="badge">不變</span></div>
            </div>
          </div>
        </template>
      </aside>
    </div>
  </PageContainer>
</template>

<style scoped>
.gen { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: var(--card-gap); align-items: start; }
.stack { display: flex; flex-direction: column; gap: var(--space-lg); }
.two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-lg); align-items: start; }
.req { color: var(--color-error-ink); }
.sec-head { display: flex; gap: 14px; align-items: flex-start; margin-bottom: 20px; }
.sec-head .form-section__title { margin: 0; }
.sec-head .form-section__desc { margin: 2px 0 0; }
.sec-no { width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; font-size: 13px; font-weight: 700; background: var(--color-accent-light); color: var(--color-accent); flex-shrink: 0; margin-top: 1px; }
.kv-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; margin: 0; }
.kv-grid > div { display: flex; flex-direction: column; gap: 3px; }
.kv-grid dt { font-size: 12px; font-weight: 500; color: var(--color-text-secondary); }
.kv-grid dd { margin: 0; font-size: 15px; font-weight: 500; font-variant-numeric: tabular-nums; }
.salary-input :deep(input) { font-variant-numeric: tabular-nums; }

.summary { position: sticky; top: 20px; }
.person { display: flex; align-items: center; gap: 12px; margin: 14px 0 6px; min-width: 0; }
.person b { display: block; font-weight: 600; line-height: 1.3; }
.person small { display: block; color: var(--color-text-secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
.pv-empty { margin: 8px 0 0; font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.pv__row { display: flex; justify-content: space-between; gap: 12px; padding: 12px 0; font-size: var(--fs-callout); }
.pv__row + .pv__row { border-top: 1px solid var(--color-divider); }
.pv__row > span { color: var(--color-text-secondary); }
.pv__row > div { text-align: right; }
.pv__old { color: var(--color-text-secondary); text-decoration: line-through; font-variant-numeric: tabular-nums; }
.pv__new { font-weight: 600; font-variant-numeric: tabular-nums; }

@media (max-width: 900px) {
  .gen { grid-template-columns: 1fr; }
  .summary { position: static; }
  .two, .kv-grid { grid-template-columns: 1fr; }
}
</style>
