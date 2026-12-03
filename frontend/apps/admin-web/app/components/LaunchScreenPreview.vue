<script setup lang="ts">
/**
 * LaunchScreenPreview - Launch Screen 預覽組件
 *
 * 顯示迷你版的 Launch Screen 預覽，支援即時反映顏色變化
 *
 * @example
 * <LaunchScreenPreview
 *   :brand-name="form.brandName"
 *   :suffix="form.appSuffix.admin"
 *   :colors="form.colors.admin"
 *   theme="dark"
 * />
 */

interface GradientColors {
  start: string
  end: string
}

interface Props {
  /** 品牌名稱 */
  brandName: string
  /** 應用程式後綴 */
  suffix?: string
  /** 漸層顏色 */
  colors: GradientColors
  /** 主題模式 */
  theme?: 'light' | 'dark'
  /** 應用程式類型標籤 */
  appLabel?: string
}

const props = withDefaults(defineProps<Props>(), {
  suffix: '',
  theme: 'dark',
  appLabel: ''
})

const fullBrandName = computed(() => {
  return props.suffix ? `${props.brandName} ${props.suffix}` : props.brandName
})

const backgroundStyle = computed(() => {
  if (props.theme === 'light') {
    return { backgroundColor: '#f5f5f7', '--phone-bezel': '#d1d1d6' }
  }
  return { backgroundColor: '#000', '--phone-bezel': '#1c1c1e' }
})

const textStyle = computed(() => {
  if (props.theme === 'light') {
    return { color: '#1c1c1e' }
  }
  return { color: '#f5f5f7' }
})

const dotStyle = computed(() => {
  if (props.theme === 'light') {
    return { backgroundColor: 'rgba(0, 0, 0, 0.2)' }
  }
  return { backgroundColor: 'rgba(255, 255, 255, 0.3)' }
})

const iconGradient = computed(() => {
  return `linear-gradient(135deg, ${props.colors.start} 0%, ${props.colors.end} 100%)`
})
</script>

<template>
  <figure class="phone-wrap">
    <div class="phone" :style="backgroundStyle">
      <div class="phone__logo" :style="{ background: iconGradient }">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10" />
          <path d="M16 12h-4v5" />
          <path d="M12 7v5" />
        </svg>
      </div>
      <span class="phone__name" :style="textStyle">{{ fullBrandName }}</span>
      <span class="phone__dots">
        <i :style="dotStyle" />
        <i :style="dotStyle" />
        <i :style="dotStyle" />
      </span>
    </div>
    <figcaption v-if="appLabel">
      <strong>{{ appLabel }}</strong>
      <span>{{ fullBrandName }}</span>
    </figcaption>
  </figure>
</template>

<style scoped>
.phone-wrap { margin: 0; display: flex; flex-direction: column; align-items: center; gap: 10px; min-width: 0; }
.phone {
  width: 100%;
  aspect-ratio: 9 / 17;
  border-radius: 22px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  position: relative;
  overflow: hidden;
  box-shadow: 0 0 0 4px var(--phone-bezel), 0 14px 28px rgba(0, 0, 0, 0.14);
}
.phone::before { content: ''; position: absolute; top: 7px; width: 30%; height: 5px; border-radius: 3px; background: var(--phone-bezel); }
.phone__logo { width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center; color: #fff; flex-shrink: 0; animation: breathe 2s ease-in-out infinite; }
/* wraps instead of nowrap so long brand names never overflow the phone */
.phone__name { max-width: 88%; padding: 0 4px; text-align: center; overflow-wrap: anywhere; font-size: 12px; font-weight: 600; letter-spacing: -0.02em; line-height: 1.25; }
.phone__dots { display: flex; gap: 4px; margin-top: 6px; }
.phone__dots i { width: 4px; height: 4px; border-radius: 50%; animation: dotPulse 1.4s ease-in-out infinite; }
.phone__dots i:nth-child(2) { animation-delay: 0.2s; }
.phone__dots i:nth-child(3) { animation-delay: 0.4s; }
figcaption { display: flex; flex-direction: column; align-items: center; text-align: center; font-size: 12px; color: var(--color-text-secondary); line-height: 1.35; max-width: 100%; overflow-wrap: anywhere; }
figcaption strong { color: var(--color-text-primary); font-size: 13px; }
@keyframes breathe { 50% { transform: scale(0.94); opacity: 0.88; } }
@keyframes dotPulse { 0%, 80%, 100% { opacity: 0.3; transform: scale(1); } 40% { opacity: 1; transform: scale(1.25); } }
@media (prefers-reduced-motion: reduce) {
  .phone__logo, .phone__dots i { animation: none; }
}
</style>
