<script setup lang="ts">
/**
 * Contract Alerts Component
 * 合約到期與可退費期限警示列表
 */

import type { ContractAlertsResponse } from '~/composables/useDashboard'

interface Props {
  alerts: ContractAlertsResponse | null
  loading?: boolean
  limit?: number
}

const props = withDefaults(defineProps<Props>(), {
  loading: false,
  limit: 10
})

const emit = defineEmits<{
  (e: 'view-contract', contractId: string): void
  (e: 'view-all'): void
}>()

// 過濾並限制數量
const displayedAlerts = computed(() => {
  if (!props.alerts?.alerts) return []
  return props.alerts.alerts.slice(0, props.limit)
})

const AVATARS = ['', 'avatar--lavender', 'avatar--mint', 'avatar--peach']

const getUrgencyClass = (urgency: string) => {
  switch (urgency) {
    case 'URGENT': return 'urgency-urgent badge-error'
    case 'SOON': return 'urgency-soon badge-warning'
    default: return 'urgency-upcoming badge-info'
  }
}

const getUrgencyLabel = (urgency: string) => {
  switch (urgency) {
    case 'URGENT': return '緊急'
    case 'SOON': return '即將'
    default: return '注意'
  }
}

const formatDays = ({ days_until_expiry: days, plan_type }: ContractAlertsResponse['alerts'][number]) => {
  // 計次套票過了這一天仍能上課，只是不能退費
  if (plan_type === 'COUNT_BASED') return days <= 0 ? '可退費至今天' : days === 1 ? '可退費至明天' : `可退費期限剩 ${days} 天`
  if (days <= 0) return '已到期'
  if (days === 1) return '明天到期'
  return `${days} 天後到期`
}
</script>

<template>
  <div class="alerts-container card">
    <div class="alerts-header">
      <div class="header-left">
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="alert-icon">
          <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
          <line x1="12" x2="12" y1="9" y2="13" />
          <line x1="12" x2="12.01" y1="17" y2="17" />
        </svg>
        <h3 class="alerts-title">合約到期警示</h3>
      </div>
      <div class="header-right">
        <div v-if="alerts?.summary" class="summary-badges">
          <span class="badge badge-error badge-urgent">{{ alerts.summary.urgent }} 緊急</span>
          <span class="badge badge-warning badge-soon">{{ alerts.summary.soon }} 即將</span>
        </div>
      </div>
    </div>

    <div v-if="loading" class="alerts-loading">
      <div class="loading-spinner" />
      <span>載入中...</span>
    </div>

    <div v-else-if="!alerts || displayedAlerts.length === 0" class="alerts-empty">
      <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">
        <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
        <path d="m9 11 3 3L22 4" />
      </svg>
      <span>目前無到期警示</span>
    </div>

    <ul v-else class="alerts-list">
      <li
        v-for="(alert, i) in displayedAlerts"
        :key="alert.contract_id"
        class="alert-item"
        @click="emit('view-contract', alert.contract_id)"
      >
        <span :class="['avatar', AVATARS[i % AVATARS.length]]">{{ alert.member_name?.charAt(0) }}</span>
        <div class="alert-content">
          <div class="alert-main">
            <span class="member-name">{{ alert.member_name }}</span>
            <span :class="['badge badge--dot urgency-badge', getUrgencyClass(alert.urgency)]">
              {{ getUrgencyLabel(alert.urgency) }}
            </span>
          </div>
          <div class="alert-details">
            <span class="plan-name">{{ alert.plan_name }}</span>
            <span class="separator">|</span>
            <span class="expiry-date">{{ formatDays(alert) }}</span>
          </div>
        </div>
        <div class="alert-action">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="m9 18 6-6-6-6" />
          </svg>
        </div>
      </li>
    </ul>

    <button
      v-if="alerts && alerts.summary.total > limit"
      class="btn btn-secondary btn-block view-all-btn"
      @click="emit('view-all')"
    >
      查看全部 {{ alerts.summary.total }} 筆警示
    </button>
  </div>
</template>

<style scoped>
.alerts-container { padding: 20px; display: flex; flex-direction: column; height: 100%; }
.alerts-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: var(--space-md); flex-wrap: wrap; gap: var(--space-sm); }
.header-left { display: flex; align-items: center; gap: var(--space-sm); }
.alert-icon { color: var(--color-warning-ink); }
.alerts-title { font-size: var(--fs-title-3); font-weight: 600; margin: 0; }
.summary-badges { display: flex; gap: 6px; }
.alerts-list { list-style: none; margin: 0; padding: 0; flex: 1; }
.alert-item { display: flex; align-items: center; gap: 12px; min-height: 60px; padding: 10px 0; cursor: pointer; position: relative; border-radius: var(--radius-md); transition: background-color var(--duration-fast); }
.alert-item + .alert-item::before { content: ''; position: absolute; top: 0; left: 0; right: 0; height: 1px; background: var(--color-divider); }
.alert-item:hover { background: var(--color-bg-quaternary); }
.alert-content { flex: 1; min-width: 0; }
.alert-main { display: flex; align-items: center; gap: var(--space-sm); }
.member-name { font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.urgency-badge { margin-left: auto; flex-shrink: 0; }
.alert-details { font-size: var(--fs-footnote); color: var(--color-text-secondary); display: flex; align-items: center; gap: var(--space-xs); }
.separator { opacity: 0.5; }
.alert-action { color: var(--color-text-quaternary); flex-shrink: 0; }
.view-all-btn { margin-top: var(--space-md); }
.alerts-loading, .alerts-empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--space-md); color: var(--color-text-secondary); min-height: 160px; }
.loading-spinner { width: 32px; height: 32px; border: 3px solid var(--color-border); border-top-color: var(--color-accent); border-radius: 50%; animation: spin 0.8s linear infinite; }
.alerts-empty svg { opacity: 0.5; }
</style>
