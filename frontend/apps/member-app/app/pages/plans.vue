<script setup lang="ts">
import { formatCurrency } from '@gym-nexus/shared/utils'
import { planTerm, useMemberPlans } from '~/composables/useMemberPlans'

definePageMeta({
  middleware: 'auth'
})

const { handleError } = useApiError()
const { plans, isLoading, interested, fetchPlans, sendInterest } = useMemberPlans()
const sending = reactive(new Set<string>())

const loadPlans = async () => {
  try {
    await fetchPlans()
  } catch (error) {
    handleError(error, { fallbackMessage: '無法載入方案' })
  }
}

const interest = async (planId: string) => {
  // Sent state stays enabled-looking (disabled buttons drop to 40% opacity) but does nothing
  if (sending.has(planId) || interested.value.includes(planId)) return
  sending.add(planId)
  try {
    await sendInterest(planId)
  } catch (error) {
    handleError(error, { fallbackMessage: '送出失敗，請稍後再試' })
  } finally {
    sending.delete(planId)
  }
}

onMounted(loadPlans)
</script>

<template>
  <div class="page--mobile plans">
    <header class="hd rise">
      <NuxtLink to="/contracts" class="back">我的合約</NuxtLink>
      <h1 class="large-title">方案目錄</h1>
      <p class="sub">想購買或續約，按「我有興趣」，櫃檯會主動與您聯絡。</p>
    </header>

    <div v-if="isLoading && plans.length === 0" class="skeleton-stack" role="status" aria-label="載入中">
      <div class="skeleton" style="height: 160px; border-radius: 24px" />
      <div class="skeleton" style="height: 160px; border-radius: 24px" />
    </div>

    <div v-else-if="plans.length === 0" class="card empty-state">
      <p>目前沒有可購買的方案</p>
    </div>

    <div v-else class="list" :class="{ 'is-refreshing': isLoading }" :aria-busy="isLoading">
      <article v-for="(plan, i) in plans" :key="plan.id" class="card plan rise" :style="{ '--i': i + 1 }">
        <div class="plan__top">
          <h2 class="plan__name">{{ plan.name }}</h2>
          <span class="plan__price">{{ formatCurrency(plan.price) }}</span>
        </div>
        <p v-if="planTerm(plan)" class="plan__term">{{ planTerm(plan) }}</p>
        <p v-if="plan.description" class="plan__desc">{{ plan.description }}</p>
        <button
          type="button"
          class="btn"
          :class="interested.includes(plan.id) ? 'btn-secondary' : 'btn-primary'"
          :disabled="sending.has(plan.id)"
          :aria-disabled="interested.includes(plan.id)"
          @click="interest(plan.id)"
        >
          {{ interested.includes(plan.id) ? '已送出，櫃檯將與您聯絡' : sending.has(plan.id) ? '送出中…' : '我有興趣' }}
        </button>
      </article>
    </div>
  </div>
</template>

<style scoped>
.hd { padding: 18px 0 16px; }
.back { font-size: 15px; color: var(--color-accent); text-decoration: none; }
.sub { margin: 6px 0 0; font-size: 15px; line-height: 1.5; color: var(--color-text-secondary); }
.skeleton-stack, .list { display: flex; flex-direction: column; gap: 12px; }
.list { background: none; box-shadow: none; border-radius: 0; overflow: visible; } /* each plan card carries its own surface */
.empty-state { padding: 48px 24px; text-align: center; color: var(--color-text-secondary); }
.empty-state p { margin: 0; font-size: 15px; }
.plan { padding: 18px 18px 16px; display: flex; flex-direction: column; gap: 8px; }
.plan__top { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.plan__name { font-size: 19px; font-weight: 600; line-height: 1.3; min-width: 0; }
.plan__price { flex: none; font-size: 20px; font-weight: 700; font-variant-numeric: tabular-nums; }
.plan__term { margin: 0; font-size: 14px; color: var(--color-text-secondary); }
.plan__desc { margin: 0; font-size: 14px; line-height: 1.5; white-space: pre-line; }
.plan .btn { margin-top: auto; }
.plan__term + .plan__desc, .plan__desc { flex: 1; }

@media (min-width: 1024px) {
  .page--mobile.plans { max-width: 1040px; }
  .hd { padding: 26px 0 20px; }
  .skeleton-stack, .list { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 16px; }
  .plan { padding: 22px 22px 20px; }
}
</style>
