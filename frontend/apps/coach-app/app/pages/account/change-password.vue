<script setup lang="ts">
import { newPasswordSchema } from '@gym-nexus/shared/utils'
definePageMeta({ middleware: 'auth' })

const { changePassword, coach } = useCoachAuth()
const minimum = computed(() => coach.value?.password_min_length ?? 8)
const current = ref('')
const next = ref('')
const confirm = ref('')
const saving = ref(false)
const message = ref('')
const success = ref(false)

async function submit() {
  if (saving.value) return
  success.value = false
  if (next.value !== confirm.value) {
    message.value = '兩次輸入的新密碼不一致'
    return
  }
  const result = newPasswordSchema.safeParse(next.value)
  if (!result.success) {
    message.value = result.error.issues[0]!.message
    return
  }
  saving.value = true
  try {
    const result = await changePassword(current.value, next.value)
    success.value = result.success
    message.value = result.message || (result.success ? '密碼已更新' : '修改密碼失敗')
    if (result.success) current.value = next.value = confirm.value = ''
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="page--mobile acct">
    <NuxtLink class="btn" to="/account/settings"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 19l-7-7 7-7" /></svg>返回設定</NuxtLink>
    <h1>變更密碼</h1>
    <form class="card password-form" @submit.prevent="submit">
      <label>目前密碼<input v-model="current" class="input" type="password" autocomplete="current-password" required></label>
      <label>新密碼<input v-model="next" class="input" type="password" autocomplete="new-password" :minlength="minimum" maxlength="72" required></label>
      <small>新密碼長度為 {{ minimum }}–72 個字元，須含大小寫字母與數字</small>
      <label>確認新密碼<input v-model="confirm" class="input" type="password" autocomplete="new-password" :minlength="minimum" maxlength="72" required></label>
      <button type="submit" class="btn btn-primary" :disabled="saving">{{ saving ? '儲存中…' : '更新密碼' }}</button>
      <p v-if="message" :role="success ? 'status' : 'alert'">{{ message }}</p>
    </form>
  </div>
</template>

<style scoped>
.password-form { display: grid; gap: 16px; padding: 20px; }
.password-form label { display: grid; gap: 6px; }
.acct { display: grid; gap: 16px; align-content: start; padding-top: 16px; }
.acct h1 { font-size: 34px; line-height: 1.15; font-weight: 700; letter-spacing: -0.01em; color: var(--color-text-primary); }
.acct h2, .acct p, .acct ul, .acct dl { margin: 0; padding: 0; }
.acct h2 { font-size: 20px; font-weight: 700; color: var(--color-text-primary); }
.acct p { color: var(--color-text-secondary); }
.acct > a:first-child { justify-self: start; display: inline-flex; align-items: center; min-height: 44px; padding: 0; background: none; box-shadow: none; color: var(--color-accent-ink); font-weight: 600; text-decoration: none; }
.acct [role='alert'] { color: var(--color-error-ink); }

@media (min-width: 1024px) {
  .acct { max-width: 560px; margin-inline: auto; padding-top: 26px; }
}
/* same chevron back link as the lesson, library and student pages */
.acct > a:first-child { gap: 2px; margin-left: -6px; }
</style>
