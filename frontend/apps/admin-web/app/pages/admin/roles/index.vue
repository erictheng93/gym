<script lang="ts">
const permissionModules = [
  { key: 'members', label: '會員管理' },
  { key: 'contracts', label: '合約管理' },
  { key: 'payments', label: '付款管理' },
  { key: 'employees', label: '員工管理' },
  { key: 'branches', label: '分店管理' },
  { key: 'reports', label: '報表功能' },
  { key: 'settings', label: '系統設定' },
  { key: 'users', label: '用戶管理' },
]

const permissionTypes = [
  { key: 'read', label: '查看' },
  { key: 'create', label: '新增' },
  { key: 'update', label: '編輯' },
  { key: 'delete', label: '刪除' },
]
</script>

<script setup lang="ts">
import { roleLabels } from '~/utils/staff-roles'
import { useFetch } from '~/composables/core/useFetch'
/**
 * Admin Role Management - List Page
 * 角色權限管理頁面
 */

definePageMeta({
  middleware: 'auth'
})

interface PermissionSet {
  read: boolean
  create: boolean
  update: boolean
  delete: boolean
}

interface RolePermissions {
  [module: string]: PermissionSet
}

interface Role {
  id: string
  name: string
  description: string
  tone: 'lavender' | 'peach' | 'mint' | 'sky'
  permissions: RolePermissions
}

// Predefined roles with permissions
const roles = ref<Role[]>([
  {
    id: 'admin',
    name: roleLabels.admin!,
    description: '完整系統權限，可管理所有功能和用戶',
    tone: 'lavender',
    permissions: {
      members: { read: true, create: true, update: true, delete: true },
      contracts: { read: true, create: true, update: true, delete: true },
      payments: { read: true, create: true, update: true, delete: true },
      employees: { read: true, create: true, update: true, delete: true },
      branches: { read: true, create: true, update: true, delete: true },
      reports: { read: true, create: true, update: true, delete: true },
      settings: { read: true, create: true, update: true, delete: true },
      users: { read: true, create: true, update: true, delete: true },
    }
  },
  {
    id: 'manager',
    name: roleLabels.manager!,
    description: '分店管理權限，可管理分店內所有資料',
    tone: 'peach',
    permissions: {
      members: { read: true, create: true, update: true, delete: false },
      contracts: { read: true, create: true, update: true, delete: false },
      payments: { read: true, create: true, update: true, delete: false },
      employees: { read: true, create: true, update: true, delete: false },
      branches: { read: true, create: false, update: true, delete: false },
      reports: { read: true, create: false, update: false, delete: false },
      settings: { read: true, create: false, update: false, delete: false },
      users: { read: false, create: false, update: false, delete: false },
    }
  },
  {
    id: 'coach',
    name: '教練',
    description: '教練專屬功能，可查看自己的會員和課程',
    tone: 'mint',
    permissions: {
      members: { read: true, create: false, update: false, delete: false },
      contracts: { read: true, create: false, update: false, delete: false },
      payments: { read: false, create: false, update: false, delete: false },
      employees: { read: false, create: false, update: false, delete: false },
      branches: { read: true, create: false, update: false, delete: false },
      reports: { read: true, create: false, update: false, delete: false },
      settings: { read: false, create: false, update: false, delete: false },
      users: { read: false, create: false, update: false, delete: false },
    }
  },
  {
    id: 'staff',
    name: roleLabels.staff!,
    description: '基本存取權限，可處理日常業務',
    tone: 'sky',
    permissions: {
      members: { read: true, create: true, update: true, delete: false },
      contracts: { read: true, create: true, update: false, delete: false },
      payments: { read: true, create: true, update: false, delete: false },
      employees: { read: false, create: false, update: false, delete: false },
      branches: { read: true, create: false, update: false, delete: false },
      reports: { read: false, create: false, update: false, delete: false },
      settings: { read: false, create: false, update: false, delete: false },
      users: { read: false, create: false, update: false, delete: false },
    }
  },
  {
    id: 'vice_manager', name: roleLabels.vice_manager!, tone: 'peach',
    description: '管理本店會員及合約，收款與考核依職稱授權',
    permissions: {
      members: { read: true, create: true, update: true, delete: false },
      contracts: { read: true, create: true, update: true, delete: false },
      branches: { read: true, create: false, update: false, delete: false },
    },
  },
  {
    id: 'marketing', name: roleLabels.marketing!, tone: 'mint',
    description: '管理行銷活動並查看已遮蔽個資的會員名單',
    permissions: {
      members: { read: true, create: false, update: false, delete: false },
      branches: { read: true, create: false, update: false, delete: false },
    },
  },
  {
    id: 'hr', name: roleLabels.hr!, tone: 'sky',
    description: '管理員工、薪資與績效考核',
    permissions: {
      employees: { read: true, create: true, update: true, delete: false },
      branches: { read: true, create: false, update: false, delete: false },
    },
  }
])

const roleCounts = ref<Record<string, number> | null>(null)
const countsError = ref(false)
const { apiFetch } = useFetch()
onMounted(async () => {
  try {
    const { data } = await apiFetch<Record<string, number>>('/users/role-counts')
    if (!data) {
      countsError.value = true
      return
    }
    roleCounts.value = data
  } catch {
    countsError.value = true
  }
})

const selectedRole = ref<string | null>(null)

const selectRole = (roleId: string) => {
  selectedRole.value = selectedRole.value === roleId ? null : roleId
}

const getSelectedRole = computed(() => {
  return roles.value.find(r => r.id === selectedRole.value)
})

// Helper to safely check permission
const hasPermission = (moduleKey: string, permKey: string): boolean => {
  const role = getSelectedRole.value
  if (!role) return false
  const modulePerms = role.permissions[moduleKey]
  if (!modulePerms) return false
  return modulePerms[permKey as keyof PermissionSet] ?? false
}

const totalPerms = permissionModules.length * permissionTypes.length
const grantedCount = (role: Role) =>
  Object.values(role.permissions).reduce((sum, p) => sum + Object.values(p).filter(Boolean).length, 0)
const moduleGrants = (role: Role, moduleKey: string) =>
  Object.values(role.permissions[moduleKey] ?? {}).filter(Boolean).length
</script>

<template>
  <main class="page">
    <header class="page-header rise">
      <div>
        <p class="eyebrow">系統管理</p>
        <h1 class="page-header__title">角色權限管理</h1>
        <p class="page-header__subtitle">檢視系統角色及其權限設定</p>
      </div>
    </header>

    <div class="roles-grid2">
      <div class="rise" style="--i: 1">
        <div class="section-header roles-head">
          <h2 class="title-3">系統角色</h2>
          <span class="caption">{{ roles.length }} 個角色</span>
        </div>
        <div class="list">
          <div
            v-for="role in roles"
            :key="role.id"
            class="list-row list-row--interactive role-row"
            :class="{ 'is-on': selectedRole === role.id }"
            style="--divider-inset: 68px"
            role="button"
            tabindex="0"
            :aria-pressed="selectedRole === role.id"
            @click="selectRole(role.id)"
            @keydown.enter.prevent="selectRole(role.id)"
            @keydown.space.prevent="selectRole(role.id)"
          >
            <span class="avatar role-av" :class="`avatar--${role.tone}`">{{ role.name[0] }}</span>
            <span class="list-row__main">
              <span class="list-row__title">{{ role.name }}</span>
              <span class="list-row__sub role-desc">{{ role.description }}</span>
              <span class="role-meta">
                <span>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                    <circle cx="9" cy="7" r="4" />
                  </svg>
                  {{ roleCounts ? `${roleCounts[role.id] ?? 0} 位使用者` : countsError ? '人數載入失敗' : '載入人數中…' }}
                </span>
                <span class="num">{{ grantedCount(role) }}/{{ totalPerms }} 項權限</span>
              </span>
            </span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="list-row__chevron" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
          </div>
        </div>
        <p class="note">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="10" />
            <path d="M12 16v-4M12 8h.01" />
          </svg>
          <span>系統預設角色無法刪除；目前僅供檢視，尚無法在此調整權限</span>
        </p>
      </div>

      <div v-if="getSelectedRole" class="table-card rise" style="--i: 2">
        <div class="matrix-head">
          <span class="avatar" :class="`avatar--${getSelectedRole.tone}`">{{ getSelectedRole.name[0] }}</span>
          <div>
            <h2>{{ getSelectedRole.name }}</h2>
            <p>{{ getSelectedRole.description }}</p>
          </div>
          <div class="matrix-total">
            <strong>{{ grantedCount(getSelectedRole) }}<small>/{{ totalPerms }}</small></strong>
            <span>已授權項目</span>
          </div>
        </div>
        <div class="legend">
          <span><span class="dot dot--on legend__dot"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg></span>允許</span>
          <span><span class="dot legend__dot" />未授權</span>
        </div>
        <table class="table matrix">
          <thead>
            <tr>
              <th>功能模組</th>
              <th v-for="perm in permissionTypes" :key="perm.key" class="col-c">{{ perm.label }}</th>
              <th>授權程度</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="module in permissionModules" :key="module.key">
              <td class="mod">{{ module.label }}</td>
              <td v-for="perm in permissionTypes" :key="perm.key" class="col-c">
                <span
                  v-if="hasPermission(module.key, perm.key)"
                  class="dot dot--on"
                  role="img"
                  aria-label="允許"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
                </span>
                <span v-else class="dot" role="img" aria-label="未授權" />
              </td>
              <td class="lvl">
                <span class="lvl__bar" aria-hidden="true">
                  <i v-for="i in permissionTypes.length" :key="i" :class="{ on: i <= moduleGrants(getSelectedRole, module.key) }" />
                </span>
                <span class="num lvl__t" :class="{ none: !moduleGrants(getSelectedRole, module.key) }">{{ moduleGrants(getSelectedRole, module.key) }}/{{ permissionTypes.length }}</span>
              </td>
            </tr>
          </tbody>
        </table>
        <div class="table-footer matrix-foot">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" /></svg>
          <span>此表列出預設權限。職稱與個別員工的權限可在人資管理中設定。</span>
        </div>
      </div>

      <div v-else class="table-card rise" style="--i: 2">
        <div class="empty-state">
          <div class="empty-state__art">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" /></svg>
          </div>
          <p class="empty-state__title">選擇一個角色</p>
          <p class="empty-state__desc">選擇左側角色以查看權限詳情</p>
        </div>
      </div>
    </div>
  </main>
</template>

<style scoped>
.roles-grid2 { display: grid; grid-template-columns: 352px minmax(0, 1fr); gap: 16px; align-items: start; }
.roles-head { margin-top: 0; }
.role-row { min-height: 92px; align-items: flex-start; padding: 16px; }
.role-row.is-on { background: var(--color-accent-light); }
.role-row.is-on .list-row__chevron { color: var(--color-accent); }
.role-av { width: 40px; height: 40px; font-size: 16px; margin-top: 2px; }
.role-desc { display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; line-height: 1.45; margin-top: 1px; white-space: normal; }
.role-meta { display: flex; gap: 12px; margin-top: 8px; font-size: 12px; color: var(--color-text-secondary); }
.role-meta > span { display: inline-flex; align-items: center; gap: 4px; }
.role-row .list-row__chevron { align-self: center; }
.note { display: flex; gap: 8px; align-items: flex-start; padding: 12px 8px 0; font-size: 13px; color: var(--color-text-secondary); }
.note svg { flex-shrink: 0; margin-top: 2px; }

.matrix-head { display: flex; align-items: center; gap: 16px; padding: 24px 24px 20px; }
.matrix-head h2 { font-size: var(--fs-title-2); font-weight: 600; }
.matrix-head p { font-size: var(--fs-callout); color: var(--color-text-secondary); margin-top: 2px; }
.matrix-head .avatar { width: 56px; height: 56px; font-size: 22px; }
.matrix-total { margin-left: auto; text-align: right; flex-shrink: 0; }
.matrix-total strong { display: block; font-size: 30px; line-height: 1; font-weight: 700; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.matrix-total strong small { font-size: 15px; font-weight: 600; color: var(--color-text-secondary); }
.matrix-total span { font-size: 12px; color: var(--color-text-secondary); }
.legend { display: flex; gap: 16px; padding: 0 24px 14px; font-size: 12px; color: var(--color-text-secondary); }
.legend > span { display: inline-flex; align-items: center; gap: 6px; }
.legend__dot { width: 18px; height: 18px; }
.matrix th.col-c, .matrix td.col-c { text-align: center; width: 88px; }
.matrix td { height: 56px; }
.matrix .mod { font-weight: 600; }
.matrix tbody tr:nth-child(even) td { background: var(--color-bg-quaternary); }
.dot { width: 26px; height: 26px; border-radius: 50%; display: inline-grid; place-items: center; vertical-align: middle; position: relative; }
.dot:not(.dot--on)::after { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--color-text-quaternary); opacity: 0.6; }
.dot--on { background: var(--color-success-light); color: var(--color-success-ink); box-shadow: inset 0 0 0 1px rgba(36, 138, 61, 0.18); }
.lvl { width: 150px; }
.lvl__bar { display: inline-flex; gap: 3px; vertical-align: middle; }
.lvl__bar i { width: 14px; height: 6px; border-radius: 3px; background: var(--color-bg-tertiary); }
.lvl__bar i.on { background: var(--color-success); }
.lvl__t { margin-left: 10px; font-size: 13px; font-weight: 600; color: var(--color-text-primary); }
.lvl__t.none { color: var(--color-text-secondary); font-weight: 500; }
.matrix-foot { display: flex; align-items: center; gap: 8px; justify-content: flex-start; }

@media (max-width: 1100px) {
  .roles-grid2 { grid-template-columns: minmax(0, 1fr); }
}
</style>
