import { it, expect, vi } from 'vitest'
import { useCoachPt } from './useCoachPt'

it('uses the signed-in coach to read slots and book the selected member', async () => {
  const fetch = vi.fn().mockResolvedValue({ data: [] })
  vi.stubGlobal('useSessionFetch', () => fetch)
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBaseUrl: '' } }))
  vi.stubGlobal('useCoachAuth', () => ({ getAuthHeader: () => ({ 'X-Coach-Token': 'coach' }) }))
  const pt = useCoachPt()
  await pt.slots('2026-12-12')
  expect(fetch).toHaveBeenCalledWith('/api/coach/pt/slots', expect.objectContaining({ query: { from: '2026-12-12', to: '2026-12-12' } }))
  const booking = { memberId: 'member', sessionDate: '2026-12-12', startTime: '08:30', branchId: 'other' }
  await pt.book(booking)
  expect(fetch).toHaveBeenCalledWith('/api/coach/pt/sessions', expect.objectContaining({ method: 'POST', body: booking }))
  vi.unstubAllGlobals()
})

it('fetches the attendance QR token for one session', async () => {
  const fetch = vi.fn().mockResolvedValue({ data: { token: 't', expiresAt: '2026-12-12T00:00:30Z', ttlSeconds: 30 } })
  vi.stubGlobal('useSessionFetch', () => fetch)
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBaseUrl: '' } }))
  vi.stubGlobal('useCoachAuth', () => ({ getAuthHeader: () => ({ 'X-Coach-Token': 'coach' }) }))
  expect(await useCoachPt().qrToken('session')).toMatchObject({ token: 't', ttlSeconds: 30 })
  expect(fetch).toHaveBeenCalledWith('/api/coach/pt/sessions/session/qr-token', expect.objectContaining({ headers: { 'X-Coach-Token': 'coach' } }))
  vi.unstubAllGlobals()
})

it('records attendance and cancellation against the chosen session', async () => {
  const fetch = vi.fn().mockResolvedValue({ data: {} })
  vi.stubGlobal('useSessionFetch', () => fetch)
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBaseUrl: '' } }))
  vi.stubGlobal('useCoachAuth', () => ({ getAuthHeader: () => ({ 'X-Coach-Token': 'coach' }) }))
  const pt = useCoachPt()
  await pt.attendance('s1', false, '點錯人')
  await pt.cancel('s2', '學員請假')
  expect(fetch.mock.calls).toEqual([
    ['/api/coach/pt/sessions/s1/attendance', { method: 'POST', body: { attended: false, reason: '點錯人' }, headers: { 'X-Coach-Token': 'coach' } }],
    ['/api/coach/pt/sessions/s2/cancel', { method: 'POST', body: { reason: '學員請假' }, headers: { 'X-Coach-Token': 'coach' } }],
  ])
  vi.unstubAllGlobals()
})

it('sends recurring booking and bulk cancellation requests with preview and following flags', async () => {
  const fetch = vi.fn().mockResolvedValue({ data: { created: [], skipped: [], dates: [] } })
  vi.stubGlobal('useSessionFetch', () => fetch)
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBaseUrl: '' } }))
  vi.stubGlobal('useCoachAuth', () => ({ getAuthHeader: () => ({ 'X-Coach-Token': 'coach' }) }))
  const pt = useCoachPt()
  const body = { memberId: 'm1', startTime: '19:00', dates: ['2027-01-05', '2027-01-12'] }
  await pt.bookRecurring(body, true)
  await pt.cancel('s3', '改期', { following: true, preview: true })
  expect(fetch.mock.calls).toEqual([
    ['/api/coach/pt/sessions/recurring', { method: 'POST', body: { ...body, preview: true }, headers: { 'X-Coach-Token': 'coach' } }],
    ['/api/coach/pt/sessions/s3/cancel', { method: 'POST', body: { reason: '改期', following: true, preview: true }, headers: { 'X-Coach-Token': 'coach' } }],
  ])
  vi.unstubAllGlobals()
})
