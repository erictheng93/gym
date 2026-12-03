<script setup lang="ts">
const { state, handleConfirm, handleCancel } = useConfirm()

// ESC 鍵關閉
const handleKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && state.value.isOpen) {
    handleCancel()
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <Teleport to="body">
    <Transition name="dialog">
      <div v-if="state.isOpen" class="dialog-overlay" @click.self="handleCancel">
        <div class="dialog-container" role="alertdialog" aria-modal="true" :aria-label="state.options?.title">
          <div class="dialog-content">
            <!-- Icon -->
            <div :class="['dialog-icon', `dialog-icon--${state.options?.type}`]">
              <svg v-if="state.options?.type === 'danger'" xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
                <line x1="12" y1="9" x2="12" y2="13" />
                <line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
              <svg v-else-if="state.options?.type === 'warning'" xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              <svg v-else xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="16" x2="12" y2="12" />
                <line x1="12" y1="8" x2="12.01" y2="8" />
              </svg>
            </div>

            <!-- Title & Message -->
            <h3 class="dialog-title">{{ state.options?.title }}</h3>
            <p class="dialog-message">{{ state.options?.message }}</p>

            <!-- Actions -->
            <div class="dialog-actions">
              <button class="btn btn-tinted-gray dialog-btn" @click="handleCancel">
                {{ state.options?.cancelText }}
              </button>
              <button
                :class="['btn', 'dialog-btn', `dialog-btn--${state.options?.type}`]"
                @click="handleConfirm"
              >
                {{ state.options?.confirmText }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.dialog-overlay {
  position: fixed;
  inset: 0;
  background: rgba(28, 28, 30, 0.32);
  backdrop-filter: blur(6px);
  z-index: 10000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-lg);
}

.dialog-container {
  width: 100%;
  max-width: 380px;
}

.dialog-content {
  background: var(--color-bg-primary);
  border-radius: var(--radius-2xl);
  padding: 28px 24px 20px;
  box-shadow: var(--shadow-xl);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}

.dialog-icon {
  width: 60px;
  height: 60px;
  border-radius: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 16px;
}

.dialog-icon--danger {
  background: var(--color-error-light);
  color: var(--color-error-ink);
}

.dialog-icon--warning {
  background: var(--color-warning-light);
  color: var(--color-warning-ink);
}

.dialog-icon--info {
  background: var(--color-accent-light);
  color: var(--color-accent-pressed);
}

.dialog-title {
  margin: 0 0 6px;
  font-size: 20px;
  font-weight: 700;
  color: var(--color-text-primary);
}

.dialog-message {
  margin: 0 0 24px;
  font-size: 15px;
  line-height: 1.55;
  color: var(--color-text-secondary);
}

.dialog-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  width: 100%;
}

.dialog-btn {
  min-height: 48px;
  font-size: 15px;
}

.dialog-btn--danger {
  background: #d92a1f;
  color: #fff;
  box-shadow: 0 1px 2px rgba(180, 20, 10, 0.25), 0 6px 16px rgba(217, 42, 31, 0.24);
}

.dialog-btn--danger:hover {
  background: #c8241a;
}

.dialog-btn--warning {
  background: var(--color-warning-ink);
  color: #fff;
}

.dialog-btn--info {
  background: var(--color-accent-pressed);
  color: #fff;
}

/* Transitions */
.dialog-enter-active,
.dialog-leave-active {
  transition: opacity 0.25s cubic-bezier(0.4, 0, 0.2, 1);
}

.dialog-enter-active .dialog-content,
.dialog-leave-active .dialog-content {
  transition: transform 0.25s cubic-bezier(0.4, 0, 0.2, 1);
}

.dialog-enter-from,
.dialog-leave-to {
  opacity: 0;
}

.dialog-enter-from .dialog-content {
  transform: scale(0.95) translateY(-10px);
}

.dialog-leave-to .dialog-content {
  transform: scale(0.9) translateY(10px);
}
</style>
