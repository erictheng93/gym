import { flushPromises, mount } from '@vue/test-utils'
import { computed } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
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

const groupId = '00000000-0000-4000-8000-000000000100'
const url = location.origin + '/bookings?join=' + groupId + '&openExternalBrowser=1'
function mountPair() {
  const api = vi.fn().mockResolvedValue({ success: true })
  vi.stubGlobal('useBookings', () => ({
    getStatusLabel: () => '已預約', getStatusColor: () => 'success', canCancel: () => false, formatBookingDate: () => '1月5日',
  }))
  vi.stubGlobal('useMemberAuth', () => ({ getAuthHeader: () => ({}) }))
  vi.stubGlobal('useSessionFetch', () => api)
  const booking = {
    id: 's', member_id: 'm', session_id: 's', kind: 'pt' as const, class_name: '小班課・一對二', booking_status: 'CONFIRMED' as const,
    session_date: '2027-01-05', booked_at: '2026-12-29', start_time: '09:00', end_time: '10:00',
    group_id: groupId, group_size: 2, group_count: 1,
  }
  const card = mount(BookingCard, { props: { booking, upcoming: true, now: Date.parse('2027-01-05T08:00:00+08:00') } })
  return { api, booking, card }
}

afterEach(() => vi.unstubAllGlobals())

it('only offers invitations for the member’s upcoming seat with room left', async () => {
  const { booking, card } = mountPair()
  expect(card.text()).toContain('目前 1／2 人')
  expect(card.text()).toContain('邀請夥伴')
  await card.setProps({ booking: { ...booking, group_count: 2 } })
  expect(card.text()).toContain('目前 2／2 人')
  expect(card.text()).not.toContain('邀請夥伴')
  await card.setProps({ booking: { ...booking, booking_status: 'CANCELLED' } })
  expect(card.text()).not.toContain('邀請夥伴')
  await card.setProps({ booking, now: Date.parse('2027-01-05T09:00:00+08:00') })
  expect(card.text()).not.toContain('邀請夥伴')
})

it('copies the invite without Web Share, sends a phone notice and clears the number', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const { card, api } = mountPair()
  await card.findAll('button').find(b => b.text() === '邀請夥伴')!.trigger('click')
  await flushPromises()
  expect(writeText).toHaveBeenCalledWith(url)
  await card.get('input[type=tel]').setValue('0912345678')
  await card.get('form').trigger('submit')
  await flushPromises()
  expect(api).toHaveBeenCalledWith(expect.stringContaining('/groups/' + groupId + '/invite'), expect.objectContaining({
    method: 'POST', body: { phone: '0912345678' },
  }))
  expect(card.text()).toContain('若對方是本館會員，會收到通知')
  expect(card.get<HTMLInputElement>('input[type=tel]').element.value).toBe('')
  expect(card.emitted('details')).toBeUndefined()
})

it('uses native share, with a selectable link when sharing and copying fail', async () => {
  const share = vi.fn().mockRejectedValue(new Error('Unavailable'))
  vi.stubGlobal('navigator', { share })
  const { card } = mountPair()
  await card.findAll('button').find(b => b.text() === '邀請夥伴')!.trigger('click')
  await flushPromises()
  expect(share).toHaveBeenCalledWith(expect.objectContaining({ url }))
  expect(card.get<HTMLInputElement>('input[readonly]').element.value).toBe(url)
})

it('shows a phone validation error before trying to send a notice', async () => {
  vi.stubGlobal('navigator', { share: vi.fn().mockResolvedValue(undefined) })
  const { card, api } = mountPair()
  await card.findAll('button').find(b => b.text() === '邀請夥伴')!.trigger('click')
  await card.get('input[type=tel]').setValue('123')
  await card.get('form').trigger('submit')
  await flushPromises()
  expect(card.text()).toContain('請輸入有效的手機號碼')
  expect(api).not.toHaveBeenCalled()
  card.unmount()
})
