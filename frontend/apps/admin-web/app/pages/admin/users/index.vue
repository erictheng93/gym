<script lang="ts">
import { roleOptions, roleLabels } from '~/utils/staff-roles'

const userDateTimeFormatter = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})

// Same pastel mapping as the roles page: lavender / peach / mint / sky
const ROLE_BADGE_CLASSES: Record<string, string> = {
  admin: 'badge-purple',
  super_admin: 'badge-purple',
  manager: 'badge-warning',
  coach: 'badge-teal',
  staff: 'badge-accent',
}

const ROLE_AVATAR_CLASSES: Record<string, string> = {
  admin: 'avatar--lavender',
  super_admin: 'avatar--lavender',
  manager: 'avatar--peach',
  coach: 'avatar--mint',
  staff: '',
}

const roleFilters = [{ value: '', label: '所有角色' }, ...roleOptions]

const statusFilters = [
  { value: '', label: '所有狀態' },
  { value: 'active', label: '啟用' },
  { value: 'inactive', label: '停用' },
]
</script>

<script setup lang="ts">
/**
 * Admin User Management - List Page
 * 使用者管理列表頁面
 */

definePageMeta({
  middleware: 'auth'
})

const { confirm } = useConfirm()
const { users, isLoading, pagination, fetchUsers, deleteUser, toggleUserStatus } = useUsers()

const searchQuery = ref('')
const filterRole = ref<string>('')
const filterStatus = ref<string>('')

// Modal state
const showModal = ref(false)
const selectedUser = ref<typeof users.value[0] | null>(null)

// Summary stats
const userStats = computed(() => {
  let activeCount = 0
  let adminCount = 0
  for (const u of users.value) {
    if (u.isActive) activeCount++
    if (u.role === 'admin') adminCount++
  }
  return { activeCount, adminCount }
})

// Fetch users with filters
const loadUsers = async () => {
  await fetchUsers({
    page: pagination.value.page,
    limit: pagination.value.limit,
    search: searchQuery.value || undefined,
    role: filterRole.value || undefined,
    isActive: filterStatus.value ? filterStatus.value === 'active' : undefined
  })
}

// Watch for filter changes (debounced for search, immediate for role/status)
let searchTimer: ReturnType<typeof setTimeout> | null = null

const resetAndLoadUsers = () => {
  pagination.value.page = 1
  loadUsers()
}

watch(searchQuery, () => {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    searchTimer = null
    resetAndLoadUsers()
  }, 300)
})

watch([filterRole, filterStatus], () => {
  if (searchTimer) {
    clearTimeout(searchTimer)
    searchTimer = null
  }
  resetAndLoadUsers()
})

onUnmounted(() => {
  if (searchTimer) {
    clearTimeout(searchTimer)
    searchTimer = null
  }
})

// Handle page change
const handlePageChange = (page: number) => {
  pagination.value.page = page
  loadUsers()
}

// User ids with a write in flight; other rows stay usable
const pending = ref(new Set<string>())
const writeRow = async (id: string, write: () => Promise<{ success: boolean }>) => {
  if (pending.value.has(id)) return
  pending.value.add(id)
  try {
    // Totals, filters and the page slice may have changed; rows stay visible meanwhile
    if ((await write()).success) loadUsers()
  } finally {
    pending.value.delete(id)
  }
}

// Handle delete
const handleDelete = async (user: any) => {
  const confirmed = await confirm({
    title: '確認刪除',
    message: `確定要刪除使用者「${user.email}」嗎？此操作無法復原。`,
    confirmText: '刪除',
    confirmVariant: 'error'
  })

  if (confirmed) {
    await writeRow(user.id, () => deleteUser(user.id))
  }
}

// Handle toggle status
const handleToggleStatus = async (user: any) => {
  const action = user.isActive ? '停用' : '啟用'
  const confirmed = await confirm({
    title: `確認${action}`,
    message: `確定要${action}使用者「${user.email}」嗎？`,
    confirmText: action,
    confirmVariant: user.isActive ? 'warning' : 'success'
  })

  if (confirmed) {
    await writeRow(user.id, () => toggleUserStatus(user.id, !user.isActive))
  }
}

// Format date
const formatDate = (dateStr: string | null) => {
  if (!dateStr) return '-'
  return userDateTimeFormatter.format(new Date(dateStr))
}

// Row click handler - open modal
const handleRowClick = (user: typeof users.value[0]) => {
  selectedUser.value = user
  showModal.value = true
}

// Get user initials from email
const getUserInitial = (email: string) => {
  return email.charAt(0).toUpperCase()
}

// Get role badge color class
const getRoleBadgeClass = (role: string) => {
  return ROLE_BADGE_CLASSES[role] || 'badge-accent'
}

const getRoleAvatarClass = (role: string) => ROLE_AVATAR_CLASSES[role] || ''

const onEsc = (e: KeyboardEvent) => {
  if (e.key === 'Escape') showModal.value = false
}
onBeforeUnmount(() => window.removeEventListener('keydown', onEsc))

// Load data on mount
onMounted(() => {
  window.addEventListener('keydown', onEsc)
  loadUsers()
})
</script>

<template>
  <main class="page">
    <header class="page-header rise">
      <div>
        <p class="eyebrow">系統管理</p>
        <h1 class="page-header__title">使用者管理</h1>
        <p class="page-header__subtitle">管理系統使用者帳號與權限</p>
      </div>
      <div class="page-header__actions">
        <NuxtLink to="/admin/users/new" class="btn btn-primary">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          新增使用者
        </NuxtLink>
      </div>
    </header>

    <div class="bento">
      <section class="card ustat span-4 rise" style="--i: 1">
        <span class="stat__icon">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8" /></svg>
        </span>
        <div class="stat"><span class="stat__label">總使用者數</span><span class="stat__value">{{ pagination.total }}</span></div>
      </section>
      <section class="card ustat span-4 rise" style="--i: 2">
        <span class="stat__icon" style="background: var(--color-success-light); color: var(--color-success-ink)">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.1V12a10 10 0 1 1-5.9-9.1" /><path d="m9 11 3 3L22 4" /></svg>
        </span>
        <div class="stat"><span class="stat__label">啟用中（本頁）</span><span class="stat__value">{{ userStats.activeCount }}</span></div>
      </section>
      <section class="card ustat span-4 rise" style="--i: 3">
        <span class="stat__icon" style="background: var(--pastel-lavender); color: var(--pastel-lavender-ink)">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" /></svg>
        </span>
        <div class="stat"><span class="stat__label">管理員（本頁）</span><span class="stat__value">{{ userStats.adminCount }}</span></div>
      </section>
    </div>

    <div class="table-card rise" style="--i: 4; margin-top: 16px">
      <div class="table-toolbar">
        <div class="search">
          <label class="sr" for="user-search">搜尋 Email</label>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
          <input id="user-search" v-model="searchQuery" type="text" class="input" placeholder="搜尋 Email..." />
        </div>
        <div class="chips" role="group" aria-label="角色篩選">
          <button v-for="r in roleFilters" :key="r.value" type="button" class="chip" :aria-pressed="filterRole === r.value" @click="filterRole = r.value">{{ r.label }}</button>
        </div>
        <span class="toolbar-gap" />
        <div class="segmented" role="group" aria-label="狀態篩選">
          <button v-for="s in statusFilters" :key="s.value" type="button" :aria-pressed="filterStatus === s.value" @click="filterStatus = s.value">{{ s.label }}</button>
        </div>
      </div>

      <div v-if="isLoading && !users.length" class="loading-rows" role="status" aria-label="載入中">
        <div v-for="n in 5" :key="n" class="skeleton" style="height: 40px; margin: 12px 20px" />
      </div>

      <div v-else-if="users.length > 0" class="table-scroll" :class="{ 'is-refreshing': isLoading }" :aria-busy="isLoading">
        <table class="table">
          <thead>
            <tr>
              <th>Email</th>
              <th>角色</th>
              <th>關聯員工</th>
              <th>狀態</th>
              <th>最後登入</th>
              <th>建立時間</th>
              <th class="col-act">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="user in users" :key="user.id" class="clickable-row" :class="{ off: !user.isActive }" @click="handleRowClick(user)">
              <td>
                <div class="ucell">
                  <span class="avatar" :class="user.isActive ? getRoleAvatarClass(user.role) : 'avatar--off'">{{ getUserInitial(user.email) }}</span>
                  <div class="uemail" :class="{ off: !user.isActive }">
                    {{ user.email }}
                    <span v-if="user.emailVerified" class="ver" title="已驗證" role="img" aria-label="已驗證">
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                    </span>
                  </div>
                </div>
              </td>
              <td><span class="badge" :class="getRoleBadgeClass(user.role)">{{ roleLabels[user.role] || user.role }}</span></td>
              <td>
                <span v-if="user.employee" class="emp">
                  {{ user.employee.fullName }}
                  <span class="code num">{{ user.employee.employeeCode }}</span>
                </span>
                <span v-else class="sec">-</span>
              </td>
              <td><span class="badge badge--dot" :class="user.isActive ? 'badge-success' : 'badge-error'">{{ user.isActive ? '啟用' : '停用' }}</span></td>
              <td class="num sec">{{ formatDate(user.lastLoginAt) }}</td>
              <td class="num sec">{{ formatDate(user.createdAt) }}</td>
              <td>
                <div class="acts" :aria-busy="pending.has(user.id)" @click.stop>
                  <span v-if="pending.has(user.id)" class="row-pending" role="status">處理中…</span>
                  <button
                    type="button"
                    class="icon-btn icon-btn--sm"
                    :class="user.isActive ? 'act-warn' : 'act-ok'"
                    :aria-label="user.isActive ? '停用' : '啟用'"
                    :title="user.isActive ? '停用' : '啟用'"
                    :disabled="pending.has(user.id)"
                    @click="handleToggleStatus(user)"
                  >
                    <svg v-if="user.isActive" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="m4.9 4.9 14.2 14.2" /></svg>
                    <svg v-else width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.1V12a10 10 0 1 1-5.9-9.1" /><path d="m9 11 3 3L22 4" /></svg>
                  </button>
                  <button type="button" class="icon-btn icon-btn--sm act-del" aria-label="刪除" title="刪除" :disabled="pending.has(user.id)" @click="handleDelete(user)">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6" /></svg>
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-else class="empty-state">
        <div class="empty-state__art">
          <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8" /></svg>
        </div>
        <h3 class="empty-state__title">尚無使用者</h3>
        <p class="empty-state__desc">開始新增第一個系統使用者</p>
        <NuxtLink to="/admin/users/new" class="btn btn-primary">新增使用者</NuxtLink>
      </div>

      <div v-if="pagination.total > 0" class="table-footer">
        <span>共 {{ pagination.total }} 位使用者</span>
        <div class="pager">
          <button type="button" class="btn btn-tinted-gray btn-small" :disabled="pagination.page <= 1" @click="handlePageChange(pagination.page - 1)">上一頁</button>
          <span class="num">第 {{ pagination.page }} / {{ Math.max(pagination.totalPages, 1) }} 頁</span>
          <button type="button" class="btn btn-tinted-gray btn-small" :disabled="pagination.page >= pagination.totalPages" @click="handlePageChange(pagination.page + 1)">下一頁</button>
        </div>
      </div>
    </div>

    <!-- User Detail Modal -->
    <Teleport to="body">
      <Transition name="um">
        <div v-if="showModal && selectedUser" class="um-overlay" @click.self="showModal = false">
          <div class="um" role="dialog" aria-modal="true" aria-label="使用者詳情">
            <button type="button" class="icon-btn icon-btn--sm um__close" aria-label="關閉" @click="showModal = false">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
            </button>

            <div class="m-hero">
              <span class="m-av">
                <span class="avatar" :class="selectedUser.isActive ? getRoleAvatarClass(selectedUser.role) : 'avatar--off'">{{ getUserInitial(selectedUser.email) }}</span>
                <i :class="{ 'is-off': !selectedUser.isActive }" />
              </span>
              <h2>{{ selectedUser.email }}</h2>
              <div class="m-meta">
                <span class="badge" :class="getRoleBadgeClass(selectedUser.role)">{{ roleLabels[selectedUser.role] || selectedUser.role }}</span>
                <span class="badge badge--dot" :class="selectedUser.isActive ? 'badge-success' : 'badge-error'">{{ selectedUser.isActive ? '啟用' : '停用' }}</span>
                <span v-if="selectedUser.emailVerified" class="badge badge-success">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
                  已驗證
                </span>
              </div>
            </div>

            <div class="grp">
              <h3>帳號資訊</h3>
              <div class="list">
                <div class="list-row"><span class="list-row__main"><span class="list-row__sub">Email</span></span><span class="kv"><a :href="`mailto:${selectedUser.email}`">{{ selectedUser.email }}</a></span></div>
                <div class="list-row"><span class="list-row__main"><span class="list-row__sub">角色</span></span><span class="kv">{{ roleLabels[selectedUser.role] || selectedUser.role }}</span></div>
              </div>
            </div>
            <div class="grp">
              <h3>關聯員工</h3>
              <div class="list">
                <template v-if="selectedUser.employee">
                  <div class="list-row"><span class="list-row__main"><span class="list-row__sub">姓名</span></span><span class="kv">{{ selectedUser.employee.fullName }}</span></div>
                  <div class="list-row"><span class="list-row__main"><span class="list-row__sub">員工編號</span></span><span class="kv"><span class="code num">{{ selectedUser.employee.employeeCode }}</span></span></div>
                </template>
                <div v-else class="list-row"><span class="list-row__main"><span class="list-row__sub">未關聯員工</span></span></div>
              </div>
            </div>
            <div class="grp">
              <h3>系統資訊</h3>
              <div class="list">
                <div class="list-row"><span class="list-row__main"><span class="list-row__sub">建立時間</span></span><span class="kv num">{{ formatDate(selectedUser.createdAt) }}</span></div>
                <div class="list-row"><span class="list-row__main"><span class="list-row__sub">最後登入</span></span><span class="kv num">{{ formatDate(selectedUser.lastLoginAt) }}</span></div>
              </div>
            </div>

            <div class="m-actions">
              <button type="button" class="btn btn-tinted-gray" @click="showModal = false">關閉</button>
              <NuxtLink :to="`/admin/users/${selectedUser.id}`" class="btn btn-primary">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
                編輯使用者
              </NuxtLink>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </main>
</template>

<style scoped>
.table-scroll :deep(th), .table-scroll :deep(td) { padding-inline: 10px; }
.table-scroll :deep(th:first-child), .table-scroll :deep(td:first-child) { padding-left: 20px; }
.table-scroll :deep(th:last-child), .table-scroll :deep(td:last-child) { padding-right: 20px; }
.ustat { display: flex; align-items: center; gap: 16px; min-height: 96px; padding: 20px; }
.ustat .stat__icon { width: 44px; height: 44px; border-radius: 14px; }
.ustat .stat__value { font-size: 32px; }
.toolbar-gap { flex: 1; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.table-toolbar .search { width: 260px; }
.table-scroll { overflow-x: auto; }
.ucell { display: flex; align-items: center; gap: 12px; }
.uemail { font-weight: 600; display: flex; align-items: center; gap: 6px; }
.uemail.off { color: var(--color-text-secondary); }
.ver { width: 16px; height: 16px; border-radius: 50%; display: inline-grid; place-items: center; background: var(--color-success-light); color: var(--color-success-ink); }
.avatar--off { background: var(--color-bg-tertiary); color: var(--color-text-secondary); }
.emp { display: flex; align-items: center; gap: 8px; }
.code { font-size: 12px; padding: 1px 8px; border-radius: var(--radius-full); background: var(--color-bg-tertiary); color: var(--color-text-secondary); }
.sec { color: var(--color-text-secondary); }
.acts { display: flex; gap: 6px; justify-content: flex-end; }
.act-warn { color: var(--color-warning-ink); }
.act-ok { color: var(--color-success-ink); }
.act-del { color: var(--color-error-ink); }
.table .col-act { text-align: right; }
.table td { height: 64px; }
.clickable-row { cursor: pointer; }
.pager { display: flex; align-items: center; gap: 8px; }

.um-overlay { position: fixed; inset: 0; z-index: 1000; display: grid; place-items: center; padding: 24px; overflow-y: auto; background: rgba(28, 28, 30, 0.34); }
.um { position: relative; width: min(560px, 100%); max-height: 100%; overflow-y: auto; background: var(--color-bg-primary); border-radius: var(--radius-2xl); box-shadow: var(--shadow-xl); padding: 28px 28px 24px; }
.um__close { position: absolute; top: 16px; right: 16px; }
.m-hero { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 10px; padding: 8px 0 22px; }
.m-av { position: relative; }
.m-av .avatar { width: 80px; height: 80px; font-size: 30px; }
.m-av i { position: absolute; right: 2px; bottom: 2px; width: 18px; height: 18px; border-radius: 50%; background: var(--color-success); box-shadow: 0 0 0 3px var(--color-bg-primary); }
.m-av i.is-off { background: var(--color-text-quaternary); }
.m-hero h2 { font-size: 22px; font-weight: 700; word-break: break-all; }
.m-meta { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; }
.grp { margin-bottom: 14px; }
.grp h3 { font-size: 12px; font-weight: 600; letter-spacing: 0.06em; color: var(--color-text-secondary); margin: 0 4px 8px; }
.um .list { box-shadow: none; background: var(--color-bg-quaternary); }
.um .list-row { min-height: 48px; padding: 8px 16px; }
.kv { font-size: 15px; font-weight: 500; text-align: right; word-break: break-all; }
.kv a { color: var(--color-accent); text-decoration: none; }
.um .code { font-family: var(--font-mono); font-size: 13px; padding: 2px 10px; }
.m-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; }
.um-enter-active, .um-leave-active { transition: opacity var(--duration-normal) var(--ease-out); }
.um-enter-from, .um-leave-to { opacity: 0; }
@media (max-width: 720px) {
  .table-toolbar .search { width: 100%; }
}
.row-pending { font-size: var(--fs-footnote); color: var(--color-text-secondary); white-space: nowrap; }
.acts button:disabled { opacity: .4; cursor: default; }
</style>
