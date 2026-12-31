import { expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import * as Vue from 'vue'
import { ref } from 'vue'
import Layout from './default.vue'

async function sidebar(role: string, path = '/', permissions: unknown = ['members', 'contracts', 'payments', 'branches', 'plans', 'checkin', 'classes']) {
  // The setup file's global Vue is a second copy whose computeds this component's renderer does not unwrap
  for (const [k, v] of Object.entries(Vue)) vi.stubGlobal(k, v)
  vi.stubGlobal('useAuth', () => ({ user: ref({ role, permissions, tenantId: 't' }), logout: vi.fn(), isLoggingOut: ref(false) }))
  vi.stubGlobal('useTheme', () => ({ isDark: ref(false), toggleTheme: vi.fn() }))
  vi.stubGlobal('useRoute', () => ({ path }))
  vi.stubGlobal('useTenant', () => ({ tenantInfo: ref({ id: 't' }), fetchTenantInfo: vi.fn(), groupClassesEnabled: ref(true) }))
  const w = mount(Layout, { global: { stubs: { NuxtLink: { props: ['to'], template: '<a><slot/></a>' } } } })
  await flushPromises()
  return w
}
it('shows contract templates to administrators and managers only', async () => {
  expect((await sidebar('admin')).text()).toContain('合約範本')
  expect((await sidebar('manager')).text()).toContain('合約範本')
  expect((await sidebar('staff')).text()).not.toContain('合約範本')
})

it('shows the audit log entry to managers but not to front-desk staff', async () => {
  expect((await sidebar('manager')).text()).toContain('操作紀錄')
  const staff = await sidebar('staff')
  expect(staff.text()).toContain('優惠券')
  expect(staff.text()).not.toContain('操作紀錄')
})

it('shows the ledger to managers who may read payments and marks just that entry as current', async () => {
  const reads = { payments: { read: true }, branches: { read: true } }
  const manager = await sidebar('manager', '/payments/ledger', reads)
  expect(manager.findAll('.is-current').map(item => item.text())).toEqual(['收支明細'])
  expect((await sidebar('admin', '/payments/new')).findAll('.is-current').map(item => item.text())).toEqual(['收款管理'])
  expect((await sidebar('staff', '/', reads)).text()).not.toContain('收支明細')
  expect((await sidebar('manager', '/', { branches: { read: true } })).text()).not.toContain('收支明細')
})
