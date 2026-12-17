<script setup lang="ts">
import { normalizeContactPhone, contactPhonePattern } from '@gym-nexus/shared/utils'
import { toLocalDateString } from '@gym-nexus/shared/utils'
/**
 * 完成資料頁面
 *
 * 社群登入後，若會員資料不完整，導向此頁面補充必要資訊。
 * 流程：輸入手機 → POST /api/member/me/phone/otp 發送驗證碼
 *     → 輸入驗證碼與選填資料 → POST /api/member/me/complete-profile（伺服器端驗證驗證碼）
 * 需要會員登入（X-Member-Token）；尚未綁定會員的社群帳號會看到登入指引。
 */
import type { CompleteProfileInput } from '../../types/auth'

definePageMeta({
  layout: false,
  middleware: [],
})

type Step = 'checking' | 'no-session' | 'phone' | 'verify'

const PHONE_PATTERN = /^09\d{8}$/
const RESEND_COOLDOWN_SECONDS = 60

const { member, checkAuth, sendPhoneVerification, completeProfile } = useMemberAuth()
const toast = useToast()

const step = ref<Step>('checking')
const form = reactive({
  fullName: '',
  phone: '',
  otpCode: '',
  gender: '' as '' | 'MALE' | 'FEMALE' | 'OTHER',
  birthday: '',
  emergencyContact: '',
  emergencyPhone: '',
})

const phoneError = ref('')
const codeError = ref('')
const formError = ref('')
const devCode = ref('')
const isSending = ref(false)
const isSubmitting = ref(false)
const cooldown = ref(0)
let cooldownTimer: ReturnType<typeof setInterval> | null = null

const genderOptions = [
  { value: 'MALE', label: '男' },
  { value: 'FEMALE', label: '女' },
  { value: 'OTHER', label: '其他' },
] as const

const cleanPhone = computed(() => form.phone.replace(/[-\s]/g, ''))

const maxBirthday = computed(() => {
  const date = new Date()
  date.setFullYear(date.getFullYear() - 16)
  return toLocalDateString(date)
})

const socialDisplayName = (): string => {
  try {
    const raw = sessionStorage.getItem('oauth_social_info')
    const info = raw ? JSON.parse(raw) as { displayName?: string } : null
    return info?.displayName || ''
  } catch {
    return ''
  }
}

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
  phoneError.value = ''
  formError.value = ''
  if (!PHONE_PATTERN.test(cleanPhone.value)) {
    phoneError.value = '請輸入有效的手機號碼（09 開頭，共 10 碼）'
    return
  }

  isSending.value = true
  try {
    const result = await sendPhoneVerification(cleanPhone.value)
    if (!result.success) {
      phoneError.value = result.message
      if (result.code === 'UNAUTHORIZED') step.value = 'no-session'
      return
    }
    devCode.value = result.otp || ''
    form.otpCode = ''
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

const changePhone = () => {
  step.value = 'phone'
  codeError.value = ''
  formError.value = ''
}

const buildBody = (): CompleteProfileInput => {
  const body: CompleteProfileInput = { phone: cleanPhone.value, otpCode: form.otpCode.trim() }
  const fullName = form.fullName.trim()
  if (fullName) body.fullName = fullName
  if (form.gender) body.gender = form.gender
  if (form.birthday) body.birthday = form.birthday
  if (form.emergencyContact.trim()) body.emergencyContact = form.emergencyContact.trim()
  const emergencyPhone = normalizeContactPhone(form.emergencyPhone)
  if (emergencyPhone) body.emergencyPhone = emergencyPhone
  return body
}

const submit = async () => {
  codeError.value = ''
  formError.value = ''
  if (!/^\d{6}$/.test(form.otpCode.trim())) {
    codeError.value = '請輸入 6 位數驗證碼'
    return
  }
  const fullName = form.fullName.trim()
  if (fullName && fullName.length < 2) {
    formError.value = '姓名至少 2 個字元'
    return
  }
  const emergencyPhone = normalizeContactPhone(form.emergencyPhone)
  if (emergencyPhone && !contactPhonePattern.test(emergencyPhone)) {
    formError.value = '請輸入有效的緊急聯絡電話'
    return
  }

  isSubmitting.value = true
  try {
    const result = await completeProfile(buildBody())
    if (result.success) {
      sessionStorage.removeItem('oauth_social_info')
      toast.success('資料已完成')
      await navigateTo('/')
      return
    }

    switch (result.code) {
      case 'WRONG_CODE':
        codeError.value = result.attemptsRemaining
          ? `驗證碼錯誤，還可再試 ${result.attemptsRemaining} 次`
          : '驗證碼錯誤次數過多，請重新發送驗證碼'
        form.otpCode = ''
        break
      case 'INVALID_OTP':
      case 'MAX_ATTEMPTS':
        codeError.value = `${result.message}，請重新發送驗證碼`
        form.otpCode = ''
        break
      case 'PHONE_TAKEN':
        step.value = 'phone'
        phoneError.value = result.message
        break
      case 'UNAUTHORIZED':
        step.value = 'no-session'
        break
      default:
        formError.value = result.message
    }
  } finally {
    isSubmitting.value = false
  }
}

onMounted(async () => {
  const authenticated = await checkAuth()
  if (!authenticated || !member.value) {
    step.value = 'no-session'
    return
  }
  form.fullName = member.value.full_name || socialDisplayName()
  form.phone = member.value.phone || ''
  step.value = 'phone'
})

onUnmounted(() => {
  if (cooldownTimer) clearInterval(cooldownTimer)
})
</script>

<template>
  <main class="page--mobile stage" aria-live="polite">
    <!-- 檢查登入狀態 -->
    <div v-if="step === 'checking'" class="center">
      <div class="spinner" role="status" aria-label="載入中" />
    </div>

    <!-- 尚未登入 / 尚未綁定會員 -->
    <section v-else-if="step === 'no-session'" class="card state rise" data-testid="no-session">
      <span class="state__art">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M12 8v4M12 16h.01" /></svg>
      </span>
      <h1>尚未綁定會員</h1>
      <p>此社群帳號尚未連結任何會員資料。請先使用會員手機號碼登入；如尚未成為會員，請洽櫃台辦理。</p>
      <NuxtLink to="/login" class="btn btn-primary btn-large">前往登入</NuxtLink>
    </section>

    <template v-else>
      <div class="topbar rise">
        <button v-if="step === 'verify'" type="button" class="icon-btn" aria-label="更改號碼" @click="changePhone">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
        </button>
        <span v-else />
      </div>
      <div class="steps rise" style="--i: 1" role="progressbar" aria-valuemin="1" :aria-valuenow="step === 'phone' ? 1 : 2" aria-valuemax="2">
        <i class="on" /><i :class="{ on: step === 'verify' }" />
      </div>
      <p class="eyebrow rise" style="--i: 1">步驟 {{ step === 'phone' ? 1 : 2 }} / 2</p>

      <!-- Step 1：手機號碼 -->
      <form v-if="step === 'phone'" novalidate @submit.prevent="sendCode">
        <h1 class="ptitle rise" style="--i: 2">完成會員資料</h1>
        <p class="psub rise" style="--i: 3">請驗證您的手機號碼，我們會發送 6 位數驗證碼。</p>

        <div class="card card--flush rise" style="--i: 4">
          <section class="form-section stack">
            <div class="field">
              <label class="field__label" for="cp-name">姓名</label>
              <input id="cp-name" v-model="form.fullName" class="input" type="text" autocomplete="name" placeholder="請輸入您的姓名">
            </div>
            <div class="field">
              <label class="field__label" for="cp-phone">手機號碼 <span class="req-mark">*</span></label>
              <input
                id="cp-phone"
                v-model="form.phone"
                class="input"
                :class="{ 'input--invalid': phoneError }"
                type="tel"
                inputmode="tel"
                autocomplete="tel"
                placeholder="0912 345 678"
                :aria-invalid="!!phoneError"
                aria-describedby="phone-error"
              >
              <span v-if="phoneError" id="phone-error" class="field__error" role="alert">{{ phoneError }}</span>
            </div>
          </section>
          <div class="form-actions">
            <button type="submit" class="btn btn-primary btn-large btn-block" :disabled="isSending">
              {{ isSending ? '發送中…' : '發送驗證碼' }}
            </button>
          </div>
        </div>
      </form>

      <!-- Step 2：驗證碼 + 選填資料 -->
      <form v-else novalidate @submit.prevent="submit">
        <h1 class="ptitle rise" style="--i: 2">輸入驗證碼</h1>
        <p class="psub rise" style="--i: 3">
          驗證碼已發送至 <b class="num strong">{{ cleanPhone }}</b>，5 分鐘內有效。
          <button type="button" class="inline-link" @click="changePhone">更改號碼</button>
        </p>

        <div class="card card--flush rise" style="--i: 4">
          <section class="form-section">
            <h2 class="form-section__title">驗證手機</h2>
            <p class="form-section__desc">請輸入簡訊中的 6 位數驗證碼</p>
            <div class="field">
              <label class="field__label" for="cp-code">驗證碼 <span class="req-mark">*</span></label>
              <input
                id="cp-code"
                v-model="form.otpCode"
                class="input code"
                :class="{ 'input--invalid': codeError }"
                type="text"
                inputmode="numeric"
                autocomplete="one-time-code"
                maxlength="6"
                placeholder="000000"
                :aria-invalid="!!codeError"
                aria-describedby="code-error"
              >
              <span v-if="codeError" id="code-error" class="field__error" role="alert">{{ codeError }}</span>
            </div>
            <div class="otp-row">
              <button type="button" class="linkb" :disabled="cooldown > 0 || isSending" @click="resendCode">
                <span v-if="cooldown > 0" class="timer">
                  <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
                    <circle cx="16" cy="16" r="13" fill="none" stroke="var(--color-bg-tertiary)" stroke-width="3" />
                    <circle
                      cx="16" cy="16" r="13" fill="none" stroke="var(--color-accent)" stroke-width="3"
                      stroke-linecap="round" stroke-dasharray="81.7"
                      :stroke-dashoffset="81.7 * (1 - cooldown / 60)"
                    />
                  </svg>
                  <span>{{ cooldown }}</span>
                </span>
                {{ cooldown > 0 ? '秒後可重新發送' : '重新發送驗證碼' }}
              </button>
            </div>
            <div v-if="devCode" class="alert alert--info">
              <span>開發模式驗證碼：<b class="num">{{ devCode }}</b></span>
            </div>
          </section>

          <section class="form-section">
            <h2 class="form-section__title">選填資料<span class="badge opt">選填</span></h2>
            <p class="form-section__desc">可稍後於「個人資料」補充</p>
            <div class="stack">
              <div class="field">
                <span id="cp-gender" class="field__label">性別</span>
                <div class="segmented sb" role="group" aria-labelledby="cp-gender">
                  <button
                    v-for="option in genderOptions"
                    :key="option.value"
                    type="button"
                    :aria-pressed="form.gender === option.value"
                    @click="form.gender = option.value"
                  >
                    {{ option.label }}
                  </button>
                </div>
              </div>
              <div class="field">
                <label class="field__label" for="cp-birthday">生日</label>
                <input id="cp-birthday" v-model="form.birthday" class="input" type="date" :max="maxBirthday">
              </div>
              <div class="field">
                <label class="field__label" for="cp-ec">緊急聯絡人</label>
                <input id="cp-ec" v-model="form.emergencyContact" class="input" type="text" maxlength="100" placeholder="聯絡人姓名">
              </div>
              <div class="field">
                <label class="field__label" for="cp-ep">緊急聯絡電話</label>
                <input id="cp-ep" v-model="form.emergencyPhone" class="input" type="tel" inputmode="tel" placeholder="0912 345 678">
              </div>
            </div>
          </section>

          <p v-if="formError" class="alert alert--error err" role="alert">{{ formError }}</p>

          <div class="form-actions">
            <button type="submit" class="btn btn-primary btn-large btn-block" :disabled="isSubmitting">
              {{ isSubmitting ? '送出中…' : '完成' }}
            </button>
          </div>
        </div>
      </form>
    </template>
  </main>
</template>

<style scoped>
.stage { min-height: 100vh; min-height: 100dvh; padding: 8px 20px 20px; padding-top: calc(8px + var(--safe-area-top, 0px)); background: var(--color-bg-secondary); }
.center { display: grid; place-items: center; min-height: 60vh; }
.topbar { display: flex; align-items: center; padding: 14px 0 4px; min-height: 58px; }
.topbar .icon-btn { width: 44px; height: 44px; background: var(--color-bg-primary); box-shadow: var(--shadow-sm); }
.steps { display: flex; gap: 6px; margin: 6px 0 14px; }
.steps i { height: 5px; flex: 1; border-radius: 3px; background: var(--color-bg-tertiary); }
.steps i.on { background: var(--color-accent-fill); }
.ptitle { font-size: 34px; line-height: 1.2; font-weight: 700; letter-spacing: -0.01em; margin: 8px 0 6px; }
.psub { font-size: 15px; color: var(--color-text-secondary); margin: 0 0 20px; line-height: 1.5; }
.strong { color: var(--color-text-primary); }
.inline-link {
  display: inline-flex; align-items: center; min-height: 44px; padding: 0; border: 0; background: none;
  font: 600 15px/1 var(--font-body); color: var(--color-accent); cursor: pointer;
}
.stack { display: flex; flex-direction: column; gap: 18px; }
.req-mark { color: var(--color-error-ink); }
.code {
  text-align: center; font: 700 28px/1 var(--font-display); letter-spacing: 0.35em;
  padding-left: 0.35em; height: 56px; font-variant-numeric: tabular-nums;
}
.otp-row { display: flex; align-items: center; margin-top: 10px; }
.linkb {
  display: inline-flex; align-items: center; gap: 10px; min-height: 44px; padding: 0; border: 0; background: none;
  font: 500 14px/1 var(--font-body); color: var(--color-text-secondary); cursor: pointer;
}
.linkb:not(:disabled) { color: var(--color-accent); font-weight: 600; }
.linkb:disabled { cursor: default; }
.timer { position: relative; width: 32px; height: 32px; flex: none; }
.timer svg { transform: rotate(-90deg); }
.timer span { position: absolute; inset: 0; display: grid; place-items: center; font-size: 11px; font-weight: 700; color: var(--color-text-primary); }
.opt { margin-left: 8px; vertical-align: 2px; }
.sb { display: flex; width: 100%; }
.sb button { flex: 1; height: 40px; }
.err { margin: 0 var(--space-lg); }
.form-actions .btn { flex: 1; }

.state { text-align: center; display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 32px 24px 28px; margin-top: 24px; }
.state h1 { font-size: 22px; font-weight: 700; }
.state p { margin: 0; font-size: 15px; color: var(--color-text-secondary); line-height: 1.55; max-width: 300px; }
.state .btn { margin-top: 16px; min-width: 200px; }
.state__art { width: 72px; height: 72px; border-radius: 50%; display: grid; place-items: center; margin-bottom: 8px; background: var(--color-accent-light); color: var(--color-accent-ink); }

.spinner {
  width: 32px; height: 32px; border-radius: 50%;
  border: 3px solid var(--color-bg-tertiary); border-top-color: var(--color-accent);
  animation: spin 0.8s linear infinite;
}
@media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
</style>
