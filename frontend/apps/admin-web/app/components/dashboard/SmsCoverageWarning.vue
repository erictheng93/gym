<script setup lang="ts">
/**
 * SmsCoverageWarning
 *
 * Non-blocking notice for admins: SMS works for some branches but not the
 * listed ones, so their members receive no login code (the member app still
 * says the code was sent). Renders nothing while coverage is complete or unknown.
 */
import type { SmsCoverage } from '~/composables/useHomeDashboard'

const props = defineProps<{
  coverage: SmsCoverage | null
}>()

const branches = computed(() =>
  props.coverage && !props.coverage.complete ? props.coverage.branchesWithoutSms : []
)
</script>

<template>
  <section v-if="branches.length > 0" class="sms-warning" role="status" aria-live="polite">
    <span class="sms-warning__icon" aria-hidden="true">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
        <path d="M12 9v4M12 17h.01" />
      </svg>
    </span>
    <div class="sms-warning__body">
      <h2 class="sms-warning__title">部分分店無法發送簡訊驗證碼</h2>
      <p class="sms-warning__text">
        以下分店尚未設定簡訊帳號，這些分店的會員使用手機登入時收不到驗證碼：
      </p>
      <ul class="sms-warning__branches">
        <li v-for="branch in branches" :key="branch.id" class="sms-warning__chip">{{ branch.name }}</li>
      </ul>
      <p class="sms-warning__hint">
        請為這些分店設定三竹簡訊帳號，或請系統管理員設定伺服器的全域簡訊帳號（MITAKE_*）。
      </p>
    </div>
  </section>
</template>

<style scoped>
.sms-warning {
  display: flex;
  align-items: flex-start;
  gap: var(--space-md);
  padding: var(--space-md) 20px;
  margin-bottom: var(--space-md);
  background: var(--color-bg-primary);
  border-radius: var(--radius-2xl);
  box-shadow: var(--shadow-sm);
  animation: sms-warning-in 300ms var(--ease-out) both;
}

.sms-warning__icon {
  flex-shrink: 0;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: var(--radius-full);
  background: var(--color-warning-light);
  color: var(--color-warning);
}

.sms-warning__body {
  min-width: 0;
}

.sms-warning__title {
  font-size: var(--fs-title-3);
  font-weight: 600;
  color: var(--color-text-primary);
}

.sms-warning__text,
.sms-warning__hint {
  margin: var(--space-xs) 0 0;
  font-size: var(--fs-callout);
  color: var(--color-text-secondary);
}

.sms-warning__branches {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm);
  margin: var(--space-sm) 0 0;
  padding: 0;
  list-style: none;
}

.sms-warning__chip {
  padding: 2px 12px;
  border-radius: var(--radius-full);
  background: var(--color-warning-light);
  color: var(--color-warning-ink);
  font-size: var(--fs-footnote);
  font-weight: 600;
}

@keyframes sms-warning-in {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
}

@media (prefers-reduced-motion: reduce) {
  .sms-warning { animation: none; }
}
</style>
