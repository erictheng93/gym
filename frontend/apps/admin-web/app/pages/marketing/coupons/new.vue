<script lang="ts">
const DISCOUNT_TYPE_OPTIONS = [
  { value: 'PERCENTAGE', label: '百分比折扣' },
  { value: 'FIXED', label: '固定金額折扣' }
]

</script>

<script setup lang="ts">
import { toLocalDateString, formatCurrency } from '@gym-nexus/shared/utils'
/**
 * 新增優惠券頁面
 */
import { MESSAGES } from '~/constants'
import { createCouponSchema, type CouponFormInput } from '~/schemas/coupon.schema'
import { useZodFormValidation } from '~/composables/core/useZodFormValidation'
import { useFormSubmit } from '~/composables/useFormSubmit'

definePageMeta({
  middleware: 'auth'
})

const router = useRouter()
const { createCoupon } = useCoupons()
const { plans, fetchPlans } = usePlans()

// Form state
const initialData: CouponFormInput = {
  code: '',
  name: '',
  discountType: 'PERCENTAGE',
  discountValue: 10,
  minPurchase: 0,
  maxDiscount: null,
  usageLimit: null,
  usageLimitPerMember: 1,
  applicablePlans: null,
  validFrom: toLocalDateString(),
  validUntil: ''
}

const {
  formData: form,
  errors,
  validate,
  setError,
  clearErrors
} = useZodFormValidation(createCouponSchema, initialData)

const { isSubmitting, submit } = useFormSubmit()

// Generate random code
const generateCode = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let code = ''
  for (let i = 0; i < 8; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length))
  }
  form.code = code
}

const planNameById = computed(() => new Map(plans.value.map(p => [p.id, p.name])))
const selectedPlanNames = computed(() =>
  (form.applicablePlans || []).map(id => planNameById.value.get(id)).filter(Boolean).join('、') || '所有方案'
)
const togglePlan = (id: string, checked: boolean) => {
  form.applicablePlans = checked
    ? [...(form.applicablePlans || []), id]
    : form.applicablePlans?.filter(x => x !== id) || null
}
const previewDate = (d: string) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('zh-TW') : '—')

// Initial load
onMounted(async () => {
  await fetchPlans()
  generateCode()
  // Set default end date to 30 days from now
  const endDate = new Date()
  endDate.setDate(endDate.getDate() + 30)
  form.validUntil = toLocalDateString(endDate)
})

// Form submission
const handleSubmit = async () => {
  clearErrors()

  if (!validate()) return

  await submit(
    async () => {
      // createCoupon shows the backend's error itself and returns null on failure
      const result = await createCoupon({
        code: form.code,
        name: form.name,
        discountType: form.discountType,
        discountValue: form.discountValue,
        minPurchase: form.minPurchase || undefined,
        maxDiscount: form.discountType === 'PERCENTAGE' && form.maxDiscount ? form.maxDiscount : undefined,
        usageLimit: form.usageLimit || undefined,
        usageLimitPerMember: form.usageLimitPerMember,
        validFrom: form.validFrom,
        validUntil: form.validUntil,
        applicablePlans: form.applicablePlans?.length ? form.applicablePlans : undefined
      })
      if (!result) {
        throw new Error('建立優惠券失敗')
      }
      return result
    },
    {
      successMessage: '已成功建立優惠券',
      showErrorToast: false,
      onSuccess: async () => { await router.push('/marketing/coupons') },
      onError: (error) => setError('submit', error.message)
    }
  )
}
</script>

<template>
  <div class="page">
    <PageHeader
      title="新增優惠券"
      description="設定優惠券的折扣方式與使用條件"
      back-to="/marketing/coupons"
      :back-label="MESSAGES.ACTIONS.BACK"
    />

    <div class="bento form-wrap">
      <form class="card card--flush span-8" @submit.prevent="handleSubmit">
        <section class="form-section">
          <h2 class="form-section__title">基本資訊</h2>
          <p class="form-section__desc">優惠碼供會員結帳時輸入，建議使用易記的英文字母與數字。</p>
          <div class="form-grid">
            <div class="field full">
              <label class="field__label" for="coupon-code">優惠碼（最多 20 字）</label>
              <div class="field__row">
                <input
                  id="coupon-code"
                  v-model="form.code"
                  type="text"
                  class="input mono"
                  maxlength="20"
                  placeholder="例：NEWMEMBER10"
                />
                <button type="button" class="btn btn-secondary gen-btn" @click="generateCode">產生</button>
              </div>
              <span v-if="errors.code" class="field__error">{{ errors.code }}</span>
            </div>

            <FormInput
              v-model="form.name"
              class="full"
              label="優惠券名稱"
              placeholder="例：新會員折扣"
              :required="true"
              :error="errors.name"
            />
          </div>
        </section>

        <section class="form-section">
          <h2 class="form-section__title">折扣設定</h2>
          <p class="form-section__desc">選擇折扣方式並設定門檻與上限。折扣上限僅百分比折扣適用，留空表示無上限。</p>
          <div class="form-grid">
            <div class="field full">
              <span class="field__label">折扣類型</span>
              <div class="segmented type-seg" role="group" aria-label="折扣類型">
                <button
                  v-for="opt in DISCOUNT_TYPE_OPTIONS"
                  :key="opt.value"
                  type="button"
                  :aria-pressed="form.discountType === opt.value"
                  @click="form.discountType = opt.value as typeof form.discountType"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>

            <FormInput
              v-model="form.discountValue"
              :label="form.discountType === 'PERCENTAGE' ? '折扣百分比 (%)' : '折扣金額 (NT$)'"
              type="number"
              :placeholder="form.discountType === 'PERCENTAGE' ? '例：10' : '例：500'"
              :min="1"
              :max="form.discountType === 'PERCENTAGE' ? 100 : undefined"
              :required="true"
              :error="errors.discountValue"
            />

            <div class="field">
              <label class="field__label" for="minpurchase-f">最低消費門檻</label>
              <div class="prefix-wrap">
                <b>NT$</b>
                <input id="minpurchase-f" :value="form.minPurchase" type="number" class="input" placeholder="0 表示無門檻" min="0" @input="form.minPurchase = Number(($event.target as HTMLInputElement).value)" />
              </div>
              <span class="field__hint">0 表示無門檻</span>
            </div>

            <div v-if="form.discountType === 'PERCENTAGE'" class="field">
              <label class="field__label" for="maxdiscount-f">折扣上限</label>
              <div class="prefix-wrap">
                <b>NT$</b>
                <input id="maxdiscount-f" :value="form.maxDiscount" type="number" class="input" placeholder="留空表示無上限" min="0" @input="form.maxDiscount = ($event.target as HTMLInputElement).value === '' ? null : Number(($event.target as HTMLInputElement).value)" />
              </div>
              <span class="field__hint">僅百分比折扣適用，留空表示無上限</span>
            </div>
          </div>
        </section>

        <section class="form-section">
          <h2 class="form-section__title">使用限制</h2>
          <p class="form-section__desc">控制總量與每位會員可使用的次數。</p>
          <div class="form-grid">
            <FormInput
              v-model="form.usageLimit"
              label="總使用次數上限"
              type="number"
              placeholder="留空表示無限制"
              :min="1"
            />

            <FormInput
              v-model="form.usageLimitPerMember"
              label="每人使用次數上限"
              type="number"
              placeholder="1"
              :min="1"
            />
          </div>
        </section>

        <section class="form-section">
          <h2 class="form-section__title">有效期間</h2>
          <p class="form-section__desc">結束日期不得早於開始日期。</p>
          <div class="form-grid">
            <FormDatePicker
              v-model="form.validFrom"
              label="開始日期"
              :required="true"
              :error="errors.validFrom"
            />

            <FormDatePicker
              v-model="form.validUntil"
              label="結束日期"
              :required="true"
              :min="form.validFrom"
              :error="errors.validUntil"
            />
          </div>
        </section>

        <section class="form-section">
          <h2 class="form-section__title">適用方案</h2>
          <p class="form-section__desc">不選擇表示適用所有方案。</p>
          <div class="plans">
            <label v-for="plan in plans" :key="plan.id" class="plan">
              <input
                type="checkbox"
                :value="plan.id"
                :checked="form.applicablePlans?.includes(plan.id)"
                @change="togglePlan(plan.id, ($event.target as HTMLInputElement).checked)"
              />
              <b>{{ plan.name }}</b>
              <span>{{ formatCurrency(plan.price ?? 0) }}</span>
            </label>
          </div>
        </section>

        <div v-if="errors.submit" class="alert alert--error submit-error" role="alert">
          {{ errors.submit }}
        </div>

        <div class="form-actions">
          <button type="button" class="btn btn-ghost" @click="router.back()">
            {{ MESSAGES.FORM.CANCEL }}
          </button>
          <button type="submit" class="btn btn-primary" :disabled="isSubmitting">
            <svg v-if="isSubmitting" class="spin" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-6.219-8.56" />
            </svg>
            {{ isSubmitting ? MESSAGES.ACTIONS.CREATING : '建立優惠券' }}
          </button>
        </div>
      </form>

      <aside class="span-4 side-sticky" aria-label="即時預覽">
        <p class="eyebrow">即時預覽</p>
        <MarketingCouponTicket size="sm" :discount-type="form.discountType" :discount-value="Number(form.discountValue) || 0">
          <div class="ticket__name">{{ form.name || '優惠券名稱' }}</div>
          <code class="code">{{ form.code || '—' }}</code>
          <div class="ticket__foot">
            <span>{{ previewDate(form.validFrom) }} ~ {{ previewDate(form.validUntil) }}</span>
          </div>
        </MarketingCouponTicket>
        <section class="card card-pad">
          <div class="mini-meta">
            <div><span>最低消費</span><b>{{ formatCurrency(Number(form.minPurchase) || 0) }}</b></div>
            <div><span>總使用上限</span><b>{{ form.usageLimit ? `${form.usageLimit} 次` : '無限制' }}</b></div>
            <div><span>每人上限</span><b>{{ form.usageLimitPerMember || 1 }} 次</b></div>
            <div><span>適用方案</span><b>{{ selectedPlanNames }}</b></div>
          </div>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.form-wrap { align-items: start; }
.prefix-wrap { position: relative; }
.prefix-wrap b { position: absolute; left: 14px; top: 50%; transform: translateY(-50%); font-size: var(--fs-callout); color: var(--color-text-secondary); font-weight: 600; pointer-events: none; }
.prefix-wrap .input { padding-left: 50px; }
.side-sticky { position: sticky; top: 24px; display: flex; flex-direction: column; gap: var(--card-gap); }
.field__row { display: flex; gap: 8px; }
.input.mono { font-family: var(--font-mono); letter-spacing: 0.06em; text-transform: uppercase; }
.gen-btn { height: 44px; }
.type-seg { width: 100%; display: flex; }
.type-seg button { flex: 1; height: 38px; }
.submit-error { margin: 0 var(--space-lg) var(--space-md); }

.plans { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.plan {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 56px;
  padding: 10px 16px;
  border-radius: var(--radius-lg);
  background: var(--color-bg-quaternary);
  cursor: pointer;
  transition: background var(--duration-fast), box-shadow var(--duration-normal) var(--ease-out);
}
.plan:has(input:checked) { background: var(--color-accent-light); box-shadow: inset 0 0 0 1.5px var(--color-accent); }
.plan input { width: 20px; height: 20px; accent-color: var(--color-accent); }
.plan b { flex: 1; font-weight: 600; }
.plan span { font-size: var(--fs-footnote); color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }

.mini-meta { display: grid; gap: 10px; font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.mini-meta div { display: flex; justify-content: space-between; gap: 12px; }
.mini-meta b { color: var(--color-text-primary); font-weight: 600; font-variant-numeric: tabular-nums; text-align: right; }

@media (max-width: 1100px) {
  .form-wrap > * { grid-column: 1 / -1; }
  .side-sticky { position: static; }
}
@media (max-width: 768px) {
  .plans { grid-template-columns: 1fr; }
}
</style>
