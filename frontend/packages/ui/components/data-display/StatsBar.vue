<script setup lang="ts">
/**
 * StatsBar - 統計列組件
 *
 * 顯示單一統計數字
 *
 * @example
 * <StatsBar :count="totalCount" label="符合條件" />
 */

interface Props {
  /** 數量 */
  count: number
  /** 標籤文字 */
  label?: string
}

withDefaults(defineProps<Props>(), {
  label: '符合條件'
})
</script>

<template>
  <div class="stats-bar">
    <b class="stat-number">{{ count }}</b>
    <span class="stat-label">{{ label }}</span>
    <slot />
  </div>
</template>

<style scoped>
.stats-bar {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  height: 40px;
  padding: 0 16px 0 8px;
  margin-bottom: var(--space-md);
  border-radius: var(--radius-full);
  background: var(--color-bg-primary);
  box-shadow: var(--shadow-sm);
  font-size: 14px;
  color: var(--color-text-secondary);
}

.stat-number {
  display: grid;
  place-items: center;
  min-width: 28px;
  height: 28px;
  padding: 0 8px;
  border-radius: var(--radius-full);
  background: var(--color-text-primary);
  color: var(--color-bg-primary);
  font-size: 14px;
  font-variant-numeric: tabular-nums;
}
</style>
