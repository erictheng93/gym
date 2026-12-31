<template>
  <div class="app-layout">
    <!-- Auth Loading Screen -->
    <div v-if="isAuthChecking || !hydrated" class="auth-loading">
      <div class="loading-content">
        <div class="apple-spinner" />
        <span class="loading-text">載入中...</span>
      </div>
    </div>

    <!-- App Content -->
    <template v-else>
      <!-- Sidebar: a rail on tablets (768–1023px), the full floating panel from 1024px -->
      <aside v-if="isAuthenticated" class="desktop-sidebar">
        <NuxtLink to="/" class="sidebar-header">
          <svg width="36" height="36" viewBox="0 0 48 48" fill="none" aria-hidden="true">
            <rect width="48" height="48" rx="12" fill="url(#coach-logo-grad-side)" />
            <path d="M16 15v18M32 15v18M11 19v10M37 19v10M16 24h16" stroke="#fff" stroke-width="3.6" stroke-linecap="round" />
            <!-- own gradient: one defined inside the hidden mobile header would not paint -->
            <defs><linearGradient id="coach-logo-grad-side" x1="0" y1="0" x2="48" y2="48"><stop stop-color="#007aff" /><stop offset="1" stop-color="#00c7be" /></linearGradient></defs>
          </svg>
          <span class="sidebar-brand"><b>Gym Nexus</b><small>教練</small></span>
        </NuxtLink>
        <nav class="sidebar-nav" aria-label="主要導覽">
          <NuxtLink
            v-for="item in sidebarItems"
            :key="item.path"
            :to="item.path"
            class="sidebar-item"
            :class="{ active: isActiveRoute(item.path) }"
          >
            <span class="sidebar-icon" aria-hidden="true" v-html="item.icon" />
            <span class="sidebar-label">{{ item.label }}</span>
          </NuxtLink>
        </nav>
        <div class="sidebar-foot">
          <NuxtLink to="/account" class="sidebar-user">
            <span class="avatar avatar--lavender" aria-hidden="true">{{ getInitials(displayName) }}</span>
            <span class="sidebar-user__text"><b>{{ displayName }}</b><small class="num">{{ coach?.employee_code }}</small></span>
          </NuxtLink>
          <ThemeToggle />
          <button type="button" class="icon-btn" :aria-label="loggingOut ? '登出中…' : '登出'" :disabled="loggingOut" @click="handleLogout">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="m16 17 5-5-5-5" /><path d="M21 12H9" />
            </svg>
          </button>
        </div>
      </aside>

      <!-- Glassmorphic Header -->
      <header v-if="isAuthenticated" class="glass-header">
        <div class="header-content">
          <div class="header-left">
            <NuxtLink to="/" class="brand-link">
              <svg class="brand-logo" width="30" height="30" viewBox="0 0 48 48" fill="none" aria-hidden="true">
                <rect width="48" height="48" rx="12" fill="url(#coach-logo-grad)" />
                <path d="M16 15v18M32 15v18M11 19v10M37 19v10M16 24h16" stroke="#fff" stroke-width="3.6" stroke-linecap="round" />
                <defs><linearGradient id="coach-logo-grad" x1="0" y1="0" x2="48" y2="48"><stop stop-color="#007aff" /><stop offset="1" stop-color="#00c7be" /></linearGradient></defs>
              </svg>
              <span class="brand-text">GymNexus</span>
            </NuxtLink>
            <span v-if="branchName" class="badge badge-accent">
              {{ branchName }}
            </span>
          </div>

          <div class="header-right">
            <ThemeToggle />
            <button class="icon-btn menu-button" aria-label="開啟選單" @click="toggleMenu">
              <svg class="menu-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>
          </div>
        </div>
      </header>

      <!-- Sheet-Style Side Menu -->
      <Transition name="overlay">
        <div
          v-if="menuOpen && isAuthenticated"
          class="menu-overlay"
          @click="menuOpen = false"
        />
      </Transition>

      <Transition name="sheet">
        <div v-if="menuOpen && isAuthenticated" class="menu-sheet" @click.stop>
          <!-- Menu Header -->
          <div class="menu-header">
            <span class="avatar avatar--lavender menu-avatar">{{ getInitials(displayName) }}</span>
            <div class="menu-user-info">
              <div class="menu-user-name">{{ displayName }}</div>
              <div class="menu-user-code">{{ coach?.employee_code }}</div>
            </div>
            <button class="icon-btn menu-close" aria-label="關閉選單" @click="menuOpen = false">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          <!-- Menu Navigation -->
          <nav class="list menu-nav">
            <NuxtLink
              v-for="item in menuItems"
              :key="item.path"
              :to="item.path"
              class="list-row list-row--interactive menu-item"
              :class="{ active: isActiveRoute(item.path) }"
              @click="menuOpen = false"
            >
              <div class="menu-item-icon" v-html="item.icon" />
              <span class="list-row__main"><span class="list-row__title menu-item-label">{{ item.label }}</span></span>
              <svg class="list-row__chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
                <path d="M9 18l6-6-6-6" />
              </svg>
            </NuxtLink>
          </nav>

          <!-- Menu Footer -->
          <div class="menu-footer">
            <button class="btn btn-danger btn-large btn-block logout-button" :disabled="loggingOut" @click="handleLogout">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
              </svg>
              <span>{{ loggingOut ? '登出中…' : '登出' }}</span>
            </button>
          </div>
        </div>
      </Transition>

      <!-- Main Content -->
      <main class="main-content" :class="{ 'has-nav': isAuthenticated }">
        <slot />
      </main>

      <!-- Offline Sync Status -->
      <OfflineSyncIndicator v-if="isAuthenticated" />

      <!-- iOS-Style Bottom Tab Bar -->
      <nav v-if="isAuthenticated" class="tab-bar">
        <NuxtLink
          v-for="tab in tabItems"
          :key="tab.path"
          :to="tab.path"
          class="tab-item"
          :class="{ active: isActiveRoute(tab.path) }"
        >
          <div class="tab-icon" v-html="tab.icon" />
          <span class="tab-label">{{ tab.label }}</span>
        </NuxtLink>
      </nav>
    </template>
  </div>
</template>

<script setup lang="ts">
const route = useRoute()
const { coach, isAuthenticated, isAuthChecking, displayName, branchName, logout } = useCoachAuth()
// Server never knows the session; match its loading screen until mounted to avoid a hydration mismatch
const hydrated = ref(false)
onMounted(() => { hydrated.value = true })

const menuOpen = ref(false)

const toggleMenu = () => {
  menuOpen.value = !menuOpen.value
}

const isActiveRoute = (path: string) => {
  if (path === '/') return route.path === '/'
  return route.path.startsWith(path)
}

const getInitials = (name: string) => {
  if (!name) return '?'
  const parts = name.trim().split(' ')
  if (parts.length === 1) return (parts[0] ?? '').charAt(0).toUpperCase()
  return ((parts[0] ?? '').charAt(0) + (parts[parts.length - 1] ?? '').charAt(0)).toUpperCase()
}

const loggingOut = ref(false)
// The menu stays open: it holds the button that shows the progress.
const handleLogout = async () => {
  if (loggingOut.value) return
  const warning = useOfflineSync().pendingLogoutWarning()
  if (warning && !confirm(warning)) return
  loggingOut.value = true
  try { await logout() }
  finally { loggingOut.value = false; menuOpen.value = false }
}

// Menu items
const showMenuItem = (item: { path: string }) => item.path !== '/classes' || coach.value?.group_classes_enabled === true
const menuItems = computed(() => [
  {
    path: '/account',
    label: '我的帳號',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  },
  {
    path: '/',
    label: '首頁',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6"/></svg>',
  },
  {
    path: '/students',
    label: '學員管理',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z"/></svg>',
  },
  {
    path: '/classes',
    label: '課程管理',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>',
  },
  {
    path: '/schedule',
    label: '週行事曆',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>',
  },
  {
    path: '/lessons',
    label: '教案管理',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>',
  },
  {
    path: '/library',
    label: '教學資源庫',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"/></svg>',
  },
].filter(showMenuItem))

// Desktop sidebar: the account entry lives in the footer card
const sidebarItems = computed(() => menuItems.value.filter(item => item.path !== '/account'))

// Tab bar items (bottom nav)
const tabItems = computed(() => [
  {
    path: '/',
    label: '首頁',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6"/></svg>',
  },
  {
    path: '/schedule',
    label: '行事曆',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>',
  },
  {
    path: '/students',
    label: '學員',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z"/></svg>',
  },
  {
    path: '/classes',
    label: '課程',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>',
  },
  {
    path: '/lessons',
    label: '教案',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>',
  },
].filter(showMenuItem))
</script>

<style scoped>
/* ============================================
   APPLE-STYLE LAYOUT
   ============================================ */

.app-layout {
  min-height: 100vh;
  background: var(--color-bg-secondary);
  font-family: var(--font-body);
}

/* Auth Loading */
.auth-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  background: var(--color-bg-secondary);
}

.loading-content {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
}

.loading-text {
  color: var(--color-text-secondary);
  font-size: 14px;
}

/* Glass header */
.glass-header {
  position: sticky;
  top: 0;
  z-index: 100;
  background: var(--color-bg-glass);
  backdrop-filter: saturate(180%) blur(var(--blur-glass));
  -webkit-backdrop-filter: saturate(180%) blur(var(--blur-glass));
  padding-top: env(safe-area-inset-top);
}

.header-content {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 60px;
  padding: 0 var(--page-gutter, 16px);
}

.header-left,
.brand-link {
  display: flex;
  align-items: center;
  gap: 10px;
  text-decoration: none;
}

.brand-text {
  font-size: 18px;
  font-weight: 700;
  color: var(--color-text-primary);
}

/* the branch badge gives way first so the two header buttons never get pushed off a narrow phone */
.header-left { flex: 1; min-width: 0; }
.brand-link { flex: none; }
.header-left .badge { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: block; }
.header-right { flex: none; }

.header-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.header-right .icon-btn {
  width: 44px;
  height: 44px;
}

.menu-icon {
  width: 22px;
  height: 22px;
}

/* Menu overlay + floating glass panel */
.menu-overlay {
  position: fixed;
  inset: 0;
  z-index: 200;
  background: rgba(0, 0, 0, 0.32);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
}

.overlay-enter-active,
.overlay-leave-active {
  transition: opacity var(--duration-normal) var(--ease-out);
}

.overlay-enter-from,
.overlay-leave-to {
  opacity: 0;
}

.menu-sheet {
  position: fixed;
  top: 10px;
  right: 10px;
  bottom: 10px;
  z-index: 201;
  width: min(320px, calc(100% - 20px));
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 14px;
  border-radius: 32px;
  background: var(--color-bg-glass);
  backdrop-filter: saturate(200%) blur(32px);
  -webkit-backdrop-filter: saturate(200%) blur(32px);
  box-shadow: 0 0 0 0.5px rgba(60, 60, 67, 0.1), inset 0 1px 0 rgba(255, 255, 255, 0.4), var(--shadow-xl);
}

.sheet-enter-active {
  transition: transform 0.4s var(--ease-spring), opacity var(--duration-normal);
}

.sheet-leave-active {
  transition: transform var(--duration-normal) var(--ease-out), opacity var(--duration-normal);
}

.sheet-enter-from,
.sheet-leave-to {
  transform: translateX(110%);
  opacity: 0;
}

.menu-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px;
  padding-top: calc(14px + env(safe-area-inset-top));
  border-radius: 22px;
  background: var(--color-bg-quaternary);
}

.menu-avatar {
  width: 48px;
  height: 48px;
  font-size: 18px;
  flex-shrink: 0;
}

.menu-user-info {
  flex: 1;
  min-width: 0;
}

.menu-user-name {
  font-size: 17px;
  font-weight: 700;
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.menu-user-code {
  font-size: 13px;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.menu-close {
  width: 44px;
  height: 44px;
  flex-shrink: 0;
}

.menu-close svg {
  width: 18px;
  height: 18px;
}

.menu-nav {
  flex: 1;
  overflow-y: auto;
  box-shadow: none;
  background: transparent;
  border-radius: 0;
}

.menu-nav .menu-item {
  min-height: 56px;
  padding: 6px 10px;
  border-radius: 16px;
  --divider-inset: 62px;
  text-decoration: none;
  color: var(--color-text-primary);
}

.logout-button svg { width: 20px; height: 20px; flex-shrink: 0; }

.menu-nav .menu-item.active {
  background: var(--color-accent-light);
  color: var(--color-accent-pressed);
}

.menu-nav .menu-item.active::before,
.menu-nav .menu-item.active + .menu-item::before {
  display: none;
}

.menu-item-icon {
  width: 36px;
  height: 36px;
  padding: 8px;
  border-radius: 11px;
  background: var(--color-bg-tertiary);
  color: var(--color-text-secondary);
  flex-shrink: 0;
}

.menu-item.active .menu-item-icon {
  background: var(--color-bg-primary);
  color: var(--color-accent);
}

.menu-item.active .menu-item-label {
  font-weight: 600;
}

.menu-item-icon :deep(svg) {
  width: 100%;
  height: 100%;
}

.menu-nav .list-row__chevron {
  width: 16px;
  height: 16px;
}

.menu-footer {
  padding-bottom: env(safe-area-inset-bottom);
}

/* Main content */
.main-content {
  min-height: 100vh;
}

.main-content.has-nav {
  padding-bottom: calc(96px + env(safe-area-inset-bottom));
}

/* Floating glass tab bar */
.tab-bar {
  position: fixed;
  left: 14px;
  right: 14px;
  bottom: calc(14px + env(safe-area-inset-bottom));
  z-index: 100;
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr; /* 4 tabs when group classes are off, 5 when on */
  gap: 2px;
  padding: 6px;
  border-radius: 32px;
  background: var(--color-bg-glass);
  backdrop-filter: saturate(200%) blur(26px);
  -webkit-backdrop-filter: saturate(200%) blur(26px);
  box-shadow: 0 0 0 0.5px rgba(60, 60, 67, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.4), 0 2px 6px rgba(0, 0, 0, 0.04), 0 14px 36px rgba(0, 0, 0, 0.12);
}

.tab-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-height: 56px;
  border-radius: 26px;
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-secondary);
  text-decoration: none;
  transition: background-color var(--duration-normal) var(--ease-out), color var(--duration-fast), transform var(--duration-fast) var(--ease-out);
}

.tab-item:active {
  transform: scale(0.94);
}

.tab-item.active {
  background: var(--color-accent-light);
  color: var(--color-accent-pressed);
}

.tab-icon {
  width: 24px;
  height: 24px;
}

.tab-icon :deep(svg) {
  width: 100%;
  height: 100%;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* outline -> filled when active */
.tab-item.active .tab-icon :deep(svg) {
  fill: currentColor;
  fill-opacity: 0.16;
}

@media (min-width: 768px) {
  .menu-sheet {
    width: 340px;
  }
}

.desktop-sidebar { display: none; }

@media (min-width: 768px) {
  .glass-header, .tab-bar { display: none; }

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
  .sidebar-header { display: flex; align-items: center; gap: 12px; padding: 4px 10px 18px; color: inherit; text-decoration: none; }
  .sidebar-header svg { border-radius: 11px; flex: none; }
  .sidebar-brand { display: flex; flex-direction: column; line-height: 1.25; }
  .sidebar-brand b { font-size: 17px; font-weight: 700; letter-spacing: -0.01em; }
  /* the role reads as a tag, it is what tells the three apps apart */
  .sidebar-brand small { display: inline-block; align-self: flex-start; margin-top: 2px; padding: 1px 8px; border-radius: var(--radius-full); font-size: 11px; font-weight: 600; line-height: 1.5; background: var(--color-accent-light); color: var(--color-accent-ink); }
  .sidebar-nav { flex: 1; display: flex; flex-direction: column; gap: 4px; overflow-y: auto; }
  .sidebar-item {
    display: flex; align-items: center; gap: 12px; min-height: 46px; padding: 0 12px; border-radius: 14px;
    color: var(--color-text-primary); text-decoration: none;
    transition: background-color var(--duration-fast) var(--ease-out), color var(--duration-fast);
  }
  .sidebar-item:hover { background: var(--color-bg-tertiary); }
  .sidebar-item.active { background: var(--color-accent-light); color: var(--color-accent-ink); }
  .sidebar-icon { display: grid; place-items: center; width: 22px; height: 22px; color: var(--color-text-secondary); flex: none; }
  .sidebar-item.active .sidebar-icon { color: var(--color-accent-ink); }
  .sidebar-icon :deep(svg) { width: 100%; height: 100%; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  .sidebar-label { font-size: 15px; font-weight: 600; }
  .sidebar-foot { display: flex; align-items: center; gap: 6px; padding: 8px; border-radius: 20px; background: var(--color-bg-quaternary); }
  .sidebar-foot .icon-btn { width: 36px; height: 36px; flex: none; }
  .sidebar-user { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; color: inherit; text-decoration: none; }
  .sidebar-user .avatar { width: 36px; height: 36px; font-size: 15px; flex: none; }
  .sidebar-user__text { min-width: 0; display: flex; flex-direction: column; line-height: 1.3; }
  .sidebar-user__text b { font-size: 14px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sidebar-user__text small { font-size: 12px; color: var(--color-text-secondary); }

  .main-content, .auth-loading { margin-left: 268px; }
  .main-content.has-nav { padding-bottom: 40px; }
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
  .main-content, .auth-loading { margin-left: 104px; }
}
</style>
