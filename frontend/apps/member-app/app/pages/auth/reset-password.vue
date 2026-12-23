<script setup lang="ts">
import { usePasswordMinimum } from '../../composables/usePasswordMinimum'
/**
 * 重置密碼頁面
 *
 * 從 URL 取得 token，設定新密碼
 */
definePageMeta({
  layout: false,
  middleware: [],
})

const { resetPassword } = useMemberAuth()
const route = useRoute()

const token = ref(route.query.token as string)
// Session replay records the page address, so take the token out before Sentry starts.
// Reloading needs the emailed link again.
onMounted(() => window.history.replaceState(window.history.state, '', route.path))
const minimum = usePasswordMinimum(token)
const password = ref('')
const confirmPassword = ref('')
const showPassword = ref(false)
const showConfirmPassword = ref(false)
const isLoading = ref(false)
const error = ref('')
const success = ref(false)

// 密碼強度檢查
const passwordStrength = computed(() => {
  const pwd = password.value
  if (!pwd) return { level: 0, text: '' }

  let score = 0
  if (pwd.length >= minimum.value) score++
  if (pwd.length >= 12) score++
  if (/\d/.test(pwd)) score++
  if (/[a-z]/.test(pwd) && /[A-Z]/.test(pwd)) score++
  if (/[^a-zA-Z0-9]/.test(pwd)) score++

  if (score <= 1) return { level: 1, text: '弱' }
  if (score <= 2) return { level: 2, text: '普通' }
  if (score <= 3) return { level: 3, text: '良好' }
  return { level: 4, text: '強' }
})

const mismatch = computed(() => !!confirmPassword.value && password.value !== confirmPassword.value)

const handleSubmit = async () => {
  if (isLoading.value) return
  error.value = ''

  // 驗證 token
  if (!token.value) {
    error.value = '無效的重置連結，請重新申請'
    return
  }

  // 驗證密碼
  if (!password.value) {
    error.value = '請輸入新密碼'
    return
  }

  if (password.value.length < minimum.value || password.value.length > 72) {
    error.value = `密碼長度需為 ${minimum.value}–72 個字元`
    return
  }

  if (!/\d/.test(password.value)) {
    error.value = '密碼需要包含至少一個數字'
    return
  }

  if (!/[a-z]/.test(password.value) || !/[A-Z]/.test(password.value)) {
    error.value = '密碼需要包含大小寫英文字母'
    return
  }

  if (password.value !== confirmPassword.value) {
    error.value = '兩次輸入的密碼不一致'
    return
  }

  isLoading.value = true

  try {
    const result = await resetPassword(token.value, password.value, confirmPassword.value)

    if (result.success) {
      success.value = true
    } else {
      error.value = result.message || '重置失敗，請稍後再試'
    }
  } finally {
    isLoading.value = false
  }
}
</script>

<template>
  <main class="page--mobile stage">
    <div class="topbar rise"><span /></div>

    <!-- Token 無效 -->
    <section v-if="!token" class="card state rise">
      <span class="state__art bad">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M12 8v4M12 16h.01" /></svg>
      </span>
      <h1>連結無效</h1>
      <p>此重置連結無效或已過期。</p>
      <NuxtLink to="/auth/forgot-password" class="btn btn-primary btn-large">重新申請</NuxtLink>
    </section>

    <!-- 成功狀態 -->
    <section v-else-if="success" class="card state rise">
      <span class="state__art ok">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 6-11 11-5-5" /></svg>
      </span>
      <h1>密碼已更新</h1>
      <p>您的密碼已成功重置。</p>
      <NuxtLink to="/login" class="btn btn-primary btn-large">前往登入</NuxtLink>
    </section>

    <template v-else>
      <span class="tile art rise" style="--i: 1">
        <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 7a2 2 0 0 1 2 2m4 0a6 6 0 0 1-7.743 5.743L11 17H9v2H7v2H4a1 1 0 0 1-1-1v-2.586a1 1 0 0 1 .293-.707l5.964-5.964A6 6 0 1 1 21 9z" /></svg>
      </span>
      <h1 class="ptitle rise" style="--i: 2">設定新密碼</h1>
      <p class="psub rise" style="--i: 3">請設定您的新密碼，之後即可用它登入。</p>

      <form class="card cardform rise" style="--i: 4" @submit.prevent="handleSubmit">
        <div class="field">
          <label class="field__label" for="password">新密碼</label>
          <div class="lead-in">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
            <input
              id="password"
              v-model="password"
              class="input"
              :type="showPassword ? 'text' : 'password'"
              :placeholder="`${minimum}–72 個字元`"
              autocomplete="new-password"
            >
            <button type="button" class="trail" :aria-label="showPassword ? '隱藏密碼' : '顯示密碼'" @click="showPassword = !showPassword">
              <svg v-if="!showPassword" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg>
              <svg v-else width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" /><path d="m1 1 22 22" /></svg>
            </button>
          </div>

          <!-- 密碼強度 -->
          <div v-if="password" class="strength">
            <div class="strength__bars">
              <i v-for="n in 4" :key="n" :class="{ on: n <= passwordStrength.level }" />
            </div>
            <b>{{ passwordStrength.text }}</b>
          </div>

          <div class="reqs">
            <span class="req" :class="{ met: password.length >= minimum && password.length <= 72 }"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 6-11 11-5-5" /></svg>{{ minimum }}–72 個字元</span>
            <span class="req" :class="{ met: /\d/.test(password) }"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 6-11 11-5-5" /></svg>包含數字</span>
            <span class="req" :class="{ met: /[a-z]/.test(password) && /[A-Z]/.test(password) }">包含大小寫英文字母</span>
          </div>
        </div>

        <div class="field">
          <label class="field__label" for="confirmPassword">確認密碼</label>
          <div class="lead-in">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
            <input
              id="confirmPassword"
              v-model="confirmPassword"
              class="input"
              :class="{ 'input--invalid': mismatch }"
              :type="showConfirmPassword ? 'text' : 'password'"
              placeholder="再次輸入密碼"
              autocomplete="new-password"
              :aria-invalid="mismatch"
            >
            <button type="button" class="trail" :aria-label="showConfirmPassword ? '隱藏密碼' : '顯示密碼'" @click="showConfirmPassword = !showConfirmPassword">
              <svg v-if="!showConfirmPassword" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg>
              <svg v-else width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" /><path d="m1 1 22 22" /></svg>
            </button>
          </div>
          <span v-if="mismatch" class="field__error" role="alert">密碼不一致</span>
        </div>

        <p v-if="error && !mismatch" class="alert alert--error" role="alert">{{ error }}</p>

        <button type="submit" class="btn btn-primary btn-large btn-block" :disabled="isLoading">
          <span v-if="!isLoading">重置密碼</span>
          <span v-else class="loading-spinner" />
        </button>
      </form>
    </template>

    <p class="foot">© 2026 Gym Nexus. All rights reserved.</p>
  </main>
</template>

<style scoped>
.stage { min-height: 100vh; min-height: 100dvh; padding: 8px 20px 32px; background: var(--color-bg-secondary); }
.topbar { display: flex; align-items: center; padding: 14px 0 4px; min-height: 58px; }
.tile {
  width: 64px; height: 64px; border-radius: 20px; margin: 20px 0 4px;
  display: grid; place-items: center;
  background: var(--pastel-lavender); color: var(--pastel-lavender-ink);
}
.ptitle { font-size: 34px; line-height: 1.2; font-weight: 700; letter-spacing: -0.01em; margin: 8px 0 6px; }
.psub { font-size: 15px; color: var(--color-text-secondary); margin: 0 0 20px; line-height: 1.5; }
.cardform { padding: 24px 20px; display: flex; flex-direction: column; gap: 20px; }
.lead-in { position: relative; }
.lead-in > svg:first-child {
  position: absolute; left: 14px; top: 50%; transform: translateY(-50%);
  color: var(--color-text-secondary); pointer-events: none;
}
.lead-in .input { padding-left: 44px; padding-right: 48px; }
.lead-in .trail {
  position: absolute; right: 2px; top: 0; width: 44px; height: 44px;
  display: grid; place-items: center; border: 0; background: none;
  color: var(--color-text-secondary); cursor: pointer;
}
.strength { display: flex; align-items: center; gap: 12px; margin-top: 10px; }
.strength__bars { display: flex; gap: 4px; flex: 1; }
.strength__bars i { height: 5px; flex: 1; border-radius: 3px; background: var(--color-bg-tertiary); transition: background 0.25s ease-out; }
.strength__bars i.on { background: var(--color-accent-fill); }
.strength b { font-size: 13px; min-width: 32px; color: var(--color-accent); }
.reqs { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.req {
  display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 12px;
  border-radius: 99px; font-size: 13px; font-weight: 500;
  background: var(--color-bg-tertiary); color: var(--color-text-secondary);
}
.req svg { display: none; }
.req.met { background: var(--color-success-light); color: var(--color-success-ink); }
.req.met svg { display: block; }

.state { text-align: center; display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 32px 24px 28px; margin-top: 24px; }
.state h1 { font-size: 22px; font-weight: 700; }
.state p { margin: 0; font-size: 15px; color: var(--color-text-secondary); line-height: 1.55; max-width: 300px; }
.state .btn { margin-top: 16px; min-width: 200px; }
.state__art { width: 72px; height: 72px; border-radius: 50%; display: grid; place-items: center; margin-bottom: 8px; }
.ok { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.bad { background: var(--color-error-light); color: var(--color-error-ink); }
.foot { text-align: center; font-size: 12px; color: var(--color-text-secondary); margin: 28px 0 0; }

.loading-spinner {
  width: 20px; height: 20px; border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.4); border-top-color: #fff;
  animation: spin 0.7s linear infinite;
}
@media (prefers-reduced-motion: reduce) { .loading-spinner { animation: none; } }
</style>
