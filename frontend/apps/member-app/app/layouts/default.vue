<script setup lang="ts">
const { member, isAuthenticated, isAuthChecking, checkAuth } = useMemberAuth()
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
// Desktop has room for fitness; on the phone it stays a home shortcut so the tab bar keeps four items
const sidebarItems = [...navItems.slice(0, 3), { path: '/fitness', icon: 'activity', label: '健身' }, navItems[3]!]
const isActive = (path: string, current: string) => path === '/' ? current === '/' : current === path || current.startsWith(`${path}/`)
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
          <span class="sidebar-mark" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
              <path d="M6.5 6.5v11M17.5 6.5v11M3 9v6M21 9v6M6.5 12h11" />
            </svg>
          </span>
          <span class="sidebar-brand"><b>Gym Nexus</b><small>會員</small></span>
        </div>
        <nav class="sidebar-nav">
          <NuxtLink
            v-for="item in sidebarItems"
            :key="item.path"
            :to="item.path"
            class="sidebar-item"
            :class="{ active: isActive(item.path, $route.path) }"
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
              <svg v-else-if="item.icon === 'activity'" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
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
        <div class="sidebar-foot">
          <NuxtLink to="/profile" class="sidebar-user">
            <span class="avatar avatar--lavender" aria-hidden="true">{{ (member?.full_name || '會').slice(0, 1) }}</span>
            <span class="sidebar-user__text"><b>{{ member?.full_name || '會員' }}</b><small class="num">{{ member?.member_code }}</small></span>
          </NuxtLink>
          <ThemeToggle />
        </div>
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
          :class="{ active: isActive(item.path, $route.path) }"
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
  color: var(--color-accent-ink);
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

/* Sidebar: hidden on phones, a rail on tablets (768–1023px), the full panel from 1024px */
.desktop-sidebar {
  display: none;
}

@media (min-width: 768px) {
  .app-layout {
    display: flex;
    flex-direction: row;
  }

  /* Floating panel, same language as the admin sidebar */
  .desktop-sidebar {
    display: flex;
    flex-direction: column;
    position: fixed;
    left: 14px;
    top: 14px;
    bottom: 14px;
    width: 240px;
    padding: 18px 12px 12px;
    border-radius: 28px;
    background: var(--color-bg-primary);
    box-shadow: var(--shadow-md);
    z-index: 100;
  }

  .sidebar-header { display: flex; align-items: center; gap: 12px; padding: 4px 10px 18px; }
  .sidebar-mark {
    width: 36px; height: 36px; border-radius: 11px; display: grid; place-items: center; flex: none; color: #fff;
    background: linear-gradient(160deg, #2f93ff, #0062cc);
  }
  .sidebar-brand { display: flex; flex-direction: column; line-height: 1.25; }
  .sidebar-brand b { font-size: 17px; font-weight: 700; letter-spacing: -0.01em; }
  /* the role reads as a tag, it is what tells the three apps apart */
  .sidebar-brand small { display: inline-block; align-self: flex-start; margin-top: 2px; padding: 1px 8px; border-radius: var(--radius-full); font-size: 11px; font-weight: 600; line-height: 1.5; background: var(--color-accent-light); color: var(--color-accent-ink); }

  .sidebar-nav { flex: 1; display: flex; flex-direction: column; gap: 4px; }

  .sidebar-item {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 46px;
    padding: 0 12px;
    border-radius: 14px;
    color: var(--color-text-primary);
    text-decoration: none;
    transition: background-color var(--duration-fast) var(--ease-out), color var(--duration-fast);
  }
  .sidebar-item:hover { background: var(--color-bg-tertiary); }
  .sidebar-item.active { background: var(--color-accent-light); color: var(--color-accent-ink); }
  .sidebar-item.active .sidebar-icon { color: var(--color-accent-ink); }
  .sidebar-icon { display: grid; place-items: center; width: 28px; height: 28px; color: var(--color-text-secondary); }
  .sidebar-label { font-size: 15px; font-weight: 600; }

  .sidebar-foot { display: flex; align-items: center; gap: 8px; padding: 8px; border-radius: 20px; background: var(--color-bg-quaternary); }
  .sidebar-user { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; color: inherit; text-decoration: none; }
  .sidebar-user .avatar { width: 36px; height: 36px; font-size: 15px; flex: none; }
  .sidebar-user__text { min-width: 0; display: flex; flex-direction: column; line-height: 1.3; }
  .sidebar-user__text b { font-size: 14px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sidebar-user__text small { font-size: 12px; color: var(--color-text-secondary); }

  /* Hide bottom nav on desktop */
  .bottom-nav {
    display: none;
  }

  /* Adjust main content for sidebar */
  .main-content {
    margin-left: 268px;
    width: calc(100% - 268px);
    padding-bottom: 40px;
  }

  .auth-loading {
    margin-left: 268px;
    width: calc(100% - 268px);
  }
}

/* Tablet (768–1023px): the sidebar becomes a narrow rail, icon over a short label */
@media (min-width: 768px) and (max-width: 1023px) {
  .desktop-sidebar { width: 76px; padding: 14px 8px 8px; border-radius: 24px; }
  .sidebar-header { justify-content: center; padding: 0 0 14px; }
  .sidebar-brand, .sidebar-user__text { display: none; }
  .sidebar-item { flex-direction: column; justify-content: center; gap: 3px; min-height: 56px; padding: 0; }
  .sidebar-label { font-size: 11px; white-space: nowrap; }
  .sidebar-foot { flex-direction: column; padding: 6px; }
  .sidebar-user { flex: none; }
  .main-content, .auth-loading { margin-left: 104px; width: calc(100% - 104px); }
}

/* Sidebar uses CSS variables which are controlled by theme classes */
</style>
