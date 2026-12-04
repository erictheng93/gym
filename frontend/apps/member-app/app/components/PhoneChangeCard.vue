<script setup lang="ts">
/**
 * 變更手機號碼（兩步驟）
 * 1. 輸入新號碼 → 發送簡訊驗證碼（POST /api/member/me/phone/otp）
 * 2. 輸入驗證碼 → 確認變更（POST /api/member/me/phone）
 */
const props = defineProps<{ currentPhone: string | null }>()
const emit = defineEmits<{ changed: [phone: string]; cancel: [] }>()

const PHONE_PATTERN = /^09\d{8}$/
const RESEND_COOLDOWN_SECONDS = 60

const { sendPhoneVerification, changePhone } = useMemberAuth()
const toast = useToast()

const step = ref<'phone' | 'verify'>('phone')
const phone = ref('')
const otpCode = ref('')
const phoneError = ref('')
const codeError = ref('')
const devCode = ref('')
const isSending = ref(false)
const isSubmitting = ref(false)
const cooldown = ref(0)
let cooldownTimer: ReturnType<typeof setInterval> | null = null

const cleanPhone = computed(() => phone.value.replace(/[-\s]/g, ''))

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

/**
 * A failed send is shown on the form the member is looking at: the phone step, or the
 * code step for a resend. When SMS delivery failed the backend has already deleted the
 * previous code (a resend replaces it before sending), so the member is told it no longer works.
 */
const showSendFailure = (result: { message: string; code?: string }) => {
  if (step.value === 'phone' || result.code === 'PHONE_TAKEN') {
    step.value = 'phone'
    phoneError.value = result.message
    return
  }
  if (result.code === 'SMS_UNAVAILABLE') {
    devCode.value = ''
    otpCode.value = ''
    codeError.value = `${result.message}（先前的驗證碼已失效）`
    return
  }
  codeError.value = result.message
}

const sendCode = async () => {
  phoneError.value = ''
  if (!PHONE_PATTERN.test(cleanPhone.value)) {
    phoneError.value = '請輸入有效的手機號碼（09 開頭，共 10 碼）'
    return
  }
  if (cleanPhone.value === (props.currentPhone || '').replace(/[-\s]/g, '')) {
    phoneError.value = '這是您目前的手機號碼'
    return
  }

  isSending.value = true
  try {
    const result = await sendPhoneVerification(cleanPhone.value)
    if (!result.success) {
      showSendFailure(result)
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

const editPhone = () => {
  step.value = 'phone'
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
    const result = await changePhone(cleanPhone.value, code)
    if (result.success) {
      toast.success('手機號碼已更新')
      emit('changed', cleanPhone.value)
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
      case 'PHONE_TAKEN':
        step.value = 'phone'
        phoneError.value = result.message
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
  <div class="phone-card card card-pad" aria-live="polite">
    <!-- 步驟 1：新號碼 -->
    <form v-if="step === 'phone'" novalidate @submit.prevent="sendCode">
      <p class="phone-intro">
        目前號碼 <span class="phone-current">{{ currentPhone || '未設定' }}</span>，
        變更前需以簡訊驗證新號碼。
      </p>
      <div class="field">
        <label class="field__label" for="change-phone">新手機號碼</label>
        <input
          id="change-phone"
          v-model="phone"
          class="input"
          type="tel"
          inputmode="tel"
          autocomplete="tel"
          placeholder="0912 345 678"
          :aria-invalid="!!phoneError"
          aria-describedby="change-phone-error"
        >
        <p v-if="phoneError" id="change-phone-error" class="field__error" role="alert">{{ phoneError }}</p>
      </div>
      <div class="phone-actions">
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
      <p class="phone-intro">
        驗證碼已傳送至 <span class="phone-current">{{ cleanPhone }}</span>
        <button type="button" class="link-btn" @click="editPhone">更改號碼</button>
      </p>
      <div class="field">
        <label class="field__label" for="change-phone-code">簡訊驗證碼</label>
        <input
          id="change-phone-code"
          v-model="otpCode"
          type="text"
          inputmode="numeric"
          autocomplete="one-time-code"
          maxlength="6"
          placeholder="6 位數驗證碼"
          class="input code-input"
          :aria-invalid="!!codeError"
          aria-describedby="change-phone-code-error"
        >
        <p v-if="codeError" id="change-phone-code-error" class="field__error" role="alert">{{ codeError }}</p>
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
      <div class="phone-actions">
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
.phone-intro {
  margin: 0 0 16px;
  font-size: var(--fs-callout);
  line-height: 1.5;
  color: var(--color-text-secondary);
}

.phone-current {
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

.phone-actions {
  display: flex;
  gap: 12px;
  margin-top: 16px;
}

.phone-actions .btn {
  flex: 1;
}
</style>
