<script lang="ts">
import { roleOptions, roleLabels } from '~/utils/staff-roles'


const roleBadge: Record<string, string> = { admin: 'badge-purple', super_admin: 'badge-purple', manager: 'badge-warning', coach: 'badge-teal', staff: 'badge-accent' }
const roleAvatar: Record<string, string> = { admin: 'avatar--lavender', super_admin: 'avatar--lavender', manager: 'avatar--peach', coach: 'avatar--mint', staff: '' }

const userDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})
</script>

<script setup lang="ts">
import { newPasswordSchema } from '@gym-nexus/shared/utils'
import type { StaffRole } from '~/utils/staff-roles'
/**
 * Admin User Management - Edit Page
 * 編輯使用者頁面
 */

definePageMeta({
  middleware: 'auth'
})

const route = useRoute()
const router = useRouter()
const { tenantInfo, fetchTenantInfo } = useTenant()
const minimum = computed(() => tenantInfo.value?.settings?.system?.securitySettings?.passwordMinLength ?? 8)
onMounted(() => fetchTenantInfo())
const { confirm } = useConfirm()
const toast = useToast()
const { fetchUser, updateUser, deleteUser, resetPassword, fetchAvailableEmployees } = useUsers()
const isSaving = ref(false)
const isDeleting = ref(false)
const isResetting = ref(false)

const userId = computed(() => route.params.userId as string)

// User data
const user = ref<any>(null)
const isLoadingUser = ref(true)

// Form state
const formData = ref({
  email: '',
  role: 'staff' as StaffRole,
  isActive: true,
  employeeId: '' as string | null
})

const errors = ref<Record<string, string>>({})
const availableEmployees = ref<Array<{ id: string; fullName: string; employeeCode: string; email: string | null }>>([])

// Password reset modal
const showPasswordModal = ref(false)
const newPassword = ref('')
const confirmNewPassword = ref('')
const passwordErrors = ref<Record<string, string>>({})



// Load user data
const loadUser = async () => {
  isLoadingUser.value = true
  try {
    const result = await fetchUser(userId.value)
    if (result.success && result.data) {
      user.value = result.data
      formData.value = {
        email: result.data.email,
        role: result.data.role as StaffRole,
        isActive: result.data.isActive,
        employeeId: result.data.employeeId
      }
    } else {
      toast.error('找不到此使用者')
      router.push('/admin/users')
    }
  } finally {
    isLoadingUser.value = false
  }
}

// Load available employees
const loadAvailableEmployees = async () => {
  const result = await fetchAvailableEmployees()
  if (result.success && result.data) {
    // Include current linked employee if any
    availableEmployees.value = result.data
    if (user.value?.employee && !result.data.find((e: any) => e.id === user.value.employeeId)) {
      availableEmployees.value.unshift({
        id: user.value.employeeId,
        fullName: user.value.employee.fullName,
        employeeCode: user.value.employee.employeeCode,
        email: null
      })
    }
  }
}

// Validation
const validate = () => {
  errors.value = {}

  if (!formData.value.email) {
    errors.value.email = '請輸入電子郵件'
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.value.email)) {
    errors.value.email = '請輸入有效的電子郵件格式'
  }

  if (!formData.value.role) {
    errors.value.role = '請選擇角色'
  }

  return Object.keys(errors.value).length === 0
}

// Submit
const handleSubmit = async () => {
  if (isSaving.value || isDeleting.value) return
  if (!validate()) return

  isSaving.value = true
  try {
    const result = await updateUser(userId.value, {
      email: formData.value.email,
      role: formData.value.role,
      isActive: formData.value.isActive,
      employeeId: formData.value.employeeId || null
    })

    if (result.success && result.data) {
      // PATCH returns the account columns only, so the employee comes from the option list
      const { employeeId } = result.data
      user.value = {
        ...user.value,
        ...result.data,
        employee: result.data.employee ?? (employeeId === user.value.employeeId
          ? user.value.employee
          : availableEmployees.value.find(e => e.id === employeeId) ?? null)
      }
    }
  } finally {
    isSaving.value = false
  }
}

// Handle delete
const handleDelete = async () => {
  const confirmed = await confirm({
    title: '確認刪除',
    message: `確定要刪除使用者「${user.value?.email}」嗎？此操作無法復原。`,
    confirmText: '刪除',
    confirmVariant: 'error'
  })

  if (confirmed && !isDeleting.value) {
    isDeleting.value = true
    try {
      const result = await deleteUser(userId.value)
      if (result.success) {
        await router.push('/admin/users')
      }
    } finally {
      isDeleting.value = false
    }
  }
}

// Password reset
const validatePassword = () => {
  passwordErrors.value = {}

  if (!newPassword.value) {
    passwordErrors.value.newPassword = '請輸入新密碼'
  } else if (newPassword.value.length < minimum.value) {
    passwordErrors.value.newPassword = `密碼至少 ${minimum.value} 個字元`
  } else {
    const result = newPasswordSchema.safeParse(newPassword.value)
    if (!result.success) passwordErrors.value.newPassword = result.error.issues[0]!.message
  }

  if (newPassword.value !== confirmNewPassword.value) {
    passwordErrors.value.confirmNewPassword = '密碼不一致'
  }

  return Object.keys(passwordErrors.value).length === 0
}

const handleResetPassword = async () => {
  if (isResetting.value) return
  if (!validatePassword()) return

  isResetting.value = true
  try {
    const result = await resetPassword(userId.value, newPassword.value)
    if (result.success) {
      showPasswordModal.value = false
      newPassword.value = ''
      confirmNewPassword.value = ''
    }
  } finally {
    isResetting.value = false
  }
}

const formatDate = (dateStr: string | null) => {
  if (!dateStr) return '-'
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return '-'
  return userDateFormatter.format(d)
}

const onEsc = (e: KeyboardEvent) => {
  if (e.key === 'Escape') showPasswordModal.value = false
}
onMounted(() => window.addEventListener('keydown', onEsc))
onBeforeUnmount(() => window.removeEventListener('keydown', onEsc))

onMounted(async () => {
  await Promise.all([loadUser(), loadAvailableEmployees()])
  if (user.value?.employee && !availableEmployees.value.find((e: any) => e.id === user.value.employeeId)) {
    availableEmployees.value.unshift({
      id: user.value.employeeId,
      fullName: user.value.employee.fullName,
      employeeCode: user.value.employee.employeeCode,
      email: null
    })
  }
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
      </header>

      <div v-if="isLoadingUser" class="skeleton" style="height: 220px; border-radius: var(--radius-2xl)" role="status" aria-label="載入使用者資料中..." />

      <template v-else-if="user">
        <section class="card card--hero rise" style="--i: 1">
          <div class="uh">
            <span class="avatar" :class="roleAvatar[user.role]">{{ user.email.charAt(0).toUpperCase() }}</span>
            <div class="uh__main">
              <h1>{{ user.email }}</h1>
              <div class="m">
                <span class="badge badge--dot" :class="user.isActive ? 'badge-success' : 'badge-error'">{{ user.isActive ? '啟用中' : '已停用' }}</span>
                <span class="badge" :class="roleBadge[user.role] || 'badge-accent'">{{ roleLabels[user.role] || user.role }}</span>
                <span v-if="user.emailVerified" class="badge badge-success">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
                  已驗證
                </span>
              </div>
            </div>
            <div class="side">
              <button type="button" class="btn btn-tinted-gray" @click="showPasswordModal = true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
                重設密碼
              </button>
              <button type="button" class="btn btn-danger" :disabled="isDeleting || isSaving" @click="handleDelete">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6" /></svg>
                {{ isDeleting ? '刪除中…' : '刪除使用者' }}
              </button>
            </div>
          </div>
          <div class="facts">
            <div><span class="k">建立時間</span><span class="v">{{ formatDate(user.createdAt) }}</span></div>
            <div><span class="k">最後登入</span><span class="v">{{ formatDate(user.lastLoginAt) }}</span></div>
            <div>
              <span class="k">關聯員工</span>
              <span v-if="user.employee" class="v">{{ user.employee.fullName }} <span class="v-sub">{{ user.employee.employeeCode }}</span></span>
              <span v-else class="v v-sub">-</span>
            </div>
          </div>
        </section>

        <form class="card card--flush rise" style="--i: 2; margin-top: 16px" @submit.prevent="handleSubmit">
          <section class="form-section">
            <h2 class="form-section__title">帳號設定</h2>
            <p class="form-section__desc">登入用電子郵件與帳號狀態。</p>
            <div class="field">
              <label class="field__label" for="email">電子郵件 <span class="req">*</span></label>
              <input id="email" v-model="formData.email" type="email" class="input" :class="{ 'input--invalid': errors.email }" />
              <span v-if="errors.email" class="field__error">{{ errors.email }}</span>
            </div>
            <div class="state">
              <span class="state__t">
                <b>帳號狀態：{{ formData.isActive ? '啟用' : '停用' }}</b>
                <span>停用後該使用者將無法登入</span>
              </span>
              <button type="button" class="switch" role="switch" :aria-checked="formData.isActive" aria-label="帳號狀態" @click="formData.isActive = !formData.isActive" />
            </div>
          </section>

          <section class="form-section">
            <h2 class="form-section__title">角色與權限 <span class="req">*</span></h2>
            <p class="form-section__desc">決定使用者可存取的功能範圍。</p>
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
            <p class="form-section__desc">將此帳號與員工資料連結（選填）。</p>
            <div class="field">
              <label class="field__label" for="employeeId">選擇員工</label>
              <select id="employeeId" v-model="formData.employeeId" class="select">
                <option value="">不關聯員工</option>
                <option v-for="employee in availableEmployees" :key="employee.id" :value="employee.id">
                  {{ employee.fullName }} ({{ employee.employeeCode }})
                </option>
              </select>
            </div>
          </section>

          <div class="form-actions">
            <NuxtLink to="/admin/users" class="btn btn-tinted-gray">取消</NuxtLink>
            <button type="submit" class="btn btn-primary" :disabled="isSaving || isDeleting">
              {{ isSaving ? '儲存中...' : '儲存變更' }}
            </button>
          </div>
        </form>
      </template>
    </div>

    <!-- Password Reset Modal -->
    <Teleport to="body">
      <div v-if="showPasswordModal" class="modal-overlay" @click.self="showPasswordModal = false">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="pw-title">
          <h3 id="pw-title" class="pw-title">重設密碼</h3>
          <p class="pw-desc">為使用者「{{ user?.email }}」設定新密碼。重設後所有現有工作階段將被登出。</p>
          <div class="field">
            <label class="field__label" for="newPassword">新密碼</label>
            <input id="newPassword" v-model="newPassword" type="password" class="input" :class="{ 'input--invalid': passwordErrors.newPassword }" :placeholder="`${minimum}–72 個字元，須含大小寫字母與數字`" />
            <span v-if="passwordErrors.newPassword" class="field__error">{{ passwordErrors.newPassword }}</span>
          </div>
          <div class="field" style="margin-top: 16px">
            <label class="field__label" for="confirmNewPassword">確認新密碼</label>
            <input id="confirmNewPassword" v-model="confirmNewPassword" type="password" class="input" :class="{ 'input--invalid': passwordErrors.confirmNewPassword }" placeholder="再次輸入新密碼" />
            <span v-if="passwordErrors.confirmNewPassword" class="field__error">{{ passwordErrors.confirmNewPassword }}</span>
          </div>
          <div class="pw-actions">
            <button type="button" class="btn btn-tinted-gray" @click="showPasswordModal = false">取消</button>
            <button type="button" class="btn btn-primary" :disabled="isResetting" @click="handleResetPassword">
              {{ isResetting ? '處理中...' : '重設密碼' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </main>
</template>

<style scoped>
.narrow { max-width: 820px; margin: 0 auto; }
.page-head { display: block; }
.back { margin-left: -14px; }
.req { color: var(--color-error-ink); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.uh { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; }
.uh .avatar { width: 72px; height: 72px; font-size: 28px; }
.uh__main { min-width: 0; flex: 1; }
.uh h1 { font-size: var(--fs-title-1); font-weight: 700; word-break: break-all; line-height: 1.2; }
.m { display: flex; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
.side { margin-left: auto; display: flex; gap: 8px; flex-shrink: 0; }
.facts { display: grid; grid-template-columns: repeat(3, 1fr); margin-top: 22px; padding-top: 20px; border-top: 1px solid var(--color-divider); }
.facts > div { display: flex; flex-direction: column; gap: 4px; padding-left: 24px; border-left: 1px solid var(--color-divider); min-width: 0; }
.facts > div:first-child { padding-left: 0; border-left: 0; }
.k { font-size: 12px; font-weight: 600; color: var(--color-text-secondary); }
.v { font-size: 16px; font-weight: 600; font-variant-numeric: tabular-nums; }
.v-sub { color: var(--color-text-secondary); font-weight: 500; }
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
.state { display: flex; align-items: center; gap: 14px; min-height: 60px; padding: 0 16px; margin-top: 16px; border-radius: var(--radius-lg); background: var(--color-bg-quaternary); }
.state__t { flex: 1; }
.state__t b { display: block; font-size: 15px; font-weight: 600; }
.state__t span { font-size: 13px; color: var(--color-text-secondary); }
.modal-overlay { position: fixed; inset: 0; z-index: 1000; display: grid; place-items: center; background: rgba(28, 28, 30, 0.34); }
.pw-title { font-size: var(--fs-title-3); font-weight: 600; margin-bottom: 8px; }
.pw-desc { font-size: var(--fs-footnote); color: var(--color-text-secondary); margin-bottom: 20px; }
.pw-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 24px; }
@media (max-width: 720px) {
  .side { margin-left: 0; width: 100%; }
  .facts { grid-template-columns: 1fr; gap: 12px; }
  .facts > div { padding-left: 0; border-left: 0; }
  .roles4 { grid-template-columns: 1fr; }
}
</style>
