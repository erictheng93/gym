<template>
  <div class="login">
    <div class="login__top">
      <button class="icon-btn icon-btn--lg" :aria-label="isDark ? '切換淺色模式' : '切換深色模式'" @click="toggleDark">
        <svg v-if="isDark" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="4" /><path d="M12 2v2" /><path d="M12 20v2" /><path d="m4.93 4.93 1.41 1.41" /><path d="m17.66 17.66 1.41 1.41" /><path d="M2 12h2" /><path d="M20 12h2" /><path d="m6.34 17.66-1.41 1.41" /><path d="m19.07 4.93-1.41 1.41" />
        </svg>
        <svg v-else xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
        </svg>
      </button>
    </div>

    <header class="login__brand rise" style="--i: 1">
      <!-- Desktop only: the same rings as the admin login -->
      <svg class="rings-desk" viewBox="0 0 640 640" aria-hidden="true">
        <defs>
          <linearGradient id="login-arc" x1="0" y1="0" x2="1" y2="1">
            <stop stop-color="#64d2ff" />
            <stop offset="1" stop-color="#30d158" />
          </linearGradient>
        </defs>
        <circle cx="320" cy="320" r="300" /><circle cx="320" cy="320" r="236" /><circle cx="320" cy="320" r="172" /><circle cx="320" cy="320" r="108" />
        <circle class="arc" cx="320" cy="320" r="236" />
      </svg>
      <span class="mark">
        <svg width="56" height="56" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M16 15v18M32 15v18M11 19v10M37 19v10M16 24h16" stroke="#fff" stroke-width="3.6" stroke-linecap="round" />
        </svg>
      </span>
      <p class="eyebrow">教練端 COACH</p>
      <h1 class="large-title">歡迎回來</h1>
      <p class="text-secondary">請登入您的教練帳號以管理課程</p>
    </header>

    <form class="login__form rise" :class="{ shake: isShaking }" style="--i: 2" @submit.prevent="handleLogin">
      <div v-if="needsGym" class="field">
        <label class="field__label" for="gym-slug">場館代號</label>
        <input id="gym-slug" v-model.trim="gymSlug" class="input" required maxlength="100" autocomplete="organization">
      </div>
      <div class="field">
        <label class="field__label" for="identifier">帳號</label>
        <div class="iw">
          <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
            <circle cx="12" cy="7" r="4" />
          </svg>
          <input
            id="identifier"
            v-model="identifier"
            class="input"
            type="text"
            required
            placeholder="員工編號或電子郵件"
            autocomplete="username"
          />
        </div>
      </div>

      <div class="field">
        <label class="field__label" for="password">密碼</label>
        <div class="iw">
          <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
            <path d="M7 11V7a5 5 0 0 1 10 0v4" />
          </svg>
          <input
            id="password"
            v-model="password"
            class="input"
            :type="showPassword ? 'text' : 'password'"
            required
            placeholder="請輸入您的密碼"
            autocomplete="current-password"
          />
          <button
            type="button"
            class="eye"
            :aria-label="showPassword ? '隱藏密碼' : '顯示密碼'"
            @click="showPassword = !showPassword"
          >
            <svg v-if="showPassword" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
              <line x1="1" y1="1" x2="23" y2="23" />
            </svg>
            <svg v-else xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </button>
        </div>
      </div>

      <details class="recovery">
        <summary>忘記密碼？</summary>
        <p>請向所屬場館的管理員提供員工編號，由管理員重設密碼。</p>
      </details>

      <div v-if="error" class="alert alert--error" role="alert">
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10" />
          <line x1="12" y1="8" x2="12" y2="12" />
          <line x1="12" y1="16" x2="12.01" y2="16" />
        </svg>
        <span>{{ error }}</span>
      </div>

      <button
        type="submit"
        class="btn btn-primary btn-large btn-block submit"
        :disabled="isLoading || !identifier || !password"
      >
        <span v-if="isLoading" class="spin"></span>
        <span>{{ isLoading ? '驗證中...' : '登入系統' }}</span>
      </button>
    </form>

    <footer class="login__foot rise" style="--i: 3">
      <p>遇到問題？<a href="#">聯繫系統管理員</a></p>
      <small>© {{ new Date().getFullYear() }} GymNexus. All rights reserved.</small>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { useCoachTheme } from '~/composables/useCoachTheme'

definePageMeta({
  layout: false,
})

const router = useRouter()
const { login, isLoading, isAuthenticated } = useCoachAuth()
const { isDark, initTheme, toggleDark } = useCoachTheme()

const identifier = ref('')
const password = ref('')
const showPassword = ref(false)
const needsGym = ref(false)
const gymSlug = ref('')
const error = ref('')
const isShaking = ref(false)

// Redirect if already authenticated
onMounted(async () => {
  initTheme()
  if (isAuthenticated.value) {
    await router.push('/')
  }
})

let shakeTimer: ReturnType<typeof setTimeout> | null = null

const triggerShake = () => {
  isShaking.value = true
  if (shakeTimer) clearTimeout(shakeTimer)
  shakeTimer = setTimeout(() => {
    isShaking.value = false
    shakeTimer = null
  }, 500)
}

onBeforeUnmount(() => {
  if (shakeTimer) {
    clearTimeout(shakeTimer)
    shakeTimer = null
  }
})

const handleLogin = async () => {
  error.value = ''

  const result = await login(identifier.value.trim(), password.value.trim(), gymSlug.value || undefined)

  if (result.success) {
    await router.push('/')
  } else {
    if (result.code === 'TENANT_REQUIRED') needsGym.value = true
    error.value = result.message || '登入失敗，請檢查帳號密碼'
    triggerShake()
  }
}
</script>

<style scoped>
.login {
  min-height: 100vh;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  padding: 0 var(--page-gutter) 28px;
  background:
    radial-gradient(70% 40% at 85% 0%, color-mix(in srgb, var(--color-accent) 10%, transparent), transparent 70%),
    var(--color-bg-secondary);
}
.shake { animation: shake 0.4s ease-out; }
.login__top { display: flex; justify-content: flex-end; padding-top: 16px; }
.icon-btn--lg { width: 44px; height: 44px; }
.login__brand { margin-top: 36px; display: flex; flex-direction: column; gap: 12px; }
.mark {
  width: 64px;
  height: 64px;
  border-radius: 20px;
  display: grid;
  place-items: center;
  background: linear-gradient(135deg, var(--color-accent), var(--color-accent-hover));
  box-shadow: var(--shadow-accent);
}
.login__form { margin-top: 32px; display: flex; flex-direction: column; gap: 20px; }
.login__form .input { height: 56px; padding-left: 48px; font-size: 16px; }
.iw { position: relative; }
.iw > svg {
  position: absolute;
  left: 16px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--color-text-secondary);
  pointer-events: none;
}
.eye {
  position: absolute;
  right: 6px;
  top: 6px;
  width: 44px;
  height: 44px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  display: grid;
  place-items: center;
  color: var(--color-text-secondary);
}
.recovery { font-size: 14px; }
.recovery summary { cursor: pointer; color: var(--color-accent); }
.submit { height: 56px; margin-top: 4px; gap: 10px; }
.login__foot {
  margin-top: auto;
  padding-top: 32px;
  text-align: center;
  font-size: 14px;
  color: var(--color-text-secondary);
}
.login__foot a { color: var(--color-accent); font-weight: 500; text-decoration: none; }
.login__foot small { display: block; margin-top: 10px; font-size: 12px; color: var(--color-text-secondary); }
.rings-desk { display: none; }

/* Desktop: same split layout as the admin login (ink panel left, form right) */
@media (min-width: 900px) {
  .login { position: relative; display: grid; grid-template-columns: minmax(0, 1.12fr) minmax(0, 1fr); grid-template-rows: 1fr auto; padding: 14px; gap: 0 14px; background: var(--color-bg-secondary); }
  .login__top { position: absolute; top: 22px; right: 22px; padding: 0; }
  .login__brand { grid-row: 1 / -1; justify-content: center; margin: 0; padding: 44px 56px; border-radius: 36px; color: #f5f5f7;
    background: radial-gradient(70% 60% at 100% 0%, rgba(10, 132, 255, 0.42) 0%, rgba(10, 132, 255, 0) 62%), radial-gradient(60% 55% at 0% 100%, rgba(48, 209, 88, 0.2) 0%, rgba(48, 209, 88, 0) 66%), radial-gradient(40% 40% at 60% 60%, rgba(175, 82, 222, 0.16), transparent 70%), #101012;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.06), 0 24px 56px rgba(0, 0, 0, 0.1); }
  .rings-desk { display: block; position: absolute; right: -90px; bottom: -110px; width: 640px; height: 640px; pointer-events: none; }
  .rings-desk circle { fill: none; stroke: rgba(255, 255, 255, 0.08); stroke-width: 1; }
  .rings-desk .arc { stroke: url(#login-arc); stroke-width: 6; stroke-linecap: round; stroke-dasharray: 1200; stroke-dashoffset: 360; transform-origin: center; transform: rotate(-90deg); }
  .login__brand { position: relative; overflow: hidden; }
  .login__brand > :not(svg) { position: relative; z-index: 1; }
  .login__brand .large-title { font-size: clamp(52px, 5.6vw, 84px); color: #fff; margin-top: 8px; }
  .login__brand .eyebrow { color: rgba(245, 245, 247, 0.62); margin-top: 16px; }
  .login__brand .text-secondary { font-size: 18px; color: rgba(245, 245, 247, 0.72); }
  .login__form { grid-column: 2; grid-row: 1; align-self: center; justify-self: center; width: 100%; max-width: 392px; margin: 0; }
  .login__foot { grid-column: 2; grid-row: 2; margin: 0; padding: 0 0 22px; }
}
</style>
