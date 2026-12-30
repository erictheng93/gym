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
    ['marketing', '/pt', false],
    ['staff', '/pt', true],
    ['manager', '/issues', true],
    ['staff', '/issues', false],
    ['vice_manager', '/issues', false],
    ['admin', '/admin/tenants', false],
    ['super_admin', '/admin/tenants', true],
  ] as const)('%s access to %s is %s', (role, path, allowed) => {
    expect(canOpenStaffPage({ role, permissions }, path)).toBe(allowed)
  })

  it.each([
    ['/dashboard/war-room', ['manager']],
    ['/admin/contract-templates', ['manager']],
    ['/admin/audit-logs', ['manager']],
    ['/admin/member-analytics', ['manager']],
    ['/marketing/reports/roi', ['manager', 'marketing']],
    ['/settings/google-integration', ['manager']],
  ] satisfies [string, string[]][])('%s is limited to admin and %j', (path, allowed) => {
    for (const role of ['manager', 'vice_manager', 'staff', 'hr', 'marketing']) {
      expect(canOpenStaffPage({ role, permissions: {} }, path)).toBe(allowed.includes(role))
    }
    expect(canOpenStaffPage({ role: 'admin', permissions: {} }, path)).toBe(true)
  })

  it('opens title management for managers without employee grants', () => {
    for (const path of ['/hr/job-titles', '/hr/job-titles/new', '/hr/job-titles/title-id/edit']) {
      expect(canOpenStaffPage({ role: 'manager', permissions: {} }, path)).toBe(true)
      expect(canOpenStaffPage({ role: 'hr', permissions: {} }, path)).toBe(false)
    }
  })

  it('uses the grants of this job title to choose a usable landing page', () => {
    const user = { role: 'vice_manager', permissions: {} }
    expect(canOpenStaffPage(user, '/members')).toBe(false)
    expect(canOpenStaffPage(user, staffHome(user))).toBe(true)
  })
})

it('opens the classes section for an administrator only when group classes are enabled', () => {
  for (const path of ['/classes', '/classes/bookings']) {
    expect(canOpenStaffPage({ role: 'admin' }, path, false)).toBe(false)
    expect(canOpenStaffPage({ role: 'admin' }, path, true)).toBe(true)
  }
})

it('opens public teaching materials to managers only, whether or not group classes are open', () => {
  for (const path of ['/classes/materials', '/classes/materials/new']) {
    for (const groups of [false, true]) {
      expect(canOpenStaffPage({ role: 'admin' }, path, groups)).toBe(true)
      expect(canOpenStaffPage({ role: 'manager' }, path, groups)).toBe(true)
      expect(canOpenStaffPage({ role: 'vice_manager', permissions: { classes: { read: true }, branches: { read: true } } }, path, groups)).toBe(false)
      expect(canOpenStaffPage({ role: 'staff', permissions: { classes: { read: true }, branches: { read: true } } }, path, groups)).toBe(false)
    }
  }
})

it('opens system settings to front desk only when the job title may edit the commission rate or the support contacts', () => {
  expect(canOpenStaffPage({ role: 'staff', permissions: { settings: { update: true } } }, '/admin/settings')).toBe(true)
  expect(canOpenStaffPage({ role: 'staff', permissions: { support: { update: true } } }, '/admin/settings')).toBe(true)
  expect(canOpenStaffPage({ role: 'staff', permissions: { settings: { read: true } } }, '/admin/settings')).toBe(false)
  expect(canOpenStaffPage({ role: 'staff', permissions: { settings: { update: true } } }, '/admin/users')).toBe(false)
  expect(canOpenStaffPage({ role: 'vice_manager', permissions: { settings: { update: true } } }, '/admin/settings')).toBe(false)
})

it('opens the ledger to managers who may read payments, never to the front desk', () => {
  const permissions = { payments: { read: true }, branches: { read: true } }
  for (const role of ['admin', 'manager']) expect(canOpenStaffPage({ role, permissions }, '/payments/ledger')).toBe(true)
  expect(canOpenStaffPage({ role: 'manager', permissions: { ...permissions, payments: { read: false } } }, '/payments/ledger')).toBe(false)
  for (const role of ['vice_manager', 'staff', 'hr', 'marketing']) expect(canOpenStaffPage({ role, permissions }, '/payments/ledger')).toBe(false)
  expect(canOpenStaffPage({ role: 'staff', permissions }, '/payments')).toBe(true)
})
