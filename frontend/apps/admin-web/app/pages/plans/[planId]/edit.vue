<script lang="ts">
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
</script>

<script setup lang="ts">
import { MESSAGES, PAGES } from '~/constants'
import PlanForm from '~/components/PlanForm.vue'
import type { Plan } from '~/composables/usePlans'
import { planBaseSchema, planFormToInput, planToForm, type PlanBase } from '~/schemas/plan.schema'

definePageMeta({
  middleware: 'auth',
  validate: (route) => {
    const id = route.params.planId as string
    return UUID_REGEX.test(id)
  }
})

const route = useRoute()
const router = useRouter()
const { getPlan, updatePlan } = usePlans()

const plan = ref<Plan | null>(null)
const isLoading = ref(true)
const isSubmitting = ref(false)
const errors = ref<Record<string, string>>({})

const planId = computed(() => route.params.planId as string)

const form = reactive<PlanBase>({
  name: '',
  code: '',
  plan_type: 'TIME_BASED' as 'TIME_BASED' | 'COUNT_BASED',
  price: 0,
  duration_months: 1,
  class_counts: 10,
  allow_transfer: false,
  includes_group_classes: true,
  allow_pause: true,
  description: '',
  status: 'active' as 'active' | 'archived'
})

const loadPlan = async () => {
  isLoading.value = true
  try {
    // getPlan already showed the backend's reason
    const data = await getPlan(planId.value)
    if (!data) return
    plan.value = data
    Object.assign(form, planToForm(data))
  } finally {
    isLoading.value = false
  }
}

onMounted(loadPlan)

const validate = () => {
  errors.value = {}

  if (!form.name.trim()) {
    errors.value.name = PAGES.PLANS.ERROR_NAME_REQUIRED
  }

  if (!form.code.trim()) {
    errors.value.code = PAGES.PLANS.ERROR_CODE_REQUIRED
  } else if (form.code.trim().length > 20) {
    errors.value.code = PAGES.PLANS.ERROR_CODE_MAX
  }

  if (!form.plan_type) {
    errors.value.plan_type = PAGES.PLANS.ERROR_TYPE_REQUIRED
  }

  const price = planBaseSchema.shape.price.safeParse(form.price)
  if (!price.success) {
    errors.value.price = price.error.issues[0]!.message
  }

  if (form.plan_type === 'TIME_BASED') {
    if (!form.duration_months || form.duration_months <= 0) {
      errors.value.duration_months = PAGES.PLANS.ERROR_DURATION_POSITIVE
    }
  } else {
    if (!form.class_counts || form.class_counts <= 0) {
      errors.value.class_counts = PAGES.PLANS.ERROR_CLASS_COUNTS_POSITIVE
    }
  }

  return Object.keys(errors.value).length === 0
}

const handleSubmit = async () => {
  if (!validate()) return

  isSubmitting.value = true
  try {
    // updatePlan shows the backend's reason itself when it fails
    const updated = await updatePlan(planId.value, planFormToInput(form))
    if (!updated) {
      errors.value.submit = PAGES.PLANS.ERROR_UPDATE_FAILED
      return
    }
    useToast().success(MESSAGES.SUCCESS.PLAN_UPDATED)
    router.push('/plans')
  } finally {
    isSubmitting.value = false
  }
}
</script>

<template>
  <div class="page">
    <div v-if="isLoading" class="loading-container">
      <div class="loading-spinner-large" />
      <p class="text-secondary">{{ MESSAGES.ACTIONS.LOADING }}</p>
    </div>

    <template v-else-if="plan">
      <button type="button" class="back" @click="router.back()">
        <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
        {{ MESSAGES.ACTIONS.BACK }}
      </button>

      <header class="page-header">
        <div>
          <h1 class="page-header__title">{{ PAGES.PLANS.EDIT_PLAN }}</h1>
          <p class="page-header__subtitle">{{ plan.name }}</p>
        </div>
      </header>

      <PlanForm
        v-model:form="form"
        :errors="errors"
        :is-submitting="isSubmitting"
        :submit-label="isSubmitting ? MESSAGES.ACTIONS.UPDATING : MESSAGES.FORM.SAVE_CHANGES"
        @submit="handleSubmit"
        @cancel="router.back()"
      />
    </template>
  </div>
</template>

<style scoped>
.page { max-width: 1120px; }
.back { display: inline-flex; align-items: center; gap: 4px; margin-bottom: 8px; padding: 0; border: 0; background: transparent; color: var(--color-accent); font-size: 15px; font-weight: 500; cursor: pointer; }
.loading-container { display: flex; flex-direction: column; align-items: center; gap: var(--space-md); padding: var(--space-3xl); }
.loading-spinner-large { width: 40px; height: 40px; border: 3px solid var(--color-divider); border-top-color: var(--color-accent); border-radius: 50%; animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
