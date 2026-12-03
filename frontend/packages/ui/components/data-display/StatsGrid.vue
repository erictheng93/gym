<script setup lang="ts">
/**
 * StatsGrid - 統計卡片網格組件
 *
 * 用於顯示多個統計數字的 Bento Grid 佈局
 *
 * @example
 * <StatsGrid :stats="[
 *   { label: '有效合約', value: 120, icon: 'check', variant: 'success' },
 *   { label: '已過期', value: 15, icon: 'alert', variant: 'error' },
 *   { label: '草稿', value: 5, icon: 'file', variant: 'default' }
 * ]" />
 */

interface StatItem {
  /** 統計標籤 */
  label: string
  /** 統計數值 */
  value: number
  /** 圖標類型 */
  icon?: 'check' | 'alert' | 'file' | 'dollar' | 'users' | 'calendar' | 'grid' | 'folder'
  /** 顏色變體 */
  variant?: 'default' | 'success' | 'warning' | 'error' | 'info'
}

interface Props {
  /** 統計項目列表 */
  stats: StatItem[]
}

defineProps<Props>()

// 圖標 SVG 定義
const icons: Record<string, { paths: string[] }> = {
  check: {
    paths: [
      'M22 11.08V12a10 10 0 1 1-5.93-9.14',
      'M22 4 12 14.01l-3-3'
    ]
  },
  alert: {
    paths: [
      'M12 12a10 10 0 1 0 0-20 10 10 0 0 0 0 20',
      'M12 8v4',
      'M12 16h.01'
    ]
  },
  file: {
    paths: [
      'M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z',
      'M14 2v6h6'
    ]
  },
  dollar: {
    paths: [
      'M12 2v20',
      'M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6'
    ]
  },
  users: {
    paths: [
      'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2',
      'M9 7a4 4 0 1 0 0-8 4 4 0 0 0 0 8',
      'M22 21v-2a4 4 0 0 0-3-3.87',
      'M16 3.13a4 4 0 0 1 0 7.75'
    ]
  },
  calendar: {
    paths: [
      'M8 2v4',
      'M16 2v4',
      'M3 10h18',
      'M21 6v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'
    ]
  },
  grid: {
    paths: [
      'M3 3h7v7H3z',
      'M14 3h7v7h-7z',
      'M14 14h7v7h-7z',
      'M3 14h7v7H3z'
    ]
  },
  folder: {
    paths: [
      'M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z'
    ]
  }
}

// Helper function to get icon paths safely
const getIconPaths = (iconName: string | undefined) => {
  if (!iconName) return []
  return icons[iconName]?.paths ?? []
}
</script>

<template>
  <div class="stats-grid">
    <section
      v-for="(stat, index) in stats"
      :key="index"
      :class="['card', 'stat-card', 'rise', `stat-${stat.variant || 'default'}`]"
      :style="{ '--i': index }"
    >
      <span class="stat__label">
        <span class="stat__icon">
          <svg
            v-if="stat.icon && icons[stat.icon]"
            xmlns="http://www.w3.org/2000/svg"
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path v-for="(d, i) in getIconPaths(stat.icon)" :key="i" :d="d" />
          </svg>
        </span>
        {{ stat.label }}
      </span>
      <span class="display-number stat-number">{{ stat.value }}</span>
    </section>
  </div>
</template>

<style scoped>
.stats-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: var(--card-gap, 16px);
  margin-bottom: var(--space-lg);
}

.stat-card {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px;
  min-height: 120px;
}

.stat-number {
  margin-top: auto;
  font-size: 44px;
  line-height: 1;
}

.stat__icon {
  width: 32px;
  height: 32px;
  border-radius: 10px;
}

.stat-success .stat__icon {
  background: var(--color-success-light);
  color: var(--color-success-ink);
}

.stat-warning .stat__icon {
  background: var(--color-warning-light);
  color: var(--color-warning-ink);
}

.stat-error .stat__icon {
  background: var(--color-error-light);
  color: var(--color-error-ink);
}

@media (max-width: 640px) {
  .stats-grid {
    grid-template-columns: 1fr 1fr;
  }

  .stat-number {
    font-size: 34px;
  }
}
</style>
