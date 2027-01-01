<script setup lang="ts">
import { useSessionFetch } from '../../composables/useSessionFetch'
definePageMeta({ middleware: 'auth' })
const { coach, fetchCoach, logout, getAuthHeader } = useCoachAuth()
const sessionFetch = useSessionFetch()
const apiUrl = useRuntimeConfig().public.apiBaseUrl
const phone = ref(coach.value?.phone ?? '')
const isSaving = ref(false)
const error = ref('')
const saved = ref(false)

async function saveContact() {
  if (isSaving.value) return
  isSaving.value = true
  error.value = ''
  saved.value = false
  try {
    const result = await sessionFetch<{ data: { phone: string | null } }>(`${apiUrl}/api/coach/me`, {
      method: 'PATCH',
      headers: getAuthHeader(),
      body: { phone: phone.value.trim() || null },
    })
    phone.value = result.data.phone ?? ''
    await fetchCoach()
    saved.value = true
  } catch (cause) {
    error.value = (cause as { data?: { error?: string } }).data?.error || '儲存電話失敗，請稍後再試'
  } finally {
    isSaving.value = false
  }
}

const loggingOut = ref(false)
async function signOut() {
  if (loggingOut.value) return
  const warning = useOfflineSync().pendingLogoutWarning()
  if (warning && !confirm(warning)) return
  loggingOut.value = true
  try { await logout() }
  finally { loggingOut.value = false }
}
</script>

<template>
  <div class="page--mobile acct">
    <NuxtLink class="btn" to="/account"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 19l-7-7 7-7" /></svg>返回個人資料</NuxtLink>
    <h1>設定</h1>
    <form class="list" @submit.prevent="saveContact">
      <label class="list-row">
        聯絡電話
        <input v-model="phone" type="tel" autocomplete="tel" maxlength="50" class="input" @input="saved = false">
      </label>
      <span v-if="error" role="alert">{{ error }}</span>
      <span v-if="saved" role="status">聯絡電話已儲存</span>
      <button type="submit" class="btn btn-primary" :disabled="isSaving">{{ isSaving ? '儲存中…' : '儲存聯絡電話' }}</button>
    </form>
    <div class="list">
      <NuxtLink to="/account/change-password" class="list-row list-row--interactive">變更密碼</NuxtLink>
    </div>
    <button type="button" class="btn btn-danger" :disabled="loggingOut" @click="signOut">{{ loggingOut ? '登出中…' : '登出' }}</button>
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