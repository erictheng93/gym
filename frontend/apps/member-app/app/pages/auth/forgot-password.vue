<script setup lang="ts">
/**
 * 忘記密碼頁面
 *
 * 輸入 Email 發送密碼重置郵件
 */
definePageMeta({
  layout: false,
  middleware: [],
})

const { forgotPassword } = useMemberAuth()

const email = ref('')
const isLoading = ref(false)
const error = ref('')
const success = ref(false)

// 開發模式顯示重置連結
const devResetUrl = ref('')

const handleSubmit = async () => {
  if (isLoading.value) return
  if (!email.value || !email.value.includes('@')) {
    error.value = '請輸入有效的電子郵件地址'
    return
  }

  error.value = ''
  isLoading.value = true

  try {
    const result = await forgotPassword(email.value)

    if (result.success) {
      success.value = true
      if (result.resetUrl) {
        devResetUrl.value = result.resetUrl
      }
    } else {
      error.value = result.message || '發送失敗，請稍後再試'
    }
  } finally {
    isLoading.value = false
  }
}
</script>

<template>
  <main class="page--mobile stage">
    <div class="topbar rise">
      <NuxtLink to="/login" class="icon-btn" aria-label="返回登入">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M19 12H5M12 19l-7-7 7-7" />
        </svg>
      </NuxtLink>
    </div>

    <!-- 成功狀態 -->
    <section v-if="success" class="card state rise">
      <span class="state__art ok">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m20 6-11 11-5-5" />
        </svg>
      </span>
      <h2>郵件已發送</h2>
      <p>如果 <b class="num strong">{{ email }}</b> 有註冊帳號，您將會收到密碼重置郵件。</p>
      <p class="footnote">請查看收件匣（或垃圾郵件資料夾）</p>

      <!-- 開發模式顯示連結 -->
      <p v-if="devResetUrl" class="dev-url">
        開發模式：<a :href="devResetUrl">點此重置密碼</a>
      </p>

      <NuxtLink to="/login" class="btn btn-tinted-gray btn-large">返回登入</NuxtLink>
    </section>

    <template v-else>
      <span class="tile art rise" style="--i: 1">
        <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="11" width="18" height="11" rx="2" />
          <path d="M7 11V7a5 5 0 0 1 10 0v4" />
        </svg>
      </span>
      <h1 class="ptitle rise" style="--i: 2">忘記密碼</h1>
      <p class="psub rise" style="--i: 3">輸入您的電子郵件，我們將發送密碼重置連結。</p>

      <form class="card cardform rise" style="--i: 4" @submit.prevent="handleSubmit">
        <div class="field">
          <label class="field__label" for="email">電子郵件</label>
          <div class="lead-in">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="2" y="4" width="20" height="16" rx="2" />
              <path d="m22 6-10 7L2 6" />
            </svg>
            <input
              id="email"
              v-model="email"
              class="input"
              :class="{ 'input--invalid': error }"
              type="email"
              placeholder="your@email.com"
              autocomplete="email"
              :aria-invalid="!!error"
              aria-describedby="email-msg"
            >
          </div>
          <span v-if="error" id="email-msg" class="field__error" role="alert">{{ error }}</span>
          <span v-else id="email-msg" class="field__hint">請輸入註冊會員時使用的 Email</span>
        </div>

        <button type="submit" class="btn btn-primary btn-large btn-block" :disabled="isLoading">
          <span v-if="!isLoading">發送重置連結</span>
          <span v-else class="loading-spinner" />
        </button>
      </form>
    </template>

    <p class="foot">© 2026 Gym Nexus. All rights reserved.</p>
  </main>
</template>

<style scoped>
.stage { min-height: 100vh; min-height: 100dvh; padding: 8px 20px 32px; background: var(--color-bg-secondary); }
.topbar { display: flex; align-items: center; padding: 14px 0 4px; }
.topbar .icon-btn { width: 44px; height: 44px; background: var(--color-bg-primary); box-shadow: var(--shadow-sm); }
.tile {
  width: 64px; height: 64px; border-radius: 20px; margin: 20px 0 4px;
  display: grid; place-items: center;
  background: var(--pastel-sky); color: var(--pastel-sky-ink);
}
.ptitle { font-size: 34px; line-height: 1.2; font-weight: 700; letter-spacing: -0.01em; margin: 8px 0 6px; }
.psub { font-size: 15px; color: var(--color-text-secondary); margin: 0 0 20px; line-height: 1.5; }
.cardform { padding: 24px 20px; display: flex; flex-direction: column; gap: 20px; }
.lead-in { position: relative; }
.lead-in > svg:first-child {
  position: absolute; left: 14px; top: 50%; transform: translateY(-50%);
  color: var(--color-text-secondary); pointer-events: none;
}
.lead-in .input { padding-left: 44px; }

.state { text-align: center; display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 32px 24px 28px; margin-top: 24px; }
.state h2 { font-size: 22px; font-weight: 700; }
.state p { margin: 0; font-size: 15px; color: var(--color-text-secondary); line-height: 1.55; max-width: 300px; }
.state .strong { color: var(--color-text-primary); }
.state .footnote { font-size: 13px; }
.state .btn { margin-top: 16px; min-width: 200px; }
.state__art { width: 72px; height: 72px; border-radius: 50%; display: grid; place-items: center; margin-bottom: 8px; }
.ok { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.dev-url a { color: var(--color-accent); font-weight: 600; }
.foot { text-align: center; font-size: 12px; color: var(--color-text-secondary); margin: 28px 0 0; }

.loading-spinner {
  width: 20px; height: 20px; border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.4); border-top-color: #fff;
  animation: spin 0.7s linear infinite;
}
@media (prefers-reduced-motion: reduce) { .loading-spinner { animation: none; } }
</style>
