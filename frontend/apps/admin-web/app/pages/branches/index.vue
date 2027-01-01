<script setup lang="ts">
/**
 * 分店管理頁面
 *
 * 使用 @gym-nexus/ui 組件庫重構
 */
import { MESSAGES, PAGES, LABELS, STATUS } from '~/constants'
import { isBranchActive } from '~/composables/useBranches'
import { HR_ADMIN_ROLES } from '~/composables/hr/useHrAccess'

definePageMeta({
  middleware: 'auth'
})

// Data fetching
const { branches, isLoading, fetchBranches } = useBranches()
const { user } = useAuth()
// POST /api/branches is admin only
const isAdmin = computed(() => HR_ADMIN_ROLES.includes(user.value?.role ?? ''))

// Computed stats
const statsConfig = computed(() => {
  const list = branches.value
  let hqCount = 0
  let activeCount = 0
  for (const b of list) {
    if (b.type === 'HEADQUARTER') hqCount++
    if (isBranchActive(b)) activeCount++
  }
  return [
    { label: PAGES.BRANCHES.TOTAL_BRANCHES, value: list.length, icon: 'calendar' as const, variant: 'default' as const },
    { label: PAGES.BRANCHES.HEADQUARTERS, value: hqCount, icon: 'dollar' as const, variant: 'warning' as const },
    { label: STATUS.OPERATING, value: activeCount, icon: 'check' as const, variant: 'success' as const }
  ]
})

// Initial load
onMounted(() => {
  fetchBranches(true)
})

// Helper functions
const branchTypeLabel = (type: string) => {
  return type === 'HEADQUARTER' ? LABELS.BRANCH_TYPE.HEADQUARTER : LABELS.BRANCH_TYPE.BRANCH
}
</script>

<template>
  <div class="page">
    <header class="page-header rise">
      <div>
        <p class="eyebrow">據點</p>
        <h1 class="page-header__title">{{ PAGES.BRANCHES.TITLE }}</h1>
        <p class="page-header__subtitle">{{ PAGES.BRANCHES.DESCRIPTION }}</p>
      </div>
      <div class="page-header__actions">
        <NuxtLink v-if="isAdmin" to="/branches/new" class="btn btn-primary">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          {{ PAGES.BRANCHES.ADD_BRANCH }}
        </NuxtLink>
      </div>
    </header>

    <!-- Stats -->
    <div class="bento stats">
      <section class="card card-pad span-6 mini rise" style="--i: 1">
        <span class="stat__label">{{ statsConfig[0]!.label }}</span>
        <span class="display-number">{{ statsConfig[0]!.value }}<small>間</small></span>
      </section>
      <section class="card card-pad span-3 mini rise" style="--i: 2">
        <span class="stat__label">{{ statsConfig[1]!.label }}</span>
        <span class="stat__value">{{ statsConfig[1]!.value }}</span>
      </section>
      <section class="card card-pad span-3 mini rise" style="--i: 3">
        <span class="stat__label">{{ statsConfig[2]!.label }}</span>
        <span class="stat__value">{{ statsConfig[2]!.value }}</span>
      </section>
    </div>

    <div v-if="isLoading && !branches.length" class="bento" role="status" :aria-label="MESSAGES.ACTIONS.LOADING">
      <div v-for="n in 3" :key="n" class="card span-4 skeleton" style="height: 240px" />
    </div>

    <div v-else-if="branches.length === 0" class="card empty-state">
      <h2 class="empty-state__title">{{ PAGES.BRANCHES.NO_BRANCHES }}</h2>
      <p class="empty-state__desc">{{ PAGES.BRANCHES.NO_BRANCHES_HINT }}</p>
      <NuxtLink v-if="isAdmin" to="/branches/new" class="btn btn-primary">{{ PAGES.BRANCHES.ADD_BRANCH }}</NuxtLink>
    </div>

    <div v-else class="bento" :class="{ 'is-refreshing': isLoading }" :aria-busy="isLoading">
      <article
        v-for="(branch, i) in branches"
        :key="branch.id"
        class="card bcard span-4 rise"
        :class="{ 'bcard--hq': branch.type === 'HEADQUARTER' && branch.status !== 'archived', 'is-off': branch.status === 'archived' }"
        :style="{ '--i': i + 4 }"
      >
        <div class="bcard__top">
          <span class="bicon" :class="branch.type === 'HEADQUARTER' ? 'bicon--hq' : 'bicon--br'" aria-hidden="true">
            <svg v-if="branch.type === 'HEADQUARTER'" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 9h18v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9Z" /><path d="m3 9 2.45-4.9A2 2 0 0 1 7.24 3h9.52a2 2 0 0 1 1.8 1.1L21 9" /><path d="M12 3v6" />
            </svg>
            <svg v-else xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
              <path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><polyline points="9 22 9 12 15 12 15 22" />
            </svg>
          </span>
          <span class="badges">
            <AppBadge
              :label="branchTypeLabel(branch.type)"
              :variant="branch.type === 'HEADQUARTER' ? 'warning' : 'accent'"
            />
            <AppBadge
              :label="branch.status === 'archived' ? STATUS.DISABLED : STATUS.OPERATING"
              :variant="branch.status === 'archived' ? 'default' : 'success'"
            />
          </span>
        </div>

        <h2>{{ branch.name }}</h2>

        <div class="blist">
          <div v-if="branch.address">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="3" />
            </svg>
            <span>{{ branch.address }}</span>
          </div>
          <div v-if="branch.phone">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
            </svg>
            <span class="num">{{ branch.phone }}</span>
          </div>
          <div v-if="branch.taxId">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" /><path d="M14 2v4a2 2 0 0 0 2 2h4" />
            </svg>
            <span class="num">{{ PAGES.BRANCHES.TAX_ID_PREFIX }}{{ branch.taxId }}</span>
          </div>
        </div>

        <div class="bact">
          <NuxtLink :to="`/branches/${branch.id}/edit`" class="btn btn-tinted-gray btn-small">
            {{ MESSAGES.FORM.EDIT }}
          </NuxtLink>
          <NuxtLink :to="`/branches/${branch.id}`" class="btn btn-secondary btn-small">
            {{ MESSAGES.ACTIONS.VIEW_DETAILS }}
          </NuxtLink>
        </div>
      </article>
    </div>
  </div>
</template>

<style scoped>
.stats { margin-bottom: 16px; }
.mini { display: flex; flex-direction: column; justify-content: space-between; min-height: 120px; }
.bcard { display: flex; flex-direction: column; gap: 16px; padding: 20px; }
.bcard__top { display: flex; align-items: center; justify-content: space-between; }
.badges { display: flex; gap: 6px; }
.bicon { width: 48px; height: 48px; border-radius: 15px; display: grid; place-items: center; }
.bicon--hq { background: var(--pastel-peach); color: var(--pastel-peach-ink); }
.bicon--br { background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.bcard h2 { font-size: 20px; font-weight: 700; line-height: 1.25; }
.bcard--hq { background: linear-gradient(180deg, var(--color-warning-light) 0%, var(--color-bg-primary) 46%); }
.bcard.is-off { background: var(--color-bg-quaternary); box-shadow: none; }
.bcard.is-off h2 { color: var(--color-text-secondary); }
.bcard.is-off .bicon { background: var(--color-bg-tertiary); color: var(--color-text-secondary); }
.blist { display: flex; flex-direction: column; gap: 10px; font-size: 14px; color: var(--color-text-secondary); flex: 1; }
.blist div { display: flex; gap: 10px; align-items: flex-start; }
.blist svg { flex-shrink: 0; margin-top: 3px; color: var(--color-text-tertiary); }
.bact { display: flex; gap: 8px; }
.bact .btn { flex: 1; }

@media (max-width: 900px) {
  .bento > .span-3, .bento > .span-4, .bento > .span-6 { grid-column: 1 / -1; }
}
</style>
