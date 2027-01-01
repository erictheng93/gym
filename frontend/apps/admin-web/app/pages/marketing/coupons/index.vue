<script lang="ts">
// The backend can only filter on "valid now" (enabled and today inside the validity range)
const STATUS_OPTIONS = [
  { value: '', label: '全部優惠券' },
  { value: 'ACTIVE', label: '僅有效中' }
]

const COUPON_DATE_FORMATTER = new Intl.DateTimeFormat('zh-TW')

const formatDate = (dateStr: string | null) => {
  if (!dateStr) return '—'
  // date-only strings (YYYY-MM-DD) are shown as that calendar day, not shifted by the timezone
  return COUPON_DATE_FORMATTER.format(new Date(`${dateStr.slice(0, 10)}T00:00:00`))
}
</script>

<script setup lang="ts">
/**
 * 優惠券管理頁面
 */
import { MESSAGES, PAGINATION } from '~/constants'

definePageMeta({
  middleware: 'auth'
})

const toast = useToast()
const { confirm } = useConfirm()
const { user } = useAuth()
// Same roles as PATCH /api/coupons/:id
const canToggle = computed(() => ['admin', 'manager'].includes(user.value?.role ?? ''))
const disablingIds = ref(new Set<string>())

const {
  coupons,
  totalCount,
  isLoading,
  fetchCoupons,
  setCouponActive,
  getCouponState,
  getStatusLabel,
  getStatusVariant
} = useCoupons()

const usagePercent = (c: { usageCount?: number | null; usageLimit?: number | null }) =>
  Math.min(((c.usageCount || 0) / (c.usageLimit || 1)) * 100, 100)

// Filter state
const selectedStatus = ref('')
const currentPage = ref(1)
const pageSize = PAGINATION.DEFAULT_PAGE_SIZE

const totalPages = computed(() => Math.ceil(totalCount.value / pageSize))

// Load coupons
const loadCoupons = async () => {
  await fetchCoupons({
    page: currentPage.value,
    limit: pageSize,
    activeOnly: selectedStatus.value === 'ACTIVE'
  })
}

// Watch filters
watch([selectedStatus], () => {
  if (currentPage.value === 1) loadCoupons()
  else currentPage.value = 1
})

watch(currentPage, loadCoupons)

onMounted(loadCoupons)

// Row click
const handleRowClick = (coupon: typeof coupons.value[0]) => {
  navigateTo(`/marketing/coupons/${coupon.id}`)
}

// Disable coupon (PATCH isActive=false)
const handleDeactivate = async (coupon: typeof coupons.value[0]) => {
  const confirmed = await confirm({
    title: '停用優惠券',
    message: `確定要停用優惠券「${coupon.name}」嗎？`,
    confirmText: '確定停用',
    confirmVariant: 'danger'
  })

  if (!confirmed || disablingIds.value.has(coupon.id)) return

  disablingIds.value.add(coupon.id)
  try {
    // setCouponActive shows the backend's error itself and returns null on failure
    const result = await setCouponActive(coupon.id, false)
    if (!result) return
    const row = coupons.value.find(item => item.id === coupon.id)
    if (row) row.isActive = result.isActive
    toast.success('優惠券已停用')
    // Not awaited: it only drops the row from the "valid now" filter
    void loadCoupons()
  } finally {
    disablingIds.value.delete(coupon.id)
  }
}
</script>

<template>
  <div class="page">
    <PageHeader
      title="優惠券管理"
      description="管理所有優惠券與折扣碼"
      action-label="新增優惠券"
      action-to="/marketing/coupons/new"
      action-icon="plus"
    />

    <div class="bar">
      <div class="segmented" role="group" aria-label="優惠券篩選">
        <button
          v-for="opt in STATUS_OPTIONS"
          :key="opt.value"
          type="button"
          :aria-pressed="selectedStatus === opt.value"
          @click="selectedStatus = opt.value"
        >
          {{ opt.label }}
        </button>
      </div>
      <div class="count">
        <span class="metric num count__num">{{ totalCount }}</span>
        <span class="footnote">張優惠券</span>
      </div>
    </div>

    <div v-if="isLoading && !coupons.length" class="tickets" aria-busy="true">
      <div v-for="n in 4" :key="n" class="skeleton ticket-skeleton"></div>
    </div>

    <div v-else-if="!coupons.length" class="empty-state card card-pad">
      <div class="empty-state__title">暫無優惠券</div>
      <div class="empty-state__desc">點擊上方按鈕新增第一張優惠券</div>
      <NuxtLink to="/marketing/coupons/new" class="btn btn-primary">新增優惠券</NuxtLink>
    </div>

    <div v-else class="tickets" :class="{ 'is-refreshing': isLoading }" :aria-busy="isLoading">
      <MarketingCouponTicket
        v-for="row in coupons"
        :key="row.id"
        class="ticket-click"
        :discount-type="row.discountType"
        :discount-value="Number(row.discountValue)"
        :state="getCouponState(row)"
        @click="handleRowClick(row)"
      >
        <div class="ticket__top">
          <div>
            <div class="ticket__name">{{ row.name }}</div>
            <code class="code">{{ row.code }}</code>
          </div>
          <AppBadge
            :label="getStatusLabel(getCouponState(row))"
            :variant="getStatusVariant(getCouponState(row))"
          />
        </div>
        <div class="use">
          <div class="use__row">
            <span>使用狀況</span>
            <span><b>{{ row.usageCount || 0 }}</b> / {{ row.usageLimit || '∞' }}</span>
          </div>
          <div v-if="row.usageLimit" class="progress progress--thin" :class="{ 'progress--muted': getCouponState(row) !== 'ACTIVE' && getCouponState(row) !== 'SCHEDULED' }">
            <span :style="{ width: `${usagePercent(row)}%` }"></span>
          </div>
        </div>
        <div class="ticket__foot">
          <span>{{ formatDate(row.validFrom) }} ~ {{ formatDate(row.validUntil) }}</span>
          <div class="ticket__act">
            <NuxtLink :to="`/marketing/coupons/${row.id}`" class="icon-btn icon-btn--sm" aria-label="查看詳情" @click.stop>
              <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </NuxtLink>
            <button
              v-if="canToggle && getCouponState(row) === 'ACTIVE'"
              type="button"
              class="btn btn-danger btn-small"
              :disabled="disablingIds.has(row.id)"
              @click.stop="handleDeactivate(row)"
            >
              {{ disablingIds.has(row.id) ? '停用中...' : '停用' }}
            </button>
          </div>
        </div>
      </MarketingCouponTicket>
    </div>

    <div class="foot">
      <DataPagination
        v-model="currentPage"
        :total-pages="totalPages"
        :total="totalCount"
        :prev-label="MESSAGES.ACTIONS.PREV_PAGE"
        :next-label="MESSAGES.ACTIONS.NEXT_PAGE"
      />
    </div>
  </div>
</template>

<style scoped>
.bar { display: flex; align-items: center; justify-content: space-between; margin-bottom: 20px; }
.count { display: flex; align-items: baseline; gap: 6px; }
.count__num { font-size: 24px; }
.tickets { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 22px; }
.foot { margin-top: 24px; }

.ticket-click { cursor: pointer; transition: transform var(--duration-normal) var(--ease-out); }
.ticket-click:hover { transform: translateY(-2px); }
.ticket-skeleton { height: 176px; border-radius: 22px; }
.ticket__name { margin-bottom: 6px; }
.use { display: grid; gap: 6px; font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.use__row { display: flex; justify-content: space-between; font-variant-numeric: tabular-nums; }
.use__row b { color: var(--color-text-primary); font-weight: 600; }
.progress--thin { height: 5px; }
.progress--thin > span { background: var(--color-accent-fill); }
.progress--muted > span { background: var(--color-text-quaternary); }
.ticket__foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ticket__act { display: flex; gap: 6px; align-items: center; }

@media (max-width: 900px) {
  .tickets { grid-template-columns: minmax(0, 1fr); }
}
</style>
