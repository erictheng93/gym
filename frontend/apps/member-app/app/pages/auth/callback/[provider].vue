<script lang="ts">
const PROVIDER_NAMES: Record<string, string> = {
  google: 'Google',
  line: 'LINE',
  apple: 'Apple',
}
</script>

<script setup lang="ts">
/**
 * OAuth Provider Callback 頁面
 *
 * 處理社群登入 (Google, LINE, Apple) 的 OAuth callback
 * 從 OAuth 提供者導向回來，帶有 code 和 state 參數
 */

// 不需要 auth middleware，這是 callback 頁面
definePageMeta({
  middleware: [],
  layout: false,
})

const route = useRoute()
const { handleCallback, linkSocialAccount, loginWithProvider, loadingProvider, error: socialError } = useSocialAuth()
const { completeOAuthLogin, accessToken } = useMemberAuth()

// 從路徑取得 provider
const provider = computed(() => route.params.provider as string)

// Google and LINE return query fields. The Apple form POST bridge uses a fragment.
const callbackField = (key: string) => {
  if (provider.value === 'apple' && route.hash) return new URLSearchParams(route.hash.slice(1)).get(key) ?? undefined
  const value = route.query[key]
  return typeof value === 'string' ? value : undefined
}
const code = computed(() => callbackField('code'))
const state = computed(() => callbackField('state'))
const appleUser = computed(() => callbackField('user'))
const errorParam = computed(() => callbackField('error'))
const errorDescription = computed(() => callbackField('error_description'))

// 狀態
const status = ref<'processing' | 'success' | 'linked' | 'needs_registration' | 'error'>('processing')
const errorMessage = ref('')
const restartLogin = ref(false)
const restartProviderLogin = async () => {
  await loginWithProvider(provider.value)
  if (socialError.value) errorMessage.value = socialError.value
}

let redirectTimer: ReturnType<typeof setTimeout> | null = null

onBeforeUnmount(() => {
  if (redirectTimer) {
    clearTimeout(redirectTimer)
    redirectTimer = null
  }
})

onMounted(async () => {
  // 檢查是否有錯誤參數 (OAuth 失敗)
  if (errorParam.value) {
    status.value = 'error'
    errorMessage.value = errorDescription.value || `${provider.value} 登入失敗`
    return
  }

  // 檢查是否有授權碼
  if (!code.value) {
    status.value = 'error'
    errorMessage.value = '缺少授權碼，請重新登入'
    return
  }

  // 驗證 provider
  const validProviders = ['google', 'line', 'apple']
  if (!validProviders.includes(provider.value)) {
    status.value = 'error'
    errorMessage.value = '不支援的登入方式'
    return
  }

  // 綁定流程 (已登入會員從個人資料發起)：呼叫 /link，不走登入
  const isLink = sessionStorage.getItem('oauth_intent') === 'link' && sessionStorage.getItem('oauth_state') === state.value
  if (isLink) {
    sessionStorage.removeItem('oauth_intent')
    if (!accessToken.value) {
      status.value = 'error'
      errorMessage.value = '請先登入會員後再綁定社群帳號'
      return
    }
    const linkResult = await linkSocialAccount(provider.value, code.value, state.value || '', accessToken.value)
    if (!linkResult.success) {
      status.value = 'error'
      errorMessage.value = linkResult.error || '綁定失敗，請重試'
      return
    }
    status.value = 'linked'
    redirectTimer = setTimeout(() => {
      navigateTo('/profile/security')
      redirectTimer = null
    }, 1500)
    return
  }

  try {
    // 處理 OAuth callback
    const result = await handleCallback(
      provider.value,
      code.value,
      state.value,
      appleUser.value,
    )

    if (!result.success) {
      restartLogin.value = !!result.restartLogin
      throw new Error(result.restartLogin ? '此瀏覽器沒有這次登入的有效憑證，請在這裡重新開始登入。' : result.error || '登入失敗')
    }

    // 未綁定會員：不開放自助註冊，導引以驗證碼登入後再綁定
    if (result.needsRegistration) {
      status.value = 'needs_registration'
      return
    }

    // 有現有會員，完成登入
    if (result.accessToken && result.refreshToken) {
      const loginResult = await completeOAuthLogin(
        result.accessToken,
        result.refreshToken,
      )

      if (!loginResult.success) {
        throw new Error(loginResult.error || '無法完成登入')
      }
    }

    // 登入成功
    status.value = 'success'

    // 延遲後導向首頁
    if (redirectTimer) clearTimeout(redirectTimer)
    redirectTimer = setTimeout(() => {
      navigateTo('/')
      redirectTimer = null
    }, 1500)
  }
  catch (err) {
    status.value = 'error'
    errorMessage.value = err instanceof Error ? err.message : '登入失敗，請重試'
  }
})

const goToLogin = () => {
  navigateTo('/login')
}

const goToOtpLogin = () => {
  navigateTo('/login?method=phone')
}

// Provider 名稱對應
const providerName = computed(() => {
  return PROVIDER_NAMES[provider.value] || provider.value
})
</script>

<template>
  <main class="callback-page" aria-live="polite">
    <section v-if="status === 'needs_registration'" class="card state rise" data-testid="needs-binding">
      <span class="art info"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></svg></span>
      <span class="badge badge-accent pv-badge"><span class="pv">{{ providerName }}</span></span>
      <h1>此帳號尚未綁定會員</h1>
      <p>會員資料由場館於簽約時建立，無法自行註冊。</p>
      <ul class="steps2">
        <li><b>1</b><span>以手機或 Email 驗證碼登入</span></li>
        <li><b>2</b><span>到「個人資料 › 安全設定」綁定 {{ providerName }}</span></li>
      </ul>
      <p class="note">尚未成為會員？請洽櫃台辦理。</p>
      <div class="btnrow">
        <button type="button" class="btn btn-primary btn-large" @click="goToOtpLogin">以手機/Email 驗證碼登入</button>
      </div>
    </section>

    <section v-else class="card state rise">
      <!-- 處理中 -->
      <template v-if="status === 'processing'">
        <div class="logo">
          <svg class="o" viewBox="0 0 76 76" aria-hidden="true">
            <circle cx="38" cy="38" r="35" fill="none" stroke="var(--color-bg-tertiary)" stroke-width="3" />
            <circle class="spin" cx="38" cy="38" r="35" fill="none" stroke="var(--color-accent)" stroke-width="3" stroke-linecap="round" stroke-dasharray="60 160" />
          </svg>
          <span class="mark">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 6.5v11M17.5 6.5v11M3 9v6M21 9v6M6.5 12h11" /></svg>
          </span>
        </div>
        <h1>正在處理 {{ providerName }} 登入…</h1>
      </template>

      <!-- 成功 -->
      <template v-else-if="status === 'success'">
        <span class="art ok"><svg class="o" viewBox="0 0 80 80" aria-hidden="true"><circle class="draw" cx="40" cy="40" r="37" /></svg><svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 6-11 11-5-5" /></svg></span>
        <h1>登入成功！</h1>
        <p>正在前往首頁…</p>
      </template>

      <!-- 綁定成功 -->
      <template v-else-if="status === 'linked'">
        <span class="art ok"><svg class="o" viewBox="0 0 80 80" aria-hidden="true"><circle class="draw" cx="40" cy="40" r="37" /></svg><svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 6-11 11-5-5" /></svg></span>
        <h1>已綁定 {{ providerName }} 帳號</h1>
        <p>下次即可使用 {{ providerName }} 快速登入。</p>
        <div class="btnrow">
          <NuxtLink to="/profile/security" class="btn btn-tinted-gray btn-large">前往安全設定</NuxtLink>
        </div>
      </template>

      <!-- 錯誤 -->
      <template v-else>
        <span class="art bad"><svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M12 8v4M12 16h.01" /></svg></span>
        <h1 class="err-title">{{ errorMessage }}</h1>
        <div class="btnrow">
          <button v-if="restartLogin" type="button" class="btn btn-primary btn-large" :disabled="!!loadingProvider" @click="restartProviderLogin">
            重新使用 {{ providerName }} 登入
          </button>
          <button type="button" class="btn btn-large" :class="restartLogin ? 'btn-tinted-gray' : 'btn-primary'" @click="goToLogin">返回登入頁面</button>
        </div>
      </template>
    </section>
  </main>
</template>

<style scoped>
.callback-page { min-height: 100vh; min-height: 100dvh; display: grid; place-items: center; padding: 24px; background: var(--color-bg-secondary); }
.state { width: 100%; max-width: 360px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 40px 24px 28px; }
.state h1 { font-size: 22px; font-weight: 700; }
.state p { margin: 0; font-size: 15px; color: var(--color-text-secondary); line-height: 1.55; }
.art { width: 72px; height: 72px; border-radius: 50%; display: grid; place-items: center; margin-bottom: 8px; position: relative; }
.art svg.o { position: absolute; inset: -4px; width: 80px; height: 80px; transform: rotate(-90deg); }
.art.ok { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.art.bad { background: var(--color-error-light); color: var(--color-error-ink); }
.draw { --len: 176; stroke-dasharray: 176; stroke: var(--color-success); fill: none; stroke-width: 4; stroke-linecap: round; animation: draw 900ms var(--ease-out) both 200ms; }
.err-title { color: var(--color-error-ink); }
.btnrow { display: flex; flex-direction: column; gap: 10px; align-self: stretch; margin-top: 16px; }
.btnrow .btn { margin: 0; }
@media (prefers-reduced-motion: reduce) { .draw, .spin { animation: none; stroke-dashoffset: 0; } }
.logo { position: relative; width: 76px; height: 76px; display: grid; place-items: center; margin-bottom: 8px; }
.logo .o { position: absolute; inset: 0; }
.logo .spin { transform-origin: 38px 38px; animation: spin 1.2s linear infinite; }
.mark { width: 48px; height: 48px; border-radius: 16px; display: grid; place-items: center; color: #fff; background: linear-gradient(160deg, #2f93ff, #0062cc); }

.art.info { background: var(--color-accent-light); color: var(--color-accent-ink); }
.pv-badge { margin-bottom: 6px; }
.pv { display: inline-flex; align-items: center; gap: 6px; }
.pv::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: #06c755; }
.steps2 { align-self: stretch; text-align: left; margin: 12px 0 4px; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.steps2 li { list-style: none; display: flex; gap: 12px; align-items: center; font-size: 14px; line-height: 1.5; color: var(--color-text-primary); background: var(--color-bg-quaternary); padding: 12px 14px; border-radius: 14px; }
.steps2 b { flex: none; width: 24px; height: 24px; border-radius: 50%; background: var(--color-accent-light); color: var(--color-accent-ink); display: grid; place-items: center; font-size: 13px; }
.note { font-size: 13px !important; }
</style>
