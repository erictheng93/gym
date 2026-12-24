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
  vi.stubGlobal('useMemberPt', () => ({ sessions: vi.fn().mockResolvedValue([]) }))
  vi.stubGlobal('useReviews', () => ({}))
  vi.stubGlobal('useToast', () => ({}))
  vi.stubGlobal('useMemberContracts', () => ({ contracts: ref([]), fetchContracts: vi.fn().mockResolvedValue(true) }))
  vi.stubGlobal('useOfflineSync', () => ({ lastSyncAt: ref(null) }))
  const wrapper = mount(Bookings, { global: { stubs: { MemberPtBooking: true, WeeklySchedule: true, BookingCard: true, ReviewModal: true, Teleport: true } } })
  await flushPromises()
  expect(wrapper.text()).toContain('我的預約')
  expect(wrapper.text().includes('課程時間表')).toBe(enabled)
  wrapper.unmount()
})

it('sorts group and coach bookings together and sends a coach cancellation to its own endpoint', async () => {
  for (const [name, value] of Object.entries({ computed, onBeforeUnmount, onMounted, watch, definePageMeta: vi.fn() })) vi.stubGlobal(name, value)
  vi.stubGlobal('useMemberAuth', () => ({ member: ref({ id: 'm', group_classes_enabled: false }) }))
  vi.stubGlobal('useClasses', () => ({ upcomingSessions: ref([]), isLoading: ref(false) }))
  const cancelGroup = vi.fn()
  vi.stubGlobal('useBookings', () => ({
    upcomingBookings: ref([{ id: 'group', session_date: '2099-01-01', start_time: '12:30', class_name: '瑜珈' }]),
    pastBookings: ref([]), refreshBookingTimes: vi.fn(), fetchMyBookings: vi.fn(), isLoading: ref(false), cancelBooking: cancelGroup,
  }))
  const cancel = vi.fn().mockResolvedValue({})
  vi.stubGlobal('useMemberPt', () => ({ cancel, sessions: vi.fn().mockResolvedValue([{ id: 'pt', sessionDate: '2099-01-01',
    startTime: '10:00', endTime: '11:00', status: 'BOOKED', coachName: 'Jess', cancelBeforeHours: 0 }]) }))
  vi.stubGlobal('useReviews', () => ({}))
  vi.stubGlobal('useToast', () => ({}))
  vi.stubGlobal('useMemberContracts', () => ({ contracts: ref([]), fetchContracts: vi.fn().mockResolvedValue(true) }))
  vi.stubGlobal('useOfflineSync', () => ({ lastSyncAt: ref(null) }))
  const page = mount(Bookings, { global: { stubs: { MemberPtBooking: true, WeeklySchedule: true, Teleport: true,
    BookingCard: { props: ['booking'], emits: ['cancel'], template: '<button data-test="booking" @click="$emit(\'cancel\')">{{ booking.class_name }}</button>' },
  } } })
  await flushPromises()
  const cards = page.findAll('[data-test="booking"]')
  expect(cards.map(card => card.text())).toEqual(['一對一教練課', '瑜珈'])
  await cards[0]!.trigger('click')
  await page.get('.btn-solid-danger').trigger('click')
  await flushPromises()
  expect(cancel).toHaveBeenCalledWith('pt')
  expect(cancelGroup).not.toHaveBeenCalled()
  page.unmount()
})

it.each([
  ['the saved review', { id: 'r1', rating: 4, comment: '很棒' }],
  ['an error when it cannot be loaded', null],
])('查看評價 shows %s, never an empty form', async (_, existing_review) => {
  for (const [name, value] of Object.entries({ computed, onBeforeUnmount, onMounted, watch, definePageMeta: vi.fn() })) vi.stubGlobal(name, value)
  vi.stubGlobal('useMemberAuth', () => ({ member: ref({ id: 'm', group_classes_enabled: false }) }))
  vi.stubGlobal('useClasses', () => ({ upcomingSessions: ref([]), isLoading: ref(false) }))
  vi.stubGlobal('useBookings', () => ({
    upcomingBookings: ref([]),
    pastBookings: ref([{ id: 'b1', session_date: '2026-01-01', start_time: '12:30', class_name: '瑜珈', has_review: true }]), refreshBookingTimes: vi.fn(), fetchMyBookings: vi.fn(), isLoading: ref(false),
  }))
  vi.stubGlobal('useMemberPt', () => ({ sessions: vi.fn().mockResolvedValue([]) }))
  vi.stubGlobal('useReviews', () => ({ checkEligibility: vi.fn().mockResolvedValue({ can_review: false, reason: '', existing_review }) }))
  const error = vi.fn()
  vi.stubGlobal('useToast', () => ({ error }))
  vi.stubGlobal('useMemberContracts', () => ({ contracts: ref([]), fetchContracts: vi.fn().mockResolvedValue(true) }))
  vi.stubGlobal('useOfflineSync', () => ({ lastSyncAt: ref(null) }))
  const page = mount(Bookings, { global: { stubs: { MemberPtBooking: true, WeeklySchedule: true, Teleport: true,
    LazyReviewFormModal: { props: ['show', 'existingReview'], template: '<p v-if="show" data-test="review">{{ existingReview?.comment }}</p>' },
    BookingCard: { emits: ['review'], template: '<button data-test="booking" @click="$emit(\'review\')" />' },
  } } })
  await flushPromises()
  await page.get('[data-test="booking"]').trigger('click')
  await flushPromises()
  expect(page.find('[data-test="review"]').exists()).toBe(!!existing_review)
  if (existing_review) expect(page.get('[data-test="review"]').text()).toBe('很棒')
  expect(error).toHaveBeenCalledTimes(existing_review ? 0 : 1)
  page.unmount()
})
