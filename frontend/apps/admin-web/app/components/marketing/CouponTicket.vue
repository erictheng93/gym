<script setup lang="ts">
/**
 * 票券卡片（僅供優惠券列表／詳情／新增預覽使用）
 * 左側 stub 顯示折扣值，右側 body 由 slot 提供。
 */
const props = withDefaults(defineProps<{
  discountType: string
  discountValue: number
  state?: 'ACTIVE' | 'SCHEDULED' | 'EXPIRED' | 'INACTIVE' | string
  size?: 'sm' | 'md' | 'lg'
}>(), { state: 'ACTIVE', size: 'md' })

const isPercent = computed(() => props.discountType === 'PERCENTAGE')
const fixedText = computed(() => props.discountValue.toLocaleString('zh-TW'))
</script>

<template>
  <div class="ticket-wrap">
    <article :class="['ticket', `ticket--${size}`, `ticket--${state.toLowerCase()}`]">
      <div :class="['stub', { 'stub--fixed': !isPercent }]">
        <span v-if="isPercent" class="display-number">{{ discountValue }}<small>%</small></span>
        <span v-else class="display-number"><small class="pre">NT$</small>{{ fixedText }}</span>
        <span class="stub__cap">{{ isPercent ? '折扣' : '折抵' }}</span>
      </div>
      <div class="ticket__body">
        <slot />
      </div>
    </article>
  </div>
</template>

<style scoped>
.ticket-wrap { filter: drop-shadow(0 1px 2px rgb(0 0 0 / 5%)) drop-shadow(0 10px 22px rgb(0 0 0 / 7%)); }
.ticket {
  --stub: 136px;
  --notch: 11px;
  --dash: 18px;
  --dash-w: 2px;
  --num: 54px;
  --num-fixed: 42px;
  --pre: 13px;
  --body-pad: 18px 20px 16px 30px;
  --name: var(--fs-title-3);
  --ink: var(--pastel-mint-ink);
  --bg: var(--pastel-mint);
  position: relative;
  display: grid;
  grid-template-columns: var(--stub) minmax(0, 1fr);
  min-height: 176px;
  border-radius: 22px;
  background: var(--bg) 0 0 / var(--stub) 100% no-repeat, var(--color-bg-primary);
  mask:
    radial-gradient(circle var(--notch) at var(--stub) 0, #0000 98%, #000) 0 0 / 100% 51% no-repeat,
    radial-gradient(circle var(--notch) at var(--stub) 100%, #0000 98%, #000) 0 100% / 100% 51% no-repeat;
}
.ticket--sm { --stub: 120px; --num: 46px; --num-fixed: 36px; --body-pad: 18px 20px 16px 24px; min-height: 156px; }
.ticket--lg {
  --stub: 300px; --notch: 15px; --dash: 24px; --dash-w: 3px; --num: 96px; --num-fixed: 72px; --pre: 27px;
  --body-pad: 32px 36px 28px 48px; --name: 34px;
  min-height: 230px;
  border-radius: 28px;
}
.ticket::after { content: ''; position: absolute; left: var(--stub); top: var(--dash); bottom: var(--dash); border-left: var(--dash-w) dashed var(--color-text-quaternary); transform: translateX(-1px); }
.ticket--scheduled { --ink: var(--pastel-peach-ink); --bg: var(--pastel-peach); }
.ticket--expired,
.ticket--inactive { --ink: var(--color-text-secondary); --bg: linear-gradient(180deg, var(--color-bg-quaternary), var(--color-bg-tertiary)); }
.ticket--expired .ticket__body,
.ticket--inactive .ticket__body { opacity: 0.92; }

.stub { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 16px 12px; color: var(--ink); text-align: center; }
.stub .display-number { font-size: var(--num); letter-spacing: -0.05em; }
.stub .display-number small { opacity: 0.75; margin-left: 2px; }
.stub .display-number small.pre { display: block; margin: 0 0 4px; font-size: var(--pre); letter-spacing: 0.06em; opacity: 0.8; }
.stub--fixed .display-number { font-size: var(--num-fixed); line-height: 1; }
.stub__cap { font-size: 12px; font-weight: 700; letter-spacing: 0.08em; }
.ticket--lg .stub__cap { font-size: 14px; }

.ticket__body { padding: var(--body-pad); display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.ticket--lg .ticket__body { gap: 14px; }
.ticket__body :slotted(.ticket__top) { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
.ticket__body :slotted(.ticket__name) { font-size: var(--name); font-weight: 700; line-height: 1.35; overflow-wrap: anywhere; }
.ticket--lg .ticket__body :slotted(.ticket__name) { letter-spacing: -0.01em; line-height: 1.2; }
.ticket__body :slotted(.code) { display: inline-block; align-self: flex-start; font-family: var(--font-mono); font-size: 12px; font-weight: 600; letter-spacing: 0.08em; padding: 3px 10px; border-radius: 8px; background: var(--color-bg-tertiary); color: var(--color-accent-pressed); }
.ticket--lg .ticket__body :slotted(.code) { font-size: 14px; padding: 5px 14px; }
.ticket__body :slotted(.ticket__foot) { margin-top: auto; font-size: var(--fs-caption); color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }

@media (max-width: 900px) {
  .ticket--lg { --stub: 190px; --num: 64px; --num-fixed: 48px; --pre: 18px; --body-pad: 24px 20px 20px 28px; --name: 26px; }
}
</style>
