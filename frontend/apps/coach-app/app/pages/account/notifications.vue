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
const reading = ref<string | null>(null)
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
    notices.value = response.data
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
  if (reading.value) return
  error.value = ''
  reading.value = notice.id
  try {
    const { data } = await sessionFetch<{ data: { readAt: string } }>(`${url}/${notice.id}/read`, {
      method: 'POST', headers: getAuthHeader(),
    })
    notice.readAt = data.readAt
  } catch {
    error.value = '無法標記已讀，請稍後再試。'
  } finally {
    reading.value = null
  }
}

onMounted(() => load())
</script>

<template>
  <div class="page">
    <NuxtLink class="btn" to="/account">返回個人資料</NuxtLink>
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
        <button v-if="!notice.readAt" type="button" class="btn" :disabled="Boolean(reading)" @click="markRead(notice)">標記已讀</button>
      </li>
    </ul>
    <button v-if="error" type="button" class="btn" :disabled="loading" @click="load(page)">重新載入</button>
    <button v-if="page > 1" type="button" class="btn" :disabled="loading" @click="load(page - 1)">上一頁</button>
    <button v-if="hasMore" type="button" class="btn" :disabled="loading" @click="load(page + 1)">下一頁</button>
  </div>
</template>
