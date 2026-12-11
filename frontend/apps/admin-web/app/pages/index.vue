<script lang="ts">
import { STATUS } from '~/constants'


const dashboardHeaderDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  month: 'long',
  day: 'numeric',
  weekday: 'long'
})

const CONTRACT_STATUS_BADGE_MAP: Record<string, { label: string; class: string }> = {
  ACTIVE: { label: STATUS.CONTRACT.ACTIVE, class: 'badge-success' },
  EXPIRED: { label: STATUS.CONTRACT.EXPIRED, class: 'badge-error' },
  SUSPENDED: { label: STATUS.CONTRACT.PAUSED, class: 'badge-warning' },
  DRAFT: { label: STATUS.CONTRACT.DRAFT, class: '' },
  PAUSED: { label: STATUS.CONTRACT.PAUSED, class: 'badge-warning' },
  TERMINATED: { label: STATUS.CONTRACT.TERMINATED, class: 'badge-error' },
  CANCELLED: { label: STATUS.CONTRACT.CANCELLED, class: 'badge-error' },
  TRANSFERRED: { label: STATUS.CONTRACT.TRANSFERRED, class: '' },
}

const MEMBER_STATUS_BADGE_MAP: Record<string, { label: string; class: string }> = {
  ACTIVE: { label: STATUS.MEMBER.ACTIVE, class: 'badge-success' },
  EXPIRED: { label: STATUS.MEMBER.EXPIRED, class: 'badge-error' },
  SUSPENDED: { label: STATUS.MEMBER.SUSPENDED, class: 'badge-warning' },
  BANNED: { label: STATUS.MEMBER.BANNED, class: 'badge-error' },
  INACTIVE: { label: STATUS.MEMBER.INACTIVE, class: '' },
  PAUSED: { label: STATUS.MEMBER.PAUSED, class: 'badge-warning' },
}
</script>

<script setup lang="ts">
import { formatCurrency } from '@gym-nexus/shared/utils'
import { MESSAGES, PAGES } from '~/constants'
import { useTenant } from '~/composables/useTenant'
import { useHomeDashboard, EMPTY_HOME_DASHBOARD, type HomeDashboard, type SmsCoverage } from '~/composables/useHomeDashboard'

definePageMeta({
  middleware: 'auth'
})

const { user, currentEmployee } = useAuth()
const { fetchHomeDashboard, fetchSmsCoverage } = useHomeDashboard()
const { tenantQuota, fetchTenantQuota } = useTenant()
const showOverview = computed(() => !!user.value && user.value.role !== 'staff')
const isAdminOrManager = computed(() => user.value?.role === 'admin' || user.value?.role === 'manager')
const isAdmin = computed(() => user.value?.role === 'admin' || user.value?.role === 'super_admin')
const smsCoverage = ref<SmsCoverage | null>(null)
const quotaRows = computed(() => {
  const q = tenantQuota.value
  if (!q) return []
  return [
    { key: 'members', label: '會員額度', ...q.members },
    { key: 'branches', label: '分店', ...q.branches }
  ].map(r => ({ ...r, percent: r.limit ? Math.min(100, Math.round(r.current / r.limit * 100)) : 0 }))
})

const dashboard = ref<HomeDashboard>(EMPTY_HOME_DASHBOARD)
const stats = computed(() => dashboard.value)
const recentMembers = computed(() => dashboard.value.recentMembers.slice(0, 4))
const recentContracts = computed(() => dashboard.value.recentContracts.slice(0, 4))
const isLoading = ref(true)

// Greeting based on time
const greeting = computed(() => {
  const hour = new Date().getHours()
  if (hour < 12) return MESSAGES.GREETING.MORNING
  if (hour < 18) return MESSAGES.GREETING.AFTERNOON
  return MESSAGES.GREETING.EVENING
})

const userName = computed(() => {
  if (currentEmployee.value?.full_name) return currentEmployee.value.full_name
  return user.value?.email?.split('@')[0] || ''
})

const fetchDashboardData = async () => {
  isLoading.value = true
  try {
    const result = await fetchHomeDashboard(undefined, { includeOverview: showOverview.value })
    if (result) dashboard.value = result
  } finally {
    isLoading.value = false
  }
}

onMounted(() => {
  fetchDashboardData()
  if (isAdminOrManager.value) fetchTenantQuota()
  if (isAdmin.value) fetchSmsCoverage().then(coverage => { smsCoverage.value = coverage })
})

const activeRate = computed(() => stats.value.members.total ? Math.round(stats.value.members.active / stats.value.members.total * 100) : 0)
const newShare = computed(() => stats.value.members.total ? Math.round(stats.value.members.newThisMonth / stats.value.members.total * 100) : 0)
const RING_LENGTH = 263.9
const ringOffset = computed(() => RING_LENGTH * (1 - activeRate.value / 100))
const avatarTones = ['', 'avatar--lavender', 'avatar--mint', 'avatar--peach']
const formatShortDate = (dateStr: string | null | undefined) => {
  if (!dateStr) return ''
  const d = new Date(dateStr)
  return `${d.getMonth() + 1}/${d.getDate()}`
}

const todayFormatted = computed(() => dashboardHeaderDateFormatter.format(new Date()))


const getStatusBadge = (status: string, member = false) => {
  return (member ? MEMBER_STATUS_BADGE_MAP : CONTRACT_STATUS_BADGE_MAP)[status?.toUpperCase()]
    || { label: '狀態未設定', class: '' }
}
</script>

<template>
  <main class="page">
    <header class="page-header rise">
      <div>
        <p class="eyebrow">{{ todayFormatted }}</p>
        <h1 class="page-header__title">{{ greeting }}，<ClientOnly fallback="">{{ userName }}</ClientOnly></h1>
        <p class="page-header__subtitle">{{ PAGES.DASHBOARD.WELCOME }}</p>
      </div>
      <div class="page-header__actions">
        <NuxtLink to="/checkin" class="btn btn-tinted-gray">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 12h10" /></svg>{{ MESSAGES.NAV.CHECKIN }}
        </NuxtLink>
        <NuxtLink to="/contracts/new" class="btn btn-secondary">{{ PAGES.DASHBOARD.ADD_CONTRACT }}</NuxtLink>
        <NuxtLink to="/members/new" class="btn btn-primary">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14" /></svg>{{ PAGES.DASHBOARD.ADD_MEMBER }}
        </NuxtLink>
      </div>
    </header>

    <DashboardSmsCoverageWarning :coverage="smsCoverage" />

    <div class="bento">
      <section v-if="showOverview" class="card--ink hero-revenue span-6 rise" style="--i:1">
        <div class="stat">
          <span class="stat__label">
            <span class="stat__icon hero-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" /></svg></span>{{ PAGES.DASHBOARD.MONTHLY_REVENUE }}
          </span>
          <span class="display-number">{{ formatCurrency(stats.revenue.thisMonth) }}</span>
        </div>
        <div class="hero-split">
          <div><span class="caption">{{ MESSAGES.TIME.TODAY }}</span><strong>{{ formatCurrency(stats.revenue.today) }}</strong></div>
          <div><span class="caption">{{ PAGES.DASHBOARD.ACTIVE_CONTRACTS }}</span><strong>{{ stats.contracts.active }}</strong></div>
        </div>
      </section>

      <section v-if="showOverview" class="card card-pad span-3 rise stat-card" style="--i:2">
        <div class="stat">
          <span class="stat__label">
            <span class="stat__icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /></svg></span>{{ PAGES.DASHBOARD.TOTAL_MEMBERS }}
          </span>
          <span class="stat__value">{{ stats.members.total }}</span>
          <span><span class="delta delta--up">↑ {{ stats.members.newThisMonth }}</span> <span class="caption">{{ PAGES.DASHBOARD.NEW_THIS_MONTH }}</span></span>
        </div>
        <div class="member-split">
          <div class="progress"><span :style="{ width: `${100 - newShare}%` }" /></div>
          <div class="caption quota-caption"><span>既有 {{ stats.members.total - stats.members.newThisMonth }}</span><span>本月新增 {{ stats.members.newThisMonth }}</span></div>
        </div>
      </section>

      <section v-if="showOverview" class="card card-pad span-3 rise stat-card" style="--i:3">
        <span class="stat__label">
          <span class="stat__icon success-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m9 11 3 3L22 4" /><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" /></svg></span>{{ PAGES.DASHBOARD.ACTIVE_MEMBERS }}
        </span>
        <div class="ring-wrap">
          <div class="ring-center">
            <svg class="ring" viewBox="0 0 96 96"><circle class="ring-track" cx="48" cy="48" r="42" /><circle class="ring-fill" cx="48" cy="48" r="42" :stroke-dasharray="RING_LENGTH" :stroke-dashoffset="ringOffset" /></svg>
            <span>{{ activeRate }}%</span>
          </div>
          <div>
            <div class="stat__value ring-value">{{ stats.members.active }}</div>
            <span class="caption">/ {{ stats.members.total }} 位</span>
          </div>
        </div>
      </section>

      <section class="card card-pad span-4 rise todo-card" style="--i:4">
        <div class="card__header"><h2 class="card__title">待處理</h2></div>
        <div class="todo">
          <NuxtLink v-if="showOverview" to="/contracts" class="list-row list-row--interactive todo-row">
            <span class="todo-icon todo-icon--warn"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg></span>
            <span class="list-row__main"><span class="list-row__title">{{ PAGES.DASHBOARD.EXPIRING_7_DAYS }}合約</span></span>
            <span class="todo-count">{{ stats.contracts.expiringSoon }}</span>
            <svg class="list-row__chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 6 6 6-6 6" /></svg>
          </NuxtLink>
          <NuxtLink to="/contracts" class="list-row list-row--interactive todo-row">
            <span class="todo-icon todo-icon--draft"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg></span>
            <span class="list-row__main"><span class="list-row__title">{{ PAGES.DASHBOARD.PENDING_SIGN }}合約</span></span>
            <span class="todo-count">{{ stats.contracts.draft }}</span>
            <svg class="list-row__chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 6 6 6-6 6" /></svg>
          </NuxtLink>
        </div>
        <div v-if="isAdminOrManager && quotaRows.length" class="quota-row">
          <div v-for="r in quotaRows" :key="r.key">
            <div class="caption quota-caption"><span>{{ r.label }}</span><span class="num">{{ r.current }} / {{ r.limit }}</span></div>
            <div class="progress"><span :style="{ width: `${r.percent}%`, background: r.percent >= 90 ? 'var(--color-error)' : r.percent >= 80 ? 'var(--color-warning)' : 'var(--color-accent)' }" /></div>
          </div>
        </div>
      </section>

      <section class="card card-pad span-4 rise" style="--i:5">
        <div class="card__header">
          <h2 class="card__title">{{ PAGES.DASHBOARD.RECENT_MEMBERS }}</h2>
          <NuxtLink to="/members" class="btn btn-ghost btn-small">{{ MESSAGES.ACTIONS.VIEW_ALL }}</NuxtLink>
        </div>
        <div v-if="isLoading" class="loading-state"><div class="loading-spinner-large" /></div>
        <div v-else-if="recentMembers.length === 0" class="empty-state"><p class="text-secondary">{{ PAGES.MEMBERS.NO_MEMBERS }}</p></div>
        <div v-else class="feed">
          <div v-for="(member, index) in recentMembers" :key="member.id" class="list-row feed-row">
            <span :class="['avatar', avatarTones[index % avatarTones.length]]">{{ member.fullName?.[0] || '?' }}</span>
            <span class="list-row__main"><span class="list-row__title">{{ member.fullName }}</span><span class="list-row__sub num">{{ member.memberCode }}</span></span>
            <span class="feed-meta">
              <span :class="['badge', 'badge--dot', getStatusBadge(member.status, true).class]">{{ getStatusBadge(member.status, true).label }}</span>
              <span class="caption">{{ formatShortDate(member.createdAt) }}</span>
            </span>
          </div>
        </div>
      </section>

      <section class="card card-pad span-4 rise" style="--i:6">
        <div class="card__header">
          <h2 class="card__title">{{ PAGES.DASHBOARD.RECENT_CONTRACTS }}</h2>
          <NuxtLink to="/contracts" class="btn btn-ghost btn-small">{{ MESSAGES.ACTIONS.VIEW_ALL }}</NuxtLink>
        </div>
        <div v-if="isLoading" class="loading-state"><div class="loading-spinner-large" /></div>
        <div v-else-if="recentContracts.length === 0" class="empty-state"><p class="text-secondary">{{ PAGES.CONTRACTS.NO_CONTRACTS }}</p></div>
        <div v-else class="feed">
          <div v-for="contract in recentContracts" :key="contract.id" class="list-row feed-row feed-row--flush">
            <span class="list-row__main">
              <span class="list-row__title num">{{ contract.contractNo }}</span>
              <span class="list-row__sub">{{ contract.member?.fullName || '—' }} · <span :class="['badge', 'badge-chip', getStatusBadge(contract.status).class]">{{ getStatusBadge(contract.status).label }}</span></span>
            </span>
            <span class="amount">{{ formatCurrency(contract.totalAmount) }}</span>
          </div>
        </div>
      </section>
    </div>
  </main>
</template>

<style scoped>
.stat-card { display: flex; flex-direction: column; justify-content: space-between; gap: 16px; }
.member-split { display: flex; flex-direction: column; gap: 6px; }
.todo-card { display: flex; flex-direction: column; }
.todo-card .quota-row { margin-top: auto; padding-top: 16px; }
.hero-revenue { display: flex; flex-direction: column; justify-content: space-between; min-height: 200px; padding: var(--space-xl); }
.hero-icon { background: rgba(255, 255, 255, 0.12); color: #fff; } /* on the ink card, intentionally light */
.success-icon { background: var(--color-success-light); color: var(--color-success-ink); }
.hero-split { display: flex; gap: 40px; padding-top: 16px; margin-top: 20px; border-top: 1px solid rgba(255, 255, 255, 0.12); }
.hero-split div { display: flex; flex-direction: column; gap: 2px; }
.hero-split strong { font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; }
.ring-wrap { display: flex; align-items: center; gap: 20px; margin-block: auto; }
.ring-center { position: relative; width: 96px; height: 96px; flex-shrink: 0; }
.ring-center svg { transform: rotate(-90deg); }
.ring-center span { position: absolute; inset: 0; display: grid; place-items: center; font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; }
.ring-value { font-size: 28px; }
.todo { display: flex; flex-direction: column; }
.todo .list-row { padding: 12px 0; min-height: 60px; --divider-inset: 52px; text-decoration: none; color: inherit; }
.todo-icon { width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center; flex-shrink: 0; }
.todo-icon--warn { background: var(--pastel-peach); color: var(--pastel-peach-ink); }
.todo-icon--draft { background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.todo-count { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; margin-left: auto; }
.feed .list-row { padding: 10px 0; --divider-inset: 48px; }
.feed .feed-row--flush { --divider-inset: 0; }
.feed .list-row__sub { display: block; }
.feed .amount { font-weight: 600; font-variant-numeric: tabular-nums; min-width: 72px; text-align: right; }
.badge-chip { height: 18px; }
.feed-meta { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
.quota-row { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-top: 16px; }
.quota-caption { display: flex; justify-content: space-between; margin-bottom: 6px; }
.loading-state, .empty-state { display: flex; align-items: center; justify-content: center; padding: var(--space-2xl); }
.loading-spinner-large { width: 32px; height: 32px; border: 3px solid var(--color-border); border-top-color: var(--color-accent); border-radius: 50%; animation: spin 0.8s linear infinite; }
</style>
