import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import Home from './index.vue'

vi.mock('../composables/useSessionFetch', () => ({
  useSessionFetch: () => async () => ({ data: { bookings: [] } }),
}))
afterEach(() => vi.unstubAllGlobals())

it('keeps the homepage available when invites fail, then refreshes invites in the foreground', async () => {
  const groupId = '00000000-0000-4000-8000-000000000100'
  const invites = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: [
    { groupId, coachName: '陳教練', sessionDate: '2099-01-01', startTime: '09:00:00' },
  ] }).mockResolvedValueOnce({ data: [] })
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useOfflineSync', () => ({ getPendingRequests: async () => [] }))
  vi.stubGlobal('useMemberAuth', () => ({ member: ref({ id: 'm', full_name: '小明' }), getAuthHeader: () => ({}) }))
  vi.stubGlobal('useMemberContracts', () => ({ contracts: ref([]), fetchContracts: async () => true }))
  vi.stubGlobal('useCheckInQr', () => ({ token: ref(''), expiresAt: ref(null), status: ref(''), start: vi.fn(), stop: vi.fn() }))
  vi.stubGlobal('useSessionFetch', () => (url: string) => url.endsWith('/invites') ? invites() : Promise.resolve({ data: [] }))
  const page = mount(Home, { global: { stubs: { ClientOnly: true, PushPermissionBanner: true, ThemeToggle: true,
    NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } } })
  try {
    await flushPromises()
    expect(page.text()).toContain('小明，您好')
    expect(page.text()).not.toContain('小班課邀請')
    expect(invites).toHaveBeenCalledOnce()
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(page.get('a[href="/bookings?join=' + groupId + '"]').text()).toContain('陳教練')
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(page.text()).not.toContain('小班課邀請')
  } finally {
    page.unmount()
  }
})
