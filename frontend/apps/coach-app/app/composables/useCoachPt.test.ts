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
  const booking = { memberId: 'member', sessionDate: '2026-12-12', startTime: '08:30' }
  await pt.book(booking)
  expect(fetch).toHaveBeenCalledWith('/api/coach/pt/sessions', expect.objectContaining({ method: 'POST', body: booking }))
  vi.unstubAllGlobals()
})
