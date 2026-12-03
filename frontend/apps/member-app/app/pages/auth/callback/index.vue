<script setup lang="ts">
/**
 * OAuth Callback 頁面 (Legacy)
 *
 * 處理舊版 OAuth callback，主要用於兼容性
 * 新的 OAuth callback 使用 /auth/callback/[provider] 路由
 */

// 不需要 auth middleware，這是 callback 頁面
definePageMeta({
  middleware: [],
  layout: false,
})

const route = useRoute()
const { loginWithOAuth } = useMemberAuth()

// 狀態
const status = ref<'processing' | 'success' | 'error'>('processing')
const errorMessage = ref('')
let redirectTimer: ReturnType<typeof setTimeout> | null = null

onBeforeUnmount(() => {
  if (redirectTimer) {
    clearTimeout(redirectTimer)
    redirectTimer = null
  }
})

onMounted(async () => {
  try {
    // 檢查是否有 provider 從 sessionStorage
    const provider = typeof window !== 'undefined'
      ? sessionStorage.getItem('oauth_provider')
      : null

    // 檢查是否有 code 參數 (新 OAuth 流程)
    const code = route.query.code as string | undefined
    const state = route.query.state as string | undefined

    // 如果有 code 和 provider，導向到新的 callback 頁面
    if (code && provider) {
      const params = new URLSearchParams()
      params.set('code', code)
      if (state) params.set('state', state)
      await navigateTo(`/auth/callback/${provider}?${params.toString()}`)
      return
    }

    // Legacy 流程：嘗試從已有的 session 登入
    const loginResult = await loginWithOAuth()

    if (!loginResult.success) {
      // 特殊處理：需要完成註冊
      if (loginResult.needsRegistration) {
        await navigateTo('/auth/complete-profile')
        return
      }
      throw new Error(loginResult.error || '無法取得會員資料')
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
</script>

<template>
  <main class="callback-page" aria-live="polite">
    <section class="card state rise">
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
        <h1>正在登入…</h1>
        <p>請稍候，正在確認您的帳號</p>
      </template>

      <!-- 成功 -->
      <template v-else-if="status === 'success'">
        <span class="art ok"><svg class="o" viewBox="0 0 80 80" aria-hidden="true"><circle class="draw" cx="40" cy="40" r="37" /></svg><svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 6-11 11-5-5" /></svg></span>
        <h1>登入成功！</h1>
        <p>正在前往首頁…</p>
      </template>

      <!-- 錯誤 -->
      <template v-else>
        <span class="art bad"><svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M12 8v4M12 16h.01" /></svg></span>
        <h1 class="err-title">{{ errorMessage }}</h1>
        <div class="btnrow">
          <button type="button" class="btn btn-primary btn-large" @click="goToLogin">返回登入頁面</button>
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
</style>
