<script lang="ts">
const analyticsNumberFormatter = new Intl.NumberFormat('zh-TW')
</script>

<script setup lang="ts">
import { useAuth } from '~/composables/useAuth'

definePageMeta({
  layout: 'default',
  middleware: ['auth']
})

// Check if user has admin/manager role
const { user } = useAuth()
// the session user only exists on the client: don't render "denied" before mount (hydration mismatch)
const mounted = ref(false)
onMounted(() => { mounted.value = true })
const hasAccess = computed(() => {
  if (!mounted.value) return true
  const role = user.value?.role
  return role === 'admin' || role === 'manager'
})

const {
  tenantInfo,
  tenantQuota,
  planTypeText,
  tenantStatusText,
  fetchTenantInfo,
  fetchTenantQuota,
  getQuotaUsagePercent,
  isQuotaNearLimit
} = useTenant()

const isLoading = ref(true)

// 載入所有數據
onMounted(async () => {
  isLoading.value = true
  try {
    await Promise.all([
      fetchTenantInfo(),
      fetchTenantQuota()
    ])
  } catch (error) {
    console.error('[Analytics] Error loading data:', error)
  } finally {
    isLoading.value = false
  }
})

const quotaCards = computed(() => {
  const q = tenantQuota.value
  if (!q) return []
  const items = [
    { key: 'members', label: '會員數', current: q.members.current, limit: q.members.limit, unit: '' },
    { key: 'employees', label: '員工數', current: q.employees.current, limit: q.employees.limit, unit: '' },
    { key: 'branches', label: '分店數', current: q.branches.current, limit: q.branches.limit, unit: '' },
    { key: 'storage', label: '存儲空間', current: Math.round(q.storage.current), limit: q.storage.limit, unit: ' MB' }
  ] as const
  return items.map(i => ({
    ...i,
    percent: getQuotaUsagePercent(i.key),
    near: isQuotaNearLimit(i.key)
  }))
})
const nearCards = computed(() => quotaCards.value.filter(c => c.near))

const RING_C = 2 * Math.PI * 36
const ringOffset = (percent: number) => RING_C * (1 - Math.min(Math.max(percent, 0), 100) / 100)

// 格式化數字
const formatNumber = (num: number) => {
  return analyticsNumberFormatter.format(num)
}
</script>
<template>
  <div class="page">
    <!-- Access Denied -->
    <div v-if="!hasAccess" class="access-denied">
      <div class="access-denied-icon">
        <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10" />
          <path d="m4.93 4.93 14.14 14.14" />
        </svg>
      </div>
      <h2>權限不足</h2>
      <p>此頁面僅限管理員和店長訪問</p>
      <NuxtLink to="/" class="btn btn-primary">返回首頁</NuxtLink>
    </div>

    <!-- Page Content -->
    <template v-else>
      <header class="page-header rise">
        <div>
          <p class="eyebrow">僅限管理員與店長</p>
          <h1 class="page-header__title">系統分析</h1>
          <p class="page-header__subtitle">配額使用情況與 API 使用統計</p>
        </div>
      </header>

      <div v-if="isLoading" class="loading-container">
        <div class="spinner" />
        <p>載入分析數據中...</p>
      </div>

      <div v-else class="bento">
        <!-- 租戶身分 -->
        <section v-if="tenantInfo" class="card--ink hero span-4 rise" style="--i: 1">
          <div>
            <span class="eyebrow">目前租戶</span>
            <h2 class="tenant-name">{{ tenantInfo.name }}</h2>
            <div class="tenant-badges">
              <span class="badge badge--on-ink">{{ planTypeText }}</span>
              <span class="badge badge--dot badge--trial">{{ tenantStatusText }}</span>
            </div>
          </div>
          <div v-if="tenantInfo.status === 'trial' && tenantInfo.trialEndsAt" class="trial">
            試用至 {{ new Date(tenantInfo.trialEndsAt).toLocaleDateString('zh-TW') }}
          </div>
        </section>

        <!-- 配額圓環 -->
        <div v-if="quotaCards.length" class="span-8 quotas">
          <section
            v-for="(c, i) in quotaCards"
            :key="c.key"
            class="card card-pad rise"
            :class="{ 'card--warn': c.near }"
            :style="{ '--i': i + 2 }"
          >
            <div class="cap-row">
              <span class="stat__label">{{ c.label }}</span>
              <span v-if="c.near" class="badge badge-warning badge--dot">即將用完</span>
            </div>
            <div class="quota-body">
              <div class="ring-center">
                <svg class="ring" viewBox="0 0 84 84" style="--size: 84px; --stroke: 9px" aria-hidden="true">
                  <circle class="ring-track" cx="42" cy="42" r="36" />
                  <circle
                    class="ring-fill"
                    cx="42"
                    cy="42"
                    r="36"
                    transform="rotate(-90 42 42)"
                    :stroke="c.near ? 'var(--color-warning)' : 'var(--color-accent)'"
                    :stroke-dasharray="RING_C"
                    :stroke-dashoffset="ringOffset(c.percent)"
                    style="animation: none"
                  />
                </svg>
                <span>{{ c.percent }}%</span>
              </div>
              <div>
                <div class="stat__value">{{ formatNumber(c.current) }}</div>
                <span class="caption">/ {{ formatNumber(c.limit) }}{{ c.unit }}</span>
              </div>
            </div>
          </section>
        </div>

        <!-- 配額警告 -->
        <section v-if="tenantQuota" class="card card-pad span-7 rise" style="--i: 6">
          <div class="card__header">
            <h2 class="card__title">配額警告</h2>
            <span v-if="nearCards.length" class="badge badge-warning">{{ nearCards.length }} 項</span>
          </div>
          <div v-for="c in nearCards" :key="c.key" class="warnrow">
            <span class="ico">
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
                <path d="M12 9v4" />
                <path d="M12 17h.01" />
              </svg>
            </span>
            <div class="warnrow__text">
              <div class="warnrow__title">{{ c.label }}即將達到上限</div>
              <div class="footnote">
                目前使用 {{ c.percent }}%（{{ formatNumber(c.current) }} / {{ formatNumber(c.limit) }}{{ c.unit }}）
              </div>
            </div>
            <button class="btn btn-small btn-secondary">升級方案</button>
          </div>
          <div v-if="!nearCards.length" class="no-warnings">
            <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
              <polyline points="22 4 12 14.01 9 11.01" />
            </svg>
            <p>目前沒有配額警告，一切正常</p>
          </div>
        </section>

        <!-- API 使用統計 (no backend endpoint yet; never show placeholder zeros as data) -->
        <section class="card card-pad span-5 rise" style="--i: 7">
          <div class="card__header">
            <h2 class="card__title">API 使用統計</h2>
          </div>
          <div class="empty-state compact">
            <span class="empty-state__art">
              <svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 3v16a2 2 0 0 0 2 2h16" />
                <path d="m19 9-5 5-4-4-3 3" />
              </svg>
            </span>
            <span class="badge">尚未開放</span>
            <p class="empty-state__desc">API 請求量、速率限制與回應時間統計尚未提供</p>
          </div>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.access-denied {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 60vh;
  gap: var(--space-lg);
  text-align: center;
}

.access-denied-icon {
  width: 80px;
  height: 80px;
  border-radius: var(--radius-full);
  background: var(--color-error-light);
  color: var(--color-error-ink);
  display: flex;
  align-items: center;
  justify-content: center;
}

.access-denied h2 {
  margin: 0;
  font-size: 24px;
  font-weight: 600;
  color: var(--color-text-primary);
}

.access-denied p {
  margin: 0;
  color: var(--color-text-secondary);
}

.loading-container {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: var(--space-4xl);
  gap: var(--space-md);
  color: var(--color-text-secondary);
}

.spinner {
  width: 32px;
  height: 32px;
  border: 3px solid var(--color-bg-tertiary);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

.hero {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  min-height: 320px;
  padding: 24px;
}

.tenant-name {
  margin: 10px 0 0;
  font-size: 28px;
  line-height: 1.2;
  letter-spacing: -0.01em;
  color: #fff;
}

.tenant-badges {
  display: flex;
  gap: 8px;
  margin-top: 16px;
}

.badge--on-ink {
  background: rgba(255, 255, 255, 0.14);
  color: #fff;
}

.badge--trial {
  background: rgba(255, 214, 10, 0.18);
  color: #ffd60a;
}

.trial {
  padding: 10px 14px;
  border-radius: 14px;
  background: rgba(255, 214, 10, 0.16);
  color: #ffd60a;
  font-size: 13px;
  font-weight: 600;
}

.quotas {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--card-gap);
}

.card--warn {
  background: linear-gradient(180deg, var(--color-bg-primary), var(--color-warning-light));
}

.cap-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.quota-body {
  display: flex;
  align-items: center;
  gap: 18px;
  margin-top: 12px;
}

.ring-center {
  position: relative;
  flex-shrink: 0;
  width: 84px;
  height: 84px;
}

.ring-center span {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-size: 20px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.ring-fill {
  transition: stroke-dashoffset 600ms var(--ease-out);
}

.warnrow {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 0;
}

.warnrow + .warnrow {
  border-top: 1px solid var(--color-divider);
}

.warnrow .ico {
  width: 40px;
  height: 40px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  background: var(--pastel-peach);
  color: var(--pastel-peach-ink);
  flex-shrink: 0;
}

.warnrow__text {
  flex: 1;
  min-width: 0;
}

.warnrow__title {
  font-weight: 600;
}

.no-warnings {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: var(--space-2xl);
  gap: var(--space-md);
  color: var(--color-success-ink);
}

.no-warnings p {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
  color: var(--color-text-secondary);
}

.compact {
  padding: 12px 8px;
}

@media (max-width: 1024px) {
  .hero,
  .quotas {
    grid-column: 1 / -1;
  }
}
</style>
