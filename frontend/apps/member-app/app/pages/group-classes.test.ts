import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Bookings from './bookings.vue'

afterEach(() => vi.unstubAllGlobals())

it.each([false, true])('keeps my bookings and shows the group schedule according to the switch (%s)', async enabled => {
  for (const [name, value] of Object.entries({ computed, onBeforeUnmount, onMounted, watch, definePageMeta: vi.fn() })) vi.stubGlobal(name, value)
  vi.stubGlobal('useMemberAuth', () => ({ member: ref({ group_classes_enabled: enabled }) }))
  vi.stubGlobal('useClasses', () => ({ upcomingSessions: ref([]), isLoading: ref(false), fetchUpcomingSessions: vi.fn() }))
  vi.stubGlobal('useBookings', () => ({
    upcomingBookings: ref([]), pastBookings: ref([]), refreshBookingTimes: vi.fn(), fetchMyBookings: vi.fn(), isLoading: ref(false),
  }))
  vi.stubGlobal('useReviews', () => ({}))
  vi.stubGlobal('useMemberContracts', () => ({ contracts: ref([]) }))
  vi.stubGlobal('useOfflineSync', () => ({ lastSyncAt: ref(null) }))
  const wrapper = mount(Bookings, { global: { stubs: { WeeklySchedule: true, BookingCard: true, ReviewModal: true, Teleport: true } } })
  await flushPromises()
  expect(wrapper.text()).toContain('我的預約')
  expect(wrapper.text().includes('課程時間表')).toBe(enabled)
  wrapper.unmount()
})
