import { mount, flushPromises } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { computed, onMounted, ref, watch } from 'vue'
import { taipeiDate } from '@gym-nexus/shared/utils'
import BookingsPage from './bookings.vue'

describe('後台上課紀錄', () => {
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
    const confirm = vi.fn().mockResolvedValue(true)
    const success = vi.fn()
    vi.stubGlobal('computed', computed)
    vi.stubGlobal('onMounted', onMounted)
    vi.stubGlobal('watch', watch)
    vi.stubGlobal('definePageMeta', vi.fn())
    vi.stubGlobal('useClassBookings', () => ({
      bookings: ref(rows), totalCount: ref(rows.length), isLoading: ref(false),
      attendClass, fetchBookings, getBookingStats: vi.fn().mockResolvedValue({})
    }))
    vi.stubGlobal('useConfirm', () => ({ confirm }))
    vi.stubGlobal('useToast', () => ({ success }))
    const wrapper = mount(BookingsPage, { global: { stubs: {
      PageContainer: { template: '<div><slot/></div>' },
      DataTable: { props: ['data'], template: '<div><slot v-for="row in data" name="actions" :row="row"/></div>' },
      PageHeader: true, FilterBar: true, StatsBar: true, NuxtLink: true, AppPagination: true
    } } })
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
    await flushPromises()
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('退回') }))
    expect(attendClass).toHaveBeenCalledWith('ended', false)
    expect(fetchBookings).toHaveBeenCalledTimes(2)
    expect(success).toHaveBeenCalledWith('已標記未出席，剩餘 5 堂')
    wrapper.unmount()
  })
})
