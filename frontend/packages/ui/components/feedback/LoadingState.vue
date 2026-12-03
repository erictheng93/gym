<script setup lang="ts">
/**
 * LoadingState - 載入狀態組件
 *
 * 顯示載入中的狀態，支援不同尺寸和訊息
 */

interface Props {
  /** 載入訊息 */
  message?: string
  /** 尺寸 */
  size?: 'sm' | 'md' | 'lg'
}

withDefaults(defineProps<Props>(), {
  message: '載入中...',
  size: 'md'
})

const spinnerSizes = {
  sm: 24,
  md: 40,
  lg: 56
}
</script>

<template>
  <div :class="['loading-state', `size-${size}`]" role="status" aria-live="polite">
    <div
      class="loading-spinner"
      :style="{ '--s': `${spinnerSizes[size]}px` }"
    />
    <p v-if="message" class="loading-message">{{ message }}</p>
  </div>
</template>

<style scoped>
.loading-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  color: var(--color-text-secondary);
  font-size: 14px;
}

.size-sm {
  padding: var(--space-lg);
  gap: var(--space-sm);
}

.size-md {
  padding: var(--space-3xl);
  gap: 12px;
}

.size-lg {
  padding: var(--space-3xl);
  gap: var(--space-md);
}

.loading-spinner {
  width: var(--s);
  height: var(--s);
  border-radius: 50%;
  background: conic-gradient(from 0deg, rgba(0, 122, 255, 0) 0%, var(--color-accent) 100%);
  -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 2.5px));
  mask: radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 2.5px));
  animation: spin 0.8s linear infinite;
}

.loading-message {
  margin: 0;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .loading-spinner {
    animation-duration: 2.4s;
  }
}
</style>
