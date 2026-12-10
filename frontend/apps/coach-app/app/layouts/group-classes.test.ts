import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { computed, onMounted, ref } from 'vue'
import Layout from './default.vue'

afterEach(() => vi.unstubAllGlobals())

it.each([false, true])('shows the classes tab and menu according to the gym switch (%s)', async enabled => {
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('onMounted', onMounted)
  vi.stubGlobal('useRoute', () => ({ path: '/' }))
  vi.stubGlobal('useRouter', () => ({}))
  vi.stubGlobal('useCoachAuth', () => ({
    coach: ref({ group_classes_enabled: enabled }), displayName: ref('教練'),
    isAuthenticated: ref(true), isAuthChecking: ref(false),
  }))
  const wrapper = mount(Layout, { global: { stubs: {
    NuxtLink: { props: ['to'], template: '<a :href="to"><slot/></a>' }, OfflineSyncIndicator: true,
  } } })
  await flushPromises()
  await wrapper.get('button[aria-label="開啟選單"]').trigger('click')
  expect(wrapper.findAll('a[href="/classes"]')).toHaveLength(enabled ? 2 : 0)
  expect(wrapper.find('a[href="/schedule"]').exists()).toBe(true)
  wrapper.unmount()
})
