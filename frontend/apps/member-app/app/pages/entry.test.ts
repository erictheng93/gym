import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { onMounted, ref } from 'vue'
import { createRouter, createWebHistory, RouterLink, RouterView } from 'vue-router'
import MemberLayout from '../layouts/default.vue'
import Entry from './entry.vue'

afterEach(() => vi.unstubAllGlobals())

it('clears the old desk code and checks the member session when the visitor follows the home link', async () => {
  vi.stubGlobal('onMounted', onMounted)
  vi.stubGlobal('definePageMeta', vi.fn())
  const isAuthChecking = ref(true)
  const isAuthenticated = ref(false)
  const checkAuth = vi.fn(async () => {
    isAuthenticated.value = true
    isAuthChecking.value = false
  })
  vi.stubGlobal('useMemberAuth', () => ({ isAuthChecking, isAuthenticated, checkAuth }))

  const history = createWebHistory()
  const router = createRouter({
    history,
    routes: [
      { path: '/entry', component: Entry },
      { path: '/', component: MemberLayout },
      { path: '/:pathMatch(.*)*', component: { template: '<main />' } },
    ],
  })
  await router.push('/entry#desk-token')
  const wrapper = mount(RouterView, {
    global: {
      plugins: [router],
      components: { NuxtLink: RouterLink },
      stubs: { ClientOnly: true, ToastContainer: true, OfflineSyncIndicator: true },
    },
  })
  try {
    expect(wrapper.get('[role="status"]').text()).toBe('請在櫃台出示會員入場碼，由櫃台人員掃描。')
    expect(window.location.pathname + window.location.hash).toBe('/entry')
    expect(checkAuth).not.toHaveBeenCalled()

    await wrapper.get('a[href="/"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')
    expect(checkAuth).toHaveBeenCalledTimes(1)
    expect(wrapper.get('nav').text()).toContain('入場')
  } finally {
    wrapper.unmount()
    history.destroy()
  }
})
