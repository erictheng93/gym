<script lang="ts">
import { roleOptions } from '~/utils/staff-roles'
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

</script>

<script setup lang="ts">
import { newPasswordSchema } from '@gym-nexus/shared/utils'
import type { StaffRole } from '~/utils/staff-roles'
/**
 * Admin User Management - Create Page
 * 新增使用者頁面
 */

definePageMeta({
  middleware: 'auth'
})

const router = useRouter()
const { tenantInfo, fetchTenantInfo } = useTenant()
const minimum = computed(() => tenantInfo.value?.settings?.system?.securitySettings?.passwordMinLength ?? 8)
onMounted(() => fetchTenantInfo())
const { createUser, fetchAvailableEmployees } = useUsers()
const isSubmitting = ref(false)

// Form state
const formData = ref({
  email: '',
  password: '',
  confirmPassword: '',
  role: 'staff' as StaffRole,
  employeeId: '' as string | null
})

const errors = ref<Record<string, string>>({})
const availableEmployees = ref<Array<{ id: string; fullName: string; employeeCode: string; email: string | null }>>([])
const isLoadingEmployees = ref(false)

// Validation
const validate = () => {
  errors.value = {}

  if (!formData.value.email) {
    errors.value.email = '請輸入電子郵件'
  } else if (!EMAIL_REGEX.test(formData.value.email)) {
    errors.value.email = '請輸入有效的電子郵件格式'
  }

  if (!formData.value.password) {
    errors.value.password = '請輸入密碼'
  } else if (formData.value.password.length < minimum.value) {
    errors.value.password = `密碼至少 ${minimum.value} 個字元`
  } else {
    const result = newPasswordSchema.safeParse(formData.value.password)
    if (!result.success) errors.value.password = result.error.issues[0]!.message
  }

  if (formData.value.password !== formData.value.confirmPassword) {
    errors.value.confirmPassword = '密碼不一致'
  }

  if (!formData.value.role) {
    errors.value.role = '請選擇角色'
  }

  return Object.keys(errors.value).length === 0
}

// Submit
const handleSubmit = async () => {
  if (isSubmitting.value) return
  if (!validate()) return

  isSubmitting.value = true
  try {
    const result = await createUser({
      email: formData.value.email,
      password: formData.value.password,
      role: formData.value.role,
      employeeId: formData.value.employeeId || null
    })

    if (result.success) {
      await router.push('/admin/users')
    }
  } finally {
    isSubmitting.value = false
  }
}

// Load available employees
const loadAvailableEmployees = async () => {
  isLoadingEmployees.value = true
  try {
    const result = await fetchAvailableEmployees()
    if (result.success && result.data) {
      availableEmployees.value = result.data
    }
  } finally {
    isLoadingEmployees.value = false
  }
}

// Auto-fill email from selected employee
watch(() => formData.value.employeeId, async (employeeId) => {
  if (employeeId) {
    const employee = availableEmployees.value.find(e => e.id === employeeId)
    if (employee?.email && !formData.value.email) {
      formData.value.email = employee.email
    }
  }
})

onMounted(() => {
  loadAvailableEmployees()
})
</script>

<template>
  <main class="page">
    <div class="narrow">
      <header class="page-header rise page-head">
        <NuxtLink to="/admin/users" class="btn btn-ghost btn-small back">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
          返回使用者列表
        </NuxtLink>
        <div class="hd">
          <span class="tile">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M20 8v6M23 11h-6" /></svg>
          </span>
          <div>
            <h1 class="page-header__title">新增使用者</h1>
            <p class="page-header__subtitle">建立新的系統使用者帳號</p>
          </div>
        </div>
      </header>

      <form class="card card--flush rise" style="--i: 1" @submit.prevent="handleSubmit">
        <section class="form-section">
          <h2 class="form-section__title">帳號資訊</h2>
          <p class="form-section__desc">用於登入後台的電子郵件與密碼。</p>
          <div class="form-grid">
            <div class="field full">
              <label class="field__label" for="email">電子郵件 <span class="req">*</span></label>
              <input id="email" v-model="formData.email" type="email" class="input" :class="{ 'input--invalid': errors.email }" placeholder="example@company.com" />
              <span v-if="errors.email" class="field__error">{{ errors.email }}</span>
            </div>
            <div class="field">
              <label class="field__label" for="password">密碼 <span class="req">*</span></label>
              <input id="password" v-model="formData.password" type="password" class="input" :class="{ 'input--invalid': errors.password }" :placeholder="`${minimum}–72 個字元，須含大小寫字母與數字`" />
              <span class="field__hint">至少 {{ minimum }} 個字元</span>
              <span v-if="errors.password" class="field__error">{{ errors.password }}</span>
            </div>
            <div class="field">
              <label class="field__label" for="confirmPassword">確認密碼 <span class="req">*</span></label>
              <input id="confirmPassword" v-model="formData.confirmPassword" type="password" class="input" :class="{ 'input--invalid': errors.confirmPassword }" placeholder="再次輸入密碼" />
              <span v-if="errors.confirmPassword" class="field__error">{{ errors.confirmPassword }}</span>
            </div>
          </div>
        </section>

        <section class="form-section">
          <h2 class="form-section__title">角色與權限</h2>
          <p class="form-section__desc">選擇使用者的角色，決定可存取的功能範圍。</p>
          <div class="roles4" role="radiogroup" aria-label="使用者角色">
            <label v-for="role in roleOptions" :key="role.value" class="role" :class="{ 'is-on': formData.role === role.value }">
              <input v-model="formData.role" type="radio" :value="role.value" class="sr" />
              <span class="role__radio" />
              <span class="role__txt"><b>{{ role.label }}</b><span>{{ role.description }}</span></span>
            </label>
          </div>
          <span v-if="errors.role" class="field__error">{{ errors.role }}</span>
        </section>

        <section class="form-section">
          <h2 class="form-section__title">關聯員工</h2>
          <p class="form-section__desc">將此使用者帳號與現有員工資料連結（選填）。選擇員工後會自動帶入其 Email（若尚未填寫）。</p>
          <div class="field">
            <label class="field__label" for="employeeId">選擇員工</label>
            <select id="employeeId" v-model="formData.employeeId" class="select" :disabled="isLoadingEmployees">
              <option value="">不關聯員工</option>
              <option v-for="employee in availableEmployees" :key="employee.id" :value="employee.id">
                {{ employee.fullName }} ({{ employee.employeeCode }})
                {{ employee.email ? `- ${employee.email}` : '' }}
              </option>
            </select>
            <span v-if="isLoadingEmployees" class="field__hint">載入員工列表中...</span>
            <span v-else-if="availableEmployees.length === 0" class="field__hint">目前沒有可關聯的員工（已關聯帳號的員工不會顯示）</span>
            <span v-else class="field__hint">已關聯帳號的員工不會顯示在清單中</span>
          </div>
        </section>

        <div class="form-actions">
          <NuxtLink to="/admin/users" class="btn btn-tinted-gray">取消</NuxtLink>
          <button type="submit" class="btn btn-primary" :disabled="isSubmitting">
            {{ isSubmitting ? '建立中...' : '建立使用者' }}
          </button>
        </div>
      </form>
    </div>
  </main>
</template>

<style scoped>
.narrow { max-width: 760px; margin: 0 auto; }
.page-head { display: block; }
.hd { display: flex; align-items: center; gap: 16px; margin-top: 8px; }
.tile { width: 56px; height: 56px; border-radius: 15px; display: grid; place-items: center; background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.back { margin-left: -14px; }
.req { color: var(--color-error-ink); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.roles4 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.role { position: relative; display: flex; align-items: center; gap: 12px; padding: 14px 16px; min-height: 64px; border-radius: var(--radius-lg); background: var(--color-bg-quaternary); cursor: pointer; transition: background var(--duration-fast), box-shadow var(--duration-normal) var(--ease-out); }
.role:hover { background: var(--color-bg-tertiary); }
.role:has(input:focus-visible) { box-shadow: var(--ring-focus); }
.role.is-on { background: var(--color-accent-light); box-shadow: inset 0 0 0 2px var(--color-accent); }
.role__radio { width: 20px; height: 20px; border-radius: 50%; background: var(--color-bg-primary); box-shadow: inset 0 0 0 2px var(--color-text-quaternary); flex-shrink: 0; }
.role.is-on .role__radio { box-shadow: inset 0 0 0 6px var(--color-accent); }
.role__txt { display: flex; flex-direction: column; gap: 1px; }
.role__txt b { font-size: 15px; font-weight: 600; }
.role__txt span { font-size: 13px; color: var(--color-text-secondary); }
</style>
