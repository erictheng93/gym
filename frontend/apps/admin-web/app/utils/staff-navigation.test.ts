import { describe, expect, it } from 'vitest'
import { canOpenStaffPage, staffHome } from './staff-navigation'

describe('staff navigation', () => {
  const permissions = Object.fromEntries(['members', 'contracts', 'employees', 'hr', 'branches'].map(key => [key, { read: true }]))
  it.each([
    ['staff', '/hr/employees/new', false],
    ['marketing', '/hr/employees', false],
    ['manager', '/admin/users', true],
    ['vice_manager', '/hr/payroll', false],
    ['hr', '/hr/payroll', true],
    ['hr', '/payments', false],
    ['staff', '/hr/attendance', true],
    ['admin', '/admin/tenants', false],
    ['super_admin', '/admin/tenants', true],
  ] as const)('%s access to %s is %s', (role, path, allowed) => {
    expect(canOpenStaffPage({ role, permissions }, path)).toBe(allowed)
  })

  it('uses the grants of this job title to choose a usable landing page', () => {
    const user = { role: 'vice_manager', permissions: {} }
    expect(canOpenStaffPage(user, '/members')).toBe(false)
    expect(canOpenStaffPage(user, staffHome(user))).toBe(true)
  })
})
