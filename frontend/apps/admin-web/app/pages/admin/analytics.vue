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
  planTypeText,
  tenantStatusText,
  fetchTenantInfo
} = useTenant()

const isLoading = ref(true)

// 載入所有數據
onMounted(async () => {
  isLoading.value = true
  try {
    await fetchTenantInfo()
  } catch (error) {
    console.error('[Analytics] Error loading data:', error)
  } finally {
    isLoading.value = false
  }
})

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
          <p class="page-header__subtitle">方案狀態與 API 使用統計</p>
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

        <!-- API 使用統計 (no backend endpoint yet; never show placeholder zeros as data) -->
        <section class="card card-pad span-8 rise" style="--i: 2">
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

.compact {
  padding: 12px 8px;
}

@media (max-width: 1024px) {
  .hero {
    grid-column: 1 / -1;
  }
}
</style>
