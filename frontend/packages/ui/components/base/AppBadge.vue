<script setup lang="ts">
/**
 * AppBadge - 狀態標籤組件
 *
 * 用於顯示各種狀態的標籤
 */

interface Props {
  /** 標籤文字 */
  label: string
  /** 標籤變體 */
  variant?: 'default' | 'success' | 'warning' | 'error' | 'info' | 'accent'
}

withDefaults(defineProps<Props>(), {
  variant: 'default'
})
</script>

<template>
  <span :class="['badge', 'badge--dot', `badge-${variant}`]">
    <slot>{{ label }}</slot>
  </span>
</template>

<style scoped>
.badge-info {
  background: var(--color-accent-light);
  color: var(--color-accent-ink);
}
</style>
