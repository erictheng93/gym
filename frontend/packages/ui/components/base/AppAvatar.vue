<script setup lang="ts">
/**
 * AppAvatar - 頭像組件
 *
 * 顯示用戶頭像或姓名首字
 */

interface Props {
  /** 用戶名稱（用於提取首字） */
  name?: string
  /** 頭像圖片 URL */
  src?: string
  /** 尺寸 */
  size?: 'sm' | 'md' | 'lg' | 'xl'
  /** 顏色變體 */
  variant?: 'blue' | 'green' | 'purple' | 'orange' | 'pink' | 'red' | 'gray'
}

const props = withDefaults(defineProps<Props>(), {
  name: '?',
  src: undefined,
  size: 'md',
  variant: 'blue'
})

const initial = computed(() => {
  if (!props.name) return '?'
  return props.name.charAt(0).toUpperCase()
})

const sizeMap = {
  sm: 28,
  md: 36,
  lg: 48,
  xl: 64
}
</script>

<template>
  <div
    :class="['avatar', `size-${size}`, `variant-${variant}`]"
    :style="{ width: `${sizeMap[size]}px`, height: `${sizeMap[size]}px` }"
  >
    <img v-if="src" :src="src" :alt="name" class="avatar-img" />
    <span v-else class="avatar-initial">{{ initial }}</span>
  </div>
</template>

<style scoped>
.avatar {
  overflow: hidden;
}

.size-sm { font-size: 12px; }
.size-md { font-size: 14px; }
.size-lg { font-size: 18px; }
.size-xl { font-size: 24px; }

/* blue = default sky pastel from the global .avatar */
.variant-green {
  color: var(--pastel-mint-ink);
  background: var(--pastel-mint);
}

.variant-purple {
  color: var(--pastel-lavender-ink);
  background: var(--pastel-lavender);
}

.variant-orange {
  color: var(--pastel-peach-ink);
  background: var(--pastel-peach);
}

.variant-pink,
.variant-red {
  color: #8a4a5b;
  background: linear-gradient(180deg, #f8d7e0 0%, #fdebf0 100%);
}

.variant-gray {
  color: #55555a;
  background: linear-gradient(180deg, #e3e3e8 0%, #f1f1f4 100%);
}

.avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
</style>
