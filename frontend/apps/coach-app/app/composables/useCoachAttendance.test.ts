import { it, expect, vi, afterEach } from 'vitest'
import { useCoachAttendance } from './useCoachAttendance'

const record = { id: 'a', checkIn: '2026-12-10T01:00:00Z', checkOut: null, workHours: null }

function setup(position?: { latitude: number; longitude: number }) {
  const fetch = vi.fn().mockResolvedValue({ data: record })
  vi.stubGlobal('useSessionFetch', () => fetch)
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBaseUrl: '' } }))
  vi.stubGlobal('useCoachAuth', () => ({ getAuthHeader: () => ({ 'X-Coach-Token': 'coach' }) }))
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition: (ok: (p: unknown) => void, fail: () => void) =>
    position ? ok({ coords: position }) : fail() } })
  return fetch
}
afterEach(() => vi.unstubAllGlobals())

it('loads today and clocks in with the current position', async () => {
  const fetch = setup({ latitude: 25, longitude: 121.5 })
  const attendance = useCoachAttendance()
  await attendance.load()
  expect(fetch).toHaveBeenCalledWith('/api/coach/attendance/today', expect.objectContaining({ headers: { 'X-Coach-Token': 'coach' } }))
  expect(attendance.record.value).toEqual(record)
  await attendance.clockIn()
  expect(fetch).toHaveBeenCalledWith('/api/coach/attendance/clock-in',
    expect.objectContaining({ method: 'POST', body: { gps: { latitude: 25, longitude: 121.5 } } }))
})

it('still clocks out without GPS when location is denied', async () => {
  const fetch = setup()
  await useCoachAttendance().clockOut()
  expect(fetch).toHaveBeenCalledWith('/api/coach/attendance/clock-out', expect.objectContaining({ method: 'POST', body: {} }))
})
