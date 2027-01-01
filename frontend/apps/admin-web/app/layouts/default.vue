<script setup lang="ts">
import { canOpenStaffPage } from '~/utils/staff-navigation'
import { APP_NAME, MESSAGES } from '~/constants'

const { user, logout, isLoggingOut } = useAuth()
const { isDark, toggleTheme } = useTheme()
const route = useRoute()
const { tenantInfo, fetchTenantInfo, groupClassesEnabled } = useTenant()

interface MenuItem {
  group?: string
  label: string
  to: string
  icon: string
  submenu?: { label: string; to: string }[]
}

const menuItems: MenuItem[] = [
  {
    group: '營運',
    label: MESSAGES.NAV.DASHBOARD,
    to: '/',
    icon: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/></svg>`
  },
  {
    label: MESSAGES.NAV.MEMBERS,
    to: '/members',
    icon: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`
  },
  {
    label: MESSAGES.NAV.CONTRACTS,
    to: '/contracts',
    icon: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>`
  },
  {
    label: MESSAGES.NAV.PAYMENTS,
    to: '/payments',
    icon: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>`
  },
  {
    label: '收支明細',
    to: '/payments/ledger',
    icon: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m3 16 4 4 4-4"/><path d="M7 20V4"/><path d="m21 8-4-4-4 4"/><path d="M17 4v16"/></svg>`
  },
  {
    label: MESSAGES.NAV.PLANS,
    to: '/plans',
    icon: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="14" x="2" y="5" rx="2"/><path d="M2 10h20"/></svg>`
  },
  {
    label: MESSAGES.NAV.BRANCHES,
    to: '/branches',
    icon: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>`
  },
  {
    label: MESSAGES.NAV.CHECKIN,
    to: '/checkin',
    icon: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`
  },
  {
    label: '教練課',
    to: '/pt',
    icon: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2m3-13v6m-3-3h6"/></svg>`
  },
  {
    label: '問題回報',
    to: '/issues',
    icon: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v4"/><path d="M12 14h.01"/></svg>`
  },
  {
    // Bookings are reached from the classes page (quick link) and each class's sessions
    label: MESSAGES.NAV.CLASSES,
    to: '/classes',
    icon: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 6.5h11"/><path d="M6.5 17.5h11"/><path d="M3 10v4"/><path d="M21 10v4"/><path d="M6.5 4v16"/><path d="M17.5 4v16"/></svg>`
  },
  {
    label: '公用教材',
    to: '/classes/materials',
    icon: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>`
  },
  {
    group: '人資',
    label: MESSAGES.NAV.HR,
    to: '/hr',
    icon: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="4" rx="2" ry="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/><path d="m9 16 2 2 4-4"/></svg>`,
    submenu: [
      {
        label: '考勤打卡',
        to: '/hr/attendance'
      },
      {
        label: '休假管理',
        to: '/hr/leaves'
      },
      {
        label: '補打卡申請',
        to: '/hr/makeup'
      },
      {
        label: '班表管理',
        to: '/hr/schedules'
      },
      {
        label: '考勤報表',
        to: '/hr/reports'
      },
      {
        label: '員工管理',
        to: '/hr/employees'
      },
      {
        label: '職位管理',
        to: '/hr/job-titles'
      },
      {
        label: '薪資管理',
        to: '/hr/payroll'
      },
      {
        label: '績效考核',
        to: '/hr/performance'
      },
      {
        label: '員工異動',
        to: '/hr/promotions'
      }
    ]
  },
  {
    group: '成長',
    label: '行銷管理',
    to: '/marketing',
    icon: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/></svg>`,
    submenu: [
      {
        label: '潛在客戶',
        to: '/leads'
      },
      {
        label: '行銷活動',
        to: '/marketing/campaigns'
      },
      {
        label: '優惠券',
        to: '/marketing/coupons'
      }
    ]
  },
  {
    label: MESSAGES.NAV.REPORTS,
    to: '/reports',
    icon: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/></svg>`
  },
  {
    group: '系統',
    label: '系統管理',
    to: '/admin',
    icon: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>`,
    submenu: [
      {
        label: '操作紀錄',
        to: '/admin/audit-logs'
      },
      {
        label: '使用者管理',
        to: '/admin/users'
      },
      {
        label: '角色權限',
        to: '/admin/roles'
      },
      {
        label: '合約範本',
        to: '/admin/contract-templates'
      },
      {
        label: '品牌設定',
        to: '/admin/branding'
      },
      {
        label: '系統設定',
        to: '/admin/settings'
      },
      {
        label: '系統分析',
        to: '/admin/analytics'
      },
      {
        label: '租戶管理',
        to: '/admin/tenants'
      }
    ]
  },
]

// Submenu expansion state
const expandedMenus = ref<Set<string>>(new Set())

// Check if menu has submenu expanded based on current route
const initExpandedMenus = () => {
  menuItems.forEach(item => {
    if (item.submenu) {
      const hasActiveSubmenu = item.submenu.some(sub => route.path.startsWith(sub.to))
      if (hasActiveSubmenu || route.path.startsWith(item.to)) {
        expandedMenus.value.add(item.label)
      }
    }
  })
}

// Initialize on mount
onMounted(() => {
  initExpandedMenus()
})

// Watch route changes to auto-expand parent menu
watch(() => route.path, () => {
  initExpandedMenus()
})

const toggleSubmenu = (label: string) => {
  if (expandedMenus.value.has(label)) {
    expandedMenus.value.delete(label)
  } else {
    expandedMenus.value.add(label)
  }
}

const isMenuExpanded = (label: string) => {
  return expandedMenus.value.has(label)
}

const isActive = (path: string) => path === currentPage.value?.to

const isSubmenuActive = (item: typeof menuItems[0]) => {
  if (!item.submenu) return isActive(item.to)
  return item.submenu.some(sub => route.path.startsWith(sub.to)) || route.path.startsWith(item.to)
}

// The session user only exists on the client, so role-gated items appear after mount (no hydration mismatch)
const mounted = ref(false)
onMounted(() => { mounted.value = true })
watch(() => mounted.value && user.value, viewer => {
  if (viewer && canOpenStaffPage(viewer, '/classes', true) && viewer.tenantId !== tenantInfo.value?.id) {
    void fetchTenantInfo()
  }
}, { immediate: true })
const visibleMenuItems = computed(() => {
  const viewer = mounted.value && user.value
  if (!viewer) return []
  const groupsOpen = tenantInfo.value?.id === viewer.tenantId && groupClassesEnabled.value
  return menuItems.flatMap(item => {
    if (!item.submenu) return canOpenStaffPage(viewer, item.to, groupsOpen) ? [item] : []
    const submenu = item.submenu.filter(sub => canOpenStaffPage(viewer, sub.to, groupsOpen))
    return submenu.length ? [{ ...item, submenu }] : []
  })
})

// Nav groups: an item's `group` starts a new section, items after it inherit it
const navGroups = computed(() => {
  const groups: { name: string; items: typeof menuItems }[] = []
  visibleMenuItems.value.forEach(item => {
    const name = (item as { group?: string }).group
    if (name || !groups.length) groups.push({ name: name ?? '', items: [] })
    groups[groups.length - 1]!.items.push(item)
  })
  return groups
})

// Flat list of every reachable page, used by the breadcrumb and the jump palette
const pages = computed(() => visibleMenuItems.value.flatMap(item =>
  item.submenu
    ? item.submenu.map(sub => ({ label: sub.label, parent: item.label, to: sub.to }))
    : [{ label: item.label, parent: '', to: item.to }]
))

// The most specific entry wins: /payments/ledger is not also /payments
const currentPage = computed(() => pages.value
  .filter(p => (p.to === '/' ? route.path === '/' : route.path.startsWith(p.to)))
  .sort((a, b) => b.to.length - a.to.length)[0])
const breadcrumb = computed(() => {
  const hit = currentPage.value
  return hit ? [hit.parent, hit.label].filter(Boolean) : []
})

// The collapsed rail opens the same links in the existing navigation dialog.
const onParentClick = (item: typeof menuItems[0]) => {
  if (window.matchMedia('(max-width: 1024px)').matches) openJump(item.label)
  else toggleSubmenu(item.label)
}

// Jump-to-page palette (front-end only)
const jumpOpen = ref(false)
const jumpQuery = ref('')
const jumpIndex = ref(0)
const jumpInput = ref<HTMLInputElement | null>(null)
const jumpResults = computed(() => {
  const q = jumpQuery.value.trim().toLowerCase()
  return q ? pages.value.filter(p => `${p.parent} ${p.label}`.toLowerCase().includes(q)) : pages.value
})
watch(jumpQuery, () => { jumpIndex.value = 0 })

const openJump = async (query = '') => {
  jumpQuery.value = query
  jumpIndex.value = 0
  jumpOpen.value = true
  await nextTick()
  jumpInput.value?.focus()
}
const closeJump = () => { jumpOpen.value = false }
const goJump = async (to?: string) => {
  if (!to) return
  closeJump()
  await navigateTo(to)
}
const onJumpKey = (e: KeyboardEvent) => {
  const n = jumpResults.value.length
  if (e.key === 'ArrowDown') { e.preventDefault(); jumpIndex.value = n ? (jumpIndex.value + 1) % n : 0 }
  else if (e.key === 'ArrowUp') { e.preventDefault(); jumpIndex.value = n ? (jumpIndex.value - 1 + n) % n : 0 }
  else if (e.key === 'Enter') { e.preventDefault(); goJump(jumpResults.value[jumpIndex.value]?.to) }
  else if (e.key === 'Escape') { e.preventDefault(); closeJump() }
}
const onGlobalKey = (e: KeyboardEvent) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    if (jumpOpen.value) closeJump()
    else openJump()
  }
}
onMounted(() => window.addEventListener('keydown', onGlobalKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKey))
watch(() => route.path, closeJump)

// Phone: the sidebar is a drawer behind the menu button
const navOpen = ref(false)
watch(() => route.path, () => { navOpen.value = false })

// Track if component is mounted (for SSR hydration safety)
const isMounted = ref(false)
onMounted(() => {
  isMounted.value = true
})

const userInitial = computed(() => {
  if (!isMounted.value) return '' // Return empty during SSR
  if (user.value?.first_name) return user.value.first_name[0]?.toUpperCase() ?? '?'
  if (user.value?.email) return user.value.email[0]?.toUpperCase() ?? '?'
  return '?'
})

const userName = computed(() => {
  if (!isMounted.value) return '' // Return empty during SSR
  if (user.value?.first_name || user.value?.last_name) {
    return `${user.value.first_name || ''} ${user.value.last_name || ''}`.trim()
  }
  return user.value?.email?.split('@')[0] || MESSAGES.USER.DEFAULT_NAME
})

const userEmail = computed(() => {
  if (!isMounted.value) return '' // Return empty during SSR
  return user?.value?.email || ''
})
</script>

<template>
  <div class="app-layout">
    <div v-if="navOpen" class="scrim sb-scrim" @click="navOpen = false" />
    <aside id="app-sidebar" class="sb" :class="{ 'is-open': navOpen }" @keydown.esc="navOpen = false">
      <div class="sb__brand">
        <svg width="36" height="36" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <rect width="48" height="48" rx="12" fill="url(#logo-gradient-sidebar)" />
          <path d="M16 15v18M32 15v18M11 19v10M37 19v10M16 24h16" stroke="#fff" stroke-width="3.6" stroke-linecap="round" />
          <defs>
            <linearGradient id="logo-gradient-sidebar" x1="0" y1="0" x2="48" y2="48">
              <stop stop-color="#007aff" />
              <stop offset="1" stop-color="#00c7be" />
            </linearGradient>
          </defs>
        </svg>
        <div class="sb__brand-text">
          <b>{{ APP_NAME }}</b>
          <small>管理後台</small>
        </div>
      </div>

      <nav class="sb__nav" aria-label="主選單">
        <template v-for="group in navGroups" :key="group.name">
          <p v-if="group.name" class="sb__group">{{ group.name }}</p>
          <template v-for="item in group.items" :key="item.to">
            <div v-if="item.submenu" class="sb__sub" :class="{ 'is-open': isMenuExpanded(item.label) }">
              <button
                class="sb__item sb__parent"
                :class="{ 'is-current': isSubmenuActive(item) }"
                :aria-expanded="isMenuExpanded(item.label)"
                :title="item.label"
                @click="onParentClick(item)"
              >
                <span class="sb__ico" v-html="item.icon" />
                <span class="sb__label">{{ item.label }}</span>
                <svg class="sb__chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="m9 18 6-6-6-6" />
                </svg>
              </button>
              <div class="sb__panel">
                <div class="sb__rail">
                  <NuxtLink
                    v-for="subitem in item.submenu"
                    :key="subitem.to"
                    :to="subitem.to"
                    class="sb__link"
                    :class="{ 'is-active': isActive(subitem.to) }"
                    :tabindex="isMenuExpanded(item.label) ? 0 : -1"
                  >
                    {{ subitem.label }}
                  </NuxtLink>
                </div>
              </div>
            </div>
            <NuxtLink
              v-else
              :to="item.to"
              class="sb__item"
              :class="{ 'is-current': isActive(item.to) }"
              :title="item.label"
            >
              <span class="sb__ico" v-html="item.icon" />
              <span class="sb__label">{{ item.label }}</span>
            </NuxtLink>
          </template>
        </template>
      </nav>

      <div class="sb__foot">
        <div class="sb__user">
          <span class="avatar avatar--lavender">{{ userInitial }}</span>
          <div class="sb__user-text">
            <b>{{ userName }}</b>
            <small>{{ userEmail }}</small>
          </div>
        </div>
        <div class="sb__row">
          <button class="btn btn-tinted-gray sb__logout" :aria-label="MESSAGES.AUTH.LOGOUT" :disabled="isLoggingOut" @click="logout">
            <span>{{ isLoggingOut ? '登出中…' : MESSAGES.AUTH.LOGOUT }}</span>
          </button>
          <button class="icon-btn sb__theme" :aria-label="MESSAGES.A11Y.TOGGLE_THEME" @click="toggleTheme">
            <svg v-if="isDark" xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="4" /><path d="M12 2v2" /><path d="M12 20v2" /><path d="m4.93 4.93 1.41 1.41" /><path d="m17.66 17.66 1.41 1.41" /><path d="M2 12h2" /><path d="M20 12h2" /><path d="m6.34 17.66-1.41 1.41" /><path d="m19.07 4.93-1.41 1.41" />
            </svg>
            <svg v-else xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
            </svg>
          </button>
        </div>
      </div>
    </aside>

    <div class="main">
      <div class="top">
        <button class="icon-btn nav-toggle" type="button" aria-label="主選單" aria-controls="app-sidebar" :aria-expanded="navOpen" @click="navOpen = !navOpen">
          <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
        </button>
        <nav class="crumb" aria-label="目前位置">
          <template v-for="(crumb, i) in breadcrumb" :key="crumb">
            <svg v-if="i > 0" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m9 18 6-6-6-6" />
            </svg>
            <b v-if="i === breadcrumb.length - 1" aria-current="page">{{ crumb }}</b>
            <span v-else>{{ crumb }}</span>
          </template>
        </nav>
        <button class="jump" type="button" aria-haspopup="dialog" @click="openJump()">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="8" /><path d="m21 21-4.35-4.35" />
          </svg>
          <span class="jump__text">跳至頁面…</span>
          <kbd>⌘K</kbd>
        </button>
      </div>
      <slot />
    </div>

    <Teleport to="body">
      <div v-if="jumpOpen" class="scrim jump-scrim" @mousedown.self="closeJump">
        <div class="modal jump-modal" role="dialog" aria-modal="true" aria-label="跳至頁面" @keydown="onJumpKey">
          <input
            ref="jumpInput"
            v-model="jumpQuery"
            class="input jump-input"
            type="search"
            placeholder="搜尋頁面…"
            aria-label="搜尋頁面"
            role="combobox"
            aria-expanded="true"
            aria-controls="jump-list"
            :aria-activedescendant="jumpResults.length ? `jump-opt-${jumpIndex}` : undefined"
          />
          <ul id="jump-list" class="jump-list" role="listbox">
            <li
              v-for="(p, i) in jumpResults"
              :id="`jump-opt-${i}`"
              :key="p.to"
              role="option"
              class="jump-opt"
              :class="{ 'is-sel': i === jumpIndex }"
              :aria-selected="i === jumpIndex"
              @mousemove="jumpIndex = i"
              @click="goJump(p.to)"
            >
              <span>{{ p.label }}</span>
              <small v-if="p.parent">{{ p.parent }}</small>
            </li>
            <li v-if="!jumpResults.length" class="jump-empty">找不到符合的頁面</li>
          </ul>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.app-layout {
  min-height: 100vh;
  min-height: 100dvh;
  background:
    radial-gradient(60% 34% at 88% 0%, rgba(0, 122, 255, 0.1), transparent 70%),
    radial-gradient(40% 30% at 8% 100%, rgba(175, 82, 222, 0.09), transparent 70%),
    var(--color-bg-secondary);
}

.sb {
  position: fixed;
  z-index: 50;
  top: 12px;
  left: 12px;
  bottom: 12px;
  width: 256px;
  display: flex;
  flex-direction: column;
  padding: 14px 12px 12px;
  border-radius: 28px;
  background: var(--color-bg-glass);
  backdrop-filter: saturate(180%) blur(28px);
  -webkit-backdrop-filter: saturate(180%) blur(28px);
  box-shadow: 0 0 0 0.5px var(--color-divider), inset 0 1px 0 rgba(255, 255, 255, 0.5), var(--shadow-lg);
}
.sb__brand { display: flex; align-items: center; gap: 12px; padding: 6px 10px 16px; }
.sb__brand b { display: block; font-size: 17px; font-weight: 700; line-height: 1.2; }
/* the role reads as a tag, it is what tells the three apps apart */
.sb__brand small { display: inline-block; align-self: flex-start; margin-top: 2px; padding: 1px 8px; border-radius: var(--radius-full); font-size: 11px; font-weight: 600; line-height: 1.5; background: var(--color-accent-light); color: var(--color-accent-ink); }
.sb__nav { flex: 1; display: flex; flex-direction: column; gap: 2px; overflow-y: auto; min-height: 0; scrollbar-width: none; }
.sb__nav::-webkit-scrollbar { display: none; }
.sb__group { margin: 14px 12px 4px; font-size: 12px; font-weight: 600; letter-spacing: 0.06em; color: var(--color-text-secondary); }
.sb__group:first-child { margin-top: 0; }
.sb__item {
  position: relative; display: flex; align-items: center; gap: 12px; width: 100%; height: 40px; padding: 0 10px;
  border: 0; border-radius: 14px; background: transparent; font: 500 14.5px/1 var(--font-body);
  color: var(--color-text-primary); text-decoration: none; text-align: left; cursor: pointer; flex-shrink: 0;
  transition: background-color var(--duration-fast), color var(--duration-fast), transform var(--duration-fast) var(--ease-out);
}
.sb__ico { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 9px; color: var(--color-text-secondary); transition: background-color var(--duration-fast), color var(--duration-fast); }
.sb__item:hover { background: var(--color-bg-tertiary); }
.sb__item:hover .sb__ico { color: var(--color-text-primary); }
.sb__item:active { transform: scale(0.98); }
.sb__item.is-current { font-weight: 600; }
.sb__item.is-current .sb__ico { background: var(--color-accent-light); color: var(--color-accent-pressed); }
.sb__chev { margin-left: auto; color: var(--color-text-quaternary); transition: transform var(--duration-normal) var(--ease-out); }
.sb__sub.is-open .sb__chev { transform: rotate(90deg); color: var(--color-text-secondary); }
.sb__panel { display: grid; grid-template-rows: 0fr; transition: grid-template-rows var(--duration-normal) var(--ease-out); }
.sb__sub.is-open .sb__panel { grid-template-rows: 1fr; }
.sb__rail { overflow: hidden; min-height: 0; margin: 2px 0 4px 24px; padding-left: 12px; border-left: 1.5px solid var(--color-divider); }
.sb__sub:not(.is-open) .sb__rail { margin: 0; border-left-color: transparent; }
.sb__link {
  position: relative; display: flex; align-items: center; height: 34px; padding: 0 12px; border-radius: 11px;
  font-size: 14px; font-weight: 500; color: var(--color-text-secondary); text-decoration: none;
  transition: background-color var(--duration-fast), color var(--duration-fast);
}
.sb__link:hover { background: var(--color-bg-tertiary); color: var(--color-text-primary); }
.sb__link.is-active { background: var(--color-bg-primary); color: var(--color-accent-pressed); font-weight: 600; box-shadow: var(--shadow-sm); }
.sb__link.is-active::before { content: ''; position: absolute; left: -14.75px; top: 50%; width: 4px; height: 16px; margin-top: -8px; border-radius: 3px; background: var(--color-accent-fill); }
.sb :is(.sb__item, .sb__link):focus-visible { outline: none; box-shadow: var(--ring-focus); }

.sb__foot { display: flex; flex-direction: column; gap: 8px; padding: 10px; margin-top: 10px; border-radius: 20px; background: var(--color-bg-primary); box-shadow: var(--shadow-xs); }
.sb__user { display: flex; align-items: center; gap: 10px; }
.sb__user b { display: block; font-size: 14px; font-weight: 600; line-height: 1.25; }
.sb__user small { display: block; font-size: 12px; color: var(--color-text-secondary); line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sb__user-text { min-width: 0; }
.sb__row { display: flex; gap: 8px; }
.sb__logout { flex: 1; height: 36px; font-size: 13px; }
.sb__theme { width: 36px; height: 36px; }

.main { margin-left: 280px; min-height: 100vh; }
.top {
  position: sticky; top: 0; z-index: 20; display: flex; align-items: center; gap: 16px; height: 64px; padding: 0 32px;
  background: color-mix(in srgb, var(--color-bg-secondary) 72%, transparent);
  backdrop-filter: saturate(180%) blur(24px); -webkit-backdrop-filter: saturate(180%) blur(24px);
}
.crumb { display: flex; align-items: center; gap: 6px; font-size: 14px; color: var(--color-text-secondary); min-width: 0; }
.crumb b { color: var(--color-text-primary); font-weight: 600; }
.crumb svg { color: var(--color-text-quaternary); flex-shrink: 0; }
.jump {
  margin-left: auto; display: flex; align-items: center; gap: 10px; width: 300px; height: 40px; padding: 0 8px 0 14px; border: 0;
  border-radius: var(--radius-full); background: var(--color-bg-primary); box-shadow: inset 0 0 0 0.5px var(--color-divider), var(--shadow-xs);
  color: var(--color-text-secondary); font: 400 14px/1 var(--font-body); cursor: pointer; text-align: left;
}
.jump:focus-visible { outline: none; box-shadow: var(--ring-focus); }
.jump kbd { margin-left: auto; display: inline-flex; align-items: center; height: 24px; padding: 0 8px; border-radius: 8px; background: var(--color-bg-tertiary); font: 600 12px/1 var(--font-body); color: var(--color-text-secondary); }

.jump-scrim { display: flex; justify-content: center; align-items: flex-start; padding-top: 14vh; z-index: 100; }
.jump-modal { width: min(560px, calc(100vw - 32px)); padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.jump-input { height: 48px; }
.jump-list { list-style: none; margin: 0; padding: 0; max-height: 50vh; overflow-y: auto; }
.jump-opt { display: flex; align-items: center; justify-content: space-between; gap: 12px; height: 44px; padding: 0 14px; border-radius: 12px; font-size: 15px; cursor: pointer; }
.jump-opt small { font-size: 12px; color: var(--color-text-secondary); }
.jump-opt.is-sel { background: var(--color-accent-light); color: var(--color-accent-pressed); }
.jump-empty { padding: 20px; text-align: center; color: var(--color-text-secondary); font-size: 14px; }

/* Tablet: collapsed icon rail */
@media (min-width: 768px) and (max-width: 1024px) {
  .sb { width: 68px; padding: 12px 8px; }
  .sb__brand { justify-content: center; padding: 6px 0 14px; }
  .sb__brand-text, .sb__label, .sb__group, .sb__chev, .sb__panel, .sb__user-text { display: none; }
  .sb__item { justify-content: center; padding: 0; }
  .sb__foot { padding: 8px; align-items: center; }
  .sb__user { justify-content: center; }
  .sb__row { flex-direction: column; align-items: center; }
  .sb__logout { flex: none; width: 44px; height: 36px; padding: 0; font-size: 12px; } /* signing out must stay reachable on the rail */
  .main { margin-left: 92px; }
}
@media (max-width: 1024px) {
  .top { padding: 0 20px; }
  .jump { width: 44px; padding: 0; justify-content: center; }
  .jump__text, .jump kbd { display: none; }
}

/* Phone: the full sidebar slides in as a drawer, the page keeps the whole width */
.nav-toggle, .sb-scrim { display: none; }
@media (max-width: 767px) {
  .nav-toggle { display: grid; flex: none; margin-left: -6px; }
  .sb-scrim { display: block; z-index: 49; }
  .sb { visibility: hidden; transform: translateX(calc(-100% - 16px)); transition: transform var(--duration-normal, 250ms) var(--ease-out, ease-out), visibility 0s linear var(--duration-normal, 250ms); }
  .sb.is-open { visibility: visible; transform: none; transition-delay: 0s; }
  .main { margin-left: 0; }
  .top { padding: 0 16px; gap: 10px; }
}
</style>
