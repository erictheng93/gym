<script setup lang="ts">
/**
 * 方案管理頁面
 *
 * 使用 @gym-nexus/ui 組件庫重構
 */
import { MESSAGES, PAGES, LABELS, STATUS } from '~/constants'

definePageMeta({
  middleware: 'auth'
})

const { plans, isLoading, fetchPlans, deletePlan } = usePlans()
const { user } = useAuth()
// Same roles as POST / PATCH / DELETE /api/membership-plans
const canManagePlans = computed(() => ['admin', 'manager'].includes(user.value?.role ?? ''))

// Filter state
const statusFilter = ref<'all' | 'active' | 'archived'>('all')
const typeFilter = ref<'all' | 'TIME_BASED' | 'COUNT_BASED'>('all')

// Delete modal state
const showDeleteConfirm = ref(false)
const planToDelete = ref<string | null>(null)

// Stats config
const statsConfig = computed(() => {
  let activeCount = 0
  let timeBasedCount = 0
  let countBasedCount = 0
  for (const p of plans.value) {
    if (p.isActive) activeCount++
    if (p.planType === 'TIME_BASED') timeBasedCount++
    else if (p.planType === 'COUNT_BASED') countBasedCount++
  }
  return [
    { label: PAGES.PLANS.ENABLED_PLANS, value: activeCount, tone: 'mint', icon: ['M22 11.08V12a10 10 0 1 1-5.93-9.14', 'm9 11 3 3L22 4'] },
    { label: PAGES.PLANS.TIME_BASED_PLANS, value: timeBasedCount, tone: 'sky', icon: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 6v6l4 2'] },
    { label: PAGES.PLANS.COUNT_BASED_PLANS, value: countBasedCount, tone: 'lavender', icon: ['M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z', 'M13 5v2', 'M13 17v2', 'M13 11v2'] }
  ]
})

// Filtered plans
const filteredPlans = computed(() => {
  return plans.value.filter(plan => {
    const matchStatus = statusFilter.value === 'all' || (statusFilter.value === 'active') === plan.isActive
    const matchType = typeFilter.value === 'all' || plan.planType === typeFilter.value
    return matchStatus && matchType
  })
})

// Helper functions
const planTypeLabel = (type: string) => {
  return type === 'TIME_BASED' ? LABELS.CONTRACT_TYPE.TIME_BASED : LABELS.CONTRACT_TYPE.COUNT_BASED
}

// Delete handlers
const confirmDelete = (planId: string) => {
  planToDelete.value = planId
  showDeleteConfirm.value = true
}

const isDeleting = ref(false)
const handleDelete = async () => {
  const id = planToDelete.value
  if (!id || isDeleting.value) return
  isDeleting.value = true
  try {
    // deletePlan shows the backend's reason itself when it fails
    if (await deletePlan(id)) {
      // DELETE only deactivates the plan
      plans.value = plans.value.map(plan => plan.id === id ? { ...plan, isActive: false } : plan)
      useToast().success(MESSAGES.SUCCESS.PLAN_DELETED)
      void fetchPlans({}, true)
    }
  } finally {
    isDeleting.value = false
    showDeleteConfirm.value = false
    planToDelete.value = null
  }
}

// Initial load
onMounted(() => {
  fetchPlans({}, true)
})
</script>

<template>
  <div class="page">
    <PageHeader
      :title="PAGES.PLANS.TITLE"
      :description="PAGES.PLANS.DESCRIPTION"
      :action-label="canManagePlans ? PAGES.PLANS.ADD_PLAN : undefined"
      action-to="/plans/new"
      action-icon="plus"
    />

    <section class="card sumbar">
      <div v-for="stat in statsConfig" :key="stat.label" class="s">
        <span class="ic-tile" :class="'ic-tile--' + stat.tone">
          <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path v-for="d in stat.icon" :key="d" :d="d" />
          </svg>
        </span>
        <div>
          <div class="n">{{ stat.value }}</div>
          <div class="l">{{ stat.label }}</div>
        </div>
      </div>
      <div class="f">
        <div>
          <label>狀態</label>
          <div class="segmented" role="group" aria-label="狀態">
            <button type="button" :aria-pressed="statusFilter === 'all'" @click="statusFilter = 'all'">全部</button>
            <button type="button" :aria-pressed="statusFilter === 'active'" @click="statusFilter = 'active'">{{ STATUS.ENABLED }}</button>
            <button type="button" :aria-pressed="statusFilter === 'archived'" @click="statusFilter = 'archived'">{{ STATUS.DISABLED }}</button>
          </div>
        </div>
        <div>
          <label>類型</label>
          <div class="segmented" role="group" aria-label="類型">
            <button type="button" :aria-pressed="typeFilter === 'all'" @click="typeFilter = 'all'">全部</button>
            <button type="button" :aria-pressed="typeFilter === 'TIME_BASED'" @click="typeFilter = 'TIME_BASED'">{{ LABELS.CONTRACT_TYPE.TIME_BASED }}</button>
            <button type="button" :aria-pressed="typeFilter === 'COUNT_BASED'" @click="typeFilter = 'COUNT_BASED'">{{ LABELS.CONTRACT_TYPE.COUNT_BASED }}</button>
          </div>
        </div>
      </div>
    </section>

    <LoadingState v-if="isLoading && !plans.length" :message="MESSAGES.ACTIONS.LOADING" />

    <div v-else-if="filteredPlans.length === 0" class="card">
      <EmptyState
        :title="PAGES.PLANS.NO_PLANS"
        :description="PAGES.PLANS.NO_PLANS_HINT"
        icon="files"
        :action-label="canManagePlans ? PAGES.PLANS.ADD_PLAN : undefined"
        action-to="/plans/new"
      />
    </div>

    <div v-else class="pgrid" :class="{ 'is-refreshing': isLoading }" :aria-busy="isLoading">
      <article
        v-for="plan in filteredPlans"
        :key="plan.id"
        class="plan card card-interactive"
        :class="{ 'plan--count': plan.planType === 'COUNT_BASED', 'plan--off': !plan.isActive }"
      >
        <div class="plan__head">
          <div class="plan__row">
            <span class="plan__tag">{{ planTypeLabel(plan.planType) }}</span>
            <AppBadge v-if="!plan.isActive" :label="PAGES.PLANS.ARCHIVED" variant="default" />
          </div>
          <h3 class="plan__name">{{ plan.name }}</h3>
          <div class="plan__price">
            <b>{{ formatCurrency(plan.price) }}</b>
            <span>/ {{ plan.planType === 'TIME_BASED' ? `${plan.durationMonths} ${PAGES.PLANS.MONTHS}` : `${plan.classCounts} ${PAGES.PLANS.CLASSES}` }}</span>
          </div>
        </div>

        <div class="plan__body">
          <ul class="feat">
            <li v-if="plan.planType === 'COUNT_BASED' && plan.classCounts">{{ plan.classCounts * plan.daysPerCount }} 天內可退費</li>
            <li>{{ plan.planType === 'COUNT_BASED' ? '團課每次扣一堂' : plan.includesGroupClasses ? '團課免扣堂' : '團課須以計次合約扣一堂' }}</li>
            <li :class="{ off: !plan.allowTransfer }">
              <span :class="plan.allowTransfer ? 'ok' : 'no'"><template v-if="plan.allowTransfer"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg></template><template v-else><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg></template></span>
              {{ plan.allowTransfer ? LABELS.TRANSFERABLE : LABELS.NON_TRANSFERABLE }}
            </li>
            <li :class="{ off: !plan.allowPause }">
              <span :class="plan.allowPause ? 'ok' : 'no'"><template v-if="plan.allowPause"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg></template><template v-else><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg></template></span>
              {{ plan.allowPause ? LABELS.PAUSABLE : LABELS.NON_PAUSABLE }}
            </li>
          </ul>
          <p class="plan__desc">{{ plan.description }}</p>
          <div v-if="canManagePlans" class="plan__act">
            <NuxtLink :to="`/plans/${plan.id}/edit`" class="btn btn-secondary">{{ PAGES.PLANS.EDIT }}</NuxtLink>
            <button type="button" class="btn-ic-danger" :aria-label="MESSAGES.CONFIRM.DELETE_TITLE" @click="confirmDelete(plan.id)">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
              </svg>
            </button>
          </div>
        </div>
      </article>
    </div>

    <AppModal v-model="showDeleteConfirm" max-width="sm" :dismissible="!isDeleting">
      <template #header>
        <div class="modal-icon">
          <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="10" /><line x1="12" x2="12" y1="8" y2="12" /><line x1="12" x2="12.01" y1="16" y2="16" />
          </svg>
        </div>
      </template>

      <div class="text-center">
        <h3 class="modal-title">{{ MESSAGES.CONFIRM.DELETE_TITLE }}</h3>
        <p class="modal-description">{{ MESSAGES.CONFIRM.DELETE_WARNING }}</p>
      </div>

      <template #footer>
        <button class="btn btn-tinted-gray" :disabled="isDeleting" @click="showDeleteConfirm = false">{{ MESSAGES.FORM.CANCEL }}</button>
        <button class="btn btn-danger" :disabled="isDeleting" @click="handleDelete">{{ isDeleting ? MESSAGES.ACTIONS.PROCESSING : MESSAGES.CONFIRM.CONFIRM_DELETE }}</button>
      </template>
    </AppModal>
  </div>
</template>

<style scoped>
.ic-tile { width: 40px; height: 40px; border-radius: 11px; display: grid; place-items: center; flex-shrink: 0; }
.ic-tile--sky { background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.ic-tile--mint { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.ic-tile--lavender { background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.plan { display: flex; flex-direction: column; padding: 0; overflow: hidden; }
.plan__head { padding: 18px 20px 20px; background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.plan--count .plan__head { background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.plan__row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
.plan__tag { font-size: 12px; font-weight: 700; letter-spacing: 0.02em; }
.plan__name { font-size: 19px; font-weight: 700; color: var(--color-text-primary); margin-bottom: 10px; }
.plan__price { display: flex; align-items: baseline; gap: 8px; color: var(--color-text-primary); }
.plan__price b { font-family: var(--font-display); font-size: 44px; line-height: 1; font-weight: 700; letter-spacing: -0.04em; font-variant-numeric: tabular-nums; }
.plan__price span { font-size: 14px; font-weight: 600; color: var(--color-text-secondary); }
.plan__body { padding: 16px 20px 20px; display: flex; flex-direction: column; gap: 14px; flex: 1; }
.feat { list-style: none; margin: 0; padding: 0; display: grid; gap: 9px; }
.feat li { display: flex; align-items: center; gap: 10px; font-size: 14px; }
.feat .ok, .feat .no { width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; flex-shrink: 0; }
.feat .ok { background: var(--color-success-light); color: var(--color-success-ink); }
.feat .no { background: var(--color-bg-tertiary); color: var(--color-text-tertiary); }
.feat li.off { color: var(--color-text-secondary); }
.plan__desc { margin: 0; font-size: 13px; color: var(--color-text-secondary); display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 2.9em; }
.plan__act { display: flex; gap: 8px; margin-top: auto; }
.plan__act .btn { flex: 1; }
.plan--off .plan__head { background: var(--color-bg-tertiary); color: var(--color-text-secondary); }
.plan--off .plan__price b, .plan--off .plan__name { color: var(--color-text-secondary); }
.btn-ic-danger { width: 40px; height: 40px; border: 0; border-radius: 50%; display: grid; place-items: center; background: var(--color-error-light); color: var(--color-error-ink); cursor: pointer; flex-shrink: 0; }
.sumbar { display: flex; align-items: center; padding: 6px; margin-bottom: 20px; }
.sumbar .s { flex: 1; display: flex; align-items: center; gap: 14px; padding: 12px 22px; }
.sumbar .s + .s { border-left: 1px solid var(--color-divider); }
.sumbar .n { font-family: var(--font-display); font-size: 34px; font-weight: 700; line-height: 1; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.sumbar .l { font-size: 13px; color: var(--color-text-secondary); font-weight: 500; }
.sumbar .f { display: flex; align-items: center; gap: 20px; padding: 0 18px 0 24px; border-left: 1px solid var(--color-divider); margin-left: auto; }
.sumbar .f label { font-size: 12px; font-weight: 600; color: var(--color-text-secondary); margin-right: 8px; }
.pgrid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
.modal-icon { width: 64px; height: 64px; border-radius: 50%; display: flex; align-items: center; justify-content: center; background: var(--color-error-light); color: var(--color-error-ink); }
.modal-title { font-size: 20px; font-weight: 600; margin: var(--space-lg) 0 var(--space-sm); }
.modal-description { font-size: 15px; color: var(--color-text-secondary); margin: 0; }
.btn-danger { background: var(--color-error-fill); color: #fff; }
@media (max-width: 1100px) { .pgrid { grid-template-columns: repeat(2, minmax(0, 1fr)); } .sumbar { flex-wrap: wrap; } .sumbar .f { border-left: 0; margin-left: 0; width: 100%; padding: 12px 22px; flex-wrap: wrap; } }
@media (max-width: 640px) { .pgrid { grid-template-columns: 1fr; } }
</style>
