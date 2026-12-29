<script lang="ts">
import { LABELS } from '~/constants'

const genderOptions = [
  { value: 'M', label: LABELS.GENDER.MALE },
  { value: 'F', label: LABELS.GENDER.FEMALE },
  { value: 'O', label: LABELS.GENDER.OTHER }
]
</script>

<script setup lang="ts">
import { toLocalDateString } from '@gym-nexus/shared/utils'
/**
 * 新增會員頁面
 *
 * 使用 Zod schema 驗證和 @gym-nexus/ui 表單組件
 */
import { MESSAGES, PAGES } from '~/constants'
import { createMemberSchema, memberFormToInput, type CreateMemberInput } from '~/schemas/member.schema'
import { useZodFormValidation } from '~/composables/core/useZodFormValidation'
import { useFormSubmit } from '~/composables/useFormSubmit'

definePageMeta({
  middleware: 'auth'
})

const router = useRouter()
const { createMember } = useMembers()
const { branches, fetchBranches } = useBranches()

// Form state with Zod validation
const initialData: CreateMemberInput = {
  full_name: '',
  id_number: '',
  address: '',
  notes: '',
  phone: '',
  email: '',
  gender: null,
  birthday: '',
  height: null,
  branch_id: '',
  emergency_contact: '',
  emergency_phone: '',
  tags: []
}

const {
  formData: form,
  errors,
  validate,
  setError,
  clearErrors
} = useZodFormValidation(createMemberSchema, initialData)

// Form submission helper
const { isSubmitting, submit } = useFormSubmit()

// Options
const branchOptions = computed(() =>
  branches.value.map(b => ({ value: b.id, label: b.name }))
)

// Gender computed with proper null handling
const genderValue = computed({
  get: () => form.gender || '',
  set: (v: string | number) => {
    form.gender = (v === '' ? null : v as 'M' | 'F' | 'O')
  }
})

// Initial load
onMounted(async () => {
  await fetchBranches()

  const firstBranch = branches.value[0]
  if (firstBranch && !form.branch_id) {
    form.branch_id = firstBranch.id
  }
})


// Form submission
const handleSubmit = async () => {
  clearErrors()

  // 使用 Zod schema 驗證
  if (!validate()) return

  await submit(
    async () => {
      const result = await createMember({
        ...memberFormToInput(form),
        joinDate: toLocalDateString()
      })
      // createMember already showed the backend's reason
      if (!result) {
        throw new Error(MESSAGES.ERRORS.MEMBER_CREATE_FAILED)
      }
      return result
    },
    {
      successMessage: MESSAGES.SUCCESS.MEMBER_CREATED,
      showErrorToast: false,
      onSuccess: async () => { await router.push('/members') },
      onError: (error) => setError('submit', error.message)
    }
  )
}
</script>

<template>
  <main class="page page--narrow">
    <button type="button" class="back" @click="router.back()">
      <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="m15 18-6-6 6-6" />
      </svg>
      {{ MESSAGES.ACTIONS.BACK }}
    </button>
    <header class="page-header rise">
      <div>
        <p class="eyebrow">會員</p>
        <h1 class="page-header__title">{{ PAGES.MEMBERS.ADD_MEMBER }}</h1>
        <p class="page-header__subtitle">{{ PAGES.MEMBERS.FILL_BASIC_INFO }}</p>
      </div>
    </header>

    <!-- Form -->
    <form class="card card--flush rise" style="--i: 2" @submit.prevent="handleSubmit">
      <!-- Basic Info Section -->
      <section class="form-section">
        <h2 class="form-section__title">{{ MESSAGES.COMMON.BASIC_INFO }}</h2>

        <div class="form-grid">
          <FormInput
            v-model="form.full_name"
            :label="MESSAGES.FORM.NAME"
            :placeholder="PAGES.MEMBERS.NAME_PLACEHOLDER"
            :required="true"
            :error="errors.full_name"
          />

          <FormInput
            v-model="form.id_number"
            :label="MESSAGES.FORM.ID_NUMBER"
            :aria-label="MESSAGES.FORM.ID_NUMBER"
            autocomplete="off"
            :error="errors.id_number"
          />

          <FormRadioGroup
            v-model="genderValue"
            :label="MESSAGES.FORM.GENDER"
            :options="genderOptions"
            allow-empty
          />

          <FormDatePicker
            :model-value="form.birthday ?? undefined"
            :label="MESSAGES.FORM.BIRTHDAY"
            :error="errors.birthday"
            @update:model-value="(v: string | undefined) => form.birthday = v ?? null"
          />

          <FormInput
            v-model="form.height"
            label="身高 (cm)"
            type="number"
            placeholder="例：175"
            :min="50"
            :max="300"
            :error="errors.height"
          />

          <FormSelect
            v-model="form.branch_id"
            label="主店"
            :options="branchOptions"
            placeholder="請選擇分店"
          />
        </div>
      </section>

      <!-- Contact Section -->
      <section class="form-section">
        <h2 class="form-section__title">{{ MESSAGES.COMMON.CONTACT_INFO }}</h2>

        <div class="form-grid">
          <FormInput
            v-model="form.phone"
            :label="MESSAGES.FORM.PHONE"
            type="tel"
            placeholder="0912345678"
            :error="errors.phone"
          />

          <FormInput
            v-model="form.email"
            label="Email"
            type="email"
            placeholder="email@example.com"
            :error="errors.email"
          />

          <FormInput
            v-model="form.emergency_contact"
            label="緊急聯絡人"
            placeholder="請輸入緊急聯絡人姓名"
          />

          <FormInput
            v-model="form.emergency_phone"
            label="緊急聯絡電話"
            type="tel"
            placeholder="0912-345-678"
            :error="errors.emergency_phone"
          />

          <FormInput
            v-model="form.address"
            class="member-address"
            :label="MESSAGES.FORM.ADDRESS"
            :aria-label="MESSAGES.FORM.ADDRESS"
            :error="errors.address"
          />
        </div>
      </section>

      <section class="form-section">
        <FormTextarea
          v-model="form.notes"
          :label="MESSAGES.FORM.NOTES"
          :hint="PAGES.MEMBERS.NOTES_HINT"
          :maxlength="2000"
          :error="errors.notes"
        />
      </section>

      <!-- Tags Section -->
      <section class="form-section">
        <h2 class="form-section__title">{{ MESSAGES.FORM.TAGS }}</h2>

        <FormTagInput
          :model-value="form.tags ?? undefined"
          placeholder="輸入標籤..."
          :add-button-text="MESSAGES.FORM.ADD"
          :max-tags="10"
          :error="errors.tags"
          @update:model-value="(v: string[] | undefined) => form.tags = v ?? []"
        />
      </section>

      <!-- Error Message -->
      <div v-if="errors.submit" class="alert alert--error submit-error" role="alert">
        {{ errors.submit }}
      </div>

      <!-- Actions -->
      <div class="form-actions">
        <button type="button" class="btn btn-ghost" @click="router.back()">
          {{ MESSAGES.FORM.CANCEL }}
        </button>
        <button type="submit" class="btn btn-primary" :disabled="isSubmitting">
          <svg v-if="isSubmitting" class="btn-spinner" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 12a9 9 0 1 1-6.219-8.56" />
          </svg>
          {{ isSubmitting ? MESSAGES.ACTIONS.CREATING : PAGES.MEMBERS.ADD_MEMBER }}
        </button>
      </div>
    </form>
  </main>
</template>

<style scoped>
.member-address { grid-column: 1 / -1; }
.page--narrow { max-width: 880px; }
.back { display: inline-flex; align-items: center; gap: 2px; margin: 0 0 6px -6px; padding: 4px 10px 4px 4px; border: 0; background: transparent; border-radius: var(--radius-full); color: var(--color-accent); font-size: 14px; font-weight: 500; cursor: pointer; }
.back:hover { background: var(--color-accent-light); }
.submit-error { margin: 0 var(--space-lg) var(--space-md); }
.btn-spinner { animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (max-width: 768px) {
  .form-grid { grid-template-columns: 1fr; }
}
</style>
