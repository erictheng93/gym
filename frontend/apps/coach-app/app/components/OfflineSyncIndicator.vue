<script lang="ts">
const syncTimeFormatter = new Intl.DateTimeFormat('zh-TW', { hour: '2-digit', minute: '2-digit' })
</script>

<script setup lang="ts">
/**
 * OfflineSyncIndicator Component
 * Shows the current offline sync status and pending requests
 * Styled with Apple glassmorphism to match coach-app design
 */
const {
  isOnline,
  isSyncing,
  pendingCount,
  hasPendingRequests,
  syncStatusLabel,
  failures,
  dismissFailures,
  syncPendingRequests,
  getPendingRequests,
} = useOfflineSync()

const toast = useToast()
const showDetails = ref(false)
const pendingItems = ref<Array<{ id: string; description?: string; type: string; timestamp: number }>>([])

const refreshPendingItems = async () => {
  try {
    const requests = await getPendingRequests()
    pendingItems.value = requests.map(r => ({
      id: r.id,
      description: r.description,
      type: r.type,
      timestamp: r.timestamp,
    }))
  } catch {
    pendingItems.value = []
  }
}

// Load pending items when details panel opens
watch(showDetails, async (open) => {
  if (open) {
    await refreshPendingItems()
  }
})

// Manual sync trigger
const handleManualSync = async () => {
  if (!isOnline.value || isSyncing.value) return

  const result = await syncPendingRequests()

  if (result.synced > 0) {
    toast.success(`已同步 ${result.synced} 項操作`)
  }
  if (result.failed > 0) {
    toast.error(`${result.failed} 項同步失敗`)
  }

  await refreshPendingItems()
}

// Status color
const statusColor = computed(() => {
  if (!isOnline.value) return 'offline'
  if (isSyncing.value) return 'syncing'
  if (failures.value?.length || hasPendingRequests.value) return 'pending'
  return 'synced'
})

// Format timestamp for display
const formatTime = (ts: number) => {
  if (!ts) return '—'
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return '—'
  return syncTimeFormatter.format(date)
}
</script>

<template>
  <Transition name="slide-up">
    <div
      v-if="!isOnline || hasPendingRequests || failures?.length"
      class="sync-indicator"
      :class="statusColor"
      role="status"
      :aria-label="syncStatusLabel"
    >
      <button
        class="sync-button"
        type="button"
        @click="showDetails = !showDetails"
      >
        <!-- Status Icon -->
        <span class="status-icon">
          <!-- Offline Icon -->
          <svg v-if="!isOnline" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M1 1l22 22M16.72 11.06A10.94 10.94 0 0119 12.55" />
            <path d="M5 12.55a10.94 10.94 0 015.17-2.39" />
            <path d="M10.71 5.05A16 16 0 0122.58 9M1.42 9a15.91 15.91 0 014.7-2.88" />
            <path d="M8.53 16.11a6 6 0 016.95 0" />
            <line x1="12" y1="20" x2="12.01" y2="20" />
          </svg>
          <!-- Syncing Icon -->
          <svg v-else-if="isSyncing" class="spinning" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M23 4v6h-6M1 20v-6h6" />
            <path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15" />
          </svg>
          <!-- Pending Icon -->
          <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </svg>
        </span>

        <!-- Status Text -->
        <span class="status-text">{{ syncStatusLabel }}</span>

        <!-- Expand Icon -->
        <svg
          class="expand-icon"
          :class="{ expanded: showDetails }"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      <!-- Details Panel -->
      <Transition name="expand">
        <div v-if="showDetails" class="details-panel">
          <div v-if="failures?.length" class="details-content" role="alert">
            <p v-for="failure in failures" :key="failure.id">{{ failure.operation }}：{{ failure.message }}</p>
            <button type="button" class="sync-now-btn" @click="dismissFailures">已讀取錯誤</button>
          </div>
          <div class="details-content">
            <p v-if="!isOnline" class="detail-message">
              目前處於離線模式，您的操作會在恢復連線後自動同步。
            </p>
            <p v-else-if="hasPendingRequests" class="detail-message">
              有 {{ pendingCount }} 項操作等待同步。
            </p>

            <!-- Pending items list -->
            <div v-if="pendingItems.length > 0" class="pending-list">
              <div
                v-for="item in pendingItems"
                :key="item.id"
                class="pending-item"
              >
                <span class="pending-item-desc">{{ item.description || item.type }}</span>
                <span class="pending-item-time">{{ formatTime(item.timestamp) }}</span>
              </div>
            </div>

            <button
              v-if="isOnline && hasPendingRequests && !isSyncing"
              class="sync-now-btn"
              type="button"
              @click="handleManualSync"
            >
              立即同步
            </button>
          </div>
        </div>
      </Transition>
    </div>
  </Transition>
</template>

<style scoped>
/* Glass capsule pinned under the safe area so it never covers bottom actions */
.sync-indicator {
  position: fixed;
  top: calc(10px + env(safe-area-inset-top, 0px));
  left: 50%;
  transform: translateX(-50%);
  z-index: 100;
  width: max-content;
  max-width: calc(100% - 32px);
  border-radius: 24px;
  overflow: hidden;
  background: var(--color-bg-elevated);
  backdrop-filter: blur(24px) saturate(180%);
  -webkit-backdrop-filter: blur(24px) saturate(180%);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06), 0 8px 24px rgba(0, 0, 0, 0.08);
}

.sync-button {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 48px;
  padding: 0 8px 0 16px;
  background: transparent;
  border: none;
  cursor: pointer;
  width: 100%;
}

.status-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.offline .status-icon { color: var(--color-error-ink); }
.syncing .status-icon { color: var(--color-accent); }
.pending .status-icon { color: var(--color-warning-ink); }
.synced .status-icon { color: var(--color-success-ink); }

.spinning {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.status-text {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text-primary);
}

.expand-icon {
  box-sizing: content-box;
  padding: 15px;
  color: var(--color-text-secondary);
  transition: transform 0.2s ease;
  flex-shrink: 0;
}

.expand-icon.expanded {
  transform: rotate(180deg);
}

.details-panel {
  overflow: hidden;
  box-shadow: inset 0 1px 0 var(--color-divider);
}

.details-content {
  padding: 12px 16px;
}

.details-content[role='alert'] {
  margin: 8px;
  padding: 12px 14px;
  border-radius: 16px;
  background: color-mix(in srgb, var(--color-error) 12%, transparent);
  color: var(--color-error-ink);
  font-size: 14px;
}

.details-content[role='alert'] p {
  margin: 0 0 8px;
}

.details-content[role='alert'] .sync-now-btn {
  background: var(--color-bg-primary);
  color: var(--color-error-ink);
}

.detail-message {
  font-size: 14px;
  color: var(--color-text-secondary);
  margin: 0 0 12px;
  line-height: 1.5;
}

.pending-list {
  display: flex;
  flex-direction: column;
  margin-bottom: 12px;
}

.pending-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  min-height: 40px;
  font-size: 14px;
  box-shadow: inset 0 -1px 0 var(--color-divider);
}

.pending-item:last-child {
  box-shadow: none;
}

.pending-item-desc {
  color: var(--color-text-primary);
  font-weight: 500;
}

.pending-item-time {
  color: var(--color-text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.sync-now-btn {
  width: 100%;
  min-height: 48px;
  padding: 0 16px;
  background-color: var(--color-accent-fill);
  color: #fff;
  border: none;
  border-radius: var(--radius-full, 999px);
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.2s ease;
}

.sync-now-btn:active {
  opacity: 0.85;
}

/* Transitions */
.slide-up-enter-active,
.slide-up-leave-active {
  transition: all 0.3s ease;
}

.slide-up-enter-from,
.slide-up-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(-20px);
}

.expand-enter-active,
.expand-leave-active {
  transition: all 0.2s ease;
}

.expand-enter-from,
.expand-leave-to {
  opacity: 0;
  max-height: 0;
}

.expand-enter-to,
.expand-leave-from {
  max-height: 320px;
}
</style>
