import { expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import * as Vue from 'vue'
import { ref } from 'vue'
import Layout from './default.vue'

async function sidebar(role: string) {
  // The setup file's global Vue is a second copy whose computeds this component's renderer does not unwrap
  for (const [k, v] of Object.entries(Vue)) vi.stubGlobal(k, v)
  vi.stubGlobal('useAuth', () => ({ user: ref({ role, permissions: ['members', 'contracts', 'payments', 'branches', 'plans', 'checkin', 'classes'], tenantId: 't' }), logout: vi.fn() }))
  vi.stubGlobal('useTheme', () => ({ isDark: ref(false), toggleTheme: vi.fn() }))
  vi.stubGlobal('useRoute', () => ({ path: '/' }))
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
