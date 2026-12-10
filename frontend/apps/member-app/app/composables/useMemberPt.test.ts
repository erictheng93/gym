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
  expect(api.mock.calls.map(c => c[0])).toEqual(['/api/member/pt/coaches/coach/slots', '/api/member/pt/sessions', '/api/member/pt/sessions/booking/cancel'])
  expect(api.mock.calls[0]?.[1].query).toEqual({ from: '2027-01-05', to: '2027-01-05' })
  expect(api.mock.calls[1]?.[1].body).not.toHaveProperty('contractId')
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
  expect(toPtBooking({ id: 'test', coachName: 'Jess', status: 'BOOKED', sessionDate: '2027-01-05',
    startTime: '10:30:00', endTime: '11:30:00', createdAt: '2026-12-01', cancelBeforeHours: 6 }, 'member'))
    .toMatchObject({ kind: 'pt', booking_status: 'CONFIRMED', cancel_before_hours: 6, instructor_name: 'Jess', start_time: '10:30' })
})
