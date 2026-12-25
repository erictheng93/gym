<script lang="ts">
import { LABELS, STATUS } from '~/constants'

const branchTypeOptions = [
  { value: 'HEADQUARTER', label: LABELS.BRANCH_TYPE.HEADQUARTER },
  { value: 'BRANCH', label: LABELS.BRANCH_TYPE.BRANCH }
]

const statusOptions = [
  { value: 'published', label: STATUS.OPERATING },
  { value: 'archived', label: STATUS.DISABLED }
]

const HOURS_ROWS = [
  { key: 'hours_weekday', label: '週一至週五營業時間' },
  { key: 'hours_weekend', label: '週六、週日營業時間' },
  { key: 'hours_holiday', label: '國定假日營業時間' }
] as const
</script>

<script setup lang="ts">
/**
 * 新增分店頁面
 *
 * 使用 Zod schema 驗證和 @gym-nexus/ui 表單組件
 */
import { MESSAGES, PAGES } from '~/constants'
import { createBranchSchema, toOpeningHours, type CreateBranchInput } from '~/schemas/branch.schema'
import { useZodFormValidation } from '~/composables/core/useZodFormValidation'
import { useFormSubmit } from '~/composables/useFormSubmit'

definePageMeta({
  middleware: 'auth'
})

const router = useRouter()
const { createBranch } = useBranches()

// Form state with Zod validation
const initialData: CreateBranchInput = {
  name: '',
  type: 'BRANCH',
  address: '',
  phone: '',
  tax_id: '',
  status: 'published',
  hours_weekday: '',
  hours_weekend: '',
  hours_holiday: ''
}

const {
  formData: form,
  errors,
  validate,
  setError,
  clearErrors
} = useZodFormValidation(createBranchSchema, initialData)

// Form submission helper
const { isSubmitting, submit } = useFormSubmit()

// Form submission
const handleSubmit = async () => {
  clearErrors()

  // 使用 Zod schema 驗證
  if (!validate()) return

  await submit(
    async () => {
      const branchData = {
        name: form.name.trim(),
        type: form.type,
        address: form.address?.trim() || null,
        phone: form.phone?.trim() || null,
        taxId: form.tax_id?.trim() || null,
        status: form.status,
        openingHours: toOpeningHours(form)
      }

      const result = await createBranch(branchData)
      if (!result) {
        throw new Error(MESSAGES.ERRORS.BRANCH_CREATE_FAILED)
      }
      return result
    },
    {
      successMessage: MESSAGES.SUCCESS.BRANCH_CREATED,
      // useBranches.createBranch already toasted the backend's reason
      showErrorToast: false,
      onSuccess: () => { router.push('/branches') },
      onError: () => setError('submit', PAGES.BRANCHES.ERROR_CREATE_FAILED)
    }
  )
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
    <header class="page-header rise" style="align-items: center">
      <div class="title-row">
        <span class="bicon bicon--br"><svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><polyline points="9 22 9 12 15 12 15 22" /></svg></span>
        <div>
          <p class="eyebrow">分店</p>
          <h1 class="page-header__title">{{ PAGES.BRANCHES.ADD_BRANCH }}</h1>
          <p class="page-header__subtitle">{{ PAGES.BRANCHES.DESCRIPTION }}</p>
        </div>
      </div>
    </header>

    <form class="card card--flush rise branch-form" style="--i: 1" @submit.prevent="handleSubmit">
      <div class="form-section">
        <h2 class="form-section__title">{{ PAGES.BRANCHES.BASIC_INFO }}</h2>
        <p class="form-section__desc">名稱、類型與營運狀態。</p>
        <div class="form-grid">
          <div class="full">
            <FormInput
              v-model="form.name"
              :label="PAGES.BRANCHES.BRANCH_NAME"
              :placeholder="PAGES.BRANCHES.BRANCH_NAME_PLACEHOLDER"
              :required="true"
              :error="errors.name"
            />
          </div>

          <div class="field">
            <span id="branch-type-label" class="field__label">{{ PAGES.BRANCHES.BRANCH_TYPE }} <span class="req">*</span></span>
            <div class="segmented" role="group" aria-labelledby="branch-type-label">
              <button
                v-for="opt in branchTypeOptions"
                :key="opt.value"
                type="button"
                :aria-pressed="form.type === opt.value"
                @click="form.type = opt.value as typeof form.type"
              >
                {{ opt.label }}
              </button>
            </div>
            <span v-if="errors.type" class="field__error">{{ errors.type }}</span>
          </div>

          <div class="field">
            <span id="branch-status-label" class="field__label">{{ PAGES.BRANCHES.STATUS }}</span>
            <div class="segmented" role="group" aria-labelledby="branch-status-label">
              <button
                v-for="opt in statusOptions"
                :key="opt.value"
                type="button"
                :aria-pressed="form.status === opt.value"
                @click="form.status = opt.value as typeof form.status"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div class="form-section">
        <h2 class="form-section__title">{{ PAGES.BRANCHES.CONTACT_INFO }}</h2>
        <p class="form-section__desc">顯示於分店列表與會員端的聯絡方式。</p>
        <div class="form-grid">
          <div class="full">
            <FormInput
              v-model="form.address"
              :label="PAGES.BRANCHES.ADDRESS"
              :placeholder="PAGES.BRANCHES.ADDRESS_PLACEHOLDER"
              :error="errors.address"
            />
          </div>
          <FormInput
            v-model="form.phone"
            :label="PAGES.BRANCHES.PHONE"
            type="tel"
            :placeholder="PAGES.BRANCHES.PHONE_PLACEHOLDER"
            :error="errors.phone"
          />
          <FormInput
            v-model="form.tax_id"
            :label="PAGES.BRANCHES.TAX_ID"
            :placeholder="PAGES.BRANCHES.TAX_ID_PLACEHOLDER"
            :maxlength="8"
            hint="8 碼數字"
            :error="errors.tax_id"
          />
          <FormInput
            v-for="row in HOURS_ROWS"
            :key="row.key"
            v-model="form[row.key]"
            :label="row.label"
            :aria-label="row.label"
            placeholder="09:00-22:00"
            hint="留空不顯示；沒營業填「公休」"
            :error="errors[row.key]"
          />
        </div>
      </div>

      <div v-if="errors.submit" data-testid="submit-error" class="alert alert--error branch-alert" role="alert">{{ errors.submit }}</div>

      <div class="form-actions">
        <button type="button" data-testid="cancel-btn" class="btn btn-tinted-gray" @click="router.back()">{{ MESSAGES.FORM.CANCEL }}</button>
        <button type="submit" class="btn btn-primary" :disabled="isSubmitting">
          {{ isSubmitting ? MESSAGES.ACTIONS.CREATING : PAGES.BRANCHES.ADD_BRANCH }}
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.page { max-width: 880px; }
.crumb { margin-bottom: 8px; }
.pill-link {
  display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 14px 0 10px; margin-left: -10px;
  border-radius: 99px; font-size: 14px; font-weight: 600; color: var(--color-accent); text-decoration: none;
  transition: background-color var(--duration-fast);
}
.pill-link:hover { background: var(--color-accent-light); }
.title-row { display: flex; gap: 16px; align-items: center; }
.bicon { width: 56px; height: 56px; border-radius: 18px; display: grid; place-items: center; flex-shrink: 0; }
.bicon--hq { background: var(--pastel-peach); color: var(--pastel-peach-ink); }
.bicon--br { background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.page-header__title { font-size: 28px; }
.page-header__subtitle { margin-top: 2px; }
.req { color: var(--color-error-ink); }
.branch-alert { margin: 0 var(--space-lg) var(--space-md); }
.not-found, .loading { max-width: 880px; }
.loading { display: flex; flex-direction: column; gap: var(--space-md); }
@media (max-width: 768px) {
  .branch-form :deep(.form-grid) { grid-template-columns: 1fr; }
}
</style>
