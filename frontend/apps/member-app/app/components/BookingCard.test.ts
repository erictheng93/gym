import { mount } from '@vue/test-utils'
import { computed } from 'vue'
import { expect, it, vi } from 'vitest'
import BookingCard from './BookingCard.vue'

it('shows the teaching branch on a personal training booking', () => {
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('useBookings', () => ({
    getStatusLabel: () => '已預約', getStatusColor: () => 'blue', canCancel: () => true, formatBookingDate: () => '1月5日',
  }))
  const card = mount(BookingCard, { props: { booking: {
    id: 's', member_id: 'm', session_id: 's', kind: 'pt', class_name: '教練課', booking_status: 'CONFIRMED',
    session_date: '2027-01-05', booked_at: '2026-12-29', branch_name: '乙店', start_time: '09:00', end_time: '10:00',
  } } })
  expect(card.text()).toContain('乙店')
  vi.unstubAllGlobals()
})
