<script setup lang="ts">
/**
 * iOS-style Skeleton Loader Component
 * Provides shimmer loading animation for content placeholders
 */
defineProps<{
  /** Width of skeleton (CSS value) */
  width?: string
  /** Height of skeleton (CSS value) */
  height?: string
  /** Border radius (CSS value) */
  radius?: string
  /** Variant type */
  variant?: 'text' | 'circular' | 'rectangular' | 'card'
}>()
</script>

<template>
  <div
    class="skeleton"
    :class="[`skeleton--${variant || 'rectangular'}`]"
    :style="{
      width: width || '100%',
      height: height || (variant === 'text' ? '1em' : '100%'),
      borderRadius: radius || (variant === 'circular' ? '50%' : variant === 'text' ? '4px' : '8px')
    }"
    aria-hidden="true"
  />
</template>

<style scoped>
.skeleton--text {
  display: inline-block;
}

.skeleton--circular {
  flex-shrink: 0;
}

.skeleton--card {
  border-radius: var(--radius-lg);
}
</style>
