<script setup lang="ts">
/**
 * AppModal - 模態對話框組件
 *
 * @example
 * <AppModal v-model="showModal" title="員工詳情">
 *   <template #header>
 *     <AppAvatar :name="employee.name" />
 *     <div>
 *       <h2>{{ employee.name }}</h2>
 *     </div>
 *   </template>
 *   <p>Modal content here</p>
 *   <template #footer>
 *     <button @click="showModal = false">關閉</button>
 *   </template>
 * </AppModal>
 */

interface Props {
  /** 控制顯示/隱藏 */
  drawer?: boolean
  dismissible?: boolean
  modelValue: boolean
  /** 標題 */
  title?: string
  /** 最大寬度 */
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl'
}

const props = withDefaults(defineProps<Props>(), {
  dismissible: true,
  title: undefined,
  maxWidth: 'md'
})

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
}>()

const close = () => {
  if (props.dismissible) emit('update:modelValue', false)
}

// Escape closes, Tab stays inside, focus returns to the trigger on close
const container = ref<HTMLElement | null>(null)
let trigger: HTMLElement | null = null
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'

watch(() => props.modelValue, async (open) => {
  if (open) {
    trigger = document.activeElement as HTMLElement | null
    await nextTick()
    // skip the header close button so the first field gets focus
    const els = container.value?.querySelectorAll<HTMLElement>(FOCUSABLE)
    ;(els?.[1] ?? els?.[0] ?? container.value)?.focus()
  } else {
    trigger?.focus?.()
    trigger = null
  }
})

const onKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape') {
    e.stopPropagation()
    close()
    return
  }
  if (e.key !== 'Tab') return
  const els = Array.from(container.value?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
  if (!els.length) { e.preventDefault(); return }
  const first = els[0]!
  const last = els[els.length - 1]!
  if (e.shiftKey && (document.activeElement === first || document.activeElement === container.value)) { e.preventDefault(); last.focus() }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
}

const maxWidthMap = {
  sm: '400px',
  md: '560px',
  lg: '720px',
  xl: '900px'
}
</script>

<template>
  <Teleport to="body">
    <Transition name="modal">
      <div v-if="modelValue" class="modal-overlay" :class="{ drawer }" @click.self="close">
        <div
          ref="container"
          tabindex="-1"
          class="modal-container"
          role="dialog"
          aria-modal="true"
          :aria-label="title"
          :style="{ maxWidth: maxWidthMap[maxWidth] }"
          @keydown="onKeydown"
        >
          <!-- Header -->
          <div class="modal-header">
            <div class="modal-title-section">
              <slot name="header">
                <h2 v-if="title" class="modal-title">{{ title }}</h2>
              </slot>
            </div>
            <button v-if="dismissible" class="icon-btn modal-close" type="button" aria-label="關閉" @click="close">
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M18 6 6 18" /><path d="m6 6 12 12" />
              </svg>
            </button>
          </div>

          <!-- Body -->
          <div class="modal-body">
            <slot />
          </div>

          <!-- Footer -->
          <div v-if="$slots.footer" class="modal-footer">
            <slot name="footer" />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(28, 28, 30, 0.32);
  backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.drawer { justify-content: flex-end; }
.drawer .modal-container { width: 100%; height: 100%; max-height: 100dvh; border-radius: 0; }
.modal-enter-from.drawer .modal-container, .modal-leave-to.drawer .modal-container { transform: translateX(100%); }

.modal-container:focus { outline: none; }

.modal-container {
  background: var(--color-bg-primary);
  border-radius: var(--radius-2xl);
  width: 90%;
  max-height: 90vh;
  overflow: hidden;
  box-shadow: var(--shadow-xl);
  display: flex;
  flex-direction: column;
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 22px 24px 6px;
  flex-shrink: 0;
}

.modal-title-section {
  display: flex;
  align-items: center;
  gap: var(--space-md);
  flex: 1;
  min-width: 0;
}

.modal-title {
  font-size: 22px;
  font-weight: 700;
  color: var(--color-text-primary);
  margin: 0;
}

.modal-close {
  width: 36px;
  height: 36px;
  flex-shrink: 0;
}

.modal-body {
  padding: 12px 24px 24px;
  overflow-y: auto;
  flex: 1;
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 16px 24px 20px;
  background: var(--color-bg-quaternary);
  flex-shrink: 0;
}

/* Transitions */
.modal-enter-active,
.modal-leave-active {
  transition: opacity 0.2s ease-out;
}

.modal-enter-active .modal-container,
.modal-leave-active .modal-container {
  transition: transform 0.3s var(--ease-out), opacity 0.2s ease-out;
}

.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}

.modal-enter-from .modal-container,
.modal-leave-to .modal-container {
  opacity: 0;
  transform: translateY(20px) scale(0.98);
}

/* Responsive */
@media (max-width: 640px) {
  .modal-container {
    width: 95%;
    max-height: 95vh;
  }

  .modal-header,
  .modal-body,
  .modal-footer {
    padding-left: var(--space-lg);
    padding-right: var(--space-lg);
  }
}
</style>
