<script lang="ts">
const HAS_DIGIT = /[0-9]/
const HAS_LOWER = /[a-z]/
const HAS_UPPER = /[A-Z]/
const HAS_SPECIAL = /[^a-zA-Z0-9]/

const EMPTY_STRENGTH = { level: 0, label: '', color: '' }
const STRENGTH_LEVELS = [
  EMPTY_STRENGTH,
  { level: 1, label: '弱', color: 'weak' },
  { level: 2, label: '普通', color: 'fair' },
  { level: 3, label: '良好', color: 'good' },
  { level: 4, label: '強', color: 'strong' },
] as const
</script>

<script setup lang="ts">
import { usePasswordMinimum } from '../../composables/usePasswordMinimum'
/**
 * 安全設定頁面
 *
 * 允許已登入用戶修改密碼
 */
import { useSessionFetch } from '../../composables/useSessionFetch'

definePageMeta({
  middleware: 'auth'
})

const { addToast } = useToast()
const { changePassword, member, getAuthHeader } = useMemberAuth()
const sessionFetch = useSessionFetch()
const apiUrl = useRuntimeConfig().public.apiBaseUrl as string
const { fetchEnabledProviders, availableProviders, loadingProvider, loginWithProvider, error: socialError } = useSocialAuth()
onMounted(fetchEnabledProviders)
const bindableProviders = computed(() => availableProviders.value.filter(p => p.id !== 'apple'))

// 社群綁定狀態：GET /api/member/me -> data.member.socialAccounts（後端未回傳時視為全部未綁定）
const boundProviders = ref<string[]>([])
const unlinkingProvider = ref<string | null>(null)

const loadBindings = async () => {
  try {
    const res = await sessionFetch<{ data?: { member?: { socialAccounts?: { provider: string }[] } } }>(
      `${apiUrl}/api/member/me`,
      { headers: getAuthHeader() },
    )
    boundProviders.value = (res.data?.member?.socialAccounts ?? []).map(a => a.provider)
  } catch {
    boundProviders.value = []
  }
}

const unlinkProvider = async (id: string, name: string) => {
  if (!confirm(`確定要解除 ${name} 綁定嗎？`)) return
  unlinkingProvider.value = id
  try {
    await sessionFetch(`${apiUrl}/api/member/oauth/${id}`, { method: 'DELETE', headers: getAuthHeader() })
    addToast({ message: `已解除 ${name} 綁定`, type: 'success' })
    await loadBindings()
  } catch (e) {
    const msg = (e as { data?: { error?: string } })?.data?.error
    addToast({ message: msg || '解除綁定失敗', type: 'error' })
  } finally {
    unlinkingProvider.value = null
  }
}

onMounted(loadBindings)

// Form state
const minimum = usePasswordMinimum()
const currentPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')

// UI state
const isLoading = ref(false)
const showCurrentPassword = ref(false)
const showNewPassword = ref(false)
const showConfirmPassword = ref(false)
const error = ref('')
const success = ref(false)
let redirectTimer: ReturnType<typeof setTimeout> | null = null

onBeforeUnmount(() => {
  if (redirectTimer) {
    clearTimeout(redirectTimer)
    redirectTimer = null
  }
})

// Password strength
const passwordStrength = computed(() => {
  const password = newPassword.value
  if (!password) return EMPTY_STRENGTH

  let score = 0

  if (password.length >= minimum.value) score += 1
  if (password.length >= 12) score += 1
  if (HAS_DIGIT.test(password)) score += 1
  if (HAS_LOWER.test(password) && HAS_UPPER.test(password)) score += 1
  if (HAS_SPECIAL.test(password)) score += 1

  if (score <= 1) return STRENGTH_LEVELS[1]
  if (score <= 2) return STRENGTH_LEVELS[2]
  if (score <= 3) return STRENGTH_LEVELS[3]
  return STRENGTH_LEVELS[4]
})

// Validation
const passwordMeetsRequirements = computed(() => {
  return newPassword.value.length >= minimum.value && newPassword.value.length <= 72 &&
    HAS_UPPER.test(newPassword.value) && HAS_LOWER.test(newPassword.value) && HAS_DIGIT.test(newPassword.value)
})

const passwordsMatch = computed(() => {
  return confirmPassword.value === '' || confirmPassword.value === newPassword.value
})

const canSubmit = computed(() => {
  return (
    currentPassword.value.length > 0 &&
    passwordMeetsRequirements.value &&
    confirmPassword.value === newPassword.value &&
    !isLoading.value
  )
})

// Submit handler
const handleSubmit = async () => {
  if (!canSubmit.value) return

  error.value = ''
  isLoading.value = true

  try {
    const result = await changePassword(currentPassword.value, newPassword.value, confirmPassword.value)

    if (result.success) {
      success.value = true
      addToast({ message: '密碼已成功變更', type: 'success' })

      // Reset form
      currentPassword.value = ''
      newPassword.value = ''
      confirmPassword.value = ''

      // Redirect after short delay
      if (redirectTimer) {
        clearTimeout(redirectTimer)
      }
      redirectTimer = setTimeout(() => {
        navigateTo('/profile')
        redirectTimer = null
      }, 2000)
    } else {
      error.value = result.message || '密碼變更失敗，請確認當前密碼是否正確'
    }
  } finally {
    isLoading.value = false
  }
}
</script>

<template>
  <main class="page--mobile">
    <div class="topbar rise">
      <NuxtLink to="/profile" class="icon-btn" aria-label="返回個人資料"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M12 19l-7-7 7-7" /></svg></NuxtLink>
    </div>
    <h1 class="ptitle rise" style="--i: 1">安全設定</h1>
    <p class="psub rise" style="--i: 2">保護您的帳號，管理密碼與快速登入方式。</p>

    <!-- Success State -->
    <section v-if="success" class="card state rise">
      <span class="state__art"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 6-11 11-5-5" /></svg></span>
      <h2>密碼已變更</h2>
      <p>您的密碼已成功更新，即將返回個人資料頁面。</p>
    </section>

    <template v-else>
      <section class="card me rise" style="--i: 3">
        <span class="avatar avatar--md avatar--lavender">{{ (member?.full_name || '會').charAt(0) }}</span>
        <div>
          <b>{{ member?.full_name || '會員' }}</b>
          <span>{{ member?.email || '-' }}</span>
        </div>
      </section>

      <form class="card card--flush rise" style="--i: 4" @submit.prevent="handleSubmit">
        <section class="form-section">
          <h2 class="form-section__title">變更密碼</h2>
          <p class="form-section__desc">為保護您的帳號安全，請定期更換密碼</p>
          <div class="stack">
            <div class="field">
              <label class="field__label" for="current-password">當前密碼</label>
              <div class="lead-in">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
                <input
                  id="current-password"
                  v-model="currentPassword"
                  class="input"
                  :type="showCurrentPassword ? 'text' : 'password'"
                  placeholder="請輸入當前密碼"
                  autocomplete="current-password"
                >
                <button type="button" class="trail" :aria-label="showCurrentPassword ? '隱藏密碼' : '顯示密碼'" @click="showCurrentPassword = !showCurrentPassword">
                  <template v-if="!showCurrentPassword"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg></template>
                  <template v-else><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" /><path d="M1 1l22 22" /></svg></template>
                </button>
              </div>
            </div>
            <div class="field">
              <label class="field__label" for="new-password">新密碼</label>
              <div class="lead-in">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 7a2 2 0 0 1 2 2m4 0a6 6 0 0 1-7.743 5.743L11 17H9v2H7v2H4a1 1 0 0 1-1-1v-2.586a1 1 0 0 1 .293-.707l5.964-5.964A6 6 0 1 1 21 9z" /></svg>
                <input
                  id="new-password"
                  v-model="newPassword"
                  class="input"
                  :type="showNewPassword ? 'text' : 'password'"
                  placeholder="請輸入新密碼"
                  autocomplete="new-password"
                >
                <button type="button" class="trail" :aria-label="showNewPassword ? '隱藏密碼' : '顯示密碼'" @click="showNewPassword = !showNewPassword">
                  <template v-if="!showNewPassword"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg></template>
                  <template v-else><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" /><path d="M1 1l22 22" /></svg></template>
                </button>
              </div>
              <div v-if="newPassword" class="strength" :class="`strength--${passwordStrength.color}`">
                <div class="strength__bars">
                  <i v-for="n in 4" :key="n" :class="{ on: passwordStrength.level >= n }" />
                </div>
                <b>{{ passwordStrength.label }}</b>
              </div>
              <div class="reqs">
                <span class="req" :class="{ met: newPassword.length >= minimum && newPassword.length <= 72 }"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 6-11 11-5-5" /></svg>{{ minimum }}–72 個字元</span>
                <span class="req" :class="{ met: /[0-9]/.test(newPassword) }"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 6-11 11-5-5" /></svg>包含數字</span>
                <span class="req" :class="{ met: HAS_UPPER.test(newPassword) && HAS_LOWER.test(newPassword) }">包含大小寫英文字母</span>
              </div>
            </div>
            <div class="field">
              <label class="field__label" for="confirm-password">確認新密碼</label>
              <div class="lead-in">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 6-11 11-5-5" /></svg>
                <input
                  id="confirm-password"
                  v-model="confirmPassword"
                  class="input"
                  :class="{ 'input--invalid': !passwordsMatch }"
                  :type="showConfirmPassword ? 'text' : 'password'"
                  placeholder="請再次輸入新密碼"
                  autocomplete="new-password"
                >
                <button type="button" class="trail" :aria-label="showConfirmPassword ? '隱藏密碼' : '顯示密碼'" @click="showConfirmPassword = !showConfirmPassword">
                  <template v-if="!showConfirmPassword"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg></template>
                  <template v-else><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" /><path d="M1 1l22 22" /></svg></template>
                </button>
              </div>
              <span v-if="!passwordsMatch" class="field__error">密碼不一致</span>
            </div>
          </div>
        </section>

        <!-- Social account binding -->
        <section v-if="bindableProviders.length" class="form-section" data-testid="social-binding">
          <h2 class="form-section__title">綁定社群帳號</h2>
          <p class="form-section__desc">綁定後即可使用 Google / LINE 快速登入</p>
          <div class="list soc">
            <div v-for="p in bindableProviders" :key="p.id" class="list-row">
              <span class="tile"><svg v-if="p.id === 'google'" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path fill="#4285F4" stroke="none" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" /><path fill="#34A853" stroke="none" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" /><path fill="#FBBC05" stroke="none" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" /><path fill="#EA4335" stroke="none" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" /></svg><svg v-else width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path fill="#06C755" stroke="none" d="M19.365 9.863c.349 0 .63.285.63.631 0 .345-.281.63-.63.63H17.61v1.125h1.755c.349 0 .63.283.63.63 0 .344-.281.629-.63.629h-2.386c-.345 0-.627-.285-.627-.629V8.108c0-.345.282-.63.63-.63h2.386c.346 0 .627.285.627.63 0 .349-.281.63-.63.63H17.61v1.125h1.755zm-3.855 3.016c0 .27-.174.51-.432.596-.064.021-.133.031-.199.031-.211 0-.391-.09-.51-.25l-2.443-3.317v2.94c0 .344-.279.629-.631.629-.346 0-.626-.285-.626-.629V8.108c0-.27.173-.51.43-.595.06-.023.136-.033.194-.033.195 0 .375.104.495.254l2.462 3.33V8.108c0-.345.282-.63.63-.63.345 0 .63.285.63.63v4.771zm-5.741 0c0 .344-.282.629-.631.629-.345 0-.627-.285-.627-.629V8.108c0-.345.282-.63.63-.63.346 0 .628.285.628.63v4.771zm-2.466.629H4.917c-.345 0-.63-.285-.63-.629V8.108c0-.345.285-.63.63-.63.348 0 .63.285.63.63v4.141h1.756c.348 0 .629.283.629.63 0 .344-.282.629-.629.629M24 10.314C24 4.943 18.615.572 12 .572S0 4.943 0 10.314c0 4.811 4.27 8.842 10.035 9.608.391.082.923.258 1.058.59.12.301.079.766.038 1.08l-.164 1.02c-.045.301-.24 1.186 1.049.645 1.291-.539 6.916-4.078 9.436-6.975C23.176 14.393 24 12.458 24 10.314" /></svg></span>
              <span class="list-row__main"><span class="list-row__title">{{ p.name }}</span></span>
              <template v-if="boundProviders.includes(p.id)">
                <span class="badge badge-success badge--dot">已綁定</span>
                <button
                  type="button"
                  class="btn btn-tinted-gray btn-small hit"
                  :disabled="unlinkingProvider === p.id"
                  @click="unlinkProvider(p.id, p.name)"
                >
                  解除
                </button>
              </template>
              <button
                v-else
                type="button"
                class="btn btn-secondary btn-small hit"
                :disabled="!!loadingProvider"
                @click="loginWithProvider(p.id, 'link')"
              >
                {{ loadingProvider === p.id ? '前往授權中…' : '綁定' }}
              </button>
            </div>
          </div>
          <p v-if="socialError" class="field__error">{{ socialError }}</p>
        </section>

        <section class="form-section form-sec--tips">
          <h2 class="form-section__title">安全提示</h2>
          <ul class="tips">
            <li><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>請勿使用與其他網站相同的密碼</li>
            <li><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>避免使用容易被猜到的資訊（如生日、電話）</li>
            <li><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>建議混合使用大小寫字母、數字和符號</li>
            <li><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>如果發現帳號有異常活動，請立即變更密碼</li>
          </ul>
        </section>

        <p v-if="error" class="field__error err-pad" role="alert">{{ error }}</p>

        <div class="form-actions">
          <button type="submit" class="btn btn-primary btn-large" :disabled="!canSubmit">
            <span v-if="!isLoading">變更密碼</span>
            <span v-else class="spin" />
          </button>
        </div>
      </form>
    </template>
  </main>
</template>

<style scoped>
.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 0 4px;
}

.topbar .icon-btn {
  width: 44px;
  height: 44px;
  background: var(--color-bg-primary);
  box-shadow: var(--shadow-sm);
  color: var(--color-text-primary);
}

.ptitle {
  margin: 8px 0 6px;
  font-size: 34px;
  line-height: 1.2;
  font-weight: 700;
  letter-spacing: -0.01em;
}

.psub {
  margin: 0 0 20px;
  font-size: 15px;
  line-height: 1.5;
  color: var(--color-text-secondary);
}

.me {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 16px;
  margin-bottom: 16px;
}

.me b {
  display: block;
  font-size: 17px;
}

.me span:not(.avatar) {
  font-size: 14px;
  color: var(--color-text-secondary);
}

.state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 32px 24px;
  text-align: center;
}

.state h2 {
  font-size: 22px;
  font-weight: 700;
}

.state p {
  margin: 0;
  max-width: 300px;
  font-size: 15px;
  line-height: 1.55;
  color: var(--color-text-secondary);
}

.state__art {
  display: grid;
  place-items: center;
  width: 72px;
  height: 72px;
  margin-bottom: 8px;
  border-radius: 50%;
  background: var(--color-success-light);
  color: var(--color-success-ink);
}


.form-section {
  padding: 20px;
}

.stack {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.lead-in {
  position: relative;
}

.lead-in > svg:first-child {
  position: absolute;
  left: 14px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--color-text-secondary);
  pointer-events: none;
}

.lead-in .input {
  padding-left: 44px;
  padding-right: 44px;
}

.lead-in .trail {
  position: absolute;
  right: 2px;
  top: 0;
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border: 0;
  background: none;
  color: var(--color-text-secondary);
  cursor: pointer;
}

.strength {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 10px;
  --c: var(--color-accent);
}

.strength--weak {
  --c: var(--color-error);
}

.strength--fair {
  --c: var(--color-warning);
}

.strength__bars {
  display: flex;
  flex: 1;
  gap: 4px;
}

.strength__bars i {
  flex: 1;
  height: 5px;
  border-radius: 3px;
  background: var(--color-bg-tertiary);
}

.strength__bars i.on {
  background: var(--c);
}

.strength b {
  min-width: 32px;
  font-size: 13px;
  color: var(--c);
}

.reqs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.req {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border-radius: 99px;
  font-size: 13px;
  font-weight: 500;
  background: var(--color-bg-tertiary);
  color: var(--color-text-secondary);
}

.req.met {
  background: var(--color-success-light);
  color: var(--color-success-ink);
}

.soc {
  --divider-inset: 60px;
  margin: 0 -20px -8px;
  border-radius: 0;
  box-shadow: none;
}

.soc .list-row {
  min-height: 60px;
  padding: 6px 20px;
}

.tile {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 40px;
  height: 40px;
  border-radius: 12px;
  background: var(--color-bg-tertiary);
}

.hit {
  position: relative;
}

.hit::after {
  content: '';
  position: absolute;
  inset: -6px -4px;
}

.tips {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.tips li {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  font-size: 14px;
  line-height: 1.5;
}

.tips svg {
  flex: none;
  margin-top: 3px;
  color: var(--color-accent);
}

.form-sec--tips {
  background: var(--color-bg-tertiary);
}

.form-sec--tips .form-section__title {
  color: var(--color-text-primary);
}

.form-sec--tips .tips li {
  color: var(--color-text-secondary);
}

.err-pad {
  padding: 0 20px 12px;
}

.form-actions .btn {
  flex: 1;
}
@media (min-width: 1024px) {
  .form-actions { bottom: 0; } /* no tab bar on desktop */
}
</style>
