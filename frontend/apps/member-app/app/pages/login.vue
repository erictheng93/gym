<script lang="ts">
const socialIcons: Record<string, string> = {
  line: `<path d="M19.365 9.863c.349 0 .63.285.63.631 0 .345-.281.63-.63.63H17.61v1.125h1.755c.349 0 .63.283.63.63 0 .344-.281.629-.63.629h-2.386c-.345 0-.627-.285-.627-.629V8.108c0-.345.282-.63.63-.63h2.386c.346 0 .627.285.627.63 0 .349-.281.63-.63.63H17.61v1.125h1.755zm-3.855 3.016c0 .27-.174.51-.432.596-.064.021-.133.031-.199.031-.211 0-.391-.09-.51-.25l-2.443-3.317v2.94c0 .344-.279.629-.631.629-.346 0-.626-.285-.626-.629V8.108c0-.27.173-.51.43-.595.06-.023.136-.033.194-.033.195 0 .375.104.495.254l2.462 3.33V8.108c0-.345.282-.63.63-.63.345 0 .63.285.63.63v4.771zm-5.741 0c0 .344-.282.629-.631.629-.345 0-.627-.285-.627-.629V8.108c0-.345.282-.63.63-.63.346 0 .628.285.628.63v4.771zm-2.466.629H4.917c-.345 0-.63-.285-.63-.629V8.108c0-.345.285-.63.63-.63.348 0 .63.285.63.63v4.141h1.756c.348 0 .629.283.629.63 0 .344-.282.629-.629.629M24 10.314C24 4.943 18.615.572 12 .572S0 4.943 0 10.314c0 4.811 4.27 8.842 10.035 9.608.391.082.923.258 1.058.59.12.301.079.766.038 1.08l-.164 1.02c-.045.301-.24 1.186 1.049.645 1.291-.539 6.916-4.078 9.436-6.975C23.176 14.393 24 12.458 24 10.314"/>`,
  google: `<path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>`,
  apple: `<path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M13 3.5c.73-.83 1.94-1.46 2.94-1.5.13 1.17-.34 2.35-1.04 3.19-.69.85-1.83 1.51-2.95 1.42-.15-1.15.41-2.35 1.05-3.11z"/>`,
}
</script>

<script setup lang="ts">
/**
 * 會員登入頁面
 * 支援：Email/密碼登入、手機 OTP 登入、社群登入 (LINE, Google, Apple)
 */
import { pendingPtInvite } from '../utils/ptInvite'
import { loginSchema, otpRequestSchema, otpVerifySchema } from '../schemas/auth.schema'
import { useFormValidation } from '../composables/useFormValidation'

definePageMeta({
  layout: false
})

const { sendOtp: sendOtpApi, verifyOtp, login, isLoading, otpLoading } = useMemberAuth()
const { fetchEnabledProviders, availableProviders, loadingProvider, loginWithProvider } = useSocialAuth()
const inviteId = ref<string>()
onMounted(() => { inviteId.value = pendingPtInvite() })
onMounted(fetchEnabledProviders)

// Form validation
const emailForm = useFormValidation(loginSchema)
const phoneForm = useFormValidation(otpRequestSchema)
const otpForm = useFormValidation(otpVerifySchema)

// 登入方式切換
type LoginMethod = 'email' | 'phone'
// ?method=phone 直接開啟手機驗證碼登入 (社群帳號未綁定時的導引)
const loginMethod = ref<LoginMethod>(useRoute().query.method === 'phone' ? 'phone' : 'email')

// Email 登入
const email = ref('')
const password = ref('')
const showPassword = ref(false)
const emailLoading = ref(false)

// Phone OTP 登入
const phone = ref('')
const otp = ref('')
const otpStep = ref<'phone' | 'otp'>('phone')
const otpSent = ref(false)
const countdown = ref(0)
const devOtp = ref('')

const inOtpStep = computed(() => loginMethod.value === 'phone' && otpStep.value === 'otp')

let countdownTimer: ReturnType<typeof setInterval> | null = null

const needsGym = ref(false)
const gymSlug = ref('')
const error = ref('')
const accountLocked = ref(false)

// Email 登入處理
const handleEmailLogin = async () => {
  accountLocked.value = false
  const result = emailForm.validate({ email: email.value.trim(), password: password.value })

  if (!result.success) {
    // Show first validation error
    const firstError = Object.values(emailForm.errors.value)[0]
    error.value = firstError || '請檢查輸入資料'
    return
  }

  error.value = ''
  emailLoading.value = true

  try {
    const loginResult = await login(result.data.email as string, result.data.password as string, gymSlug.value || undefined)

    if (loginResult.success) {
      await navigateTo('/')
    } else {
      if (loginResult.code === 'TENANT_REQUIRED') needsGym.value = true
      accountLocked.value = loginResult.code === 'ACCOUNT_LOCKED'
      error.value = accountLocked.value
        ? (loginResult.message.includes('鎖定') ? loginResult.message : '帳號暫時鎖定，請稍後再試')
        : (loginResult.message || '登入失敗，請檢查帳號密碼')
    }
  } catch {
    error.value = '登入發生錯誤，請稍後再試'
  } finally {
    emailLoading.value = false
  }
}

// Phone OTP 發送
const sendOtp = async () => {
  const result = phoneForm.validate({ phone: phone.value.trim() })

  if (!result.success) {
    const firstError = Object.values(phoneForm.errors.value)[0]
    error.value = firstError || '請輸入有效的手機號碼'
    return
  }

  error.value = ''
  const sendResult = await sendOtpApi(result.data.phone as string)

  if (sendResult.success) {
    otpSent.value = true
    otpStep.value = 'otp'

    if (sendResult.otp) {
      devOtp.value = sendResult.otp
    }

    if (countdownTimer) {
      clearInterval(countdownTimer)
      countdownTimer = null
    }
    countdown.value = 60
    countdownTimer = setInterval(() => {
      countdown.value--
      if (countdown.value <= 0 && countdownTimer) {
        clearInterval(countdownTimer)
        countdownTimer = null
      }
    }, 1000)
  } else {
    error.value = sendResult.message || '發送驗證碼失敗'
  }
}

// Phone OTP 驗證
const handleOtpLogin = async () => {
  const result = otpForm.validate({ phone: phone.value.trim(), code: otp.value.trim() })

  if (!result.success) {
    const firstError = Object.values(otpForm.errors.value)[0]
    error.value = firstError || '請輸入驗證碼'
    return
  }

  error.value = ''
  const verifyResult = await verifyOtp(result.data.phone as string, result.data.code as string)

  if (verifyResult.success) {
    await navigateTo('/')
  } else {
    error.value = verifyResult.message || '驗證碼錯誤'
  }
}

// 返回手機輸入
const goBackToPhone = () => {
  otpStep.value = 'phone'
  otp.value = ''
  error.value = ''
}

// 切換登入方式時清除錯誤
watch(loginMethod, () => {
  accountLocked.value = false
  error.value = ''
  emailForm.clearErrors()
  phoneForm.clearErrors()
  otpForm.clearErrors()
})

// 社群登入
const handleSocialLogin = (providerId: string) => {
  loginWithProvider(providerId)
}
onUnmounted(() => {
  if (countdownTimer) {
    clearInterval(countdownTimer)
  }
})
</script>

<template>
  <main class="page--stage">
    <ClientOnly>
      <ThemeToggle class="theme-toggle" />
    </ClientOnly>
    <!-- 品牌 hero -->
    <section class="card--ink brand rise">
      <svg class="rings" viewBox="0 0 320 320" aria-hidden="true">
        <circle cx="160" cy="160" r="150" />
        <circle cx="160" cy="160" r="112" />
        <circle cx="160" cy="160" r="74" />
        <circle v-if="!inOtpStep" class="arc" cx="160" cy="160" r="112" />
      </svg>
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
      <template v-if="!inOtpStep">
        <div class="mark">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M6.5 6.5v11M17.5 6.5v11M3 9v6M21 9v6M6.5 12h11" />
          </svg>
        </div>
        <h1 class="wordmark">Gym Nexus</h1>
        <p>會員登入</p>
        <p class="brand__lead">入場、預約、合約與健身紀錄，一支手機完成。</p>
      </template>
      <template v-else>
        <button type="button" class="icon-btn back-icon" aria-label="返回" @click="goBackToPhone">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M19 12H5M12 19l-7-7 7-7" />
          </svg>
        </button>
        <h1 class="otp-title">輸入驗證碼</h1>
        <p>驗證碼已發送至 <span class="num phone-num">{{ phone }}</span></p>
      </template>
    </section>

    <section class="card sheet-card rise" style="--i: 2">
      <PtInviteLink v-if="inviteId" :group-id="inviteId" />
      <div class="segmented sb" role="group" aria-label="登入方式">
        <button type="button" :aria-pressed="loginMethod === 'email'" @click="loginMethod = 'email'">電子郵件</button>
        <button type="button" :aria-pressed="loginMethod === 'phone'" @click="loginMethod = 'phone'">手機驗證</button>
      </div>

      <Transition name="fade-slide" mode="out-in">
        <!-- Email 登入表單 -->
        <form v-if="loginMethod === 'email'" key="email" class="form" @submit.prevent="handleEmailLogin">
          <div v-if="needsGym" class="field">
            <label class="field__label" for="gym-slug">場館代號</label>
            <input id="gym-slug" v-model.trim="gymSlug" class="input" required maxlength="100" autocomplete="organization">
          </div>
          <div class="field">
            <label class="field__label" for="email">帳號（Email 或手機號碼）</label>
            <div class="lead-in">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                <circle cx="12" cy="7" r="4" />
              </svg>
              <input
                id="email"
                v-model="email"
                class="input"
                type="text"
                placeholder="Email 或手機號碼 (例如 0911-111-111)"
                autocomplete="username"
              />
            </div>
          </div>

          <div class="field">
            <label class="field__label" for="password">密碼</label>
            <div class="lead-in">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="11" width="18" height="11" rx="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
              <input
                id="password"
                v-model="password"
                class="input"
                :type="showPassword ? 'text' : 'password'"
                placeholder="••••••••"
                autocomplete="current-password"
              />
              <button
                type="button"
                class="trail"
                :aria-label="showPassword ? '隱藏密碼' : '顯示密碼'"
                @click="showPassword = !showPassword"
              >
                <svg v-if="!showPassword" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
                <svg v-else width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                  <path d="m1 1 22 22" />
                </svg>
              </button>
            </div>
          </div>

          <div class="row-end">
            <NuxtLink to="/auth/forgot-password">忘記密碼？</NuxtLink>
          </div>

          <p v-if="error" class="alert alert--error error-message" role="alert">{{ error }}</p>

          <button v-if="accountLocked" type="button" class="btn" @click="loginMethod = 'phone'">改用手機驗證碼登入</button>

          <button type="submit" class="btn btn-primary btn-large btn-block" :disabled="emailLoading">
            <span v-if="!emailLoading">登入</span>
            <span v-else class="loading-spinner"></span>
          </button>
        </form>

        <!-- Phone OTP 表單 -->
        <form
          v-else
          key="phone"
          class="form"
          @submit.prevent="otpStep === 'phone' ? sendOtp() : handleOtpLogin()"
        >
          <template v-if="otpStep === 'phone'">
            <div class="field">
              <label class="field__label" for="phone">手機號碼</label>
              <div class="lead-in">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="5" y="2" width="14" height="20" rx="2" />
                  <path d="M12 18h.01" />
                </svg>
                <input
                  id="phone"
                  v-model="phone"
                  class="input"
                  type="tel"
                  placeholder="0912 345 678"
                  inputmode="tel"
                  autocomplete="tel"
                />
              </div>
            </div>

            <p v-if="error" class="alert alert--error error-message" role="alert">{{ error }}</p>

            <button type="submit" class="btn btn-primary btn-large btn-block" :disabled="otpLoading">
              <span v-if="!otpLoading">發送驗證碼</span>
              <span v-else class="loading-spinner"></span>
            </button>
          </template>

          <template v-else>
            <div class="field">
              <label class="field__label" for="otp">驗證碼</label>
              <div class="otp">
                <span
                  v-for="i in 6"
                  :key="i"
                  aria-hidden="true"
                  :class="{ cur: otp.length === i - 1 }"
                >{{ otp[i - 1] ?? '' }}</span>
                <input
                  id="otp"
                  v-model="otp"
                  class="otp__input"
                  type="text"
                  inputmode="numeric"
                  pattern="[0-9]*"
                  maxlength="6"
                  autocomplete="one-time-code"
                />
              </div>
            </div>

            <p v-if="devOtp" class="alert alert--info">
              <b>測試驗證碼</b>&nbsp;&nbsp;<span class="num">{{ devOtp }}</span>
            </p>

            <p v-if="error" class="alert alert--error error-message" role="alert">{{ error }}</p>

            <button type="submit" class="btn btn-primary btn-large btn-block" :disabled="isLoading">
              <span v-if="!isLoading">驗證並登入</span>
              <span v-else class="loading-spinner"></span>
            </button>

            <div class="resend">
              <button v-if="countdown <= 0" type="button" class="btn btn-tinted-gray" :disabled="otpLoading" @click="sendOtp">
                {{ otpLoading ? '發送中…' : '重新發送驗證碼' }}
              </button>
              <template v-else>
                <span class="timer">
                  <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
                    <circle cx="16" cy="16" r="13" fill="none" stroke="var(--color-bg-tertiary)" stroke-width="3" />
                    <circle
                      cx="16" cy="16" r="13" fill="none" stroke="var(--color-accent)" stroke-width="3"
                      stroke-linecap="round" stroke-dasharray="81.7"
                      :stroke-dashoffset="81.7 * (1 - countdown / 60)"
                    />
                  </svg>
                  <b>{{ countdown }}</b>
                </span>
                秒後可重新發送驗證碼
              </template>
            </div>
          </template>
        </form>
      </Transition>

      <div v-if="availableProviders.length" class="or">或使用以下方式登入</div>

      <div v-if="availableProviders.length" class="social">
        <button
          v-for="provider in availableProviders"
          :key="provider.id"
          type="button"
          :class="`social-btn-${provider.id}`"
          :disabled="loadingProvider !== null"
          @click="handleSocialLogin(provider.id)"
        >
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            :fill="provider.id === 'google' ? 'none' : 'currentColor'"
            aria-hidden="true"
            v-html="socialIcons[provider.id as keyof typeof socialIcons]"
          />
          {{ provider.name }}
        </button>
      </div>

      <p class="signup">還沒有帳號？<a href="#">聯繫客服開通</a></p>
    </section>

    <p class="foot">© 2026 Gym Nexus. All rights reserved.</p>
  </main>
</template>

<style scoped>
.page--stage {
  position: relative;
  min-height: 100vh;
  min-height: 100dvh;
  padding-bottom: 28px;
  background: var(--color-bg-secondary);
}
.brand {
  position: relative;
  overflow: hidden;
  border-radius: 0 0 40px 40px;
  padding: 76px 28px 84px;
}
.rings {
  position: absolute;
  right: -110px;
  top: -110px;
  width: 320px;
  height: 320px;
  color: #fff;
  pointer-events: none;
}
.rings circle { fill: none; stroke: currentColor; stroke-opacity: 0.09; }
.rings .arc {
  stroke: var(--color-accent);
  stroke-opacity: 0.9;
  stroke-width: 3;
  stroke-linecap: round;
  stroke-dasharray: 90 400;
  transform-origin: 160px 160px;
  animation: spin 14s linear infinite;
}
.mark {
  position: relative;
  width: 56px;
  height: 56px;
  border-radius: 18px;
  display: grid;
  place-items: center;
  color: #fff;
  background: linear-gradient(160deg, #2f93ff, #0062cc);
  box-shadow: 0 8px 24px rgba(10, 132, 255, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.3);
}
.wordmark {
  position: relative;
  color: #fff;
  font-family: var(--font-display);
  font-size: 46px;
  line-height: 1;
  font-weight: 700;
  letter-spacing: -0.035em;
  margin: 22px 0 10px;
}
.otp-title { position: relative; color: #fff; font-size: 30px; line-height: 1.2; margin: 18px 0 6px; }
.brand p { position: relative; margin: 0; font-size: 17px; color: rgba(245, 245, 247, 0.72); }
.phone-num { color: #fff; font-weight: 600; }
.brand__lead { display: none; }
/* Sits on the dark brand panel on phones, on the page background on desktop */
.theme-toggle { position: absolute; z-index: 3; top: calc(16px + env(safe-area-inset-top)); right: 16px; width: 44px; height: 44px; background: rgba(255, 255, 255, 0.14); color: #fff; }
.rings-desk { display: none; }
.back-icon { position: relative; width: 44px; height: 44px; background: rgba(255, 255, 255, 0.14); color: #fff; }

.sheet-card {
  position: relative;
  z-index: 2;
  margin: -36px 16px 0;
  padding: 24px 20px 22px;
  border-radius: 28px;
  box-shadow: var(--shadow-xl);
}
.sb { display: flex; width: 100%; }
.sb button { flex: 1; height: 40px; }
.form { display: flex; flex-direction: column; gap: 18px; margin-top: 20px; }

.lead-in { position: relative; }
.lead-in > svg:first-child {
  position: absolute; left: 14px; top: 50%; transform: translateY(-50%);
  color: var(--color-text-secondary); pointer-events: none;
}
.lead-in .input { padding-left: 44px; }
.lead-in .trail {
  position: absolute; right: 2px; top: 0; width: 44px; height: 44px;
  display: grid; place-items: center; border: 0; background: none;
  color: var(--color-text-secondary); cursor: pointer;
}

.row-end { display: flex; justify-content: flex-end; margin-top: -6px; }
.row-end a {
  display: inline-flex; align-items: center; min-height: 44px; padding: 0 4px;
  font-size: 14px; font-weight: 500; color: var(--color-accent); text-decoration: none;
}

.otp { position: relative; display: grid; grid-template-columns: repeat(6, 1fr); gap: 8px; }
.otp span {
  height: 56px; border-radius: 14px; background: var(--color-bg-tertiary);
  display: grid; place-items: center;
  font: 700 24px/1 var(--font-display); font-variant-numeric: tabular-nums;
}
.otp span.cur { background: var(--color-bg-primary); box-shadow: inset 0 0 0 1.5px var(--color-accent), var(--ring-focus); }
.otp__input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; font-size: 16px; cursor: text; }

.resend {
  display: flex; align-items: center; justify-content: center; gap: 10px;
  font-size: 14px; color: var(--color-text-secondary);
}
.timer { position: relative; width: 32px; height: 32px; }
.timer svg { transform: rotate(-90deg); }
.timer b {
  position: absolute; inset: 0; display: grid; place-items: center;
  font-size: 11px; font-weight: 700; color: var(--color-text-primary);
}

.or {
  display: flex; align-items: center; gap: 14px; margin: 22px 0 16px;
  font-size: 13px; color: var(--color-text-secondary);
}
.or::before, .or::after { content: ''; flex: 1; height: 1px; background: var(--color-divider); }
.social { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
.social button {
  height: 50px; border: 0; border-radius: 99px; background: var(--color-bg-tertiary);
  display: flex; align-items: center; justify-content: center; gap: 8px;
  font: 600 14px/1 var(--font-body); color: var(--color-text-primary); cursor: pointer;
  transition: transform 0.2s ease-out;
}
.social button:active { transform: scale(0.97); }
.social button:disabled { opacity: 0.5; cursor: not-allowed; }
.social-btn-line svg { color: #06c755; }
.signup { text-align: center; font-size: 14px; color: var(--color-text-secondary); margin: 18px 0 0; }
.signup a { color: var(--color-accent); font-weight: 600; text-decoration: none; }
.foot { text-align: center; font-size: 12px; color: var(--color-text-secondary); margin: 22px 0 0; }

.loading-spinner {
  width: 20px; height: 20px; border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.4); border-top-color: #fff;
  animation: spin 0.7s linear infinite;
}
.fade-slide-enter-active, .fade-slide-leave-active { transition: opacity 0.25s ease-out, transform 0.25s ease-out; }
.fade-slide-enter-from { opacity: 0; transform: translateX(12px); }
.fade-slide-leave-to { opacity: 0; transform: translateX(-12px); }

/* Desktop: same split layout as the admin login (ink panel left, form right) */
@media (min-width: 900px) {
  .page--stage { display: grid; grid-template-columns: minmax(0, 1.12fr) minmax(0, 1fr); grid-template-rows: 1fr auto; padding: 14px; gap: 0 14px; }
  .brand { grid-row: 1 / -1; display: flex; flex-direction: column; justify-content: center; padding: 44px 56px; border-radius: 36px;
    background: radial-gradient(70% 60% at 100% 0%, rgba(10, 132, 255, 0.42) 0%, rgba(10, 132, 255, 0) 62%), radial-gradient(60% 55% at 0% 100%, rgba(48, 209, 88, 0.2) 0%, rgba(48, 209, 88, 0) 66%), radial-gradient(40% 40% at 60% 60%, rgba(175, 82, 222, 0.16), transparent 70%), #101012; }
  .rings { display: none; }
  .rings-desk { display: block; position: absolute; right: -90px; bottom: -110px; width: 640px; height: 640px; pointer-events: none; }
  .rings-desk circle { fill: none; stroke: rgba(255, 255, 255, 0.08); stroke-width: 1; }
  .rings-desk .arc { stroke: url(#login-arc); stroke-width: 6; stroke-linecap: round; stroke-dasharray: 1200; stroke-dashoffset: 360; transform-origin: center; transform: rotate(-90deg); }
  .brand > :not(svg) { z-index: 1; }
  .wordmark { font-size: clamp(52px, 5.6vw, 84px); }
  .brand .brand__lead { display: block; margin-top: 26px; max-width: 440px; font-size: 18px; line-height: 1.65; }
  .sheet-card { grid-column: 2; align-self: center; justify-self: center; width: 100%; max-width: 420px; margin: 0; padding: 0; background: none; box-shadow: none; }
  .foot { grid-column: 2; margin: 0 0 22px; }
  .theme-toggle { top: 22px; right: 22px; background: var(--color-bg-tertiary); color: var(--color-text-primary); }
}

@media (prefers-reduced-motion: reduce) {
  .rings .arc, .loading-spinner { animation: none; }
}
</style>
