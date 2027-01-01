import { mount, flushPromises } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { computed, onMounted, ref, watch } from 'vue'
import { taipeiDate } from '@gym-nexus/shared/utils'
import BookingsPage from './bookings.vue'

describe('後台上課紀錄', () => {
  it('fetches rows once on page or filter changes and refreshes stats only for a new date', async () => {
    const fetchBookings = vi.fn()
    const getBookingStats = vi.fn().mockResolvedValue({ confirmed: 4 })
    vi.stubGlobal('computed', computed)
    vi.stubGlobal('onMounted', onMounted)
    vi.stubGlobal('watch', watch)
    vi.stubGlobal('definePageMeta', vi.fn())
    vi.stubGlobal('useAuth', () => ({ user: ref({ role: 'staff' }) }))
    vi.stubGlobal('useConfirm', () => ({}))
    vi.stubGlobal('useToast', () => ({}))
    vi.stubGlobal('useClassBookings', () => ({
      bookings: ref([]), totalCount: ref(200), isLoading: ref(false), fetchBookings, getBookingStats
    }))
    const wrapper = mount(BookingsPage, { global: { stubs: { NuxtLink: true, AppBadge: true } } })
    await flushPromises()
    expect(fetchBookings).toHaveBeenCalledTimes(1)
    expect(getBookingStats).toHaveBeenCalledTimes(1)

    const nextPage = wrapper.get('.pager .btn-secondary')
    await nextPage.trigger('click')
    expect(fetchBookings).toHaveBeenCalledTimes(2)
    expect(fetchBookings).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))

    await wrapper.findAll('.chip')[1]!.trigger('click')
    expect(fetchBookings).toHaveBeenCalledTimes(3)
    expect(fetchBookings).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, status: 'CONFIRMED' }))
    expect(getBookingStats).toHaveBeenCalledTimes(1)

    await nextPage.trigger('click')
    await wrapper.get('#booking-date').setValue('2026-11-28')
    expect(fetchBookings).toHaveBeenCalledTimes(5)
    expect(fetchBookings).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, date: '2026-11-28' }))
    expect(getBookingStats).toHaveBeenCalledTimes(2)
    expect(getBookingStats).toHaveBeenLastCalledWith('2026-11-28')
    wrapper.unmount()
  })

  it.each(['staff', 'manager', 'vice_manager'])('shows attendance corrections according to the %s role', async role => {
    vi.stubGlobal('useAuth', () => ({ user: ref({ role }) }))
    const today = taipeiDate.format(new Date())
    const session = { sessionDate: today, sessionStatus: 'SCHEDULED' }
    const rows = [
      { id: 'today', bookingStatus: 'ATTENDED', countDeducted: true, session },
      { id: 'ended', bookingStatus: 'ATTENDED', countDeducted: true, session: { sessionDate: '2000-01-01', sessionStatus: 'COMPLETED' } },
      { id: 'future', bookingStatus: 'ATTENDED', session: { ...session, sessionDate: '2099-01-01' } },
      { id: 'cancelled', bookingStatus: 'ATTENDED', session: { ...session, sessionStatus: 'CANCELLED' } },
      { id: 'unmarked', bookingStatus: 'CONFIRMED', session: { ...session, sessionDate: '2000-01-01' } },
      { id: 'other-day', bookingStatus: 'ATTENDED', session: { ...session, sessionDate: '2000-01-01' } }
    ]
    const attendClass = vi.fn().mockResolvedValue({ ok: true, data: { remainingCounts: 5 } })
    const fetchBookings = vi.fn()
    const getBookingStats = vi.fn().mockResolvedValue({})
    const confirm = vi.fn().mockResolvedValue(true)
    const success = vi.fn()
    vi.stubGlobal('computed', computed)
    vi.stubGlobal('onMounted', onMounted)
    vi.stubGlobal('watch', watch)
    vi.stubGlobal('definePageMeta', vi.fn())
    vi.stubGlobal('useClassBookings', () => ({
      bookings: ref(rows), totalCount: ref(rows.length), isLoading: ref(false),
      attendClass, fetchBookings, getBookingStats
    }))
    vi.stubGlobal('useConfirm', () => ({ confirm }))
    vi.stubGlobal('useToast', () => ({ success, error: vi.fn() }))
    const AppModal = { props: ['modelValue'], template: '<div v-if="modelValue"><slot /></div>' }
    const wrapper = mount(BookingsPage, { global: { stubs: { NuxtLink: true, AppBadge: true, AppModal } } })
    await flushPromises()
    const buttons = wrapper.findAll('button[title="標記未出席"]')
    if (role === 'staff') {
      expect(buttons).toHaveLength(0)
      expect(wrapper.find('button[title="簽到"]').exists()).toBe(false)
      expect(wrapper.find('button[title="取消預約"]').exists()).toBe(true)
      wrapper.unmount()
      return
    }
    expect(wrapper.text()).toContain('未記錄')
    expect(buttons).toHaveLength(3)
    await buttons[1]!.trigger('click')
    const form = wrapper.get('form.correction')
    expect(form.text()).toContain('退回')
    await form.trigger('submit')
    expect(attendClass).not.toHaveBeenCalled()
    // Refused because the row changed meanwhile: the list reloads and the typed reason stays.
    attendClass.mockResolvedValueOnce({ ok: false, error: '更正點名請填寫原因' })
    await form.get('input').setValue('點錯人')
    await form.trigger('submit')
    await flushPromises()
    expect(fetchBookings).toHaveBeenCalledTimes(2)
    expect(wrapper.get('form.correction').get('input').element.value).toBe('點錯人')
    await form.get('input').setValue(' 點錯人 ')
    await form.trigger('submit')
    await flushPromises()
    expect(confirm).not.toHaveBeenCalled()
    expect(attendClass).toHaveBeenCalledWith('ended', false, '點錯人')
    expect(wrapper.find('form.correction').exists()).toBe(false)
    expect(fetchBookings).toHaveBeenCalledTimes(3)
    expect(getBookingStats).toHaveBeenCalledTimes(3)
    expect(success).toHaveBeenCalledWith('已標記未出席，剩餘 5 堂')
    wrapper.unmount()
  })

  it('marks rows one by one without blanking the list', async () => {
    const session = { sessionDate: taipeiDate.format(new Date()), sessionStatus: 'SCHEDULED' }
    const rows = ref([{ id: 'a', bookingStatus: 'CONFIRMED', session }, { id: 'b', bookingStatus: 'CONFIRMED', session }])
    const isLoading = ref(false)
    const resolve: Array<(value: unknown) => void> = []
    const attendClass = vi.fn(() => new Promise(done => resolve.push(done)))
    vi.stubGlobal('useAuth', () => ({ user: ref({ role: 'manager' }) }))
    vi.stubGlobal('useClassBookings', () => ({
      bookings: rows, totalCount: ref(2), isLoading, attendClass,
      fetchBookings: vi.fn(() => { isLoading.value = true }), getBookingStats: vi.fn().mockResolvedValue(null)
    }))
    vi.stubGlobal('useConfirm', () => ({ confirm: vi.fn().mockResolvedValue(true) }))
    vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
    const wrapper = mount(BookingsPage, { global: { stubs: { NuxtLink: true, AppBadge: true, AppModal: true } } })
    await flushPromises()
    const buttons = () => wrapper.findAll<HTMLButtonElement>('button[title="簽到"]')

    await buttons()[0]!.trigger('click')
    await flushPromises()
    expect(buttons()[0]!.element.disabled).toBe(true)
    expect(buttons()[1]!.element.disabled).toBe(false)
    await buttons()[1]!.trigger('click')
    await flushPromises()
    expect(attendClass).toHaveBeenCalledTimes(2)
    expect(wrapper.findAll('.row-pending')).toHaveLength(2)

    resolve[0]!({ ok: true, data: { remainingCounts: null } })
    await flushPromises()
    expect(rows.value[0]!.bookingStatus).toBe('ATTENDED')
    expect(wrapper.findAll('.row-pending')).toHaveLength(1)
    expect(wrapper.findAll('tbody tr')).toHaveLength(2)
    wrapper.unmount()
  })
})
