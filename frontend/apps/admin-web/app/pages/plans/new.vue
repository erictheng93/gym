<script setup lang="ts">
/**
 * 新增會籍方案頁面
 *
 * 使用 Zod schema 驗證和 @gym-nexus/ui 表單組件
 */
import { MESSAGES, PAGES } from '~/constants'
import PlanForm from '~/components/PlanForm.vue'
import { createPlanSchema, planFormToInput, type PlanFormValues } from '~/schemas/plan.schema'
import { formatZodErrors } from '~/schemas/common.schema'
import { useFormSubmit } from '~/composables/useFormSubmit'

definePageMeta({
  middleware: 'auth'
})

const router = useRouter()
const { createPlan } = usePlans()

// Form state with Zod validation
const form = reactive<PlanFormValues>({
  name: '',
  code: '',
  plan_type: 'TIME_BASED',
  price: '',
  duration_months: 1,
  class_counts: 10,
  days_per_count: 7,
  group_size: 1,
  allow_transfer: false,
  includes_group_classes: true,
  allow_pause: true,
  description: '',
  status: 'active'
})
const errors = ref<Record<string, string>>({})

// Form submission helper
const { isSubmitting, submit } = useFormSubmit()

const handleSubmit = async () => {
  const result = createPlanSchema.safeParse(form)
  if (!result.success) {
    errors.value = formatZodErrors(result.error)
    return
  }
  errors.value = {}

  await submit(
    async () => {
      const created = await createPlan(planFormToInput(result.data))
      // createPlan already showed the backend's reason
      if (!created) {
        throw new Error(MESSAGES.ERRORS.PLAN_CREATE_FAILED)
      }
      return created
    },
    {
      successMessage: MESSAGES.SUCCESS.PLAN_CREATED,
      showErrorToast: false,
      onSuccess: async () => { await router.push('/plans') },
      onError: () => { errors.value.submit = PAGES.PLANS.ERROR_CREATE_FAILED }
    }
  )
}
</script>

<template>
  <div class="page">
    <button type="button" class="back" @click="router.back()">
      <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
      {{ MESSAGES.ACTIONS.BACK }}
    </button>

    <header class="page-header">
      <div>
        <h1 class="page-header__title">{{ PAGES.PLANS.ADD_PLAN }}</h1>
        <p class="page-header__subtitle">{{ PAGES.PLANS.DESCRIPTION }}</p>
      </div>
    </header>

    <PlanForm
      v-model:form="form"
      :errors="errors"
      :is-submitting="!!isSubmitting"
      :submit-label="isSubmitting ? MESSAGES.ACTIONS.CREATING : PAGES.PLANS.ADD_PLAN"
      @submit="handleSubmit"
      @cancel="router.back()"
    />
  </div>
</template>

<style scoped>
.page { max-width: 1120px; }
.back { display: inline-flex; align-items: center; gap: 4px; margin-bottom: 8px; padding: 0; border: 0; background: transparent; color: var(--color-accent); font-size: 15px; font-weight: 500; cursor: pointer; }
.loading-container { display: flex; flex-direction: column; align-items: center; gap: var(--space-md); padding: var(--space-3xl); }
.loading-spinner-large { width: 40px; height: 40px; border: 3px solid var(--color-divider); border-top-color: var(--color-accent); border-radius: 50%; animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
