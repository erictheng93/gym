<script setup lang="ts">
/**
 * 變更 Email（兩步驟）
 * 1. 輸入新 Email → 發送驗證信（POST /api/member/me/email/otp）
 * 2. 輸入驗證碼 → 確認變更（POST /api/member/me/email）
 */
const props = defineProps<{ currentEmail: string | null }>()
const emit = defineEmits<{ changed: [email: string]; cancel: [] }>()

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const RESEND_COOLDOWN_SECONDS = 60

const { sendEmailVerification, changeEmail } = useMemberAuth()
const toast = useToast()

const step = ref<'email' | 'verify'>('email')
const email = ref('')
const otpCode = ref('')
const emailError = ref('')
const codeError = ref('')
const devCode = ref('')
const isSending = ref(false)
const isSubmitting = ref(false)
const cooldown = ref(0)
let cooldownTimer: ReturnType<typeof setInterval> | null = null

const cleanEmail = computed(() => email.value.trim().toLowerCase())

const startCooldown = () => {
  cooldown.value = RESEND_COOLDOWN_SECONDS
  if (cooldownTimer) clearInterval(cooldownTimer)
  cooldownTimer = setInterval(() => {
    cooldown.value--
    if (cooldown.value <= 0 && cooldownTimer) {
      clearInterval(cooldownTimer)
      cooldownTimer = null
    }
  }, 1000)
}

const sendCode = async () => {
  emailError.value = ''
  if (!EMAIL_PATTERN.test(cleanEmail.value)) {
    emailError.value = '請輸入有效的 Email'
    return
  }
  if (cleanEmail.value === (props.currentEmail || '').trim().toLowerCase()) {
    emailError.value = '這是您目前的 Email'
    return
  }

  isSending.value = true
  try {
    const result = await sendEmailVerification(cleanEmail.value)
    if (!result.success) {
      emailError.value = result.message
      return
    }
    devCode.value = result.otp || ''
    otpCode.value = ''
    codeError.value = ''
    step.value = 'verify'
    startCooldown()
    toast.success('驗證碼已發送')
  } finally {
    isSending.value = false
  }
}

const resendCode = async () => {
  if (cooldown.value > 0 || isSending.value) return
  await sendCode()
}

const editEmail = () => {
  step.value = 'email'
  codeError.value = ''
}

const submit = async () => {
  codeError.value = ''
  const code = otpCode.value.trim()
  if (!/^\d{6}$/.test(code)) {
    codeError.value = '請輸入 6 位數驗證碼'
    return
  }

  isSubmitting.value = true
  try {
    const result = await changeEmail(cleanEmail.value, code)
    if (result.success) {
      toast.success('Email 已更新')
      emit('changed', cleanEmail.value)
      return
    }

    switch (result.code) {
      case 'WRONG_CODE':
        codeError.value = result.attemptsRemaining
          ? `驗證碼錯誤，還可再試 ${result.attemptsRemaining} 次`
          : '驗證碼錯誤次數過多，請重新發送驗證碼'
        otpCode.value = ''
        break
      case 'INVALID_OTP':
      case 'MAX_ATTEMPTS':
        codeError.value = `${result.message}，請重新發送驗證碼`
        otpCode.value = ''
        break
      case 'EMAIL_TAKEN':
        step.value = 'email'
        emailError.value = result.message
        break
      default:
        codeError.value = result.message
    }
  } finally {
    isSubmitting.value = false
  }
}

onUnmounted(() => {
  if (cooldownTimer) clearInterval(cooldownTimer)
})
</script>

<template>
  <div class="email-card card card-pad" aria-live="polite">
    <!-- 步驟 1：新 Email -->
    <form v-if="step === 'email'" novalidate @submit.prevent="sendCode">
      <p class="email-intro">
        目前 Email <span class="email-current">{{ currentEmail || '未設定' }}</span>，
        變更前需驗證新信箱。
      </p>
      <div class="field">
        <label class="field__label" for="change-email">新 Email</label>
        <input
          id="change-email"
          v-model="email"
          class="input"
          type="email"
          inputmode="email"
          autocomplete="email"
          placeholder="example@email.com"
          :aria-invalid="!!emailError"
          aria-describedby="change-email-error"
        >
        <p v-if="emailError" id="change-email-error" class="field__error" role="alert">{{ emailError }}</p>
      </div>
      <div class="email-actions">
        <button type="button" class="btn btn-tinted-gray btn-large" :disabled="isSending" @click="emit('cancel')">
          取消
        </button>
        <button type="submit" class="btn btn-primary btn-large" :disabled="isSending">
          <span v-if="!isSending">發送驗證碼</span>
          <span v-else class="spin" aria-label="發送中" />
        </button>
      </div>
    </form>

    <!-- 步驟 2：驗證碼 -->
    <form v-else novalidate @submit.prevent="submit">
      <p class="email-intro">
        驗證碼已寄至 <span class="email-current">{{ cleanEmail }}</span>
        <button type="button" class="link-btn" @click="editEmail">更改 Email</button>
      </p>
      <div class="field">
        <label class="field__label" for="change-email-code">Email 驗證碼</label>
        <input
          id="change-email-code"
          v-model="otpCode"
          type="text"
          inputmode="numeric"
          autocomplete="one-time-code"
          maxlength="6"
          placeholder="6 位數驗證碼"
          class="input code-input"
          :aria-invalid="!!codeError"
          aria-describedby="change-email-code-error"
        >
        <p v-if="codeError" id="change-email-code-error" class="field__error" role="alert">{{ codeError }}</p>
        <p v-if="devCode" class="dev-code">開發模式驗證碼：{{ devCode }}</p>
      </div>
      <button
        type="button"
        class="link-btn resend"
        :disabled="cooldown > 0 || isSending"
        @click="resendCode"
      >
        {{ cooldown > 0 ? `${cooldown} 秒後可重新發送` : '重新發送驗證碼' }}
      </button>
      <div class="email-actions">
        <button type="button" class="btn btn-tinted-gray btn-large" :disabled="isSubmitting" @click="emit('cancel')">
          取消
        </button>
        <button type="submit" class="btn btn-primary btn-large" :disabled="isSubmitting">
          <span v-if="!isSubmitting">確認變更</span>
          <span v-else class="spin" aria-label="處理中" />
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.email-intro {
  margin: 0 0 16px;
  font-size: var(--fs-callout);
  line-height: 1.5;
  color: var(--color-text-secondary);
}

.email-current {
  color: var(--color-text-primary);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.field {
  margin-bottom: 12px;
}

.code-input {
  letter-spacing: 6px;
  font-variant-numeric: tabular-nums;
}

.dev-code {
  margin: 6px 0 0;
  font-size: var(--fs-caption);
  color: var(--color-warning-ink);
}

.link-btn {
  min-height: 44px;
  padding: 0 4px;
  border: 0;
  background: none;
  font: inherit;
  font-weight: 600;
  color: var(--color-accent);
  cursor: pointer;
}

.link-btn:disabled {
  color: var(--color-text-secondary);
  cursor: not-allowed;
}

.resend {
  display: block;
  font-size: var(--fs-footnote);
}

.email-actions {
  display: flex;
  gap: 12px;
  margin-top: 16px;
}

.email-actions .btn {
  flex: 1;
}
</style>
