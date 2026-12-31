<script setup lang="ts">
import { useWebPush } from '@shared/composables/useWebPush'
import { useSessionFetch } from '../../composables/useSessionFetch'

definePageMeta({ middleware: 'auth' })

interface Notice {
  id: string
  title: string
  message: string | null
  readAt: string | null
  createdAt: string | null
}

const config = useRuntimeConfig()
const url = `${config.public.apiBaseUrl}/api/coach/notifications`
const sessionFetch = useSessionFetch()
const auth = useCoachAuth()
const { getAuthHeader } = auth
const { isSupported, isDenied, isSubscribed, isLoading, errorMessage, subscribe, unsubscribe } =
  useWebPush(config.public.apiBaseUrl, 'coach', sessionFetch, auth)
const notices = ref<Notice[]>([])
const page = ref(1)
const hasMore = ref(false)
const loading = ref(false)
const error = ref('')
// id -> the time shown while the server has not answered yet
const reading = new Map<string, string>()
const dateFormatter = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei' })

let loadSeq = 0

async function load(target = 1) {
  const seq = ++loadSeq
  loading.value = true
  error.value = ''
  try {
    const response = await sessionFetch<{ data: Notice[]; hasMore: boolean }>(url, {
      headers: getAuthHeader(), query: { page: target },
    })
    if (seq !== loadSeq) return
    notices.value = response.data.map(row => reading.has(row.id) ? { ...row, readAt: reading.get(row.id)! } : row)
    hasMore.value = response.hasMore
    page.value = target
  } catch {
    if (seq !== loadSeq) return
    error.value = '無法載入通知，請稍後再試。'
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

async function markRead(notice: Notice) {
  const { id } = notice
  if (reading.has(id)) return
  error.value = ''
  const readAt = new Date().toISOString()
  reading.set(id, readAt)
  notice.readAt = readAt
  try {
    await sessionFetch(`${url}/${id}/read`, { method: 'POST', headers: getAuthHeader() })
  } catch {
    const row = notices.value.find(item => item.id === id)
    if (row) row.readAt = null
    error.value = '無法標記已讀，請稍後再試。'
  } finally {
    reading.delete(id)
  }
}

onMounted(() => load())
</script>

<template>
  <div class="page--mobile acct">
    <NuxtLink class="btn" to="/account"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 19l-7-7 7-7" /></svg>返回個人資料</NuxtLink>
    <h1>通知</h1>
    <button v-if="isSupported && !isDenied" type="button" class="btn" :disabled="isLoading" @click="isSubscribed ? unsubscribe() : subscribe()">
      {{ isSubscribed ? '關閉此裝置推播' : '開啟此裝置推播' }}
    </button>
    <p v-else>{{ isDenied ? '請在瀏覽器設定允許本站通知。' : '此瀏覽器不支援推播通知。' }}</p>
    <p v-if="errorMessage" role="alert">{{ errorMessage }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="loading" role="status">載入中…</p>
    <p v-else-if="!notices.length && !error">目前沒有通知</p>
    <ul v-if="notices.length" class="list">
      <li v-for="notice in notices" :key="notice.id" class="list-row">
        <div class="list-row__main">
          <h2 class="list-row__title">{{ notice.title }}</h2>
          <p>{{ notice.message }}</p>
          <time v-if="notice.createdAt" :datetime="notice.createdAt">{{ dateFormatter.format(new Date(notice.createdAt)) }}</time>
        </div>
        <button v-if="!notice.readAt" type="button" class="btn" @click="markRead(notice)">標記已讀</button>
      </li>
    </ul>
    <button v-if="error" type="button" class="btn" :disabled="loading" @click="load(page)">重新載入</button>
    <button v-if="page > 1" type="button" class="btn" :disabled="loading" @click="load(page - 1)">上一頁</button>
    <button v-if="hasMore" type="button" class="btn" :disabled="loading" @click="load(page + 1)">下一頁</button>
  </div>
</template>

<style scoped>
.acct { display: grid; gap: 16px; align-content: start; padding-top: 16px; }
.acct h1 { font-size: 34px; line-height: 1.15; font-weight: 700; letter-spacing: -0.01em; color: var(--color-text-primary); }
.acct h2, .acct p, .acct ul, .acct dl { margin: 0; padding: 0; }
.acct h2 { font-size: 20px; font-weight: 700; color: var(--color-text-primary); }
.acct p { color: var(--color-text-secondary); }
.acct > a:first-child { justify-self: start; display: inline-flex; align-items: center; min-height: 44px; padding: 0; background: none; box-shadow: none; color: var(--color-accent-ink); font-weight: 600; text-decoration: none; }
.acct form.list { display: grid; gap: 4px; padding: 8px 16px 16px; }
.acct form.list .list-row { padding: 8px 0; min-height: 0; flex-direction: column; align-items: stretch; gap: 6px; font-size: 14px; color: var(--color-text-secondary); }
.acct form.list .list-row::before { display: none; }
.acct form.list input:not([type='checkbox']), .acct form.list select, .acct form.list textarea { min-width: 0; min-height: 44px; padding: 8px 14px; border: 0; border-radius: var(--radius-md); background: var(--color-bg-tertiary); color: var(--color-text-primary); font: inherit; font-size: 16px; }
.acct form.list textarea { min-height: 96px; resize: vertical; }
.acct form.list .btn { justify-self: start; margin-top: 8px; }
.acct [role='alert'] { color: var(--color-error-ink); }

@media (min-width: 1024px) {
  .acct { max-width: 640px; margin-inline: auto; padding-top: 26px; }
}
/* same chevron back link as the lesson, library and student pages */
.acct > a:first-child { gap: 2px; margin-left: -6px; }
</style>