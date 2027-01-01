<script lang="ts">
import { LABELS, STATUS } from '~/constants'

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const statusOptions = [
  { value: 'published', label: STATUS.OPERATING },
  { value: 'archived', label: STATUS.DISABLED }
]

const branchTypeOptions = [
  { value: 'HEADQUARTER', label: LABELS.BRANCH_TYPE.HEADQUARTER },
  { value: 'BRANCH', label: LABELS.BRANCH_TYPE.BRANCH }
]

const HOURS_ROWS = [
  { key: 'hours_weekday', label: '週一至週五營業時間' },
  { key: 'hours_weekend', label: '週六、週日營業時間' },
  { key: 'hours_holiday', label: '國定假日營業時間' }
] as const
</script>

<script setup lang="ts">
import { MESSAGES, PAGES } from '~/constants'
import type { ApiBranch } from '~/composables/useBranches'
import { openingHoursShape, toOpeningHours } from '~/schemas/branch.schema'
import { HR_ADMIN_ROLES } from '~/composables/hr/useHrAccess'

definePageMeta({
  middleware: 'auth',
  validate: (route) => {
    const id = route.params.branchId as string
    return UUID_V4_REGEX.test(id)
  }
})

const route = useRoute()
const router = useRouter()
const { fetchBranch, updateBranch } = useBranches()
const { user } = useAuth()
// Type and status changes are admin only on the backend
const isAdmin = computed(() => HR_ADMIN_ROLES.includes(user.value?.role ?? ''))

const branch = ref<ApiBranch | null>(null)
const isLoading = ref(true)
const isSubmitting = ref(false)
const errors = ref<Record<string, string>>({})

const branchId = computed(() => route.params.branchId as string)

const form = reactive({
  name: '',
  type: 'BRANCH' as 'HEADQUARTER' | 'BRANCH',
  address: '',
  phone: '',
  tax_id: '',
  status: 'published' as 'published' | 'archived',
  hours_weekday: '',
  hours_weekend: '',
  hours_holiday: ''
})

const loadBranch = async () => {
  isLoading.value = true
  try {
    const data = await fetchBranch(branchId.value)
    if (!data) {
      throw new Error('Branch not found')
    }
    branch.value = data
    // 填充表單
    form.name = data.name
    form.type = data.type
    form.address = data.address || ''
    form.phone = data.phone || ''
    form.tax_id = data.taxId || ''
    form.status = data.status === 'archived' ? 'archived' : 'published'
    const hours = data.settings?.openingHours
    form.hours_weekday = hours?.weekday ?? ''
    form.hours_weekend = hours?.weekend ?? ''
    form.hours_holiday = hours?.holiday ?? ''
  } catch (error) {
    console.error('Failed to load branch:', error)
    useToast().error(MESSAGES.ERRORS.BRANCH_LOAD_FAILED)
  } finally {
    isLoading.value = false
  }
}

onMounted(loadBranch)

const validate = () => {
  errors.value = {}

  if (!form.name.trim()) {
    errors.value.name = PAGES.BRANCHES.ERROR_NAME_REQUIRED
  }

  if (!form.type) {
    errors.value.type = PAGES.BRANCHES.ERROR_TYPE_REQUIRED
  }

  for (const { key } of HOURS_ROWS) {
    const result = openingHoursShape[key].safeParse(form[key])
    if (!result.success) errors.value[key] = result.error.issues[0]!.message
  }

  return Object.keys(errors.value).length === 0
}

const handleSubmit = async () => {
  if (isSubmitting.value || !validate()) return

  isSubmitting.value = true
  try {
    const branchData = {
      name: form.name.trim(),
      ...(isAdmin.value ? { type: form.type, status: form.status } : {}),
      address: form.address.trim() || null,
      phone: form.phone.trim() || null,
      taxId: form.tax_id.trim() || null,
      openingHours: toOpeningHours(form)
    }

    // updateBranch toasts the backend's reason and returns null on failure
    const updated = await updateBranch(branchId.value, branchData)
    if (!updated) {
      errors.value.submit = PAGES.BRANCHES.ERROR_UPDATE_FAILED
      return
    }
    useToast().success(MESSAGES.SUCCESS.BRANCH_UPDATED)
    router.push(`/branches/${branchId.value}`)
  } catch (error) {
    console.error('Failed to update branch:', error)
    useToast().error(MESSAGES.ERRORS.BRANCH_UPDATE_FAILED)
    errors.value.submit = PAGES.BRANCHES.ERROR_UPDATE_FAILED
  } finally {
    isSubmitting.value = false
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
      <div class="skeleton" style="height: 28px; width: 30%" />
      <div class="skeleton" style="height: 44px" />
      <div class="skeleton" style="height: 44px" />
    </div>

    <template v-else-if="branch">
      <header class="page-header rise" style="align-items: center">
        <div class="title-row">
          <span class="bicon" :class="form.type === 'HEADQUARTER' ? 'bicon--hq' : 'bicon--br'">
            <template v-if="form.type === 'HEADQUARTER'"><svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9h18v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9Z" /><path d="m3 9 2.45-4.9A2 2 0 0 1 7.24 3h9.52a2 2 0 0 1 1.8 1.1L21 9" /><path d="M12 3v6" /></svg></template>
            <template v-else><svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><polyline points="9 22 9 12 15 12 15 22" /></svg></template>
          </span>
          <div>
            <p class="eyebrow">分店</p>
            <h1 class="page-header__title">{{ PAGES.BRANCHES.EDIT_BRANCH }}</h1>
            <p class="page-header__subtitle">{{ branch.name }}</p>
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
                  :disabled="!isAdmin"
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
                  :disabled="!isAdmin"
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
            {{ isSubmitting ? MESSAGES.ACTIONS.UPDATING : MESSAGES.FORM.SAVE_CHANGES }}
          </button>
        </div>
      </form>
    </template>

    <div v-else class="card empty-state not-found">
      <h2 class="empty-state__title">{{ PAGES.BRANCHES.ERROR_NOT_FOUND }}</h2>
      <NuxtLink to="/branches" class="btn btn-primary">{{ MESSAGES.ACTIONS.BACK }}</NuxtLink>
    </div>
  </div>
</template>

<style scoped>
.segmented button:disabled { cursor: not-allowed; opacity: .5; }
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
