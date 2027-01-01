<script lang="ts">
const COUPON_DATE_FORMATTER = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: 'long',
  day: 'numeric'
})


const formatDate = (dateStr: string | null) => {
  if (!dateStr) return '—'
  // date-only strings (YYYY-MM-DD) are shown as that calendar day, not shifted by the timezone
  return COUPON_DATE_FORMATTER.format(new Date(`${dateStr.slice(0, 10)}T00:00:00`))
}

</script>

<script setup lang="ts">
import { formatCurrency } from '@gym-nexus/shared/utils'
/**
 * 優惠券詳情頁面
 */
import { MESSAGES } from '~/constants'
import { validateUUIDParam } from '~/utils/validation'

definePageMeta({
  middleware: 'auth',
  validate: validateUUIDParam('couponId')
})

const route = useRoute()
const router = useRouter()
const toast = useToast()
const { confirm } = useConfirm()
const { user } = useAuth()
// Same roles as PATCH / DELETE /api/coupons/:id
const canToggle = computed(() => ['admin', 'manager'].includes(user.value?.role ?? ''))
const canDelete = computed(() => user.value?.role === 'admin')

const {
  getCoupon,
  setCouponActive,
  deleteCoupon,
  getCouponState,
  getDiscountTypeLabel,
  getStatusLabel,
  getStatusVariant
} = useCoupons()
const { plans, fetchPlans } = usePlans()

const coupon = ref<Awaited<ReturnType<typeof getCoupon>> | null>(null)
const isLoading = ref(true)

const couponId = computed(() => route.params.couponId as string)

const loadCoupon = async () => {
  isLoading.value = true
  try {
    // getCoupon shows the backend's error itself and resolves null on failure
    coupon.value = await getCoupon(couponId.value, true)
  } finally {
    isLoading.value = false
  }
}

onMounted(async () => {
  await Promise.all([loadCoupon(), fetchPlans()])
})

const couponState = computed(() => coupon.value ? getCouponState(coupon.value) : null)

// Format discount
const formatDiscount = computed(() => {
  if (!coupon.value) return ''
  if (coupon.value.discountType === 'PERCENTAGE') {
    return `${Number(coupon.value.discountValue)}% 折扣`
  }
  return `折 ${formatCurrency(coupon.value.discountValue)}`
})
const isPercent = computed(() => coupon.value?.discountType === 'PERCENTAGE')
const usedPercent = computed(() => Math.round(usagePercentage.value ?? 0))

const planName = (planId: string) => plans.value.find(plan => plan.id === planId)?.name || planId

const isToggling = ref(false)
const isDeleting = ref(false)

// Enable / disable (PATCH isActive)
const handleToggleActive = async () => {
  if (!coupon.value || isToggling.value) return

  const enable = coupon.value.isActive === false
  const actionText = enable ? '啟用' : '停用'

  const confirmed = await confirm({
    title: `${actionText}優惠券`,
    message: `確定要${actionText}此優惠券嗎？`,
    confirmText: `確定${actionText}`,
    confirmVariant: enable ? 'primary' : 'danger'
  })

  if (!confirmed || isToggling.value) return

  isToggling.value = true
  try {
    // setCouponActive shows the backend's error itself and returns null on failure
    const result = await setCouponActive(couponId.value, enable)
    if (!result) return
    // PATCH has no stats or branch: take only the flag it changed
    if (coupon.value) coupon.value.isActive = result.isActive
    toast.success(`優惠券已${actionText}`)
  } finally {
    isToggling.value = false
  }
}

// Permanent delete (admin only)
const handleDelete = async () => {
  const confirmed = await confirm({
    title: '刪除優惠券',
    message: '確定要刪除此優惠券嗎？此操作無法復原。',
    confirmText: '確定刪除',
    confirmVariant: 'danger'
  })

  if (!confirmed || isDeleting.value) return

  isDeleting.value = true
  try {
    const deleted = await deleteCoupon(couponId.value)
    if (!deleted) return
    toast.success('優惠券已刪除')
    await router.push('/marketing/coupons')
  } finally {
    isDeleting.value = false
  }
}

const totalUsage = computed(() => coupon.value?.stats?.totalUsage ?? 0)

// Usage percentage
const usagePercentage = computed(() => {
  if (!coupon.value?.usageLimit) return null
  return Math.min((totalUsage.value / coupon.value.usageLimit) * 100, 100)
})
</script>

<template>
  <div class="page">
    <!-- Loading State -->
    <div v-if="isLoading" class="loading-container" aria-busy="true">
      <div class="skeleton skeleton-hero"></div>
      <p class="text-secondary">{{ MESSAGES.ACTIONS.LOADING }}</p>
    </div>

    <template v-else-if="coupon">
      <header class="page-header">
        <div class="back">
          <button class="icon-btn" aria-label="返回" @click="router.back()">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
          <p class="eyebrow">行銷 · 優惠券 · 詳情</p>
        </div>
        <div class="page-header__actions">
          <button
            v-if="canToggle"
            class="btn"
            :class="coupon.isActive === false ? 'btn-primary' : 'btn-tinted-gray'"
            :disabled="isToggling || isDeleting"
            @click="handleToggleActive"
          >
            {{ isToggling ? '處理中...' : coupon.isActive === false ? '啟用' : '停用' }}
          </button>
          <button v-if="canDelete" class="btn btn-danger" :disabled="isToggling || isDeleting" @click="handleDelete">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
            </svg>
            {{ isDeleting ? '刪除中...' : '刪除' }}
          </button>
        </div>
      </header>

      <!-- Coupon Hero -->
      <MarketingCouponTicket
        size="lg"
        :discount-type="coupon.discountType"
        :discount-value="Number(coupon.discountValue)"
        :state="couponState || 'ACTIVE'"
      >
        <div class="ticket__top">
          <code class="code">{{ coupon.code }}</code>
          <AppBadge
            v-if="couponState"
            :label="getStatusLabel(couponState)"
            :variant="getStatusVariant(couponState)"
          />
        </div>
        <h1 class="ticket__name">{{ coupon.name }}</h1>
        <div class="meta">
          <span>
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M8 2v4" /><path d="M16 2v4" />
              <rect width="18" height="18" x="3" y="4" rx="2" /><path d="M3 10h18" />
            </svg>
            {{ formatDate(coupon.validFrom) }} ~ {{ formatDate(coupon.validUntil) }}
          </span>
          <span>{{ formatDiscount }}</span>
        </div>
      </MarketingCouponTicket>

      <div class="bento detail-bento">
        <!-- Usage Stats -->
        <section class="card card-pad span-5">
          <div class="card__header">
            <h2 class="card__title">使用統計</h2>
            <span v-if="usagePercentage !== null" class="badge badge-accent">{{ usedPercent }}%</span>
          </div>
          <div class="stats">
            <span class="display-number">{{ totalUsage }}</span>
            <span class="lim">/ {{ coupon.usageLimit || '∞' }}</span>
          </div>
          <div v-if="usagePercentage !== null" class="progress usage-progress">
            <span :style="{ width: `${usagePercentage}%` }"></span>
          </div>
          <p class="caption usage-caption">已使用次數</p>
          <div class="saved">
            <span class="text-secondary">累計折抵</span>
            <b>{{ formatCurrency(coupon.stats?.totalDiscount ?? 0) }}</b>
          </div>
        </section>

        <!-- Discount Details -->
        <section class="card card-pad span-7">
          <div class="card__header"><h2 class="card__title">折扣詳情</h2></div>
          <div class="kv2">
            <div>
              <small>折扣類型</small>
              <b>{{ getDiscountTypeLabel(coupon.discountType) }}</b>
            </div>
            <div>
              <small>折扣值</small>
              <b>{{ isPercent ? `${Number(coupon.discountValue)}%` : formatCurrency(coupon.discountValue) }}</b>
            </div>
            <div>
              <small>最低消費</small>
              <b>{{ Number(coupon.minPurchase) > 0 ? formatCurrency(coupon.minPurchase!) : '無門檻' }}</b>
            </div>
            <div v-if="Number(coupon.maxDiscount) > 0">
              <small>折扣上限</small>
              <b>{{ formatCurrency(coupon.maxDiscount!) }}</b>
            </div>
          </div>
        </section>

        <!-- Restrictions -->
        <section class="card card-pad span-12">
          <div class="card__header"><h2 class="card__title">使用限制</h2></div>
          <div class="kv2 c3">
            <div>
              <small>總使用上限</small>
              <b>{{ coupon.usageLimit || '無限制' }}</b>
            </div>
            <div>
              <small>每人使用上限</small>
              <b>{{ coupon.usageLimitPerMember ? `${coupon.usageLimitPerMember} 次` : '無限制' }}</b>
            </div>
            <div>
              <small>適用分店</small>
              <b>{{ coupon.branch?.name || '全部分店' }}</b>
            </div>
          </div>
          <div v-if="coupon.applicablePlans && coupon.applicablePlans.length > 0" class="applicable-plans">
            <small class="caption">適用方案</small>
            <div class="plan-tags">
              <span v-for="planId in coupon.applicablePlans" :key="planId" class="badge">
                {{ planName(planId) }}
              </span>
            </div>
          </div>
        </section>
      </div>
    </template>

    <EmptyState
      v-else
      title="找不到優惠券"
      description="此優惠券不存在或已被刪除"
      icon="alert-circle"
      action-label="返回列表"
      action-to="/marketing/coupons"
    />
  </div>
</template>

<style scoped>
.loading-container { display: flex; flex-direction: column; gap: 12px; align-items: center; min-height: 300px; }
.skeleton-hero { width: 100%; height: 230px; border-radius: 28px; }
.back { display: flex; align-items: center; gap: 14px; }
.detail-bento { margin-top: 24px; }

.ticket__name { margin: 0; }
.meta { display: flex; flex-wrap: wrap; gap: 10px 24px; align-items: center; margin-top: auto; color: var(--color-text-secondary); font-size: var(--fs-callout); }
.meta span { display: inline-flex; align-items: center; gap: 8px; }

.stats { display: flex; align-items: flex-end; gap: 12px; }
.stats .display-number { font-size: 80px; }
.stats .lim { font-size: 28px; font-weight: 600; color: var(--color-text-secondary); padding-bottom: 6px; font-variant-numeric: tabular-nums; }
.usage-progress { height: 8px; margin-top: 20px; }
.usage-progress > span { background: var(--color-accent-fill); }
.usage-caption { margin: 8px 0 0; }
.saved { display: flex; align-items: center; justify-content: space-between; margin-top: 18px; padding: 14px 16px; border-radius: var(--radius-lg); background: var(--color-bg-quaternary); font-size: var(--fs-callout); }
.saved b { font-size: var(--fs-title-2); font-variant-numeric: tabular-nums; }

.kv2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px 24px; }
.kv2.c3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.kv2 small { display: block; font-size: var(--fs-caption); color: var(--color-text-secondary); margin-bottom: 2px; }
.kv2 b { font-size: var(--fs-title-3); font-weight: 600; font-variant-numeric: tabular-nums; }
.applicable-plans { margin-top: 22px; padding-top: 18px; border-top: 1px solid var(--color-divider); display: flex; align-items: center; gap: 16px; }
.applicable-plans small { min-width: 56px; }
.plan-tags { display: flex; flex-wrap: wrap; gap: 8px; }
.plan-tags .badge { height: 28px; padding: 0 14px; font-size: 13px; background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }

@media (max-width: 900px) {
  .detail-bento > * { grid-column: 1 / -1; }
  .kv2.c3 { grid-template-columns: 1fr; }
}
</style>
