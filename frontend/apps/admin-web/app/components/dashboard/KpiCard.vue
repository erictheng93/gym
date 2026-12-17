<script lang="ts">
const iconComponents = {
  revenue: `<path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />`,
  members: `<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" />`,
  contracts: `<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" /><path d="M14 2v4a2 2 0 0 0 2 2h4" />`,
  checkin: `<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><path d="m9 11 3 3L22 4" />`,
  alert: `<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" /><line x1="12" x2="12" y1="9" y2="13" /><line x1="12" x2="12.01" y1="17" y2="17" />`
}

const kpiNumberFormatter = new Intl.NumberFormat('zh-TW')
</script>

<script setup lang="ts">
/**
 * KPI Card Component
 * 單一 KPI 指標卡片
 */

interface Props {
  title: string
  value: string | number
  subtitle?: string
  change?: number
  changeLabel?: string
  icon?: 'revenue' | 'members' | 'contracts' | 'checkin' | 'alert'
  variant?: 'default' | 'success' | 'warning' | 'error'
  loading?: boolean
  live?: boolean
  /** the one ink (dark) hero card per page */
  hero?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  variant: 'default',
  loading: false,
  live: false,
  hero: false
})

const formattedValue = computed(() => {
  if (typeof props.value === 'number') {
    return kpiNumberFormatter.format(props.value)
  }
  return props.value
})

const changeClass = computed(() => {
  if (!props.change) return ''
  return props.change > 0 ? 'positive' : props.change < 0 ? 'negative' : ''
})
</script>

<template>
  <div :class="['kpi-card card', `kpi-card--${variant}`, { 'kpi-card--loading': loading, 'card--ink kpi-card--hero': hero }]">
    <div class="kpi-header">
      <div v-if="icon" :class="['kpi-icon', `kpi-icon--${icon}`]">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          v-html="iconComponents[icon]"
        />
      </div>
      <div class="kpi-title-wrapper">
        <span class="kpi-title">{{ title }}</span>
        <span v-if="live" class="kpi-live-badge">
          <span class="live-dot" />
          LIVE
        </span>
      </div>
    </div>

    <div v-if="loading" class="kpi-loading">
      <div class="loading-skeleton" />
    </div>
    <div v-else class="kpi-body">
      <div class="kpi-value">{{ formattedValue }}</div>
      <div v-if="subtitle || change !== undefined" class="kpi-footer">
        <span v-if="change !== undefined" :class="['kpi-change', changeClass]">
          <svg
            v-if="change !== 0"
            xmlns="http://www.w3.org/2000/svg"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path v-if="change > 0" d="m5 12 7-7 7 7" />
            <path v-else d="m19 12-7 7-7-7" />
          </svg>
          {{ change > 0 ? '+' : '' }}{{ change }}%
        </span>
        <span v-if="subtitle" class="kpi-subtitle">{{ changeLabel || subtitle }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.kpi-card { padding: 20px; display: flex; flex-direction: column; justify-content: space-between; gap: var(--space-md); }
.kpi-header { display: flex; align-items: center; gap: var(--space-sm); }
.kpi-icon { width: 32px; height: 32px; border-radius: 10px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; background: var(--color-accent-light); color: var(--color-accent-ink); }
.kpi-icon--revenue { background: var(--color-warning-light); color: var(--color-warning-ink); }
.kpi-icon--checkin, .kpi-icon--contracts { background: var(--color-accent-light); color: var(--color-accent-ink); }
.kpi-icon--members { background: var(--color-success-light); color: var(--color-success-ink); }
.kpi-icon--alert { background: var(--color-warning-light); color: var(--color-warning-ink); }
.kpi-title-wrapper { display: flex; align-items: center; gap: var(--space-sm); }
.kpi-title { font-size: var(--fs-footnote); font-weight: 600; color: var(--color-text-secondary); }
.kpi-live-badge { display: inline-flex; align-items: center; gap: 4px; font-size: 10px; font-weight: 600; color: var(--color-success-ink); background: var(--color-success-light); padding: 2px 8px; border-radius: var(--radius-full); }
.live-dot { width: 6px; height: 6px; background: var(--color-success); border-radius: 50%; animation: pulse 2s infinite; }
@keyframes pulse { 50% { opacity: 0.35; } }
.kpi-body { display: flex; flex-direction: column; gap: var(--space-sm); }
.kpi-value { font-size: 44px; font-weight: 700; letter-spacing: -0.03em; line-height: 1; font-variant-numeric: tabular-nums; color: var(--color-text-primary); }
.kpi-footer { display: flex; align-items: center; gap: var(--space-sm); }
.kpi-change { display: inline-flex; align-items: center; gap: 2px; font-size: var(--fs-footnote); font-weight: 600; }
.kpi-change.positive { color: var(--color-success-ink); }
.kpi-change.negative { color: var(--color-error-ink); }
.kpi-subtitle { font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.kpi-card--loading .kpi-loading { height: 48px; }
.loading-skeleton { height: 40px; border-radius: var(--radius-sm); background: linear-gradient(90deg, var(--color-bg-tertiary) 25%, var(--color-bg-quaternary) 50%, var(--color-bg-tertiary) 75%); background-size: 200% 100%; animation: shimmer 1.5s infinite; }
@keyframes shimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
/* warning: warm tint + orange number replaces the old left border */
.kpi-card--warning { background: linear-gradient(180deg, var(--color-bg-primary), var(--color-warning-light)); }
.kpi-card--warning .kpi-value { color: var(--color-warning-ink); }
/* hero (ink) */
.kpi-card--hero .kpi-title, .kpi-card--hero .kpi-subtitle { color: rgba(245, 245, 247, 0.72); }
.kpi-card--hero .kpi-value { color: #fff; font-size: clamp(44px, 5vw, 64px); }
.kpi-card--hero .kpi-icon { background: rgba(255, 255, 255, 0.14); color: #fff; }
.kpi-card--hero .kpi-change.positive { color: #30d158; }
.kpi-card--hero .kpi-change.negative { color: #ff6961; }
@media (max-width: 768px) { .kpi-value { font-size: 32px; } }
</style>
