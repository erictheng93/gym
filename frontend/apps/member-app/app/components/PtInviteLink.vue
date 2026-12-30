<script setup lang="ts">
import { useMemberPt } from '../composables/useMemberPt'
import { otpRequestSchema } from '../schemas/auth.schema'
import { extractErrorMessage } from '../utils/apiHelpers'
import { ptInvitePath } from '../utils/ptInvite'

const props = defineProps<{ groupId: string; sender?: boolean }>()
const pt = props.sender ? useMemberPt() : undefined
const showPhone = ref(false)
const phone = ref('')
const sending = ref(false)
const sent = ref(false)
const error = ref('')
const copied = ref(false)
const manualLink = ref('')

async function shareLink() {
  const url = window.location.origin + ptInvitePath(props.groupId) + '&openExternalBrowser=1'
  showPhone.value = !!props.sender
  copied.value = false
  manualLink.value = ''
  if (props.sender && navigator.share) {
    try {
      await navigator.share({ title: '小班課邀請', url })
      return
    } catch (cause) {
      if (cause instanceof Error && cause.name === 'AbortError') return
    }
  }
  try {
    await navigator.clipboard.writeText(url)
    copied.value = true
  } catch {
    manualLink.value = url
  }
}

async function notifyPartner() {
  if (!pt || !phone.value || sending.value) return
  sent.value = false
  const parsed = otpRequestSchema.shape.phone.safeParse(phone.value)
  if (!parsed.success) {
    error.value = parsed.error.issues[0]?.message ?? '請輸入有效的手機號碼'
    return
  }
  sending.value = true
  error.value = ''
  try {
    await pt.invite(props.groupId, phone.value)
    phone.value = ''
    sent.value = true
  } catch (cause) {
    error.value = extractErrorMessage(cause, '傳送失敗，請稍後再試')
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <div class="invite-link">
    <p v-if="!sender">若無法登入，請改用手機瀏覽器開啟</p>
    <button type="button" class="btn btn-secondary" @click="shareLink">{{ sender ? '邀請夥伴' : '複製連結' }}</button>
    <p v-if="copied" role="status">已複製邀請連結</p>
    <label v-if="manualLink">請手動複製邀請連結
      <input class="input" readonly :value="manualLink" @focus="($event.target as HTMLInputElement).select()">
    </label>
    <form v-if="showPhone" @submit.prevent="notifyPartner">
      <label>夥伴手機號碼（選填）
        <input
          v-model.trim="phone" type="tel" class="input" maxlength="50" autocomplete="off" :disabled="sending"
          @input="sent = false; error = ''"
        >
      </label>
      <button class="btn btn-primary" type="submit" :disabled="!phone || sending">{{ sending ? '傳送中…' : '傳送 APP 通知' }}</button>
      <p v-if="sent" role="status">若對方是本館會員，會收到通知</p>
      <p v-if="error" role="alert">{{ error }}</p>
    </form>
  </div>
</template>

<style scoped>
.invite-link, form, label { display: grid; gap: 8px; min-width: 0; }
.invite-link { padding: 12px 0; }
.btn { min-height: 44px; }
p { font-size: 14px; color: var(--color-text-secondary); }
[role="alert"] { color: var(--color-error-ink); }
</style>
