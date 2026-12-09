<script setup lang="ts">
const { isAuthenticated, isAuthChecking, checkAuth } = useMemberAuth()
// Server never knows the session; match its loading screen until mounted to avoid a hydration mismatch
const hydrated = ref(false)
onMounted(() => {
  hydrated.value = true
  if (isAuthChecking.value) void checkAuth()
})

const navItems = [
  { path: '/', icon: 'qr', label: '入場' },
  { path: '/bookings', icon: 'calendar', label: '預約' },
  { path: '/contracts', icon: 'document', label: '合約' },
  { path: '/profile', icon: 'user', label: '我的' }
]
</script>

<template>
  <div class="app-layout safe-area-top safe-area-bottom">
    <!-- Toast Notifications (ClientOnly to prevent hydration mismatch from Teleport) -->
    <ClientOnly>
      <ToastContainer />
    </ClientOnly>

    <!-- Auth Loading Screen (prevents content flash) -->
    <div v-if="isAuthChecking || !hydrated" class="auth-loading">
      <div class="auth-loading-content">
        <div class="auth-loading-spinner" />
        <span class="auth-loading-text">載入中...</span>
      </div>
    </div>

    <!-- Desktop Layout with Sidebar (≥1024px) -->
    <template v-else>
      <!-- Desktop Sidebar Navigation -->
      <aside v-if="isAuthenticated" class="desktop-sidebar">
        <div class="sidebar-header">
          <h1 class="sidebar-logo">Gym Nexus</h1>
        </div>
        <nav class="sidebar-nav">
          <NuxtLink
            v-for="item in navItems"
            :key="item.path"
            :to="item.path"
            class="sidebar-item"
            :class="{ active: $route.path === item.path }"
          >
            <span class="sidebar-icon">
              <svg v-if="item.icon === 'qr'" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="3" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="3" width="7" height="7" rx="1" />
                <rect x="3" y="14" width="7" height="7" rx="1" />
                <rect x="14" y="14" width="3" height="3" />
                <rect x="18" y="14" width="3" height="3" />
                <rect x="14" y="18" width="3" height="3" />
                <rect x="18" y="18" width="3" height="3" />
              </svg>
              <svg v-else-if="item.icon === 'calendar'" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="3" y="4" width="18" height="18" rx="2" />
                <line x1="16" y1="2" x2="16" y2="6" />
                <line x1="8" y1="2" x2="8" y2="6" />
                <line x1="3" y1="10" x2="21" y2="10" />
              </svg>
              <svg v-else-if="item.icon === 'document'" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
                <line x1="16" y1="13" x2="8" y2="13" />
                <line x1="16" y1="17" x2="8" y2="17" />
              </svg>
              <svg v-else-if="item.icon === 'user'" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                <circle cx="12" cy="7" r="4" />
              </svg>
            </span>
            <span class="sidebar-label">{{ item.label }}</span>
          </NuxtLink>
        </nav>
      </aside>

      <!-- Main Content -->
      <main class="main-content">
        <slot />
      </main>

      <!-- Offline Sync Indicator -->
      <OfflineSyncIndicator />

      <!-- Bottom Navigation - Mobile Only (只在登入後且認證檢查完成時顯示) -->
      <nav v-if="isAuthenticated" class="bottom-nav">
        <NuxtLink
          v-for="item in navItems"
          :key="item.path"
          :to="item.path"
          class="nav-item"
          :class="{ active: $route.path === item.path }"
        >
          <span class="nav-icon">
            <svg v-if="item.icon === 'qr'" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="3" y="3" width="7" height="7" rx="1" />
              <rect x="14" y="3" width="7" height="7" rx="1" />
              <rect x="3" y="14" width="7" height="7" rx="1" />
              <rect x="14" y="14" width="3" height="3" />
              <rect x="18" y="14" width="3" height="3" />
              <rect x="14" y="18" width="3" height="3" />
              <rect x="18" y="18" width="3" height="3" />
            </svg>
            <svg v-else-if="item.icon === 'calendar'" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="3" y="4" width="18" height="18" rx="2" />
              <line x1="16" y1="2" x2="16" y2="6" />
              <line x1="8" y1="2" x2="8" y2="6" />
              <line x1="3" y1="10" x2="21" y2="10" />
            </svg>
            <svg v-else-if="item.icon === 'document'" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="16" y1="13" x2="8" y2="13" />
              <line x1="16" y1="17" x2="8" y2="17" />
            </svg>
            <svg v-else-if="item.icon === 'user'" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
              <circle cx="12" cy="7" r="4" />
            </svg>
          </span>
          <span class="nav-label">{{ item.label }}</span>
        </NuxtLink>
      </nav>
    </template>
  </div>
</template>

<style scoped>
.app-layout {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  min-height: 100dvh;
}

/* Auth Loading Screen */
.auth-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1;
  min-height: 100vh;
  min-height: 100dvh;
  background-color: var(--color-background);
}

.auth-loading-content {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
}

.auth-loading-spinner {
  width: 40px;
  height: 40px;
  border: 3px solid var(--color-border);
  border-top-color: var(--color-primary);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

.auth-loading-text {
  color: var(--color-text-secondary);
  font-size: 14px;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.main-content {
  flex: 1;
  padding-bottom: calc(96px + var(--safe-area-bottom)); /* Space for floating tab bar */
}

/* Floating glass tab bar */
.bottom-nav {
  position: fixed;
  left: 14px;
  right: 14px;
  bottom: calc(14px + var(--safe-area-bottom));
  z-index: 20;
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 2px;
  padding: 6px;
  border-radius: 32px;
  background: var(--color-bg-glass);
  backdrop-filter: saturate(200%) blur(26px);
  -webkit-backdrop-filter: saturate(200%) blur(26px);
  box-shadow: 0 0 0 0.5px rgba(60, 60, 67, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.4), 0 2px 6px rgba(0, 0, 0, 0.04), 0 14px 36px rgba(0, 0, 0, 0.12);
}

.nav-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-height: 56px;
  border-radius: 26px;
  color: var(--color-text-secondary);
  text-decoration: none;
  transition: background-color var(--duration-normal) var(--ease-out), color var(--duration-fast), transform var(--duration-fast) var(--ease-out);
  -webkit-tap-highlight-color: transparent;
}

.nav-item.active {
  background: var(--color-accent-light);
  color: var(--color-accent-pressed);
}

.nav-item:active {
  transform: scale(0.94);
}

.nav-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
}

.nav-icon svg {
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* outline -> filled when active */
.nav-item.active .nav-icon svg {
  fill: currentColor;
  fill-opacity: 0.16;
}

.nav-label {
  font-size: 11px;
  font-weight: 600;
}

/* Desktop Sidebar - Hidden on mobile, visible on ≥1024px */
.desktop-sidebar {
  display: none;
}

@media (min-width: 1024px) {
  .app-layout {
    display: flex;
    flex-direction: row;
  }

  .desktop-sidebar {
    display: flex;
    flex-direction: column;
    width: 240px;
    min-height: 100vh;
    background: var(--color-surface);
    border-right: 0.5px solid var(--color-border);
    position: fixed;
    left: 0;
    top: 0;
    bottom: 0;
    z-index: 100;
  }

  .sidebar-header {
    padding: 24px 20px;
    border-bottom: 0.5px solid var(--color-border);
  }

  .sidebar-logo {
    font-size: 20px;
    font-weight: 700;
    color: var(--color-primary);
    letter-spacing: -0.4px;
  }

  .sidebar-nav {
    flex: 1;
    padding: 12px 8px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .sidebar-item {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 16px;
    border-radius: 10px;
    color: var(--color-text);
    text-decoration: none;
    transition: all 0.15s ease;
    -webkit-tap-highlight-color: transparent;
  }

  .sidebar-item:hover {
    background: var(--color-surface-secondary);
  }

  .sidebar-item.active {
    background: var(--color-primary-light);
    color: var(--color-primary);
  }

  .sidebar-item.active .sidebar-icon {
    color: var(--color-primary);
  }

  .sidebar-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    color: var(--color-text-secondary);
  }

  .sidebar-label {
    font-size: 15px;
    font-weight: 500;
  }

  /* Hide bottom nav on desktop */
  .bottom-nav {
    display: none;
  }

  /* Adjust main content for sidebar */
  .main-content {
    margin-left: 240px;
    width: calc(100% - 240px);
    max-width: 800px;
    padding-bottom: 40px;
  }

  .auth-loading {
    margin-left: 240px;
    width: calc(100% - 240px);
  }
}

/* Sidebar uses CSS variables which are controlled by theme classes */
</style>
