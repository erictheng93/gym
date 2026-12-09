<script lang="ts">
const typeOptions = [
  { value: 'MONTHLY', label: '月考核' },
  { value: 'QUARTERLY', label: '季考核' },
  { value: 'ANNUAL', label: '年度考核' }
]
</script>

<script setup lang="ts">
/**
 * 新增績效考核頁面
 */
import { MESSAGES } from '~/constants'
import { usePerformance, useHrAccess } from '~/composables/hr'
import type { ApiEmployee } from '~/composables/useEmployees'
import { apiErrorMessage } from '~/utils/api-error'

definePageMeta({
  middleware: 'auth'
})

const toast = useToast()
const router = useRouter()
const { createReview, kpiTemplates, fetchKPITemplates } = usePerformance()
const { fetchAllEmployees } = useEmployees()
const { canViewHr } = useHrAccess()
const { user } = useAuth()

// GET /api/employees (active, unpaginated) answers in camelCase
const employees = ref<ApiEmployee[]>([])
const isSaving = ref(false)

const formData = ref({
  employee_id: '',
  review_period: getCurrentPeriod(),
  review_type: 'MONTHLY',
  template_id: '',
  score: null as number | null,
  comments: ''
})

const errors = ref<Record<string, string>>({})

// Get current period (YYYY-MM or YYYY-QX)
function getCurrentPeriod() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

// Generate period options based on type
const periodOptions = computed(() => {
  const now = new Date()
  const options = []

  if (formData.value.review_type === 'MONTHLY') {
    for (let i = 0; i < 12; i++) {
      const date = new Date(now.getFullYear(), now.getMonth() - i, 1)
      const value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
      const label = `${date.getFullYear()} 年 ${date.getMonth() + 1} 月`
      options.push({ value, label })
    }
  } else if (formData.value.review_type === 'QUARTERLY') {
    for (let i = 0; i < 8; i++) {
      const quarter = Math.floor((now.getMonth() - i * 3) / 3) + 1
      const year = now.getFullYear() - Math.floor((i * 3 + (3 - now.getMonth() % 3)) / 12)
      const adjustedQuarter = ((quarter - 1 + 4) % 4) + 1
      const value = `${year}-Q${adjustedQuarter}`
      const label = `${year} 年 Q${adjustedQuarter}`
      options.push({ value, label })
    }
  } else {
    for (let i = 0; i < 5; i++) {
      const year = now.getFullYear() - i
      options.push({ value: String(year), label: `${year} 年` })
    }
  }

  return options
})

// Watch type change to reset period
watch(() => formData.value.review_type, () => {
  formData.value.review_period = periodOptions.value[0]?.value || ''
})

const selectedTemplate = computed(() => kpiTemplates.value.find(t => t.id === formData.value.template_id) ?? null)
const scoreNum = computed(() => formData.value.score === null || formData.value.score === ('' as unknown) ? null : Number(formData.value.score))
const scoreGrade = computed(() => {
  const n = scoreNum.value
  if (n === null || Number.isNaN(n)) return null
  return n >= 80 ? { label: '優秀', tone: 'success' } : n >= 60 ? { label: '合格', tone: 'warning' } : { label: '待改進', tone: 'error' }
})
const scoreOffset = computed(() => 110 * (1 - Math.min(Math.max(scoreNum.value ?? 0, 0), 100) / 100))

onMounted(async () => {
  if (!canViewHr.value) return
  const [all] = await Promise.all([fetchAllEmployees(), fetchKPITemplates()])
  employees.value = all.filter(employee => employee.id !== user.value?.employeeId)
})

// Validate form
const validateForm = () => {
  errors.value = {}

  if (!formData.value.employee_id) {
    errors.value.employee_id = '請選擇員工'
  }

  if (!formData.value.review_period) {
    errors.value.review_period = '請選擇考核期間'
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
    const result = await createReview({
      ...formData.value,
      template_id: formData.value.template_id || undefined,
      score: formData.value.score ? Number(formData.value.score) : null
    })
    toast.success('考核建立成功')
    await navigateTo(`/hr/performance/${result.id}`)
  } catch (error) {
    toast.error(apiErrorMessage(error, '建立考核失敗'))
  } finally {
    isSaving.value = false
  }
}
</script>

<template>
  <PageContainer class="page">
    <PageHeader
      title="新增績效考核"
      description="建立員工績效考核"
      back-to="/hr/performance"
      back-label="績效考核"
    />

    <EmptyState
      v-if="!canViewHr"
      title="無權限"
      description="績效考核僅限管理員與店長檢視"
      icon="alert-circle"
    />

    <form v-else class="gen" @submit.prevent="handleSubmit">
      <div class="card rise">
        <section class="sec">
          <h2 class="sec__title">考核資訊</h2>
          <div class="stackf">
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

            <div class="seg-field">
              <span class="seg-label">考核類型</span>
              <div class="segmented" role="group" aria-label="考核類型">
                <button
                  v-for="opt in typeOptions"
                  :key="opt.value"
                  type="button"
                  :aria-pressed="formData.review_type === opt.value"
                  @click="formData.review_type = opt.value"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>

            <FormSelect
              v-model="formData.review_period"
              label="考核期間"
              required
              :error="errors.review_period"
            >
              <option v-for="opt in periodOptions" :key="opt.value" :value="opt.value">
                {{ opt.label }}
              </option>
            </FormSelect>

            <FormSelect
              v-if="kpiTemplates.length"
              v-model="formData.template_id"
              label="套用 KPI 範本"
            >
              <option value="">不套用範本</option>
              <option v-for="tpl in kpiTemplates" :key="tpl.id" :value="tpl.id">
                {{ tpl.name }}
              </option>
            </FormSelect>
          </div>
        </section>

        <section class="sec">
          <h2 class="sec__title">初步評分（選填）</h2>
          <div class="stackf">
            <div class="score-row">
              <FormInput
                v-model="formData.score"
                label="考核分數"
                type="number"
                :min="0"
                :max="100"
                placeholder="0-100"
              />
              <span class="score-max">/ 100</span>
              <div v-if="scoreGrade" class="score-live" :class="scoreGrade.tone">
                <span class="ringbox">
                  <svg class="ring" viewBox="0 0 40 40" aria-hidden="true">
                    <circle class="ring-track" cx="20" cy="20" r="17.5" />
                    <circle class="ring-fill" cx="20" cy="20" r="17.5" stroke-dasharray="110" :stroke-dashoffset="scoreOffset" />
                  </svg>
                  <span>{{ Math.round(scoreNum ?? 0) }}</span>
                </span>
                <span class="badge" :class="`badge-${scoreGrade.tone}`">{{ scoreGrade.label }}</span>
              </div>
            </div>

            <FormTextarea
              v-model="formData.comments"
              label="考核評語"
              :rows="4"
              placeholder="輸入初步評語..."
            />
          </div>
        </section>

        <div class="form-actions">
          <button type="button" class="btn btn-tinted-gray" @click="router.back()">
            取消
          </button>
          <button type="submit" class="btn btn-primary" :disabled="isSaving">
            {{ isSaving ? '建立中...' : '建立考核' }}
          </button>
        </div>
      </div>

      <aside class="card card-pad summary rise">
        <h2 class="card__title">範本預覽</h2>
        <template v-if="selectedTemplate">
          <p class="tpl-name">{{ selectedTemplate.name }}</p>
          <ul v-if="selectedTemplate.kpis?.length" class="kpis">
            <li v-for="k in selectedTemplate.kpis" :key="k.id ?? k.name">
              <div class="kpis__row">
                <b>{{ k.name }}</b>
                <span>權重 {{ k.weight }}%</span>
              </div>
              <div class="progress"><span :style="{ width: `${Math.min(k.weight, 100)}%` }" /></div>
              <small>目標 {{ k.target }}{{ k.unit ?? '' }}</small>
            </li>
          </ul>
          <p v-else class="text-secondary">此範本尚未設定 KPI 項目</p>
        </template>
        <p v-else class="text-secondary">選擇 KPI 範本後，可在此預覽各項 KPI 與權重。</p>
      </aside>
    </form>
  </PageContainer>
</template>

<style scoped>
.gen { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: var(--card-gap); align-items: start; max-width: 1040px; margin: 0 auto; }
.sec { padding: 24px; }
.sec + .sec { border-top: 1px solid var(--color-divider); }
.sec__title { margin: 0 0 16px; font-size: var(--fs-title-3); font-weight: 600; }
.stackf { display: flex; flex-direction: column; gap: var(--space-lg); }
.seg-field { display: flex; flex-direction: column; gap: 8px; }
.seg-label { font-size: 14px; font-weight: 500; color: var(--color-text-secondary); }
.seg-field .segmented { align-self: flex-start; }
.score-row { display: flex; align-items: flex-end; gap: 12px; }
.score-row > :first-child { flex: 0 1 200px; }
.score-max { padding-bottom: 12px; color: var(--color-text-secondary); font-size: var(--fs-callout); }
.score-live { display: flex; align-items: center; gap: 10px; padding-bottom: 2px; margin-left: auto; --tone: var(--color-success); }
.score-live.warning { --tone: var(--color-warning); }
.score-live.error { --tone: var(--color-error); }
.ringbox { position: relative; width: 40px; height: 40px; flex-shrink: 0; --size: 40px; --stroke: 5px; }
.ringbox .ring { display: block; transform: rotate(-90deg); --size: 40px; --stroke: 5px; }
.ringbox .ring-fill { stroke: var(--tone); }
.ringbox > span { position: absolute; inset: 0; display: grid; place-items: center; font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums; }
.summary { position: sticky; top: 20px; }
.summary .card__title { margin: 0 0 14px; }
.tpl-name { margin: 0 0 14px; font-weight: 600; }
.kpis { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 16px; }
.kpis__row { display: flex; justify-content: space-between; gap: 8px; font-size: var(--fs-callout); margin-bottom: 6px; }
.kpis__row span, .kpis small { color: var(--color-text-secondary); font-size: 13px; font-variant-numeric: tabular-nums; }
.kpis small { display: block; margin-top: 4px; }

@media (max-width: 900px) {
  .gen { grid-template-columns: 1fr; }
  .summary { position: static; }
}
</style>
