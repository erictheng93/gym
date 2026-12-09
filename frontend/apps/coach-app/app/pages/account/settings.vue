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

async function signOut() {
  const warning = useOfflineSync().pendingLogoutWarning()
  if (warning && !confirm(warning)) return
  await logout()
  await navigateTo('/login')
}
</script>

<template>
  <div class="page">
    <NuxtLink class="btn" to="/account">返回個人資料</NuxtLink>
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
    <button type="button" class="btn btn-danger" @click="signOut">登出</button>
  </div>
</template>
