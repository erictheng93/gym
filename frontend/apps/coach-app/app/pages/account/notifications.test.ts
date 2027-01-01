import { flushPromises, mount } from '@vue/test-utils'
import { onMounted, ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import Notifications from './notifications.vue'

vi.mock('@shared/composables/useWebPush', () => ({ useWebPush: () => ({
  isSupported: false, isDenied: false, isSubscribed: false, isLoading: false, errorMessage: '',
}) }))
const fetch = vi.fn()
vi.mock('../../composables/useSessionFetch', () => ({ useSessionFetch: () => fetch }))
afterEach(() => vi.unstubAllGlobals())

it('marks a notice read at once, per row, and restores it when refused', async () => {
  for (const [key, value] of Object.entries({ onMounted, ref })) vi.stubGlobal(key, value)
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBaseUrl: '' } }))
  vi.stubGlobal('useCoachAuth', () => ({ getAuthHeader: () => ({}) }))
  fetch.mockResolvedValueOnce({ data: [{ id: 'a', title: '甲', readAt: null }, { id: 'b', title: '乙', readAt: null }], hasMore: false })
  const page = mount(Notifications, { global: { stubs: { NuxtLink: true } } })
  await flushPromises()
  const unread = () => page.findAll('li button')
  let refuse!: (e: unknown) => void
  fetch.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject })).mockResolvedValueOnce({})
  await unread()[0]!.trigger('click')
  expect(unread()).toHaveLength(1)
  await unread()[0]!.trigger('click')
  expect(unread()).toHaveLength(0)
  refuse(new Error('offline'))
  await flushPromises()
  expect(unread()).toHaveLength(1)
  expect(page.text()).toContain('無法標記已讀')
})
