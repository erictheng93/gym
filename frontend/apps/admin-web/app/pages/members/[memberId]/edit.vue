<script lang="ts">
const genderOptions = [
  { value: 'M', label: '男' },
  { value: 'F', label: '女' },
  { value: 'O', label: '其他' }
]

const statusOptions = [
  { value: 'ACTIVE', label: '有效' },
  { value: 'INACTIVE', label: '未啟用' },
  { value: 'EXPIRED', label: '過期' },
  { value: 'SUSPENDED', label: '停權' },
  { value: 'BANNED', label: '封鎖' }
]
</script>

<script setup lang="ts">
import OtherBranchesField from '~/components/OtherBranchesField.vue'
import { useOtherBranches, BRANCH_SAVE_ERROR } from '~/composables/useOtherBranches'
import { useStoreManager } from '~/composables/useStoreManager'
import { validateUUIDParam } from '~/utils/validation'
import { MESSAGES, PAGES } from '~/constants'
import { updateMemberSchema, memberFormToInput, memberToForm, type UpdateMemberInput } from '~/schemas/member.schema'
import { safeParse } from '~/schemas/common.schema'
import type { ApiMember, MemberInput } from '~/composables/useMembers'
import { useFormSubmit } from '~/composables/useFormSubmit'

const { isStoreManager } = useStoreManager()

definePageMeta({
  middleware: 'auth',
  validate: validateUUIDParam('memberId')
})

const route = useRoute()
const router = useRouter()
const { getMember, updateMember, getMemberBranches, updateMemberBranches } = useMembers()
const { canEdit, original, selected, loadBranches, changedIds } = useOtherBranches(getMemberBranches)
const { branches, fetchBranches } = useBranches()

const isLoading = ref(true)

const memberId = computed(() => route.params.memberId as string)

// Use null for optional fields that have regex validation (branch_id, emergency_phone)
const form = reactive<UpdateMemberInput>({
  full_name: '',
  id_number: '',
  address: '',
  notes: '',
  phone: '',
  email: '',
  gender: null,
  birthday: '',
  height: null,
  branch_id: null,
  emergency_contact: '',
  emergency_phone: null,
  tags: [],
  member_status: 'ACTIVE'
})
const errors = ref<Record<string, string>>({})

// Form submission helper
const { isSubmitting, submit } = useFormSubmit()

const branchOptions = computed(() =>
  branches.value.filter(b => b.status !== 'archived' || b.id === form.branch_id).map(branch => ({
    value: branch.id,
    label: branch.name
  }))
)

const loaded = ref<ApiMember>()
const idHint = computed(() => loaded.value?.idNumber?.includes('*')
  ? `目前為 ${loaded.value.idNumber}，留空表示不變更`
  : undefined)

const loadMember = async () => {
  isLoading.value = true
  try {
    const member = await getMember(memberId.value)
    // getMember already showed the backend's reason
    if (!member) return
    loaded.value = member
    Object.assign(form, memberToForm(member))
  } finally {
    isLoading.value = false
  }
}

onMounted(async () => {
  await Promise.all([loadMember(), fetchBranches(canEdit.value), loadBranches(memberId.value)])
})

const handleSubmit = async () => {
  const member = loaded.value
  if (!member) return

  // Legacy values can exceed today's limits. Validate and PATCH only edits to these fields.
  const input = { ...form }
  const unchanged = (['address', 'notes', 'phone'] as const).filter(key => input[key] === (member[key] ?? ''))
  for (const key of unchanged) input[key] = ''
  const parsed = safeParse(updateMemberSchema, input)
  errors.value = parsed.success ? {} : parsed.errors
  if (!parsed.success) return

  const statusChanged = isStoreManager.value && member.status !== form.member_status
  const memberData: Partial<MemberInput> = memberFormToInput({
    ...parsed.data, member_status: statusChanged ? form.member_status : undefined
  }, member.idNumber ?? '')
  for (const key of unchanged) delete memberData[key]
  const { branchId } = memberData
  if (!branchId) delete memberData.branchId

  await submit(
    async () => {
      const result = await updateMember(memberId.value, memberData)
      // updateMember already showed the backend's reason
      if (!result) {
        throw new Error(MESSAGES.ERRORS.MEMBER_UPDATE_FAILED)
      }
      const ids = changedIds(branchId || '')
      if (ids && !await updateMemberBranches(memberId.value, ids)) {
        throw new Error(BRANCH_SAVE_ERROR)
      }
      return result
    },
    {
      successMessage: MESSAGES.SUCCESS.MEMBER_UPDATED,
      showErrorToast: false,
      onSuccess: async () => { await router.push(`/members/${memberId.value}`) },
      onError: (error) => { errors.value.submit = error.message }
    }
  )
}
</script>

<template>
  <main class="page page--narrow">
    <!-- Loading State -->
    <div v-if="isLoading" class="loading-container">
      <div class="loading-spinner-large" />
      <p class="text-secondary mt-md">載入中...</p>
    </div>

    <div v-else-if="!loaded" class="empty-state" role="alert">
      <h2>無法載入會員資料</h2>
      <button type="button" class="btn btn-primary" @click="loadMember">重試</button>
    </div>

    <template v-else>
      <button type="button" class="back" @click="router.back()">
        <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m15 18-6-6 6-6" />
        </svg>
        返回
      </button>
      <header class="page-header rise">
        <div>
          <p class="eyebrow">會員</p>
          <h1 class="page-header__title">編輯會員</h1>
          <p class="page-header__subtitle">修改會員資料</p>
        </div>
      </header>

      <!-- Form -->
      <form class="card card--flush rise" style="--i: 2" @submit.prevent="handleSubmit">
        <!-- Basic Info Section -->
        <section class="form-section">
          <h2 class="form-section__title">基本資料</h2>

          <div class="form-grid">
            <FormInput
              v-model="form.full_name"
              label="姓名"
              placeholder="請輸入會員姓名"
              :required="true"
              :error="errors.full_name"
            />

            <FormInput
              v-model="form.id_number"
              :label="MESSAGES.FORM.ID_NUMBER"
              :aria-label="MESSAGES.FORM.ID_NUMBER"
              autocomplete="off"
              :hint="idHint"
              :error="errors.id_number"
            />

            <FormSelect
              v-if="isStoreManager"
              v-model="form.member_status"
              label="會員狀態"
              :options="statusOptions"
            />

            <p v-if="isStoreManager && ['SUSPENDED', 'BANNED'].includes(loaded.status)" class="hint">
              解除停權或封鎖後，有啟用中合約的會員會恢復有效，否則改為已過期。
            </p>
            <FormRadioGroup
              :model-value="form.gender ?? undefined"
              label="性別"
              :options="genderOptions"
              @update:model-value="(v: string | number | undefined) => form.gender = (v as 'M' | 'F' | 'O' | null) ?? null"
            />

            <FormDatePicker
              :model-value="form.birthday ?? undefined"
              label="生日"
              :error="errors.birthday"
              @update:model-value="form.birthday = $event ?? null"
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
              placeholder="請選擇分店"
              :options="branchOptions"
            />
          </div>
          <OtherBranchesField v-if="canEdit && original" v-model="selected" :branches="branches" :main-branch-id="form.branch_id || ''" />
        </section>

        <!-- Contact Section -->
        <section class="form-section">
          <h2 class="form-section__title">聯絡資訊</h2>

          <div class="form-grid">
            <FormInput
              v-model="form.phone"
              label="電話"
              type="tel"
              placeholder="0912-345-678"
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
          <h2 class="form-section__title">會員標籤</h2>

          <FormTagInput
            :model-value="form.tags ?? undefined"
            placeholder="輸入標籤..."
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
          <button type="button" class="btn btn-ghost" @click="router.back()">取消</button>
          <button type="submit" class="btn btn-primary" :disabled="isSubmitting">
            <svg v-if="isSubmitting" class="btn-spinner" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 12a9 9 0 1 1-6.219-8.56" />
            </svg>
            {{ isSubmitting ? '更新中...' : '儲存變更' }}
          </button>
        </div>
      </form>
    </template>
  </main>
</template>

<style scoped>
.member-address { grid-column: 1 / -1; }
.page--narrow { max-width: 880px; }
.loading-container { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: var(--space-3xl); }
.loading-spinner-large { width: 40px; height: 40px; border: 3px solid var(--color-border); border-top-color: var(--color-accent); border-radius: 50%; animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.back { display: inline-flex; align-items: center; gap: 2px; margin: 0 0 6px -6px; padding: 4px 10px 4px 4px; border: 0; background: transparent; border-radius: var(--radius-full); color: var(--color-accent); font-size: 14px; font-weight: 500; cursor: pointer; }
.back:hover { background: var(--color-accent-light); }
.submit-error { margin: 0 var(--space-lg) var(--space-md); }
.btn-spinner { animation: spin 0.8s linear infinite; }
@media (max-width: 768px) {
  .form-grid { grid-template-columns: 1fr; }
}
</style>
