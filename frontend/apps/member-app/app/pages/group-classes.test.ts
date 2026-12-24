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

it('books a non-cancellable class only after the member ticks the notice', async () => {
  for (const [name, value] of Object.entries({ computed, onBeforeUnmount, onMounted, watch, definePageMeta: vi.fn() })) vi.stubGlobal(name, value)
  vi.stubGlobal('useMemberAuth', () => ({ member: ref({ id: 'm', group_classes_enabled: true }) }))
  const session = { id: 's', session_date: '2099-01-01', start_time: '10:00', end_time: '11:00', current_count: 0,
    class: { name: '工作坊', max_capacity: 5, duration_minutes: 60, non_cancellable: true } }
  vi.stubGlobal('useClasses', () => ({ upcomingSessions: ref([session]), isLoading: ref(false), fetchUpcomingSessions: vi.fn() }))
  const bookSession = vi.fn().mockResolvedValue({ success: true, message: '' })
  vi.stubGlobal('useBookings', () => ({ upcomingBookings: ref([]), pastBookings: ref([]), refreshBookingTimes: vi.fn(),
    fetchMyBookings: vi.fn(), isLoading: ref(false), hasBookedSession: () => false, bookSession }))
  vi.stubGlobal('useMemberPt', () => ({ sessions: vi.fn().mockResolvedValue([]) }))
  vi.stubGlobal('useReviews', () => ({}))
  vi.stubGlobal('useMemberContracts', () => ({ contracts: ref([]), fetchContracts: vi.fn().mockResolvedValue(true) }))
  vi.stubGlobal('useOfflineSync', () => ({ lastSyncAt: ref(null) }))
  const page = mount(Bookings, { global: { stubs: { MemberPtBooking: true, BookingCard: true, Teleport: true,
    WeeklySchedule: { props: ['sessions'], emits: ['select-session'], template: '<button data-test="session" @click="$emit(\'select-session\', sessions[0])" />' } } } })
  await flushPromises()
  if (!page.find('[data-test="session"]').exists()) await page.findAll('[role="tab"]')[0]!.trigger('click')
  await page.get('[data-test="session"]').trigger('click')
  await flushPromises()
  const confirm = page.get('.session-sheet .btn-primary')
  expect(page.get('.accept-row').text()).toContain('報名後不可取消')
  expect(confirm.attributes('disabled')).toBeDefined()
  await page.get('.accept-row input').setValue(true)
  await confirm.trigger('click')
  await flushPromises()
  expect(bookSession).toHaveBeenCalledWith('s', undefined, true)
  page.unmount()
})
