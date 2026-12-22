<template>
  <div class="page cb-wrap">
    <section class="card card--hero cbc rise" role="status" aria-live="polite">
      <template v-if="loading">
        <span class="badge tag">處理中</span>
        <span class="cbc__ic cbc__ic--wait"><span class="spin" /></span>
        <h2>正在處理驗證</h2>
        <p>請稍候，正在與 Google 確認授權…</p>
      </template>

      <template v-else-if="error">
        <span class="badge badge-error tag">失敗</span>
        <span class="cbc__ic cbc__ic--bad">
          <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
        </span>
        <h2>驗證失敗</h2>
        <p>{{ error }}</p>
        <button type="button" class="btn btn-tinted-gray" @click="closeWindow">關閉視窗</button>
      </template>

      <template v-else>
        <span class="badge badge-success tag">成功</span>
        <span class="cbc__ic cbc__ic--ok">
          <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7" /></svg>
        </span>
        <h2>驗證成功</h2>
        <p>視窗即將自動關閉…</p>
        <div class="count" aria-hidden="true"><span /></div>
      </template>
    </section>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue'

definePageMeta({
  middleware: 'auth'
})

const loading = ref(true)
const error = ref<string | null>(null)
let closeTimer: ReturnType<typeof setTimeout> | null = null

const scheduleClose = (delay: number) => {
  if (closeTimer) clearTimeout(closeTimer)
  closeTimer = setTimeout(() => {
    window.close()
    closeTimer = null
  }, delay)
}

onBeforeUnmount(() => {
  if (closeTimer) {
    clearTimeout(closeTimer)
    closeTimer = null
  }
})

onMounted(() => {
  try {
    // Parse the URL fragment (Google OAuth 2.0 uses fragment, not query params)
    const hash = window.location.hash.substring(1) // Remove the '#'
    const params = new URLSearchParams(hash)
    // Session replay records the page address: drop the token before Sentry starts
    window.history.replaceState(window.history.state, '', window.location.pathname)

    const accessToken = params.get('access_token')
    const tokenType = params.get('token_type')
    const expiresIn = params.get('expires_in')
    const scope = params.get('scope')
    const errorParam = params.get('error')

    if (errorParam) {
      error.value = `驗證錯誤: ${errorParam}`
      loading.value = false

      // Send error message to opener
      if (window.opener) {
        window.opener.postMessage({
          type: 'GOOGLE_AUTH_ERROR',
          error: errorParam
        }, window.location.origin)
      }

      // Close after 3 seconds
      scheduleClose(3000)
      return
    }

    if (!accessToken) {
      error.value = '未收到授權令牌'
      loading.value = false

      if (window.opener) {
        window.opener.postMessage({
          type: 'GOOGLE_AUTH_ERROR',
          error: '未收到授權令牌'
        }, window.location.origin)
      }

      scheduleClose(3000)
      return
    }

    // Success - send token to opener window
    if (window.opener) {
      window.opener.postMessage({
        type: 'GOOGLE_AUTH_SUCCESS',
        access_token: accessToken,
        token_type: tokenType,
        expires_in: parseInt(expiresIn || '3600', 10),
        scope: scope
      }, window.location.origin)

      loading.value = false

      // Close window after 1 second
      scheduleClose(1000)
    } else {
      error.value = '無法與父視窗通訊'
      loading.value = false
    }
  } catch (err: any) {
    error.value = err.message || '處理驗證時發生錯誤'
    loading.value = false

    if (window.opener) {
      window.opener.postMessage({
        type: 'GOOGLE_AUTH_ERROR',
        error: err.message
      }, window.location.origin)
    }

    scheduleClose(3000)
  }
})

const closeWindow = () => {
  window.close()
}
</script>

<style scoped>
.cb-wrap {
  min-height: 100vh; max-width: none; display: flex; align-items: center; justify-content: center;
  background: radial-gradient(70% 60% at 50% 0%, var(--pastel-sky) 0%, transparent 70%), var(--color-bg-secondary);
}
.cbc {
  width: min(340px, 100%); display: flex; flex-direction: column; align-items: center; text-align: center; gap: 10px;
  padding: 36px 28px 28px; min-height: 268px; position: relative;
}
.cbc__ic { width: 72px; height: 72px; border-radius: 50%; display: grid; place-items: center; margin-bottom: 6px; }
.cbc__ic--ok { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.cbc__ic--bad { background: var(--color-error-light); color: var(--color-error-ink); }
.cbc__ic--wait { background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.cbc h2 { font-size: 22px; font-weight: 700; }
.cbc p { color: var(--color-text-secondary); font-size: 14px; margin: 0; max-width: 240px; }
.cbc .tag { position: absolute; top: 14px; left: 16px; }
.spin { width: 30px; height: 30px; border-radius: 50%; border: 3px solid var(--color-bg-tertiary); border-top-color: var(--pastel-sky-ink); animation: sp 0.9s linear infinite; }
@keyframes sp { to { transform: rotate(360deg); } }
.count { height: 4px; width: 140px; border-radius: 99px; background: var(--color-bg-tertiary); overflow: hidden; margin-top: 8px; }
.count span { display: block; height: 100%; background: var(--color-success); animation: cd 1s linear both; transform-origin: left; }
@keyframes cd { from { transform: scaleX(1); } to { transform: scaleX(0); } }
@media (prefers-reduced-motion: reduce) { .spin, .count span { animation: none; } }
</style>
