import { afterEach, expect, it, vi } from 'vitest'
import { toPtBooking, useMemberPt } from './useMemberPt'

afterEach(() => vi.unstubAllGlobals())

it('loads one coach and day, books with an optional contract, and cancels through the member API', async () => {
  const api = vi.fn().mockResolvedValue({ success: true, data: [] })
  vi.stubGlobal('useSessionFetch', () => api)
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBaseUrl: '' } }))
  vi.stubGlobal('useMemberAuth', () => ({ getAuthHeader: () => ({ 'X-Member-Token': 'token' }) }))
  const pt = useMemberPt()
  await pt.slots('coach', '2027-01-05')
  await pt.book({ coachId: 'coach', sessionDate: '2027-01-05', startTime: '10:00' })
  await pt.cancel('booking')
  await pt.book({ coachId: 'coach', sessionDate: '2027-01-05', startTime: '10:00', contractId: 'contract' })
  expect(api.mock.calls.map(c => c[0])).toEqual(['/api/member/pt/coaches/coach/slots', '/api/member/pt/sessions', '/api/member/pt/sessions/booking/cancel', '/api/member/pt/sessions'])
  expect(api.mock.calls[0]?.[1].query).toEqual({ from: '2027-01-05', to: '2027-01-05' })
  expect(api.mock.calls[1]?.[1]).toMatchObject({ method: 'POST', body: { coachId: 'coach', sessionDate: '2027-01-05', startTime: '10:00' } })
  expect(api.mock.calls[3]?.[1].body).toMatchObject({ contractId: 'contract' })
  expect(api.mock.calls[2]?.[1]).toMatchObject({ method: 'POST', headers: { 'X-Member-Token': 'token' } })
})

it('posts a scanned coach QR token to the attend endpoint', async () => {
  const api = vi.fn().mockResolvedValue({ success: true, data: { status: 'COMPLETED', alreadyAttended: false } })
  vi.stubGlobal('useSessionFetch', () => api)
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBaseUrl: '' } }))
  vi.stubGlobal('useMemberAuth', () => ({ getAuthHeader: () => ({ 'X-Member-Token': 'token' }) }))
  expect(await useMemberPt().attend('qr')).toMatchObject({ status: 'COMPLETED' })
  expect(api).toHaveBeenCalledWith('/api/member/pt/attend', expect.objectContaining({ method: 'POST', body: { token: 'qr' } }))
})

it('keeps coach sessions identifiable when mixed with existing booking cards', () => {
  expect(toPtBooking({ id: 'test', coachName: 'Jess', branchName: '乙店', status: 'BOOKED', sessionDate: '2027-01-05',
    startTime: '10:30:00', endTime: '11:30:00', createdAt: '2026-12-01', cancelBeforeHours: 6 }, 'member'))
    .toMatchObject({ kind: 'pt', branch_name: '乙店', booking_status: 'CONFIRMED', cancel_before_hours: 6, instructor_name: 'Jess', start_time: '10:30' })
  const statusOf = (status: 'COMPLETED' | 'CANCELLED' | 'NO_SHOW') => toPtBooking({ id: 'test', coachName: 'Jess', branchName: '乙店', status,
    sessionDate: '2027-01-05', startTime: '10:30:00', endTime: '11:30:00', createdAt: '2026-12-01', cancelBeforeHours: 6 }, 'member').booking_status
  expect([statusOf('COMPLETED'), statusOf('CANCELLED'), statusOf('NO_SHOW')]).toEqual(['ATTENDED', 'CANCELLED', 'NO_SHOW'])
})

it('keeps the group label and count when mapping PT sessions', () => {
  const session = { id: 'p', coachName: 'Jess', branchName: '乙店', status: 'BOOKED' as const,
    sessionDate: '2027-01-05', startTime: '10:30', endTime: '11:30', createdAt: '2026-12-01', cancelBeforeHours: 6 }
  expect(toPtBooking(session, 'm').class_name).toBe('一對一教練課')
  expect(toPtBooking({ ...session, groupId: 'g', groupSize: 2, groupCount: 1 }, 'm'))
    .toMatchObject({ class_name: '小班課・一對二', group_id: 'g', group_size: 2, group_count: 1 })
})
