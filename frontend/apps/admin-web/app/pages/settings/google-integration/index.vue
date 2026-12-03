<template>
  <div class="page">
    <header class="page-header rise">
      <div>
        <p class="eyebrow">設定 · 整合</p>
        <h1 class="page-header__title">Google Workspace 整合設定</h1>
        <p class="page-header__subtitle">設定 Google Sheets 和 Looker Studio 整合功能</p>
      </div>
    </header>

    <!-- Configuration Status -->
    <section class="status rise" :class="`status--${statusTone}`" style="--i: 1" role="status">
      <span class="status__icon">
        <svg v-if="configStatus === 'not-configured'" xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
        <svg v-else xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7" /></svg>
      </span>
      <div>
        <h2>{{ statusTitle }}</h2>
        <p>{{ statusMessage }}</p>
      </div>
    </section>

    <div class="bento">
      <!-- Configuration Steps -->
      <section class="card card-pad span-8 rise" style="--i: 2">
        <div class="card__header">
          <h2 class="card__title">設定步驟</h2>
          <span class="badge">4 個步驟</span>
        </div>
        <div class="steps">
          <div class="stp">
            <span class="stp__n">1</span>
            <div>
              <h3>建立 Google Cloud 專案</h3>
              <ol>
                <li>前往 <a href="https://console.cloud.google.com/" target="_blank" rel="noopener">Google Cloud Console</a></li>
                <li>點擊「建立專案」或選擇現有專案</li>
                <li>記下專案 ID（例如：my-gym-project-123456）</li>
              </ol>
            </div>
          </div>

          <div class="stp">
            <span class="stp__n">2</span>
            <div>
              <h3>啟用必要的 API</h3>
              <ol>
                <li>在 Google Cloud Console 中，前往「API 和服務」→「程式庫」</li>
                <li>
                  搜尋並啟用以下 API：
                  <ul>
                    <li>Google Sheets API</li>
                    <li>Google Drive API</li>
                  </ul>
                </li>
              </ol>
            </div>
          </div>

          <div class="stp">
            <span class="stp__n">3</span>
            <div>
              <h3>建立 OAuth 2.0 憑證</h3>
              <ol>
                <li>前往「API 和服務」→「憑證」</li>
                <li>點擊「建立憑證」→「OAuth 用戶端 ID」</li>
                <li>應用程式類型選擇「網頁應用程式」</li>
                <li>新增已授權的重新導向 URI：</li>
              </ol>
              <div class="code code--inline">
                <pre><code>{{ redirectUri }}</code></pre>
                <button type="button" class="copy" @click="copyToClipboard(redirectUri)"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" /></svg>複製</button>
              </div>
              <ol start="5" style="margin-top: 8px">
                <li>建立後，記下「用戶端 ID」和「用戶端密鑰」</li>
              </ol>
            </div>
          </div>

          <div class="stp">
            <span class="stp__n">4</span>
            <div>
              <h3>設定環境變數</h3>
              <p>在 <code>.env</code> 檔案中加入以下設定：</p>
              <div class="code">
                <pre>{{ envTemplate }}</pre>
                <button type="button" class="copy" @click="copyToClipboard(envTemplate)"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" /></svg>複製全部</button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <div class="side span-4">
        <!-- Authentication -->
        <section class="card card-pad rise" style="--i: 3">
          <h2 class="card__title" style="margin-bottom: 14px">Google 帳號驗證</h2>

          <div v-if="!isAuthenticated">
            <p class="footnote" style="margin-bottom: 14px">請先驗證 Google 帳號以使用報表匯出功能</p>
            <button type="button" class="btn btn-block gbtn" :disabled="!isConfigured || authLoading" @click="authenticate">
              <svg class="google-icon" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
              </svg>
              {{ authLoading ? '驗證中...' : '使用 Google 帳號登入' }}
            </button>
          </div>

          <div v-else>
            <div class="conn">
              <span class="conn__ic"><svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7" /></svg></span>
              <div style="flex: 1">
                <strong>已連接 Google 帳號</strong>
                <p class="footnote">您可以使用 Google Sheets 匯出功能</p>
              </div>
            </div>
            <button type="button" class="btn btn-danger btn-block" style="margin-top: 16px" @click="logout">登出</button>
          </div>
        </section>

        <!-- Test Export -->
        <section v-if="isAuthenticated" class="card card-pad rise" style="--i: 4">
          <h2 class="card__title">測試匯出</h2>
          <p class="footnote" style="margin: 2px 0 14px">測試 Google Sheets 整合是否正常運作</p>
          <button type="button" class="btn btn-primary btn-block" :disabled="testLoading" @click="testExport">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
            {{ testLoading ? '測試中...' : '測試匯出' }}
          </button>

          <div v-if="testResult" class="testres" role="status">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7" /></svg>
            測試成功！
            <a :href="testResult.spreadsheetUrl" target="_blank" rel="noopener">查看試算表</a>
          </div>

          <div v-if="testError" class="testres testres--bad" role="alert">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
            <span>{{ testError }}</span>
          </div>
        </section>

        <!-- Looker Studio -->
        <section class="card card-pad rise" style="--i: 5">
          <div class="stat__label" style="margin-bottom: 8px">
            <span class="stat__icon" style="background: var(--pastel-sky); color: var(--pastel-sky-ink)">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
            </span>
            Looker Studio 整合
          </div>
          <p class="footnote" style="margin: 0 0 14px">使用 Looker Studio 建立進階報表儀表板</p>
          <a href="/docs/LOOKER_STUDIO_SETUP.md" target="_blank" rel="noopener" class="btn btn-secondary btn-block">查看 Looker Studio 設定指南</a>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useGoogleSheets } from '~/utils/googleSheets'

definePageMeta({
  middleware: 'auth'
})

const toast = useToast()
const googleSheets = useGoogleSheets()
const config = useRuntimeConfig()

const isAuthenticated = ref(false)
const authLoading = ref(false)
const testLoading = ref(false)
const testResult = ref<any>(null)
const testError = ref<string | null>(null)

const redirectUri = computed(() => {
  return config.public.googleRedirectUri || 'http://localhost:3001/settings/google-integration/callback'
})

const isConfigured = computed(() => {
  const clientId = config.public.googleClientId as string
  return clientId && !clientId.includes('your_client_id')
})

const configStatus = computed(() => {
  if (!isConfigured.value) return 'not-configured'
  if (isAuthenticated.value) return 'configured'
  return 'ready'
})

const statusTone = computed(() => ({ configured: 'mint', ready: 'lavender', 'not-configured': 'peach' }[configStatus.value]))

const statusTitle = computed(() => {
  switch (configStatus.value) {
    case 'configured': return '已設定完成'
    case 'ready': return '需要驗證'
    case 'not-configured': return '未設定'
    default: return ''
  }
})

const statusMessage = computed(() => {
  switch (configStatus.value) {
    case 'configured': return 'Google Workspace 整合已設定並驗證完成，可以開始使用報表匯出功能'
    case 'ready': return '環境變數已設定，請驗證 Google 帳號以完成設定'
    case 'not-configured': return '請按照下方步驟設定 Google Cloud 專案和 OAuth 憑證'
    default: return ''
  }
})

const envTemplate = computed(() => {
  return `NUXT_PUBLIC_GOOGLE_PROJECT_ID=your_project_id_here
NUXT_PUBLIC_GOOGLE_CLIENT_ID=your_client_id_here.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your_client_secret_here
NUXT_PUBLIC_GOOGLE_REDIRECT_URI=${redirectUri.value}
NUXT_PUBLIC_GOOGLE_SCOPES=https://www.googleapis.com/auth/spreadsheets,https://www.googleapis.com/auth/drive.file`
})

onMounted(() => {
  checkAuthStatus()
})

const checkAuthStatus = () => {
  isAuthenticated.value = googleSheets.isAuthenticated()
}

const authenticate = async () => {
  try {
    authLoading.value = true
    await googleSheets.authenticate()
    isAuthenticated.value = true
  } catch (err: any) {
    toast.error(err.message || '驗證失敗')
  } finally {
    authLoading.value = false
  }
}

const logout = () => {
  googleSheets.logout()
  isAuthenticated.value = false
  testResult.value = null
}

const testExport = async () => {
  try {
    testLoading.value = true
    testError.value = null
    testResult.value = null

    const testData = [
      { 日期: '2025-12-26', 分店: '測試分店', 營收: '10000', 會員數: '50' },
      { 日期: '2025-12-25', 分店: '測試分店', 營收: '12000', 會員數: '52' }
    ]

    const result = await googleSheets.createSpreadsheet(
      '測試報表_' + new Date().toISOString(),
      '測試資料',
      testData
    )

    testResult.value = result
  } catch (err: any) {
    testError.value = err.message || '測試失敗'
  } finally {
    testLoading.value = false
  }
}

const copyToClipboard = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text)
    toast.success('已複製到剪貼簿')
  } catch {
    toast.error('複製失敗，請手動複製')
  }
}
</script>

<style scoped>
.status { display: flex; align-items: center; gap: 20px; padding: 22px 24px; border-radius: var(--radius-2xl); margin-bottom: 16px; }
.status--mint { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.status--lavender { background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.status--peach { background: var(--pastel-peach); color: var(--pastel-peach-ink); }
.status__icon { width: 52px; height: 52px; border-radius: 50%; display: grid; place-items: center; background: rgba(255, 255, 255, 0.7); color: inherit; flex-shrink: 0; }
[data-theme='dark'] .status__icon { background: rgba(255, 255, 255, 0.14); }
.status h2 { font-size: 20px; font-weight: 700; color: inherit; }
.status p { margin-top: 2px; color: inherit; font-size: 14px; }

.steps { display: flex; flex-direction: column; }
.stp { display: grid; grid-template-columns: 36px 1fr; gap: 16px; position: relative; padding-bottom: 28px; }
.stp:last-child { padding-bottom: 0; }
.stp::before { content: ''; position: absolute; left: 17px; top: 40px; bottom: 6px; width: 2px; background: var(--color-bg-tertiary); border-radius: 2px; }
.stp:last-child::before { display: none; }
.stp__n { width: 36px; height: 36px; border-radius: 50%; display: grid; place-items: center; font-weight: 700; font-size: 15px; background: var(--pastel-sky); color: var(--pastel-sky-ink); font-variant-numeric: tabular-nums; }
.stp h3 { font-size: 16px; font-weight: 600; padding-top: 6px; margin-bottom: 8px; }
.stp ol, .stp ul { margin: 0; padding-left: 20px; color: var(--color-text-secondary); font-size: 14px; line-height: 1.7; }
.stp ul { margin-top: 2px; }
.stp a { color: var(--color-accent); text-decoration: none; font-weight: 500; }
.stp p { margin: 0 0 8px; font-size: 14px; color: var(--color-text-secondary); }
.stp code { font-family: var(--font-mono); font-size: 12.5px; background: var(--color-bg-tertiary); padding: 1px 6px; border-radius: 6px; color: var(--color-text-primary); }

/* The dark code block is the one intentional dark surface */
.code { position: relative; margin: 10px 0 2px; padding: 14px 16px; border-radius: var(--radius-md); background: #0b0b0d; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08); color: #e5e5ea; font-family: var(--font-mono); font-size: 12.5px; line-height: 1.7; overflow: hidden; }
.code pre { margin: 0; white-space: pre-wrap; word-break: break-all; padding-right: 84px; }
.code code { background: none; padding: 0; color: inherit; font-size: inherit; }
.code .copy { position: absolute; top: 10px; right: 10px; height: 30px; padding: 0 12px; border: 0; border-radius: 99px; background: rgba(255, 255, 255, 0.14); color: #fff; font: 600 12px/1 var(--font-body); display: flex; align-items: center; gap: 6px; cursor: pointer; }
.code .copy:hover { background: rgba(255, 255, 255, 0.24); }
.code--inline { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 12px 10px 16px; }
.code--inline pre { padding-right: 0; }
.code--inline .copy { position: static; flex-shrink: 0; }

.side { display: flex; flex-direction: column; gap: 16px; }
.conn { display: flex; align-items: center; gap: 14px; }
.conn__ic { width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; background: var(--color-success-light); color: var(--color-success-ink); flex-shrink: 0; }
.gbtn { background: var(--color-bg-primary); color: var(--color-text-primary); box-shadow: inset 0 0 0 1px var(--color-border-strong); }
.testres { display: flex; align-items: center; gap: 10px; padding: 12px 14px; border-radius: var(--radius-md); background: var(--color-success-light); color: var(--color-success-ink); font-weight: 600; font-size: 14px; margin-top: 14px; }
.testres--bad { background: var(--color-error-light); color: var(--color-error-ink); }
.testres a { margin-left: auto; color: var(--color-accent); text-decoration: none; font-weight: 600; }

@media (max-width: 900px) {
  .bento > .span-8, .bento > .span-4 { grid-column: 1 / -1; }
}
</style>
