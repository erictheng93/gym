<script setup lang="ts">
const { toasts, dismiss } = useToast()

const getIcon = (type: string) => {
  switch (type) {
    case 'success':
      return 'M22 11.08V12a10 10 0 1 1-5.93-9.14M22 4L12 14.01l-3-3'
    case 'error':
      return 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM15 9l-6 6M9 9l6 6'
    case 'warning':
      return 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 8v4M12 16h.01'
    case 'info':
      return 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16v-4M12 8h.01'
    default:
      return ''
  }
}
</script>

<template>
  <Teleport to="body">
    <div class="toast-container">
      <TransitionGroup name="toast">
        <div
          v-for="toast in toasts"
          :key="toast.id"
          class="toast"
          :class="[`toast--${toast.type}`]"
          role="alert"
        >
          <svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path :d="getIcon(toast.type)" />
          </svg>
          <span class="toast-message">{{ toast.message }}</span>
          <button
            v-if="toast.dismissible"
            class="toast-close"
            aria-label="關閉"
            @click="dismiss(toast.id)"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<style scoped>
/* Ink-glass toast, pushed below the sync capsule */
.toast-container {
  position: fixed;
  top: calc(70px + env(safe-area-inset-top, 0px));
  left: 0;
  right: 0;
  z-index: 9999;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 0 16px;
  pointer-events: none;
  gap: 10px;
}

.toast {
  display: flex;
  align-items: center;
  gap: 12px;
  width: min(380px, 100%);
  padding: 10px 8px 10px 10px;
  border-radius: 20px;
  background: rgba(28, 28, 30, 0.92);
  color: #fff;
  backdrop-filter: blur(24px) saturate(180%);
  -webkit-backdrop-filter: blur(24px) saturate(180%);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06), 0 12px 32px rgba(0, 0, 0, 0.08);
  pointer-events: auto;
}

.toast-icon {
  flex-shrink: 0;
  box-sizing: content-box;
  width: 20px;
  height: 20px;
  padding: 6px;
  border-radius: 11px;
}

/* Bright tints stay readable on the dark ink surface */
.toast--success .toast-icon { background: rgba(48, 209, 88, 0.22); color: #30d158; }
.toast--error .toast-icon { background: rgba(255, 69, 58, 0.22); color: #ff6961; }
.toast--warning .toast-icon { background: rgba(255, 159, 10, 0.22); color: #ffb340; }
.toast--info .toast-icon { background: rgba(10, 132, 255, 0.22); color: #64b5ff; }

.toast-message {
  flex: 1;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.45;
}

.toast-close {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  background: transparent;
  border: none;
  border-radius: 50%;
  color: rgba(255, 255, 255, 0.7);
  cursor: pointer;
  transition: background-color 0.2s;
}

.toast-close:active {
  background: rgba(255, 255, 255, 0.15);
}

.toast-close svg {
  width: 16px;
  height: 16px;
}

/* Animations */
.toast-enter-active {
  animation: toast-in 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.toast-leave-active {
  animation: toast-out 0.2s ease-out forwards;
}

.toast-move {
  transition: transform 0.3s ease;
}

@keyframes toast-in {
  from { opacity: 0; transform: translateY(-20px) scale(0.9); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}

@keyframes toast-out {
  from { opacity: 1; transform: translateY(0) scale(1); }
  to { opacity: 0; transform: translateY(-10px) scale(0.95); }
}
</style>
