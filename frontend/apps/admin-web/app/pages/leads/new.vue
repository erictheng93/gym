<script lang="ts">
const sourceOptions = [
  { value: 'WALK_IN', label: '現場來訪' },
  { value: 'REFERRAL', label: '轉介紹' },
  { value: 'WEBSITE', label: '官網' },
  { value: 'SOCIAL_MEDIA', label: '社群媒體' },
  { value: 'EVENT', label: '活動' },
  { value: 'AD', label: '廣告' },
  { value: 'OTHER', label: '其他' }
]
</script>

<script setup lang="ts">
/**
 * 新增潛在客戶頁面
 *
 * 使用 Zod schema 驗證
 */
import { MESSAGES } from '~/constants'
import { createLeadSchema, type CreateLeadInput } from '~/schemas/lead.schema'
import { useZodFormValidation } from '~/composables/core/useZodFormValidation'
import { useFormSubmit } from '~/composables/useFormSubmit'

definePageMeta({
  middleware: 'auth'
})

const router = useRouter()
const { createLead } = useLeads()
const { branches, fetchBranches } = useBranches()
const { user } = useAuth()
const canSelectAssignee = computed(() => user.value?.role === 'admin' ||
  (user.value?.role !== 'marketing' && user.value?.permissions?.employees?.read === true))
const { fetchAllEmployees } = useEmployees()
const employees = ref<Awaited<ReturnType<typeof fetchAllEmployees>>>([])

// Form state with Zod validation
const initialData: CreateLeadInput = {
  fullName: '',
  phone: '',
  email: '',
  source: 'WALK_IN',
  sourceDetail: '',
  branchId: '',
  assignedToId: null,
  notes: ''
}

const {
  formData: form,
  errors,
  validate,
  setError,
  clearErrors
} = useZodFormValidation(createLeadSchema, initialData)

// Form submission helper
const { isSubmitting, submit } = useFormSubmit()

const branchOptions = computed(() =>
  branches.value.map(b => ({ value: b.id, label: b.name }))
)

const employeeOptions = computed(() =>
  employees.value.map(e => ({ value: e.id, label: e.fullName }))
)

const sourceLabel = computed(() => sourceOptions.find(o => o.value === form.source)?.label ?? '')
const branchLabel = computed(() => branchOptions.value.find(o => o.value === form.branchId)?.label ?? '—')
const assigneeLabel = computed(() => employeeOptions.value.find(o => o.value === form.assignedToId)?.label ?? '尚未指派')

// Initial load
onMounted(async () => {
  await Promise.all([fetchBranches(), canSelectAssignee.value && fetchAllEmployees().then(rows => { employees.value = rows })])
  const firstBranch = branches.value[0]
  if (firstBranch && !form.branchId) {
    form.branchId = firstBranch.id
  }
})

// Form submission
const handleSubmit = async () => {
  clearErrors()

  if (!validate()) return

  await submit(
    async () => {
      // The backend schema rejects null for optional fields: omit the empty ones instead
      const result = await createLead({
        fullName: form.fullName.trim(),
        phone: form.phone,
        email: form.email || undefined,
        source: form.source,
        sourceDetail: form.sourceDetail || undefined,
        branchId: form.branchId,
        assignedToId: form.assignedToId || undefined,
        notes: form.notes || undefined
      })
      if (!result) {
        // createLead already showed the backend's reason; fail the submit so no success toast is shown
        throw new Error('建立潛在客戶失敗')
      }
      return result
    },
    {
      successMessage: '已成功建立潛在客戶',
      errorMessage: '建立潛在客戶失敗',
      showErrorToast: false,
      onSuccess: async () => { await router.push('/leads') },
      onError: (error) => setError('submit', error.message)
    }
  )
}
</script>

<template>
  <div class="page">
    <PageHeader title="新增潛在客戶" description="填寫潛在客戶的基本資訊" back-to="/leads" :back-label="MESSAGES.ACTIONS.BACK" />

    <div class="bento form-wrap">
      <form class="card card--flush span-8" @submit.prevent="handleSubmit">
        <section class="form-section">
          <h2 class="form-section__title">基本資訊</h2>
          <p class="form-section__desc">姓名、電話與所屬分店為必填，其餘可稍後補齊。</p>
          <div class="form-grid">
            <FormInput v-model="form.fullName" label="姓名" placeholder="請輸入姓名" :required="true" :error="errors.fullName" />
            <FormInput v-model="form.phone" label="電話" type="tel" placeholder="0912-345-678" :error="errors.phone" />
            <FormInput v-model="form.email" label="Email" type="email" placeholder="email@example.com" :error="errors.email" />
            <FormSelect v-model="form.source" label="來源" :options="sourceOptions" :required="true" />
            <FormSelect v-model="form.branchId" label="分店" :options="branchOptions" placeholder="請選擇分店" :required="true" :error="errors.branchId" />
            <FormSelect v-if="canSelectAssignee" v-model="form.assignedToId" label="負責人" :options="employeeOptions" placeholder="選擇負責人（可選）" allow-empty />
          </div>
        </section>

        <section class="form-section">
          <h2 class="form-section__title">來源說明</h2>
          <p class="form-section__desc">記錄客戶是從哪個活動或朋友得知，方便日後分析成效。</p>
          <FormInput v-model="form.sourceDetail" label="來源說明" placeholder="例：朋友介紹、Facebook 夏季活動" :error="errors.sourceDetail" />
        </section>

        <section class="form-section">
          <h2 class="form-section__title">備註</h2>
          <p class="form-section__desc">僅內部可見。</p>
          <FormTextarea
            :model-value="form.notes ?? undefined"
            label="備註"
            placeholder="輸入備註內容..."
            :rows="4"
            :max-length="500"
            @update:model-value="form.notes = $event ?? null"
          />
        </section>

        <div v-if="errors.submit" class="submit-error" role="alert">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="10" /><line x1="12" x2="12" y1="8" y2="12" /><line x1="12" x2="12.01" y1="16" y2="16" />
          </svg>
          {{ errors.submit }}
        </div>

        <div class="form-actions">
          <button type="button" class="btn btn-ghost" @click="router.back()">
            {{ MESSAGES.FORM.CANCEL }}
          </button>
          <button type="submit" class="btn btn-primary" :disabled="isSubmitting">
            <svg v-if="isSubmitting" class="spin" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-6.219-8.56" />
            </svg>
            {{ isSubmitting ? MESSAGES.ACTIONS.CREATING : '新增潛在客戶' }}
          </button>
        </div>
      </form>

      <aside class="span-4 side-sticky">
        <section class="card card-pad">
          <p class="eyebrow">建立後預覽</p>
          <div class="prev__top">
            <span class="avatar avatar--lg avatar--lavender">{{ form.fullName.trim().charAt(0) || '?' }}</span>
            <div>
              <div class="prev__name">{{ form.fullName.trim() || '尚未填寫姓名' }}</div>
              <div class="prev__phone">{{ form.phone || '—' }}</div>
            </div>
          </div>
          <div class="prev__rows">
            <div><span>來源</span><span class="badge">{{ sourceLabel }}</span></div>
            <div><span>分店</span><span>{{ branchLabel }}</span></div>
            <div><span>負責人</span><span>{{ assigneeLabel }}</span></div>
          </div>
          <div class="prev__track">
            <p class="prev__cap">初始階段</p>
            <span class="stage">
              <span class="stage__dots" aria-hidden="true"><i class="on" /><i /><i /><i /><i /><i /></span>
              <span class="badge badge--dot badge-teal">新建</span>
            </span>
          </div>
        </section>
        <p class="tip">建立後狀態預設為「新建」，之後可在詳情頁沿跟進階段逐步更新。</p>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.form-wrap { align-items: start; }
.side-sticky { position: sticky; top: 24px; display: flex; flex-direction: column; gap: var(--card-gap); }
.card-pad { padding: 20px; }
.submit-error {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 var(--space-lg);
  padding: 12px 14px;
  border-radius: var(--radius-lg);
  background: var(--color-error-light);
  color: var(--color-error-ink);
  font-size: var(--fs-callout);
}
.prev__top { display: flex; gap: 14px; align-items: center; margin-top: 14px; }
.prev__name { font-size: 20px; font-weight: 700; line-height: 1.25; }
.prev__phone { font-size: var(--fs-footnote); color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.prev__rows { margin-top: 18px; display: grid; gap: 12px; font-size: var(--fs-callout); }
.prev__rows > div { display: flex; justify-content: space-between; gap: 12px; align-items: center; }
.prev__rows > div > span:first-child { color: var(--color-text-secondary); }
.prev__track { margin-top: 18px; padding-top: 16px; border-top: 1px solid var(--color-divider); }
.prev__cap { margin-bottom: 8px; font-size: var(--fs-caption); color: var(--color-text-secondary); }
.stage { display: inline-flex; align-items: center; gap: 10px; }
.stage__dots { display: inline-flex; gap: 3px; }
.stage__dots i { width: 12px; height: 5px; border-radius: 3px; background: var(--color-bg-tertiary); }
.stage__dots i.on { background: var(--color-accent-fill); }
.tip { font-size: var(--fs-footnote); color: var(--color-text-secondary); }

@media (max-width: 900px) {
  .side-sticky { position: static; }
}
</style>
