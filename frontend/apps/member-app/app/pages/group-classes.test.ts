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

it('shows only the first 5 upcoming bookings when there are more than 5, with an expand toggle', async () => {
  const makeBookings = (count: number) => Array.from({ length: count }, (_, i) => ({
    id: `b-${i + 1}`,
    session_date: `2099-01-${String(i + 1).padStart(2, '0')}`,
    start_time: '10:00',
    class_name: `課程 ${i + 1}`
  }))

  const mountWith = async (count: number) => {
    for (const [name, value] of Object.entries({ computed, onBeforeUnmount, onMounted, watch, definePageMeta: vi.fn() })) vi.stubGlobal(name, value)
    vi.stubGlobal('useMemberAuth', () => ({ member: ref({ id: 'm', group_classes_enabled: false }) }))
    vi.stubGlobal('useClasses', () => ({ upcomingSessions: ref([]), isLoading: ref(false) }))
    vi.stubGlobal('useBookings', () => ({
      upcomingBookings: ref(makeBookings(count)),
      pastBookings: ref([]), refreshBookingTimes: vi.fn(), fetchMyBookings: vi.fn(), isLoading: ref(false),
    }))
    vi.stubGlobal('useMemberPt', () => ({ sessions: vi.fn().mockResolvedValue([]) }))
    vi.stubGlobal('useReviews', () => ({}))
    vi.stubGlobal('useToast', () => ({}))
    vi.stubGlobal('useMemberContracts', () => ({ contracts: ref([]), fetchContracts: vi.fn().mockResolvedValue(true) }))
    vi.stubGlobal('useOfflineSync', () => ({ lastSyncAt: ref(null) }))
    const page = mount(Bookings, { global: { stubs: { MemberPtBooking: true, WeeklySchedule: true, Teleport: true,
      BookingCard: { props: ['booking'], template: '<div data-test="upcoming-card">{{ booking.class_name }}</div>' },
    } } })
    await flushPromises()
    return page
  }

  const five = await mountWith(5)
  expect(five.findAll('[data-test="upcoming-card"]')).toHaveLength(5)
  expect(five.find('[data-test="toggle-upcoming"]').exists()).toBe(false)
  five.unmount()

  const six = await mountWith(6)
  expect(six.find('.sec .footnote').text()).toBe('6 筆')
  expect(six.findAll('[data-test="upcoming-card"]')).toHaveLength(5)
  const toggle = six.get('[data-test="toggle-upcoming"]')
  expect(toggle.text()).toBe('顯示全部 6 筆')
  expect(toggle.attributes('aria-expanded')).toBe('false')

  await toggle.trigger('click')
  expect(six.findAll('[data-test="upcoming-card"]')).toHaveLength(6)
  expect(toggle.text()).toBe('收合')
  expect(toggle.attributes('aria-expanded')).toBe('true')
  six.unmount()
})

it('reports a booking failure after the sheet was closed', async () => {
  for (const [name, value] of Object.entries({ computed, onBeforeUnmount, onMounted, watch, definePageMeta: vi.fn() })) vi.stubGlobal(name, value)
  vi.stubGlobal('useMemberAuth', () => ({ member: ref({ id: 'm', group_classes_enabled: true }) }))
  const session = { id: 's', session_date: '2099-01-01', start_time: '10:00', current_count: 0, class: { name: '瑜珈', max_capacity: 5 } }
  vi.stubGlobal('useClasses', () => ({ upcomingSessions: ref([session]), isLoading: ref(false), fetchUpcomingSessions: vi.fn() }))
  let answer!: (value: unknown) => void
  const bookSession = vi.fn(() => new Promise(resolve => { answer = resolve }))
  vi.stubGlobal('useBookings', () => ({ upcomingBookings: ref([]), pastBookings: ref([]), refreshBookingTimes: vi.fn(),
    fetchMyBookings: vi.fn(), isLoading: ref(false), hasBookedSession: () => false, bookSession }))
  vi.stubGlobal('useMemberPt', () => ({ sessions: vi.fn().mockResolvedValue([]) }))
  vi.stubGlobal('useReviews', () => ({}))
  const toastError = vi.fn()
  vi.stubGlobal('useToast', () => ({ error: toastError }))
  vi.stubGlobal('useMemberContracts', () => ({ contracts: ref([]), fetchContracts: vi.fn().mockResolvedValue(true) }))
  vi.stubGlobal('useOfflineSync', () => ({ lastSyncAt: ref(null) }))
  const page = mount(Bookings, { global: { stubs: { MemberPtBooking: true, BookingCard: true, Teleport: true,
    WeeklySchedule: { props: ['sessions'], emits: ['select-session'], template: '<button data-test="session" @click="$emit(\'select-session\', sessions[0])" />' } } } })
  await flushPromises()
  await page.findAll('[role="tab"]')[0]!.trigger('click')
  await page.get('[data-test="session"]').trigger('click')
  await page.get('.session-sheet .btn-primary').trigger('click')
  await page.get('.session-sheet .x').trigger('click')
  answer({ success: false, message: '名額已滿' })
  await flushPromises()
  expect(toastError).toHaveBeenCalledWith('名額已滿')
  page.unmount()
})
