<script lang="ts">
const shortDateFormatter = new Intl.DateTimeFormat('zh-TW', { month: '2-digit', day: '2-digit' })
</script>

<script setup lang="ts">
import { formatCurrency } from '@gym-nexus/shared/utils'
import type { MemberPayment, PaymentType } from '~/composables/usePayments'
import { PAYMENT_METHOD_LABELS, getPaymentStatusDisplay } from '~/composables/usePayments'

definePageMeta({
  middleware: 'auth'
})

const { handleError } = useApiError()
const { payments, summary, isLoading, hasMore, fetchPayments, loadMore } = usePayments()

const loadFirstPage = async () => {
  try {
    await fetchPayments()
  } catch (error) {
    handleError(error, { fallbackMessage: '無法載入付款紀錄' })
  }
}

const loadNextPage = async () => {
  try {
    await loadMore()
  } catch (error) {
    handleError(error, { fallbackMessage: '無法載入付款紀錄' })
  }
}

onMounted(() => {
  loadFirstPage()
})

const formatAmount = (amount: number, type: PaymentType) => {
  const formatted = formatCurrency(amount)
  // member's view: a payment is money out (no sign), a refund comes back to them
  return type === 'REFUND' ? `+${formatted}` : formatted
}

const formatShortDate = (dateStr: string | null) => {
  if (!dateStr) return '-'
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return '-'
  return shortDateFormatter.format(d)
}

const methodLabels = PAYMENT_METHOD_LABELS

// Group payments by month
const groupedPayments = computed(() => {
  const groups: Record<string, MemberPayment[]> = {}

  for (const payment of payments.value) {
    const date = payment.paymentDate ? new Date(payment.paymentDate) : new Date()
    const monthKey = `${date.getFullYear()} 年 ${date.getMonth() + 1} 月`

    const group = groups[monthKey]
    if (group) {
      group.push(payment)
    } else {
      groups[monthKey] = [payment]
    }
  }

  return Object.entries(groups).map(([month, items]) => ({
    month,
    items
  }))
})
</script>

<template>
  <main class="page--mobile">
    <div class="topbar">
      <NuxtLink to="/profile" class="icon-btn back-btn" aria-label="返回個人資料">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="15 18 9 12 15 6" />
        </svg>
      </NuxtLink>
    </div>
    <h1 class="ptitle">付款紀錄</h1>

    <div v-if="isLoading && payments.length === 0" class="loading">
      <p>載入中...</p>
    </div>

    <div v-else-if="payments.length === 0" class="empty-state">
      <div class="empty-state__art">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
          <rect x="1" y="4" width="22" height="16" rx="2" />
          <line x1="1" y1="10" x2="23" y2="10" />
        </svg>
      </div>
      <p class="empty-state__title">目前沒有付款紀錄</p>
    </div>

    <div v-else class="pay-grid">
      <section class="card hero" aria-label="累計支付">
        <span class="eyebrow">累計支付</span>
        <span class="display-number">{{ formatAmount(summary.totalPaid, 'INCOME') }}</span>
        <div v-if="summary.totalRefunded > 0" class="hero__split">
          <span>退款金額</span>
          <b>{{ formatAmount(summary.totalRefunded, 'REFUND') }}</b>
        </div>
      </section>

      <div class="pay-main">
        <template v-for="group in groupedPayments" :key="group.month">
          <div class="sec">
            <h2>{{ group.month }}</h2>
            <span class="footnote">{{ group.items.length }} 筆</span>
          </div>
          <div class="list pl">
            <div v-for="payment in group.items" :key="payment.id" class="list-row">
              <span class="tile" :class="payment.type === 'REFUND' ? 'tile--mint' : 'tile--sky'">
                <svg v-if="payment.type === 'REFUND'" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="9 14 4 9 9 4" />
                  <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
                </svg>
                <svg v-else width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="2" y="5" width="20" height="14" rx="2" />
                  <line x1="2" y1="10" x2="22" y2="10" />
                </svg>
              </span>
              <span class="list-row__main">
                <span class="t">{{ payment.planName || '其他款項' }}</span>
                <span class="sub">
                  {{ formatShortDate(payment.paymentDate) }}<template v-if="payment.paymentMethod"> · {{ methodLabels[payment.paymentMethod] || payment.paymentMethod }}</template>
                </span>
              </span>
              <span class="side">
                <span
                  class="amt"
                  :class="{ ref: payment.type === 'REFUND', off: payment.status !== 'COMPLETED' }"
                >{{ formatAmount(payment.amount, payment.type) }}</span>
                <span
                  class="badge badge--dot"
                  :class="`badge-${getPaymentStatusDisplay(payment.status, payment.type).tone}`"
                  data-testid="payment-status"
                >
                  {{ getPaymentStatusDisplay(payment.status, payment.type).label }}
                </span>
              </span>
            </div>
          </div>
        </template>

        <button
          v-if="hasMore"
          type="button"
          class="btn btn-tinted-gray btn-large btn-block more-btn"
          :disabled="isLoading"
          @click="loadNextPage"
        >
          {{ isLoading ? '載入中...' : '載入更多' }}
        </button>
      </div>
    </div>
  </main>
</template>

<style scoped>
.topbar { display: flex; align-items: center; padding: 14px 0 4px; }
.back-btn { width: 44px; height: 44px; background: var(--color-bg-primary); box-shadow: var(--shadow-sm); color: var(--color-text-primary); }
.ptitle { font-size: 34px; line-height: 1.2; font-weight: 700; letter-spacing: -0.01em; margin: 8px 0 16px; }
.loading { display: flex; justify-content: center; padding: 48px; color: var(--color-text-secondary); }

.hero { padding: 24px; margin-bottom: 6px; }
.eyebrow { font-size: 14px; font-weight: 600; color: var(--color-text-secondary); }
.hero .display-number { display: block; font-size: 56px; margin: 14px 0 18px; }
.hero__split { display: flex; justify-content: space-between; align-items: center; padding-top: 14px; border-top: 1px solid var(--color-border); font-size: 14px; color: var(--color-text-secondary); }
.hero__split b { font-size: 17px; font-weight: 600; color: var(--color-error-ink); font-variant-numeric: tabular-nums; }

.sec { display: flex; align-items: baseline; justify-content: space-between; margin: 26px 0 12px; }
.sec h2 { font-size: 22px; font-weight: 600; }
.footnote { font-size: 13px; color: var(--color-text-secondary); }

.pl { --divider-inset: 64px; }
.pl .list-row { min-height: 68px; padding: 12px 16px; gap: 14px; }
.tile { width: 36px; height: 36px; border-radius: 11px; display: grid; place-items: center; flex-shrink: 0; }
.tile--mint { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.tile--sky { background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.t { display: block; font-size: 16px; font-weight: 600; }
.sub { display: block; font-size: 13px; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.side { display: flex; flex-direction: column; align-items: flex-end; gap: 5px; }
.amt { font-size: 16px; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }
.amt.ref { color: var(--color-success-ink); }
.amt.off { color: var(--color-text-secondary); text-decoration: line-through; font-weight: 600; }
.more-btn { margin-top: 18px; }

@media (min-width: 1024px) {
  .page--mobile { max-width: 1040px; }
  .pay-grid { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: 16px; align-items: start; }
  .hero { position: sticky; top: 24px; margin-bottom: 0; }
  .pay-main > .sec:first-child { margin-top: 0; }
}
</style>
