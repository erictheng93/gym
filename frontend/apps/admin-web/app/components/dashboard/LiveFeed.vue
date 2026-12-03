<script lang="ts">
const liveFeedTimeFormatter = new Intl.DateTimeFormat('zh-TW', {
  hour: '2-digit',
  minute: '2-digit'
})
</script>

<script setup lang="ts">
/**
 * Live Feed Component
 * 即時動態顯示（打卡、交易等）
 */

import type { LiveMetrics } from '~/composables/useDashboard'

interface Props {
  metrics: LiveMetrics | null
  loading?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  loading: false
})

const { formatCurrency } = useCharts()

const AVATARS = ['', 'avatar--lavender', 'avatar--mint', 'avatar--peach']

// 格式化時間
const formatTime = (isoString: string) => {
  if (!isoString) return '--'
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) return '--'
  return liveFeedTimeFormatter.format(date)
}

// 最後更新時間
const lastUpdate = computed(() => {
  if (!props.metrics?.timestamp) return '--'
  return formatTime(props.metrics.timestamp)
})
</script>

<template>
  <div class="live-feed-container card">
    <div class="feed-header">
      <span class="live-indicator">
        <span class="live-dot" />
        即時動態
      </span>
      <span class="caption">更新於 {{ lastUpdate }}</span>
    </div>

    <div v-if="loading" class="feed-loading">
      <div class="loading-spinner" />
      <span>連線中...</span>
    </div>

    <div v-else-if="!metrics" class="feed-empty">
      <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">
        <path d="m22 8-6 4 6 4V8Z" />
        <rect width="14" height="12" x="2" y="6" rx="2" ry="2" />
      </svg>
      <span>等待即時數據...</span>
    </div>

    <div v-else class="feed-content">
      <div class="live-stats">
        <div class="live-stat card--nested">
          <span class="caption">今日入場</span>
          <strong class="stat-value">{{ metrics.today_checkins }}</strong>
        </div>
        <div class="live-stat card--nested">
          <span class="caption">今日營收</span>
          <strong class="stat-value">{{ formatCurrency(metrics.today_revenue) }}</strong>
        </div>
      </div>

      <div v-if="metrics.recent_checkins.length > 0" class="recent-activity">
        <h4 class="eyebrow">最近入場</h4>
        <ul class="activity-list">
          <li
            v-for="(checkin, i) in metrics.recent_checkins"
            :key="checkin.id"
            class="activity-item"
          >
            <span :class="['avatar avatar--sm', AVATARS[i % AVATARS.length]]">{{ checkin.name[0] }}</span>
            <div class="activity-info">
              <span class="activity-name">{{ checkin.name }}</span>
              <span class="activity-branch">{{ checkin.branch }}</span>
            </div>
            <span class="activity-time">{{ formatTime(checkin.time) }}</span>
          </li>
        </ul>
      </div>

      <div v-else class="no-activity">
        <span>暫無最近入場紀錄</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.live-feed-container { padding: 20px; display: flex; flex-direction: column; height: 100%; }
.feed-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: var(--space-md); }
.live-indicator { display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 14px; border-radius: var(--radius-full); background: var(--color-success-light); color: var(--color-success-ink); font-size: var(--fs-footnote); font-weight: 600; }
.live-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--color-success); animation: pulse 2s infinite; }
@keyframes pulse { 50% { opacity: 0.35; } }
.feed-content { display: flex; flex-direction: column; gap: var(--space-md); }
.live-stats { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.live-stat { display: flex; flex-direction: column; gap: 4px; padding: 14px; }
.stat-value { font-size: 24px; font-weight: 700; line-height: 1.1; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.activity-list { list-style: none; margin: 4px 0 0; padding: 0; }
.activity-item { display: flex; align-items: center; gap: 12px; padding: 9px 0; position: relative; }
.activity-item + .activity-item::before { content: ''; position: absolute; top: 0; left: 40px; right: 0; height: 1px; background: var(--color-divider); }
.activity-info { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.activity-name { font-size: var(--fs-callout); font-weight: 500; }
.activity-branch { font-size: var(--fs-caption); color: var(--color-text-secondary); }
.activity-time { font-size: var(--fs-caption); color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.no-activity, .feed-loading, .feed-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--space-md); min-height: 120px; color: var(--color-text-secondary); }
.feed-empty svg { opacity: 0.5; }
.loading-spinner { width: 32px; height: 32px; border: 3px solid var(--color-border); border-top-color: var(--color-accent); border-radius: 50%; animation: spin 0.8s linear infinite; }
</style>
