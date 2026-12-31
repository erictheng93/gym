<script setup lang="ts">
import { useSessionFetch } from '../../composables/useSessionFetch'

definePageMeta({ middleware: 'auth' })

const { coach, getAuthHeader } = useCoachAuth()
const sessionFetch = useSessionFetch()
const url = useRuntimeConfig().public.apiBaseUrl + '/api/coach/me/makeup_requests'
const form = reactive({ target_date: '', makeup_type: 'BOTH', requested_check_in: '', requested_check_out: '', reason: '' })
const latestDay = new Date(Date.now() + (8 - 24) * 3600000).toISOString().slice(0, 10)
const requests = ref<{ id: string; target_date: string; request_status: string }[]>([])
const labels: Record<string, string> = { PENDING: '待審核', APPROVED: '已核准', REJECTED: '已駁回', CANCELLED: '已取消' }
const notice = ref('')
const busy = ref(false)
const loadError = ref('')
let loadSeq = 0
async function load() {
  const seq = ++loadSeq
  loadError.value = ''
  try {
    const response = await sessionFetch<{ data: typeof requests.value }>(url, { headers: getAuthHeader() })
    if (seq === loadSeq) requests.value = response.data
  } catch {
    if (seq === loadSeq) loadError.value = '無法載入申請紀錄'
  }
}
onMounted(load)

async function submit() {
  if (!coach.value || busy.value) return
  busy.value = true
  try {
    await sessionFetch(url, { method: 'POST', headers: getAuthHeader(), body: {
      ...form, employee_id: coach.value.id, branch_id: coach.value.branch_id,
      requested_check_in: form.makeup_type === 'CHECK_OUT' ? null : form.requested_check_in,
      requested_check_out: form.makeup_type === 'CHECK_IN' ? null : form.requested_check_out
    } })
    notice.value = '已送出補打卡申請'
    form.reason = ''
    void load()
  } catch (error) {
    notice.value = (error as { data?: { error?: string } }).data?.error || '補打卡申請失敗'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="page--mobile acct">
    <NuxtLink to="/account"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 19l-7-7 7-7" /></svg>返回個人資料</NuxtLink>
    <h1>補打卡申請</h1>
    <form class="list" @submit.prevent="submit">
      <label class="list-row">打卡日期<input v-model="form.target_date" type="date" :max="latestDay" required></label>
      <label class="list-row">補打卡類型<select v-model="form.makeup_type">
        <option value="BOTH">上下班</option><option value="CHECK_IN">上班</option><option value="CHECK_OUT">下班</option>
      </select></label>
      <label v-if="form.makeup_type !== 'CHECK_OUT'" class="list-row">上班時間<input v-model="form.requested_check_in" type="time" required></label>
      <label v-if="form.makeup_type !== 'CHECK_IN'" class="list-row">下班時間<input v-model="form.requested_check_out" type="time" required></label>
      <p v-if="form.makeup_type === 'BOTH' && form.requested_check_out && form.requested_check_out < form.requested_check_in" role="status">下班時間為隔天</p>
      <label class="list-row">原因<textarea v-model="form.reason" required maxlength="2000" /></label>
      <button class="btn btn-primary" :disabled="busy || !coach">{{ busy ? '送出中…' : '送出申請' }}</button>
    </form>
    <p role="status">{{ notice }}</p>
    <h2>最近申請</h2>
    <p v-if="loadError" role="alert">{{ loadError }}</p>
    <ul class="list">
      <li v-for="item in requests" :key="item.id" class="list-row">{{ item.target_date }} <span>{{ labels[item.request_status] || item.request_status }}</span></li>
    </ul>
  </main>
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