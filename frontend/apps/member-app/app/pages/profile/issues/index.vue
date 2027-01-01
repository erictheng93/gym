<script setup lang="ts">
/**
 * Issues List Page
 * Displays member's issue reports
 */
definePageMeta({
  middleware: 'auth',
})

const router = useRouter()
const { isLoading, fetchIssues, pendingIssues, resolvedIssues } = useIssues()

// Tab state
const activeTab = ref<'pending' | 'resolved'>('pending')

// Load issues on mount
onMounted(async () => {
  await fetchIssues()
})

const displayedIssues = computed(() => {
  return activeTab.value === 'pending' ? pendingIssues.value : resolvedIssues.value
})

const navigateToIssue = (issue: { id: string }) => {
  router.push(`/profile/issues/${issue.id}`)
}

const navigateToNew = () => {
  router.push('/profile/issues/new')
}
</script>

<template>
  <main class="page--mobile">
    <div class="nav-row">
      <NuxtLink to="/profile" class="nav-btn" aria-label="返回">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6" /></svg>
      </NuxtLink>
      <button class="nav-btn nav-btn--accent" aria-label="提交問題" @click="navigateToNew">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
      </button>
    </div>
    <h1 class="large-title">問題回報</h1>
    <p class="lede">我們會盡快處理並回覆你</p>

    <div class="segmented seg-full" role="group" aria-label="問題狀態">
      <button :aria-pressed="activeTab === 'pending'" @click="activeTab = 'pending'">
        處理中
        <span v-if="pendingIssues.length > 0" class="seg-count">{{ pendingIssues.length }}</span>
      </button>
      <button :aria-pressed="activeTab === 'resolved'" @click="activeTab = 'resolved'">已結案</button>
    </div>

    <div v-if="isLoading && displayedIssues.length === 0" class="list">
      <div v-for="n in 3" :key="n" class="skeleton skel-row" />
    </div>

    <div v-else-if="displayedIssues.length === 0" class="empty-state">
      <div class="empty-state__art">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" /><line x1="12" y1="17" x2="12.01" y2="17" /></svg>
      </div>
      <h3 class="empty-state__title">{{ activeTab === 'pending' ? '沒有處理中的問題' : '沒有已結案的問題' }}</h3>
      <p v-if="activeTab === 'pending'" class="empty-state__desc">有任何問題或建議嗎？點擊右上角提交</p>
      <button v-if="activeTab === 'pending'" class="btn btn-primary" @click="navigateToNew">提交問題</button>
    </div>

    <div v-else class="list rise" :class="{ 'is-refreshing': isLoading }" :aria-busy="isLoading">
      <IssueCard v-for="issue in displayedIssues" :key="issue.id" :issue="issue" @click="navigateToIssue" />
    </div>
  </main>
</template>

<style scoped>
.nav-row { display: flex; align-items: center; justify-content: space-between; height: 60px; }
.nav-btn { width: 44px; height: 44px; border-radius: 50%; border: 0; display: grid; place-items: center; background: var(--color-bg-primary); color: var(--color-text-primary); box-shadow: var(--shadow-sm); text-decoration: none; cursor: pointer; transition: transform var(--duration-fast) var(--ease-out); }
.nav-btn:active { transform: scale(0.92); }
.nav-btn--accent { background: linear-gradient(180deg, #0071e3, #0068d6); color: #fff; box-shadow: var(--shadow-accent); }
.page--mobile > .large-title { margin: 0; }
.lede { margin: 4px 0 20px; color: var(--color-text-secondary); font-size: var(--fs-body); }
.seg-full { display: flex; width: 100%; margin-bottom: 20px; }
.seg-full button { flex: 1; min-width: 0; height: 44px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
.seg-count { min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; display: inline-grid; place-items: center; background: var(--color-accent-fill); color: #fff; font-size: 11px; font-weight: 700; }
.skel-row { height: 88px; margin-bottom: 1px; }
</style>
