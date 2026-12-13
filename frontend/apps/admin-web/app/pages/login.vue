<script setup lang="ts">
import {
  APP_NAME,
  APP_COPYRIGHT_YEAR,
  STORAGE_KEYS,
  TIMING,
  MESSAGES
} from '~/constants'
import { loadSession } from '~/utils/session-storage'

definePageMeta({
  layout: false
})

const { login, isLoading, isAuthenticated, checkAuth, user } = useAuth()
const homePath = computed(() => user.value?.role === 'super_admin' ? '/admin/tenants' : '/')

const form = reactive({
  email: '',
  password: ''
})
const needsGym = ref(false)
const gymSlug = ref('')
const error = ref('')
const isShaking = ref(false)
const isDark = ref(false)
const mounted = ref(false)

onMounted(async () => {
  mounted.value = true

  // Already signed in: redirect home. After a full page load the in-memory auth state
  // is empty (the auth middleware skips /login), so verify a cached session with the server.
  if (isAuthenticated.value || (loadSession() && await checkAuth())) {
    await navigateTo(homePath.value)
    return
  }

  // Check and apply theme (default to dark)
  const savedTheme = localStorage.getItem(STORAGE_KEYS.THEME)
  if (savedTheme === 'light') {
    isDark.value = false
    document.documentElement.setAttribute('data-theme', 'light')
  } else {
    // Default to dark mode
    isDark.value = true
    document.documentElement.setAttribute('data-theme', 'dark')
  }
})

const toggleTheme = () => {
  isDark.value = !isDark.value
  const theme = isDark.value ? 'dark' : 'light'
  document.documentElement.setAttribute('data-theme', theme)
  localStorage.setItem(STORAGE_KEYS.THEME, theme)
}

const handleSubmit = async () => {
  error.value = ''

  if (!form.email || !form.password) {
    error.value = MESSAGES.AUTH.REQUIRED_FIELDS
    triggerShake()
    return
  }

  try {
    const result = await login(form.email.trim(), form.password.trim(), gymSlug.value || undefined)

    if (result.success) {
      await navigateTo(homePath.value, { replace: true })
    } else {
      if (result.code === 'TENANT_REQUIRED') needsGym.value = true
      error.value = result.error || MESSAGES.AUTH.LOGIN_ERROR
      triggerShake()
    }
  } catch (err) {
    console.error('Login error:', err)
    useToast().error(MESSAGES.AUTH.LOGIN_ERROR)
    error.value = MESSAGES.AUTH.LOGIN_ERROR
    triggerShake()
  }
}

let shakeTimer: ReturnType<typeof setTimeout> | null = null

const triggerShake = () => {
  isShaking.value = true
  if (shakeTimer) clearTimeout(shakeTimer)
  shakeTimer = setTimeout(() => {
    isShaking.value = false
    shakeTimer = null
  }, TIMING.SHAKE_DURATION)
}

onBeforeUnmount(() => {
  if (shakeTimer) {
    clearTimeout(shakeTimer)
    shakeTimer = null
  }
})
</script>

<template>
  <div class="lg">
    <section class="ink">
      <div class="ink__brand">
        <svg width="36" height="36" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <rect width="48" height="48" rx="12" fill="url(#logo-gradient)" />
          <path d="M14 24h6v-8h8v8h6v4h-6v8h-8v-8h-6v-4z" fill="white" />
          <defs>
            <linearGradient id="logo-gradient" x1="0" y1="0" x2="48" y2="48">
              <stop stop-color="#007aff" />
              <stop offset="1" stop-color="#00c7be" />
            </linearGradient>
          </defs>
        </svg>
        {{ APP_NAME }}
      </div>
      <svg class="rings" viewBox="0 0 640 640" aria-hidden="true">
        <defs>
          <linearGradient id="arcg" x1="0" y1="0" x2="1" y2="1">
            <stop stop-color="#64d2ff" />
            <stop offset="1" stop-color="#30d158" />
          </linearGradient>
        </defs>
        <circle cx="320" cy="320" r="300" /><circle cx="320" cy="320" r="236" /><circle cx="320" cy="320" r="172" /><circle cx="320" cy="320" r="108" />
        <circle class="arc" cx="320" cy="320" r="236" />
      </svg>
      <div class="ink__copy rise">
        <p class="ink__eyebrow">GYM MANAGEMENT SUITE</p>
        <h2 class="ink__title">整間健身房，<br><em>一個後台。</em></h2>
        <p class="ink__lead">會員、合約、課程、人資與營運報表，在同一處完成。</p>
        <div class="ink__chips"><span>會員</span><span>合約</span><span>課程</span><span>人資</span><span>報表</span></div>
      </div>
      <p class="ink__foot">© {{ APP_COPYRIGHT_YEAR }} {{ APP_NAME }}. All rights reserved.</p>
    </section>

    <section class="pane">
      <ClientOnly>
        <div class="pane__top">
          <button class="icon-btn theme-toggle" :aria-label="MESSAGES.A11Y.TOGGLE_THEME" @click="toggleTheme">
            <svg v-if="isDark" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="4" /><path d="M12 2v2" /><path d="M12 20v2" /><path d="m4.93 4.93 1.41 1.41" /><path d="m17.66 17.66 1.41 1.41" /><path d="M2 12h2" /><path d="M20 12h2" /><path d="m6.34 17.66-1.41 1.41" /><path d="m19.07 4.93-1.41 1.41" />
            </svg>
            <svg v-else xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
            </svg>
          </button>
        </div>
      </ClientOnly>

      <div class="login-card" :class="{ 'shake': isShaking }">
        <form class="form rise" style="--i: 2" @submit.prevent="handleSubmit">
          <p class="eyebrow">管理後台</p>
          <h1>歡迎回來</h1>
          <p class="form__sub">{{ MESSAGES.AUTH.LOGIN_SUBTITLE }}</p>

          <Transition name="fade-scale">
            <div v-if="error" class="error-banner" role="alert">
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" /><path d="m15 9-6 6" /><path d="m9 9 6 6" />
              </svg>
              <span>{{ error }}</span>
            </div>
          </Transition>

          <div v-if="needsGym" class="field">
            <label class="field__label" for="gym-slug">場館代號（平台管理員請填 @platform）</label>
            <input id="gym-slug" v-model.trim="gymSlug" class="input" required maxlength="100" autocomplete="organization">
          </div>
          <div class="field">
            <label class="field__label" for="email">{{ MESSAGES.FORM.EMAIL }}</label>
            <input
              id="email"
              v-model="form.email"
              type="email"
              autocomplete="email"
              class="input"
              :placeholder="MESSAGES.FORM.EMAIL_PLACEHOLDER"
            />
          </div>

          <div class="field">
            <label class="field__label" for="password">{{ MESSAGES.FORM.PASSWORD }}</label>
            <input
              id="password"
              v-model="form.password"
              type="password"
              autocomplete="current-password"
              class="input"
              :placeholder="MESSAGES.FORM.PASSWORD_PLACEHOLDER"
            />
          </div>

          <button type="submit" class="btn btn-primary btn-large btn-block" :disabled="isLoading">
            <span v-show="isLoading" class="loading-spinner"></span>
            <span>{{ isLoading ? MESSAGES.AUTH.LOGGING_IN : MESSAGES.AUTH.LOGIN }}</span>
          </button>
        </form>
      </div>
    </section>
  </div>
</template>

<style scoped>
.lg { display: grid; grid-template-columns: minmax(0, 1.12fr) minmax(0, 1fr); min-height: 100vh; min-height: 100dvh; padding: 14px; gap: 14px; background: var(--color-bg-secondary); }
.ink { position: relative; overflow: hidden; display: flex; flex-direction: column; justify-content: space-between; padding: 44px 56px; border-radius: 36px; color: #f5f5f7;
  background: radial-gradient(70% 60% at 100% 0%, rgba(10, 132, 255, 0.42) 0%, rgba(10, 132, 255, 0) 62%), radial-gradient(60% 55% at 0% 100%, rgba(48, 209, 88, 0.2) 0%, rgba(48, 209, 88, 0) 66%), radial-gradient(40% 40% at 60% 60%, rgba(175, 82, 222, 0.16), transparent 70%), #101012;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.06), 0 24px 56px rgba(0, 0, 0, 0.1); }
.ink__brand { position: relative; z-index: 2; display: flex; align-items: center; gap: 12px; font-size: 18px; font-weight: 700; }
.ink__copy { position: relative; z-index: 2; max-width: 620px; }
.ink__eyebrow { font-size: 12px; font-weight: 600; letter-spacing: 0.14em; color: rgba(245, 245, 247, 0.62); margin-bottom: 22px; }
.ink__title { font-family: var(--font-display); font-size: clamp(52px, 5.6vw, 84px); line-height: 1.08; font-weight: 700; letter-spacing: -0.01em; color: #fff; }
.ink__title em { font-style: normal; background: linear-gradient(100deg, #64d2ff 0%, #0a84ff 45%, #30d158 100%); -webkit-background-clip: text; background-clip: text; color: transparent; }
.ink__lead { margin-top: 26px; max-width: 440px; font-size: 18px; line-height: 1.65; color: rgba(245, 245, 247, 0.72); }
.ink__chips { margin-top: 30px; display: flex; flex-wrap: wrap; gap: 8px; }
.ink__chips span { height: 34px; display: inline-flex; align-items: center; padding: 0 16px; border-radius: var(--radius-full); font-size: 13px; font-weight: 500; color: rgba(255, 255, 255, 0.86); background: rgba(255, 255, 255, 0.08); box-shadow: inset 0 0 0 0.5px rgba(255, 255, 255, 0.16); backdrop-filter: blur(12px); }
.ink__foot { position: relative; z-index: 2; font-size: 12px; color: rgba(245, 245, 247, 0.5); }
.rings { position: absolute; right: -90px; bottom: -110px; width: 640px; height: 640px; z-index: 1; opacity: 0.95; }
.rings circle { fill: none; stroke: rgba(255, 255, 255, 0.08); stroke-width: 1; }
.rings .arc { stroke: url(#arcg); stroke-width: 6; stroke-linecap: round; stroke-dasharray: 1200; stroke-dashoffset: 360; animation: draw 1.6s var(--ease-out) both 0.3s; transform-origin: center; transform: rotate(-90deg); }
@keyframes draw { from { stroke-dashoffset: 1200; } }
.pane { position: relative; display: flex; flex-direction: column; justify-content: center; align-items: center; padding: 48px; }
.pane__top { position: absolute; top: 22px; right: 22px; }
.login-card { width: 100%; max-width: 392px; }
.login-card.shake { animation: shake 0.5s var(--ease-out); }
@keyframes shake {
  0%, 100% { transform: translateX(0); }
  10%, 30%, 50%, 70%, 90% { transform: translateX(-4px); }
  20%, 40%, 60%, 80% { transform: translateX(4px); }
}
.form h1 { font-size: 34px; line-height: 1.2; font-weight: 700; letter-spacing: -0.01em; margin: 8px 0 6px; }
.form__sub { color: var(--color-text-secondary); font-size: 16px; margin: 0 0 32px; }
.form .field + .field { margin-top: 20px; }
.form .input { height: 52px; font-size: 16px; border-radius: 14px; }
.form .btn { margin-top: 28px; }
.error-banner { display: flex; align-items: center; gap: var(--space-sm); padding: var(--space-md); margin-bottom: 20px; background: var(--color-error-light); border-radius: var(--radius-md); color: var(--color-error-ink); font-size: 15px; }
.fade-scale-enter-active, .fade-scale-leave-active { transition: opacity var(--duration-normal) var(--ease-out), transform var(--duration-normal) var(--ease-out); }
.fade-scale-enter-from, .fade-scale-leave-to { opacity: 0; transform: scale(0.97); }
.loading-spinner { width: 18px; height: 18px; border: 2px solid rgba(255, 255, 255, 0.4); border-top-color: #fff; border-radius: 50%; animation: spin 0.7s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (max-width: 900px) {
  .lg { grid-template-columns: 1fr; }
  .ink { display: none; }
}
</style>
