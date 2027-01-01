<script setup lang="ts">
/**
 * Goals List Page
 * Displays all member's fitness goals
 */
definePageMeta({
  middleware: 'auth',
})

const router = useRouter()
const { isLoading, fetchGoals, activeGoals, achievedGoals, abandonedGoals } = useGoals()

// Tab state
const activeTab = ref<'active' | 'achieved' | 'abandoned'>('active')

// Load goals on mount
onMounted(async () => {
  await fetchGoals()
})

const displayedGoals = computed(() => {
  switch (activeTab.value) {
    case 'active':
      return activeGoals.value
    case 'achieved':
      return achievedGoals.value
    case 'abandoned':
      return abandonedGoals.value
    default:
      return activeGoals.value
  }
})

const navigateToGoal = (goal: { id: string }) => {
  router.push(`/fitness/goals/${goal.id}`)
}

const navigateToNew = () => {
  router.push('/fitness/goals/new')
}
</script>

<template>
  <main class="page--mobile">
    <header class="hd">
      <div class="nav-row">
        <NuxtLink to="/fitness" class="nav-btn" aria-label="返回">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </NuxtLink>
        <button class="nav-btn nav-btn--accent" aria-label="設定目標" @click="navigateToNew">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
        </button>
      </div>
      <h1 class="large-title">健身目標</h1>
      <p class="lede">{{ activeGoals.length }} 個目標進行中，持續前進</p>
    </header>

    <div class="segmented seg-full" role="group" aria-label="目標狀態">
      <button :aria-pressed="activeTab === 'active'" @click="activeTab = 'active'">
        進行中
        <span v-if="activeGoals.length > 0" class="seg-count">{{ activeGoals.length }}</span>
      </button>
      <button :aria-pressed="activeTab === 'achieved'" @click="activeTab = 'achieved'">已達成</button>
      <button :aria-pressed="activeTab === 'abandoned'" @click="activeTab = 'abandoned'">已放棄</button>
    </div>

    <div v-if="isLoading && displayedGoals.length === 0" class="stack" role="status" aria-label="載入中">
      <div v-for="n in 3" :key="n" class="skeleton" style="height: 92px; border-radius: var(--radius-2xl)" />
    </div>

    <div v-else-if="displayedGoals.length === 0" class="empty-state">
      <div class="empty-state__art">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10" />
          <polyline points="12 6 12 12 16 14" />
        </svg>
      </div>
      <h3 class="empty-state__title">
        {{ activeTab === 'active' ? '沒有進行中的目標' : activeTab === 'achieved' ? '還沒有達成的目標' : '沒有放棄的目標' }}
      </h3>
      <p v-if="activeTab === 'active'" class="empty-state__desc">設定一個健身目標，開始追蹤進度</p>
      <button v-if="activeTab === 'active'" class="btn btn-primary" @click="navigateToNew">設定目標</button>
    </div>

    <div v-else class="stack" :class="{ 'is-refreshing': isLoading }" :aria-busy="isLoading">
      <GoalCard
        v-for="goal in displayedGoals"
        :key="goal.id"
        :goal="goal"
        @click="navigateToGoal"
      />
    </div>
  </main>
</template>

<style scoped>
.nav-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 60px;
}

.nav-btn {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  border: 0;
  display: grid;
  place-items: center;
  background: var(--color-bg-primary);
  color: var(--color-text-primary);
  box-shadow: var(--shadow-sm);
  text-decoration: none;
  cursor: pointer;
  transition: transform var(--duration-fast) var(--ease-out);
}

.nav-btn:active {
  transform: scale(0.92);
}

.nav-btn--accent {
  background: var(--color-accent-fill);
  color: #fff;
  box-shadow: var(--shadow-accent);
}

.nav-btn--danger {
  color: var(--color-error-ink);
}

.nav-spacer {
  width: 44px;
}

.page--mobile > .large-title {
  margin: 0;
}

.lede {
  margin: 4px 0 20px;
  color: var(--color-text-secondary);
  font-size: var(--fs-body);
}

.stack {
  display: flex;
  flex-direction: column;
  gap: var(--card-gap);
}

.seg-full {
  display: flex;
  width: 100%;
  margin-bottom: 20px;
}

.seg-full button {
  flex: 1;
  min-width: 0;
  height: 38px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

.seg-count {
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  display: inline-grid;
  place-items: center;
  background: var(--color-accent-fill);
  color: #fff;
  font-size: 11px;
  font-weight: 700;
}
/* Desktop: back button above, title left and primary action right on one row */
@media (min-width: 1024px) {
  .page--mobile { max-width: 1040px; }
  .hd { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 16px; padding-top: 26px; }
  .hd .nav-row { display: contents; }
  .hd .nav-btn:first-child { grid-row: 1; grid-column: 1; justify-self: start; margin-bottom: 12px; }
  .hd .nav-btn--accent { grid-row: 2 / 4; grid-column: 2; align-self: center; }
  .hd .large-title { grid-column: 1; }
  .hd .lede { grid-column: 1; margin-bottom: 20px; }
  .seg-full { width: 360px; }
  .stack { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); }
}
/* desktop: the add button carries its label, an icon-only circle is a phone pattern */
@media (min-width: 1024px) {
  .nav-btn--accent { width: auto; height: 44px; padding: 0 18px 0 14px; border-radius: var(--radius-full); display: inline-flex; align-items: center; gap: 6px; font-size: 15px; font-weight: 600; }
  .nav-btn--accent::after { content: attr(aria-label); }
}
</style>
