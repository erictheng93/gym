<script setup lang="ts">
import { APP_NAME, MESSAGES } from '~/constants'

interface NuxtError {
  statusCode: number
  statusMessage?: string
  message?: string
  stack?: string
  url?: string
}

defineProps<{
  error: NuxtError
}>()

const handleError = () => clearError({ redirect: '/' })
const isDev = process.dev

// 根據錯誤代碼獲取顯示資訊
const getErrorInfo = (statusCode: number) => {
  switch (statusCode) {
    case 400:
      return {
        title: '請求錯誤',
        description: '您的請求包含無效的參數'
      }
    case 401:
      return {
        title: '未授權',
        description: MESSAGES.AUTH.SESSION_EXPIRED
      }
    case 403:
      return {
        title: '存取被拒',
        description: MESSAGES.ERRORS.UNAUTHORIZED
      }
    case 404:
      return {
        title: '找不到頁面',
        description: '您要找的頁面不存在或已被移動'
      }
    case 500:
      return {
        title: '伺服器錯誤',
        description: '系統暫時無法處理這個請求，請稍後再試。'
      }
    case 502:
      return {
        title: '閘道錯誤',
        description: '伺服器暫時無法回應，請稍後再試'
      }
    case 503:
      return {
        title: '服務暫時不可用',
        description: '系統正在維護中，請稍後再試'
      }
    default:
      return {
        title: '發生錯誤',
        description: MESSAGES.ERRORS.GENERIC
      }
  }
}
</script>

<template>
  <main class="error-page">
    <div class="error-panel">
      <svg class="error-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
        <circle cx="12" cy="12" r="9" /><path d="M12 7v6m0 2v2" />
      </svg>
      <p class="eyebrow">{{ APP_NAME }} · {{ error.statusCode }}</p>
      <h1>{{ getErrorInfo(error.statusCode).title }}</h1>
      <p>{{ getErrorInfo(error.statusCode).description }}</p>
      <pre v-if="isDev && error.message && error.message !== getErrorInfo(error.statusCode).title" class="error-details">{{ error.message }}</pre>
      <div class="error-actions">
        <button type="button" class="btn btn-primary" @click="handleError">返回首頁</button>
        <button type="button" class="btn" @click="$router.back()">返回上一頁</button>
      </div>
    </div>
  </main>
</template>

<style scoped>
.error-page {
  display: grid;
  min-height: 100dvh;
  place-items: center;
  padding: 24px;
  background: var(--color-bg-secondary, #f5f6f8);
  color: var(--color-text-primary, #182031);
}
.error-panel {
  width: min(100%, 440px);
  padding: clamp(24px, 5vw, 48px);
  text-align: center;
  border: 1px solid var(--color-border, #dddfe5);
  border-radius: 24px;
  background: var(--color-bg-primary, #fff);
}
.error-panel h1 { margin: 8px 0; font-size: clamp(24px, 5vw, 36px); }
.error-icon { width: 40px; height: 40px; color: var(--color-accent, #3854be); }
.error-details { text-align: left; white-space: pre-wrap; overflow-wrap: anywhere; }
.error-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 12px; margin-top: 24px; }
</style>
