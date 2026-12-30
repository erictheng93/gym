import type { User } from '../composables/useAuthV2'

type Viewer = Pick<User, 'role' | 'permissions'>

const operational = ['manager', 'vice_manager', 'staff']
const personal = [...operational, 'hr', 'marketing']
const routes: Record<string, { roles: string[]; reads?: string[] }> = {
  '/': { roles: ['manager', 'staff'], reads: ['members', 'contracts'] },
  '/dashboard': { roles: ['manager'] },
  '/members': { roles: [...operational, 'marketing'], reads: ['members', 'branches'] },
  '/contracts': { roles: operational, reads: ['contracts', 'branches'] },
  '/payments': { roles: operational, reads: ['payments', 'branches'] },
  '/plans': { roles: operational, reads: ['plans'] },
  '/branches': { roles: personal, reads: ['branches'] },
  '/checkin': { roles: operational, reads: ['checkin', 'members'] },
  '/pt': { roles: operational, reads: ['branches'] },
  '/issues': { roles: ['manager'] },
  '/classes': { roles: operational, reads: ['classes', 'branches'] },
  '/hr/attendance': { roles: personal, reads: ['branches'] },
  '/hr/leaves': { roles: personal },
  '/hr/makeup': { roles: personal },
  '/hr/schedules': { roles: personal, reads: ['branches'] },
  '/hr/reports': { roles: personal, reads: ['branches'] },
  '/hr/employees': { roles: ['manager', 'hr'], reads: ['employees', 'branches'] },
  '/hr/job-titles': { roles: ['manager', 'hr'], reads: ['employees'] },
  '/hr/payroll': { roles: ['manager', 'hr'], reads: ['hr', 'branches'] },
  '/hr/performance': { roles: ['manager', 'vice_manager', 'hr'], reads: ['hr'] },
  '/hr/promotions': { roles: ['manager', 'hr'], reads: ['hr', 'branches', 'employees'] },
  '/leads': { roles: [...operational, 'marketing'], reads: ['branches'] },
  '/marketing/reports': { roles: ['manager', 'marketing'] },
  '/marketing/campaigns': { roles: ['manager', 'marketing'] },
  '/marketing/coupons': { roles: ['manager', 'staff', 'marketing'] },
  '/reports': { roles: ['manager', 'vice_manager'], reads: ['reports', 'branches'] },
  '/settings': { roles: ['manager'] },
  '/admin/audit-logs': { roles: ['manager'] },
  '/admin/users': { roles: ['manager'] },
  '/admin/roles': { roles: ['manager'] },
  '/admin/contract-templates': { roles: ['manager'] },
  '/admin/branding': { roles: ['manager'] },
  '/admin/settings': { roles: ['manager'] },
  '/admin/member-analytics': { roles: ['manager'] },
  '/admin/analytics': { roles: ['manager'] },
}

export function canOpenStaffPage(user: Viewer, path: string, groupClassesEnabled = false): boolean {
  // Decision 22: public teaching materials are managed by store managers whether or not group classes are open.
  if (path === '/classes/materials' || path.startsWith('/classes/materials/')) return user.role === 'admin' || user.role === 'manager'
  // Beyond this the ledger follows /payments: it lists every contract receipt.
  if (path === '/payments/ledger' && user.role !== 'admin' && user.role !== 'manager') return false
  if (!groupClassesEnabled && (path === '/classes' || path.startsWith('/classes/'))) return false
  if (path === '/admin/tenants' || path.startsWith('/admin/tenants/')) return user.role === 'super_admin'
  if (user.role === 'admin') return true
  if (user.role === 'super_admin' || !personal.includes(user.role)) return false
  const parts = path.split('/').filter(Boolean)
  const section = '/' + parts.slice(0, ['admin', 'marketing', 'hr'].includes(parts[0] ?? '') ? 2 : 1).join('/')
  // Decisions 106 and 114: only the commission rate or the support contacts, each with its own grant
  if (section === '/admin/settings' && user.role === 'staff') return ['settings', 'support'].some(key => user.permissions?.[key]?.update === true)
  const rule = routes[section]
  if (!rule) return true
  if (section === '/hr/job-titles' && user.role === 'manager') return true
  if (section === '/' && user.role === 'manager' && !user.permissions?.reports?.read) return false
  return rule.roles.includes(user.role) && (rule.reads ?? []).every(key => user.permissions?.[key]?.read === true)
}

export function staffHome(user: Viewer): string {
  if (user.role === 'super_admin') return '/admin/tenants'
  return ['/', '/members', '/hr/payroll', '/leads', '/hr/leaves'].find(path => canOpenStaffPage(user, path)) ?? '/login'
}
